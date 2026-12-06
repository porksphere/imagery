import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { ExifTool } from 'exiftool-vendored'
import sharp from 'sharp'
import { rgbaToThumbHash } from 'thumbhash'
import type { Config } from '../config.ts'
import { type Db, recordChange } from '../db.ts'
import type { JobKind } from '../jobs.ts'
import type { FileRow } from '../library/library.ts'
import { baseOf, classify, dirOf, toAbs } from '../library/paths.ts'
import { resolveTakenDate } from './dates.ts'
import type { Places } from '../places.ts'
import { interpretTags } from './metadata.ts'
import { EXIFTOOL_CONFIG, formatPending, parsePending, writeSidecar } from './sidecar.ts'

interface AssetRow {
  id: string
  library_id: string
  checksum: string
  width: number | null
  height: number | null
  hint_taken_at: number | null
  hint_taken_offset: number | null
  favorite: number
  archived: number
  rating: number | null
  description: string | null
  taken_local: string
  taken_offset: number | null
  taken_precision: string
  date_source: string
  sidecar_pending: string | null
}

export const THUMBNAIL_SHORT_SIDE = 400
export const PREVIEW_LONG_SIDE = 2048

/** Reads what a file says about itself, and draws the thumbnails and previews everything else shows. */
export class Processing {
  readonly exiftool = new ExifTool({
    maxProcs: 2,
    taskTimeoutMillis: 60_000,
    // -config has to come first.
    exiftoolArgs: ['-config', EXIFTOOL_CONFIG, '-stay_open', 'True', '-@', '-'],
  })
  readonly #db: Db
  readonly #config: Config
  readonly #enqueue: (kind: JobKind, assetId: string) => void
  readonly #ffmpeg: string

  readonly #places: Places

  constructor(db: Db, config: Config, enqueue: (kind: JobKind, assetId: string) => void, places: Places) {
    this.#db = db
    this.#config = config
    this.#enqueue = enqueue
    this.#places = places
    this.#ffmpeg = process.env.IMAGERY_FFMPEG ?? 'ffmpeg'
  }

  async close(): Promise<void> {
    await this.exiftool.end()
  }

  cacheDir(assetId: string): string {
    return join(this.#config.dataDir, 'cache', assetId.slice(-2), assetId)
  }

  #asset(id: string): AssetRow | undefined {
    return this.#db.prepare('SELECT * FROM asset WHERE id = ?').get(id) as AssetRow | undefined
  }

  #files(id: string): FileRow[] {
    return this.#db.prepare('SELECT * FROM asset_file WHERE asset_id = ?').all(id) as FileRow[]
  }

  readonly metadata = async (assetId: string): Promise<void> => {
    const asset = this.#asset(assetId)
    const files = this.#files(assetId)
    const original = files.find((f) => f.role === 'original')
    if (!asset || !original) return
    const sidecar = files.find((f) => f.role === 'sidecar')
    const root = this.#config.libraryRoot
    const fallbackOffset = (instant: number) => asset.hint_taken_offset ?? -new Date(instant).getTimezoneOffset()

    const meta = interpretTags(await this.exiftool.read(toAbs(root, original.path)), baseOf(original.path), fallbackOffset)
    // When and where are the original's. How large and how long are the photo's as it is drawn: an edit crops and trims.
    const rendition = files.find((f) => f.role === 'rendition')
    const drawn = rendition ? interpretTags(await this.exiftool.read(toAbs(root, rendition.path)), baseOf(rendition.path)) : meta
    const side = sidecar ? interpretTags(await this.exiftool.read(toAbs(root, sidecar.path)), baseOf(sidecar.path)) : null
    const date = resolveTakenDate({
      sidecar: side?.date ?? null,
      embedded: meta.date,
      hintAt: asset.hint_taken_at,
      hintOffset: asset.hint_taken_offset,
      name: baseOf(original.path),
      dir: dirOf(original.path),
      mtimeMs: original.mtime_ms,
    })

    const lat = side?.lat ?? meta.lat
    const lon = side?.lon ?? meta.lon
    const place = lat !== null && lon !== null ? this.#places.placeOf(lat, lon) : null

    this.#db.transaction(() => {
      const current = this.#asset(assetId)
      if (!current) return
      // The file wins over the database, except for what was changed here and isn't written yet.
      const pending = parsePending(current.sidecar_pending)
      const keepDate = pending.has('date')
      // A date the upload gave a photo with none of its own is otherwise only in the database, and
      // one rebuilt from the folder would date the photo by the month of the folder it chose.
      const fromUpload = !keepDate && date.source === 'device'
      if (fromUpload) pending.add('date')
      this.#db
        .prepare(
          `UPDATE asset SET mime = coalesce(?, mime), width = ?, height = ?, duration_ms = ?, lat = ?, lon = ?,
             taken_local = ?, taken_offset = ?, taken_precision = ?, date_source = ?,
             rating = ?, description = ?, favorite = ?, archived = ?, camera = ?,
             place_city = ?, place_area = ?, place_region = ?, place_country = ?, sidecar_pending = ?, ready = 1, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          meta.mime,
          drawn.width ?? current.width,
          drawn.height ?? current.height,
          drawn.durationMs,
          lat,
          lon,
          keepDate ? current.taken_local : date.local,
          keepDate ? current.taken_offset : date.offset,
          keepDate ? current.taken_precision : date.precision,
          keepDate ? current.date_source : date.source,
          pending.has('rating') ? current.rating : (side?.rating ?? meta.rating),
          pending.has('description') ? current.description : (side?.description ?? meta.description),
          pending.has('favorite') ? current.favorite : side?.favorite ? 1 : 0,
          pending.has('archived') ? current.archived : side?.archived ? 1 : 0,
          meta.camera ?? '',
          place?.city ?? null,
          place?.area ?? null,
          place?.region ?? null,
          place?.country ?? '',
          formatPending(pending),
          Date.now(),
          assetId,
        )
      recordChange(this.#db, current.library_id, assetId, 'upsert')
      this.#enqueue('derivatives', assetId)
      if (fromUpload) this.#enqueue('sidecar', assetId)
    })()
  }

  /** Writes what was changed from Imagery into the photo's sidecar, which is where it lives (docs/LIBRARY.md). */
  readonly sidecar = async (assetId: string): Promise<void> => {
    const asset = this.#asset(assetId)
    const original = this.#files(assetId).find((f) => f.role === 'original')
    if (!asset || !original) return
    const fields = parsePending(asset.sidecar_pending)
    if (fields.size === 0) return
    const existing = this.#files(assetId).find((f) => f.role === 'sidecar')
    const rel = existing?.path ?? `${original.path}.xmp`
    const abs = toAbs(this.#config.libraryRoot, rel)
    const values = {
      favorite: asset.favorite === 1,
      archived: asset.archived === 1,
      rating: asset.rating,
      description: asset.description,
      local: asset.taken_local,
      offset: asset.taken_offset,
    }
    await writeSidecar(this.exiftool, abs, fields, values)
    const st = statSync(abs, { bigint: true })

    this.#db.transaction(() => {
      const current = this.#asset(assetId)
      if (!current) return
      const still = parsePending(current.sidecar_pending)
      // A field changed again while this write ran is written again; the rest are done.
      const same: Record<string, boolean> = {
        favorite: current.favorite === asset.favorite,
        archived: current.archived === asset.archived,
        rating: current.rating === asset.rating,
        description: current.description === asset.description,
        date: current.taken_local === asset.taken_local && current.taken_offset === asset.taken_offset,
      }
      for (const field of fields) if (same[field]) still.delete(field)
      this.#db.prepare('UPDATE asset SET sidecar_pending = ? WHERE id = ?').run(formatPending(still), assetId)
      // Recorded as the scanner would see it, so this write never reads as someone else's edit.
      const stat = { size: Number(st.size), mtime: Math.floor(Number(st.mtimeMs)), fileId: st.ino === 0n ? null : `${st.dev}:${st.ino}` }
      const row = this.#db.prepare('SELECT id FROM asset_file WHERE path = ?').get(rel) as { id: number } | undefined
      if (row) {
        this.#db.prepare('UPDATE asset_file SET size = ?, mtime_ms = ?, file_id = ? WHERE id = ?').run(stat.size, stat.mtime, stat.fileId, row.id)
      } else {
        this.#db
          .prepare("INSERT INTO asset_file (asset_id, role, path, dir, file_id, size, mtime_ms, checksum) VALUES (?, 'sidecar', ?, ?, ?, ?, ?, NULL)")
          .run(assetId, rel, dirOf(rel), stat.fileId, stat.size, stat.mtime)
      }
      if (still.size > 0) this.#enqueue('sidecar', assetId)
    })()
  }

  readonly derivatives = async (assetId: string): Promise<void> => {
    const asset = this.#asset(assetId)
    const files = this.#files(assetId)
    const source = files.find((f) => f.role === 'rendition') ?? files.find((f) => f.role === 'original')
    if (!asset || !source) return
    const sourceChecksum = source.checksum ?? asset.checksum
    const dir = this.cacheDir(assetId)
    const existing = this.#db.prepare('SELECT kind, path, source_checksum FROM derivative WHERE asset_id = ?').all(assetId) as {
      kind: string
      path: string
      source_checksum: string
    }[]
    if (
      existing.length === 2 &&
      existing.every((d) => d.source_checksum === sourceChecksum && existsSync(join(this.#config.dataDir, d.path)))
    ) {
      return
    }

    const input = await this.#decodable(toAbs(this.#config.libraryRoot, source.path), assetId)
    const preview = await sharp(input, { failOn: 'none' })
      .rotate()
      .resize({ width: PREVIEW_LONG_SIDE, height: PREVIEW_LONG_SIDE, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer({ resolveWithObject: true })
    const pw = preview.info.width
    const ph = preview.info.height
    const scale = Math.min(1, THUMBNAIL_SHORT_SIDE / Math.min(pw, ph))
    const thumb = await sharp(preview.data)
      .resize(Math.max(1, Math.round(pw * scale)), Math.max(1, Math.round(ph * scale)))
      .webp({ quality: 78 })
      .toBuffer({ resolveWithObject: true })
    const small = await sharp(preview.data).resize(100, 100, { fit: 'inside' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    const thumbhash = Buffer.from(rgbaToThumbHash(small.info.width, small.info.height, small.data)).toString('base64')

    mkdirSync(dir, { recursive: true })
    const written: [string, { width: number; height: number }, string][] = []
    for (const [kind, buf] of [
      ['thumbnail', thumb],
      ['preview', preview],
    ] as const) {
      const abs = join(dir, `${kind}.webp`)
      await writeFile(`${abs}.tmp`, buf.data)
      await rename(`${abs}.tmp`, abs)
      written.push([kind, buf.info, join('cache', assetId.slice(-2), assetId, `${kind}.webp`)])
    }

    this.#db.transaction(() => {
      const current = this.#asset(assetId)
      if (!current) return
      for (const [kind, info, path] of written) {
        this.#db
          .prepare(
            `INSERT INTO derivative (asset_id, kind, path, width, height, source_checksum) VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT (asset_id, kind) DO UPDATE SET path = excluded.path, width = excluded.width,
               height = excluded.height, source_checksum = excluded.source_checksum`,
          )
          .run(assetId, kind, path, info.width, info.height, sourceChecksum)
      }
      // The picture as drawn decides which way round it is; the metadata only knows its size.
      let { width, height } = current
      if (width === null || height === null) [width, height] = [pw, ph]
      else if (width > height !== pw > ph) [width, height] = [height, width]
      this.#db
        .prepare('UPDATE asset SET thumbhash = ?, width = ?, height = ?, drawn = ?, updated_at = ? WHERE id = ?')
        .run(thumbhash, width, height, sourceChecksum, Date.now(), assetId)
      recordChange(this.#db, current.library_id, assetId, 'upsert')
    })()
  }

  /** Something sharp can read: the file itself, a RAW's embedded JPEG, or a frame decoded by ffmpeg. */
  async #decodable(abs: string, assetId: string): Promise<string | Buffer> {
    const kind = classify(abs)
    if (kind === 'video') return this.#frame(abs, true)
    if (kind === 'raw') {
      mkdirSync(join(this.#config.dataDir, 'tmp'), { recursive: true })
      const tmp = join(this.#config.dataDir, 'tmp', `${assetId}.jpg`)
      try {
        await this.exiftool.extractJpgFromRaw(abs, tmp).catch(() => this.exiftool.extractPreview(abs, tmp))
        return await readFile(tmp)
      } finally {
        await rm(tmp, { force: true })
      }
    }
    try {
      await sharp(abs, { failOn: 'none' }).metadata()
      await sharp(abs, { failOn: 'none' }).resize(8).toBuffer()
      return abs
    } catch (err) {
      // sharp's own libvips can't decode HEVC-coded HEIC, which is what iPhones shoot. libheif's tool
      // can, applying the file's rotation as it decodes; ffmpeg 7.1 and later can too, as a last resort.
      if (!/\.(heic|heif)$/i.test(abs)) throw err
      return this.#heif(abs, assetId).catch(() => this.#frame(abs, false))
    }
  }

  async #heif(abs: string, assetId: string): Promise<Buffer> {
    mkdirSync(join(this.#config.dataDir, 'tmp'), { recursive: true })
    const out = join(this.#config.dataDir, 'tmp', `${assetId}.png`)
    // heif-dec since libheif 1.18; heif-convert before it.
    const tools = process.env.IMAGERY_HEIF_DEC ? [process.env.IMAGERY_HEIF_DEC] : ['heif-dec', 'heif-convert']
    try {
      for (const tool of tools) {
        const ran = await run(tool, [abs, out])
        if (ran === 'missing') continue
        // A file holding several images is written as out-1.png, out-2.png…; the first is the primary.
        for (const candidate of [out, out.replace(/\.png$/, '-1.png')]) {
          if (existsSync(candidate)) return await readFile(candidate)
        }
      }
      throw new Error('no libheif decoder')
    } finally {
      await rm(out, { force: true })
      await rm(out.replace(/\.png$/, '-1.png'), { force: true })
    }
  }

  #frame(abs: string, seek: boolean): Promise<Buffer> {
    const args = ['-v', 'error', ...(seek ? ['-ss', '1'] : []), '-i', abs, '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', 'pipe:1']
    return new Promise((resolve, reject) => {
      const child = spawn(this.#ffmpeg, args, { stdio: ['ignore', 'pipe', 'pipe'] })
      const out: Buffer[] = []
      const err: Buffer[] = []
      child.stdout.on('data', (c: Buffer) => out.push(c))
      child.stderr.on('data', (c: Buffer) => err.push(c))
      child.on('error', reject)
      child.on('close', (code) => {
        const data = Buffer.concat(out)
        if (code === 0 && data.length > 0) resolve(data)
        else if (seek) this.#frame(abs, false).then(resolve, reject)
        else reject(new Error(`ffmpeg could not decode ${basename(abs)}: ${Buffer.concat(err).toString().trim()}`))
      })
    })
  }
}

function run(command: string, args: string[]): Promise<'ok' | 'failed' | 'missing'> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: 'ignore' })
    child.on('error', (err: NodeJS.ErrnoException) => resolve(err.code === 'ENOENT' ? 'missing' : 'failed'))
    child.on('close', (code) => resolve(code === 0 ? 'ok' : 'failed'))
  })
}
