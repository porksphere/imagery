import { rmSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import sharp, { type Sharp } from 'sharp'
import type { EditOpened } from '@imagery/contracts'
import { isEditedCopy } from '@imagery/contracts/files'
import { drawsAll, type EditSpace, isDisplayP3, isNeutral, type PhotoEdit, type Picture, readEdit, readKept, rendered, spaceOf, writeKept } from '@imagery/edit'
import { HttpError } from './auth.ts'
import type { Db } from './db.ts'
import { uuidv7 } from './ids.ts'
import { sha256File } from './library/hash.ts'
import type { FileRow, Library } from './library/library.ts'
import { classify, joinRel, toAbs } from './library/paths.ts'
import type { Processing } from './media/processing.ts'
import { withProfile } from './media/profile.ts'

const SOURCE_LONG_SIDE = 2048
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
}

/** A photo as an edit is drawn from it. */
interface Source {
  input: string | Buffer
  space: EditSpace
  /** The colour profile an edit in Display P3 is in: the photo's own, or the one a photo in another wide space is brought into. */
  profile: Buffer | null
  /** Whether the photo's numbers are Display P3's as they are. */
  own: boolean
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
    const picture = await pixels(from)
      .resize({ width: SOURCE_LONG_SIDE, height: SOURCE_LONG_SIDE, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 90 })
      .toBuffer()
    this.#held = { key, picture, width: from.width, height: from.height, space: from.space }
    return this.#held
  }

  async #source(assetId: string, source: FileRow): Promise<Source> {
    const input = await this.#processing.decodable(toAbs(this.#library.root, source.path), assetId)
    const { autoOrient, icc } = await sharp(input, { failOn: 'none' }).metadata()
    const own = icc !== undefined && isDisplayP3(icc)
    const profile = spaceOf(icc) === 'srgb' ? null : own ? icc : await brought(input)
    return { input, space: profile ? 'display-p3' : 'srgb', profile, own, width: autoOrient.width, height: autoOrient.height }
  }

  open(assetId: string): Promise<EditOpened> {
    return this.#inTurn(async () => {
      const opened = await this.#opened(assetId)
      const small = await this.#small(assetId, opened.source)
      return { edit: opened.edit, over: opened.over, base: opened.base, width: small.width, height: small.height, space: small.space }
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
    return unhurried(rendered(photo.data, photo.info.width, photo.info.height, 3, edit))
  }
}

/**
 * A photo's pixels in the colours its edit is worked in (packages/edit, profile.ts), a byte to
 * each, with Display P3's profile on any picture made of them where they are Display P3's. sRGB's
 * are sharp's own doing, by the photo's profile. A Display P3 photo's are its own numbers: kept,
 * its profile is not applied. Any other wide photo is brought into Display P3 by its profile.
 */
function pixels(from: Source): Sharp {
  const image = sharp(from.input, { failOn: 'none' }).autoOrient()
  if (!from.profile) return image.toColourspace('srgb')
  return from.own ? image.toColourspace('srgb').keepIccProfile() : wide(image)
}

/**
 * From whatever the photo's profile says into Display P3, through XYZ, which holds every colour:
 * sharp's own way there is through sRGB, and what sRGB lacks would be gone before Display P3 was
 * asked for.
 */
const wide = (image: Sharp) => image.pipelineColourspace('xyz').withIccProfile('p3').toColourspace('srgb')

/**
 * Display P3's profile as the library writes it on a photo it brings into Display P3, or nothing
 * where it can't: a profile it won't read leaves the photo's numbers as they were and says nothing
 * of it, and such a photo is taken for sRGB, as it always was. Tried on one pixel of the photo.
 */
async function brought(input: string | Buffer): Promise<Buffer | null> {
  try {
    const pixel = await wide(sharp(input, { failOn: 'none' }).extract({ left: 0, top: 0, width: 1, height: 1 })).jpeg().toBuffer()
    const { icc } = await sharp(pixel).metadata()
    return icc && isDisplayP3(icc) ? icc : null
  } catch {
    return null
  }
}

/** Runs work that gives way between its steps, letting everything else the server does in between them. */
async function unhurried<T>(steps: Generator<void, T>): Promise<T> {
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
    await new Promise((resolve) => setImmediate(resolve))
  }
}
