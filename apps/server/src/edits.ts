import { rmSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import sharp, { type Sharp } from 'sharp'
import type { EditOpened } from '@imagery/contracts'
import { isEditedCopy } from '@imagery/contracts/files'
import { coloursOf, drawsAll, type EditSpace, isNeutral, type PhotoEdit, type Picture, readEdit, readKept, rendered, type Tones, writeKept } from '@imagery/edit'
import { HttpError } from './auth.ts'
import type { Db } from './db.ts'
import { uuidv7 } from './ids.ts'
import { sha256File } from './library/hash.ts'
import type { FileRow, Library } from './library/library.ts'
import { classify, joinRel, toAbs } from './library/paths.ts'
import type { Processing } from './media/processing.ts'
import { withProfile } from './media/profile.ts'

const SOURCE_LONG_SIDE = 2048
/** What sharp calls a picture made of red, green and blue. */
const RGB = ['srgb', 'rgb', 'rgb16']
const CHANGED = 'the photo was changed somewhere else while it was being edited'

interface Opened {
  /** The file an edit is drawn from: the original, or another editor's edit where that is all there is to start from. */
  source: FileRow
  original: FileRow
  edit: PhotoEdit | null
  over: boolean
  base: string
}

interface Small {
  key: string
  /** The picture the editor works on, the way up it is seen. */
  picture: Buffer
  width: number
  height: number
  space: EditSpace
  /** The photo's own profile, where the picture is in the photo's own colours and carries none. */
  own?: string
}

/** A photo as an edit is drawn from it. */
interface Source {
  input: string | Buffer
  /** The photo's own colour profile, where its edit is worked on its own numbers and keeps it; nothing where it is worked in sRGB. */
  profile: Buffer | null
  /** Its own colours are Display P3's as a screen takes them. */
  displayP3: boolean
  /** Its own curves, where they are not sRGB's. */
  tones: Tones | null
  width: number
  height: number
}

/**
 * The editor's side of the server (docs/LIBRARY.md → Editing and deleting from Imagery): what a
 * photo's editor opens with, and the edit drawn from what it is set to (packages/edit) and filed
 * beside the photo as any edit is, with what it was set to in the adjustments file.
 */
export class Edits {
  readonly #db: Db
  readonly #library: Library
  readonly #processing: Processing
  /** A photo is held whole in memory while it is drawn, so one is at a time. */
  #turn: Promise<unknown> = Promise.resolve()
  #held: Small | null = null

  constructor(db: Db, library: Library, processing: Processing) {
    this.#db = db
    this.#library = library
    this.#processing = processing
  }

  #inTurn<T>(work: () => Promise<T>): Promise<T> {
    const done = this.#turn.then(work, work)
    this.#turn = done.catch(() => {})
    return done
  }

  #files(assetId: string): { original: FileRow; rendition: FileRow | undefined; adjustments: FileRow | undefined; checksum: string } {
    const asset = this.#db.prepare('SELECT kind, checksum, deleted_at FROM asset WHERE id = ?').get(assetId) as
      | { kind: string; checksum: string; deleted_at: number | null }
      | undefined
    const rows = this.#db.prepare('SELECT * FROM asset_file WHERE asset_id = ?').all(assetId) as FileRow[]
    const original = rows.find((r) => r.role === 'original')
    if (!asset || !original) throw new HttpError(404, 'no such asset')
    if (asset.deleted_at !== null) throw new HttpError(409, "a photo in the trash can't be edited")
    const rendition = rows.find((r) => r.role === 'rendition')
    // A RAW's own data is not what is drawn from it, and its camera's JPEG is no edit to draw over.
    if (asset.kind === 'video' || classify(original.path) !== 'image' || (rendition && !isEditedCopy(original.path, rendition.path))) {
      throw new HttpError(415, "this kind of photo can't be edited here")
    }
    return { original, rendition, adjustments: rows.find((r) => r.role === 'adjustments'), checksum: asset.checksum }
  }

  /** What the photo is now: an edit made of it is only filed while it still is. */
  #base(assetId: string): string {
    const { rendition, checksum } = this.#files(assetId)
    return rendition?.checksum ?? checksum
  }

  async #opened(assetId: string): Promise<Opened> {
    const { original, rendition, adjustments, checksum } = this.#files(assetId)
    if (!rendition) return { source: original, original, edit: null, over: false, base: checksum }
    const base = rendition.checksum ?? checksum
    const kept = adjustments ? readKept(await readFile(toAbs(this.#library.root, adjustments.path), 'utf8').catch(() => '')) : null
    // One drawn here from the original is drawn from it again; any other is a picture to start from.
    if (kept && !kept.over) return { source: original, original, edit: kept.edit, over: false, base }
    return { source: rendition, original, edit: null, over: true, base }
  }

  async #small(assetId: string, source: FileRow): Promise<Small> {
    const key = `${assetId}:${source.checksum ?? source.mtime_ms}`
    if (this.#held?.key === key) return this.#held
    const from = await this.#source(assetId, source)
    const sized = pixels(from).resize({ width: SOURCE_LONG_SIDE, height: SOURCE_LONG_SIDE, fit: 'inside', withoutEnlargement: true })
    // A browser brings a picture with a profile into its canvas's colours, and a canvas holds no more than Display P3:
    // numbers in any other space go without their profile, and the editor is told what they are.
    const bare = from.profile !== null && !from.displayP3
    const picture = bare ? await withoutProfile(sized) : await sized.jpeg({ quality: 90 }).toBuffer()
    const space = from.profile ? 'display-p3' : 'srgb'
    this.#held = { key, picture, width: from.width, height: from.height, space, ...(bare ? { own: from.profile!.toString('base64') } : {}) }
    return this.#held
  }

  async #source(assetId: string, source: FileRow): Promise<Source> {
    const input = await this.#processing.decodable(toAbs(this.#library.root, source.path), assetId)
    const { autoOrient, icc, space } = await sharp(input, { failOn: 'none' }).metadata()
    // A profile for red, green and blue says nothing of a picture that is not made of them.
    const colours = icc && RGB.includes(space) ? coloursOf(icc) : null
    return { input, profile: colours ? icc! : null, displayP3: colours?.displayP3 ?? false, tones: colours?.tones ?? null, width: autoOrient.width, height: autoOrient.height }
  }

  open(assetId: string): Promise<EditOpened> {
    return this.#inTurn(async () => {
      const opened = await this.#opened(assetId)
      const small = await this.#small(assetId, opened.source)
      return { edit: opened.edit, over: opened.over, base: opened.base, width: small.width, height: small.height, space: small.space, ...(small.own ? { own: small.own } : {}) }
    })
  }

  source(assetId: string): Promise<Buffer> {
    return this.#inTurn(async () => (await this.#small(assetId, (await this.#opened(assetId)).source)).picture)
  }

  /**
   * Draws an edit and files it as the photo's. `base` is what the photo was when the editor opened
   * it: one edited or reverted since, from a phone or another window, is left as it now is.
   */
  save(assetId: string, wanted: unknown, base: string): Promise<void> {
    const edit = readEdit(wanted)
    if (isNeutral(edit)) throw new HttpError(400, 'the edit changes nothing')
    // Drawn without it, the photo saved would not be the one its editor showed.
    if (!drawsAll(edit)) throw new HttpError(400, "the edit sets something this server doesn't draw")
    return this.#inTurn(async () => {
      const opened = await this.#opened(assetId)
      if (opened.base !== base) throw new HttpError(409, CHANGED)
      const folder = this.#library.folderOf(assetId)
      if (folder === null) throw new HttpError(409, 'the photo is no longer in the library')
      const from = await this.#source(assetId, opened.source)
      const drawn = await this.#draw(from, edit)

      const id = uuidv7()
      // Beside the photo under names the scanner ignores, then renamed into place.
      const picture = toAbs(this.#library.root, joinRel(folder, `.${id}.0.imagery-partial`))
      const recipe = toAbs(this.#library.root, joinRel(folder, `.${id}.1.imagery-partial`))
      try {
        const jpeg = await sharp(drawn.pixels, { raw: { width: drawn.width, height: drawn.height, channels: 3 } }).jpeg({ quality: 92 }).toBuffer()
        await writeFile(picture, from.profile ? withProfile(jpeg, from.profile) : jpeg)
        // When and where it was taken, and with what, go with the edit; which way up it was held is in its pixels
        // now, and which colours its numbers are is the edit's to say, not the photo's it was made from.
        const colours = from.profile ? 'Uncalibrated' : 'sRGB'
        await this.#processing.exiftool
          .write(picture, {}, ['-TagsFromFile', toAbs(this.#library.root, opened.original.path), '-all:all', '-Orientation=', `-ColorSpace=${colours}`, '-overwrite_original'])
          .catch(() => {})
        await writeFile(recipe, writeKept({ edit, over: opened.over }, new Date()))
        const files = [
          { role: 'rendition' as const, from: picture, name: 'edit.jpg', checksum: await sha256File(picture) },
          { role: 'adjustments' as const, from: recipe, name: 'edit.AAE', checksum: await sha256File(recipe) },
        ]
        // Read again, with nothing awaited before the edit is filed.
        if (this.#base(assetId) !== base) throw new HttpError(409, CHANGED)
        const failed = this.#library.receiveEdit(assetId, files)
        if (failed) throw new HttpError(409, failed)
      } finally {
        rmSync(picture, { force: true })
        rmSync(recipe, { force: true })
      }
    })
  }

  /** The photo as the edit leaves it: all of it is the package's to draw, from the photo's bytes the way up it is seen. */
  async #draw(from: Source, edit: PhotoEdit): Promise<Picture> {
    const photo = await pixels(from).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    if (photo.info.channels !== 3) throw new HttpError(415, "this kind of photo can't be edited here")
    return unhurried(rendered(photo.data, photo.info.width, photo.info.height, 3, edit, 1, Math.max(photo.info.width, photo.info.height), from.tones))
  }
}

/**
 * A photo's pixels as its edit is worked on them (packages/edit, profile.ts), a byte to each. A
 * photo edited in its own colours gives its own numbers: its profile is kept with them and never
 * applied, so nothing here has a hand in what they are. Any other is brought into sRGB by its
 * profile, which is sharp's own doing.
 */
function pixels(from: Source): Sharp {
  const image = sharp(from.input, { failOn: 'none' }).autoOrient().toColourspace('srgb')
  return from.profile ? image.keepIccProfile() : image
}

/** A picture as a JPEG that says nothing of its colours: sharp leaves a profile's numbers alone only where it keeps the profile on them. */
async function withoutProfile(image: Sharp): Promise<Buffer> {
  const { data, info } = await image.removeAlpha().raw().toBuffer({ resolveWithObject: true })
  return sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } }).jpeg({ quality: 90 }).toBuffer()
}

/** Runs work that gives way between its steps, letting everything else the server does in between them. */
async function unhurried<T>(steps: Generator<void, T>): Promise<T> {
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
    await new Promise((resolve) => setImmediate(resolve))
  }
}
