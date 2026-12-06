import { rmSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import sharp from 'sharp'
import type { EditOpened } from '@imagery/contracts'
import { isEditedCopy } from '@imagery/contracts/files'
import {
  type AutoLevels,
  autoLevels,
  cropOf,
  cropRect,
  cutTurned,
  cutUpright,
  draw,
  isNeutral,
  movedInside,
  NO_AUTO,
  type PhotoEdit,
  type Pixels,
  radians,
  readEdit,
  readKept,
  writeKept,
} from '@imagery/edit'
import { HttpError } from './auth.ts'
import type { Db } from './db.ts'
import { uuidv7 } from './ids.ts'
import { sha256File } from './library/hash.ts'
import type { FileRow, Library } from './library/library.ts'
import { classify, joinRel, toAbs } from './library/paths.ts'
import type { Processing } from './media/processing.ts'

const SOURCE_LONG_SIDE = 2048
const AUTO_LONG_SIDE = 256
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
  auto: AutoLevels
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

  /** The picture the editor works on and what Auto makes of it: the photo is saved with the same answer. */
  async #small(assetId: string, source: FileRow): Promise<Small> {
    const key = `${assetId}:${source.checksum ?? source.mtime_ms}`
    if (this.#held?.key === key) return this.#held
    const input = await this.#processing.decodable(toAbs(this.#library.root, source.path), assetId)
    const { autoOrient } = await sharp(input, { failOn: 'none' }).metadata()
    const picture = await sharp(input, { failOn: 'none' })
      .autoOrient()
      .resize({ width: SOURCE_LONG_SIDE, height: SOURCE_LONG_SIDE, fit: 'inside', withoutEnlargement: true })
      .toColourspace('srgb')
      .jpeg({ quality: 90 })
      .toBuffer()
    const tiny = await sharp(picture)
      .resize({ width: AUTO_LONG_SIDE, height: AUTO_LONG_SIDE, fit: 'inside' })
      .removeAlpha()
      .toColourspace('srgb')
      .raw()
      .toBuffer({ resolveWithObject: true })
    this.#held = { key, picture, width: autoOrient.width, height: autoOrient.height, auto: autoLevels(tiny.data, tiny.info.width, tiny.info.height, tiny.info.channels) }
    return this.#held
  }

  open(assetId: string): Promise<EditOpened> {
    return this.#inTurn(async () => {
      const opened = await this.#opened(assetId)
      const small = await this.#small(assetId, opened.source)
      return { edit: opened.edit, over: opened.over, base: opened.base, width: small.width, height: small.height, auto: small.auto }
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
    return this.#inTurn(async () => {
      const opened = await this.#opened(assetId)
      if (opened.base !== base) throw new HttpError(409, CHANGED)
      const folder = this.#library.folderOf(assetId)
      if (folder === null) throw new HttpError(409, 'the photo is no longer in the library')
      const drawn = await this.#draw(assetId, opened.source, edit)

      const id = uuidv7()
      // Beside the photo under names the scanner ignores, then renamed into place.
      const picture = toAbs(this.#library.root, joinRel(folder, `.${id}.0.imagery-partial`))
      const recipe = toAbs(this.#library.root, joinRel(folder, `.${id}.1.imagery-partial`))
      try {
        await sharp(drawn.pixels, { raw: { width: drawn.width, height: drawn.height, channels: 3 } }).jpeg({ quality: 92 }).toFile(picture)
        // When and where it was taken, and with what, go with the edit; which way up it was held is in its pixels now.
        await this.#processing.exiftool
          .write(picture, {}, ['-TagsFromFile', toAbs(this.#library.root, opened.original.path), '-all:all', '-Orientation=', '-overwrite_original'])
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

  /** The photo as the edit leaves it, its colours as sRGB bytes. */
  async #draw(assetId: string, source: FileRow, edit: PhotoEdit): Promise<{ pixels: Pixels; width: number; height: number }> {
    const auto = (edit.adjust.auto ?? 0) > 0 ? (await this.#small(assetId, source)).auto : NO_AUTO
    const input = await this.#processing.decodable(toAbs(this.#library.root, source.path), assetId)
    // Flipped, then turned: sharp mirrors before it rotates whichever is asked for first, after the way up the file says it is.
    const turned = await sharp(input, { failOn: 'none' })
      .autoOrient()
      .flop(edit.flip)
      .rotate(edit.turns * 90)
      .removeAlpha()
      .toColourspace('srgb')
      .raw()
      .toBuffer({ resolveWithObject: true })
    if (turned.info.channels !== 3) throw new HttpError(415, "this kind of photo can't be edited here")
    const bounds = { width: turned.info.width, height: turned.info.height }
    const angle = radians(edit.straighten)
    const crop = movedInside(cropOf(edit.crop, bounds), bounds, angle)
    let pixels: Pixels
    let width: number
    let height: number
    if (angle === 0) {
      const rect = cropRect(crop, bounds.width, bounds.height)
      pixels = cutUpright(turned.data, bounds.width, 3, rect)
      width = rect.width
      height = rect.height
    } else {
      width = Math.max(1, Math.round(crop.width))
      height = Math.max(1, Math.round(crop.height))
      pixels = new Uint8Array(width * height * 3)
      await unhurried(cutTurned(turned.data, bounds.width, bounds.height, 3, crop, angle, pixels, width, height))
    }
    await unhurried(draw(pixels, width, height, 3, edit.adjust, auto, 1, Math.max(bounds.width, bounds.height)))
    return { pixels, width, height }
  }
}

/** Runs work that gives way between its steps, letting everything else the server does in between them. */
async function unhurried(steps: Generator<void>): Promise<void> {
  for (const _ of steps) await new Promise((resolve) => setImmediate(resolve))
}
