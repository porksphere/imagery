import { constants, mkdirSync, renameSync, rmSync } from 'node:fs'
import { copyFile, open, rename, rm, stat } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import type { ExifTool } from 'exiftool-vendored'
import type { CreateUploadRequest, UploadCheckResponse, UploadCheckStatus, User } from '@imagery/contracts'
import { HttpError, ownLibrary } from './auth.ts'
import type { Config } from './config.ts'
import { audienceOf, type Db, recordChange, recordChangeFor } from './db.ts'
import { uuidv7 } from './ids.ts'
import type { JobKind } from './jobs.ts'
import { sha256File } from './library/hash.ts'
import { isMediaContent } from './library/sniff.ts'
import type { Library, LibraryRow, ReceivedFile } from './library/library.ts'
import { joinRel, sanitizeName, toAbs } from './library/paths.ts'
import { renderTemplate, withSuffix } from './library/template.ts'
import { dateFromFilename, localAt, type TakenDate } from './media/dates.ts'
import { dateFromTags } from './media/metadata.ts'

export const PART_SIZE = 16 * 1024 * 1024
const ABANDONED_MS = 7 * 24 * 60 * 60_000

interface UploadRow {
  id: string
  user_id: string
  library_id: string
  request: string
  part_size: number
}

/**
 * Whom an upload is for: an account, into its own library; or someone adding to a shared album, a
 * guest through a link or someone on another server through their grant, into the album owner's
 * library, under the folder given, and into the album.
 */
export interface Uploader {
  userId: string
  libraryId: string
  contributor?: Contributor
}

export interface Contributor {
  albumId: string
  name: string
  dir: string
  guest?: string
  remote?: string
}

/** A photo to copy into an account's library, from wherever its files are. */
export interface CopySource {
  checksum: string
  date: TakenDate
  files: { role: 'original' | 'paired_video'; name: string; copy: (to: string) => Promise<void> }[]
  /** Files from outside the library are taken only as a photo or a video, as a guest's are. */
  fromAfar?: boolean
}

export const accountUploader = (db: Db, user: User): Uploader => ({ userId: user.id, libraryId: ownLibrary(db, user) })

export type Created = { status: 'upload'; uploadId: string; partSize: number; files: { index: number; parts: number }[] } | { status: 'present'; assetId: string }

/**
 * Uploads in parts that each stand alone, so each maps onto one background upload task on a phone
 * (docs/ARCHITECTURE.md → Uploads). Most photos are a single part.
 */
export class Uploads {
  readonly #db: Db
  readonly #config: Config
  readonly #library: Library
  readonly #exiftool: ExifTool
  readonly #enqueue: (kind: JobKind, id: string) => void

  constructor(db: Db, config: Config, library: Library, exiftool: ExifTool, enqueue: (kind: JobKind, id: string) => void) {
    this.#db = db
    this.#config = config
    this.#library = library
    this.#exiftool = exiftool
    this.#enqueue = enqueue
  }

  #dir(uploadId: string): string {
    return join(this.#config.dataDir, 'uploads', uploadId)
  }

  status(libraryId: string, checksum: string): { status: UploadCheckStatus; assetId: string | null } {
    const hit = this.#db
      .prepare(
        `SELECT a.id, a.deleted_at FROM asset a
         WHERE a.library_id = ? AND (a.checksum = ? OR EXISTS (SELECT 1 FROM asset_version v WHERE v.asset_id = a.id AND v.checksum = ?))
         ORDER BY a.deleted_at IS NOT NULL LIMIT 1`,
      )
      .get(libraryId, checksum, checksum) as { id: string; deleted_at: number | null } | undefined
    if (hit) return { status: hit.deleted_at === null ? 'present' : 'trashed', assetId: hit.id }
    const tomb = this.#db.prepare('SELECT 1 FROM tombstone WHERE library_id = ? AND checksum = ?').get(libraryId, checksum)
    return { status: tomb ? 'tombstoned' : 'missing', assetId: null }
  }

  check(user: User, checksums: string[]): UploadCheckResponse {
    const lib = ownLibrary(this.#db, user)
    return { results: checksums.map((checksum) => ({ checksum, ...this.status(lib, checksum) })) }
  }

  create(uploader: Uploader, request: CreateUploadRequest): Created {
    const existing = this.status(uploader.libraryId, request.files[0]!.checksum)
    if (existing.status === 'present' && existing.assetId) {
      if (uploader.contributor) this.#join(uploader.contributor, existing.assetId)
      return { status: 'present', assetId: existing.assetId }
    }
    const id = uuidv7()
    const by = uploader.contributor
    this.#db
      .prepare('INSERT INTO upload (id, user_id, library_id, request, part_size, created_at, guest_id, remote_person_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, uploader.userId, uploader.libraryId, JSON.stringify(request), PART_SIZE, Date.now(), by?.guest ?? null, by?.remote ?? null)
    mkdirSync(this.#dir(id), { recursive: true })
    return {
      status: 'upload',
      uploadId: id,
      partSize: PART_SIZE,
      files: request.files.map((f, index) => ({ index, parts: Math.max(1, Math.ceil(f.size / PART_SIZE)) })),
    }
  }

  /** A contributor's photo joins the album they are adding to; the album's file and the feed follow. */
  #join(by: Contributor, assetId: string): void {
    this.#db.transaction(() => {
      const added = this.#db
        .prepare(
          'INSERT OR IGNORE INTO album_asset (album_id, asset_id, added_by_guest, added_by_remote, added_by_name, added_at) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(by.albumId, assetId, by.guest ?? null, by.remote ?? null, by.name, Date.now())
      if (added.changes === 0) return
      const album = this.#db.prepare('UPDATE album SET updated_at = ? WHERE id = ? RETURNING library_id').get(Date.now(), by.albumId) as {
        library_id: string
      }
      recordChange(this.#db, album.library_id, by.albumId, 'upsert', 'album')
      // Already in the owner's library, so nothing else tells those the album is shared with of it.
      recordChangeFor(this.#db, audienceOf(this.#db, 'album', by.albumId), assetId, 'upsert')
      this.#enqueue('album', by.albumId)
    })()
  }

  #upload(uploader: Uploader, uploadId: string): { row: UploadRow; request: CreateUploadRequest } {
    const by = uploader.contributor
    const row = this.#db
      .prepare('SELECT * FROM upload WHERE id = ? AND user_id = ? AND guest_id IS ? AND remote_person_id IS ?')
      .get(uploadId, uploader.userId, by?.guest ?? null, by?.remote ?? null) as UploadRow | undefined
    if (!row) throw new HttpError(404, 'no such upload')
    return { row, request: JSON.parse(row.request) as CreateUploadRequest }
  }

  async putPart(uploader: Uploader, uploadId: string, fileIndex: number, partIndex: number, body: Uint8Array): Promise<void> {
    const { row, request } = this.#upload(uploader, uploadId)
    const file = request.files[fileIndex]
    if (!file) throw new HttpError(404, 'no such file in this upload')
    const parts = Math.max(1, Math.ceil(file.size / row.part_size))
    if (!Number.isInteger(partIndex) || partIndex < 0 || partIndex >= parts) throw new HttpError(404, 'no such part')
    const offset = partIndex * row.part_size
    const expected = Math.min(row.part_size, file.size - offset)
    if (body.byteLength !== expected) throw new HttpError(400, `part ${partIndex} is ${expected} bytes, not ${body.byteLength}`)
    // Parts may arrive in any order, so each is written at its own offset into one file.
    const handle = await open(join(this.#dir(uploadId), String(fileIndex)), constants.O_RDWR | constants.O_CREAT)
    try {
      await handle.write(body, 0, body.byteLength, offset)
    } finally {
      await handle.close()
    }
    this.#db
      .prepare('INSERT OR IGNORE INTO upload_part (upload_id, file_index, part_index) VALUES (?, ?, ?)')
      .run(uploadId, fileIndex, partIndex)
  }

  /** Resolves with the asset the upload became, or already was. */
  async complete(uploader: Uploader, uploadId: string): Promise<string> {
    const { row, request } = this.#upload(uploader, uploadId)
    const dir = this.#dir(uploadId)
    for (const [index, file] of request.files.entries()) {
      const have = (
        this.#db.prepare('SELECT count(*) AS n FROM upload_part WHERE upload_id = ? AND file_index = ?').get(uploadId, index) as {
          n: number
        }
      ).n
      const parts = Math.max(1, Math.ceil(file.size / row.part_size))
      if (have < parts) throw new HttpError(409, `${file.name} has ${have} of ${parts} parts`)
      const path = join(dir, String(index))
      const size = (await stat(path)).size
      if (size !== file.size) throw new HttpError(409, `${file.name} is ${size} bytes, not ${file.size}`)
      if ((await sha256File(path)) !== file.checksum) throw new HttpError(422, `${file.name} doesn't match its checksum`)
      // From someone with no account here, only a photo or a video is taken, judged by what is in
      // the file and not by its name: never a page or a script that a browser would run.
      if (uploader.contributor && !(await isMediaContent(path))) {
        this.#discard(uploadId)
        throw new HttpError(415, `${file.name} isn't a photo or a video`)
      }
    }

    const library = this.#library.libraries().find((l) => l.id === row.library_id)
    if (!library) throw new HttpError(500, 'the upload has no library')
    const original = request.files[0]!

    const duplicate = this.status(row.library_id, original.checksum)
    if (duplicate.status === 'present' && duplicate.assetId) {
      this.#discard(uploadId)
      if (uploader.contributor) this.#join(uploader.contributor, duplicate.assetId)
      return duplicate.assetId
    }

    const date = await this.#date(join(dir, '0'), original.name, request)
    const target =
      uploader.contributor?.dir ??
      renderTemplate(this.#library.template(), {
        account: library.folder,
        local: date.local,
        filename: original.name,
        device: request.deviceName,
      }).dir
    mkdirSync(toAbs(this.#library.root, target), { recursive: true })

    // Into the destination folder under names the scanner ignores, then renamed into place.
    const staged: string[] = []
    for (const [index] of request.files.entries()) {
      const partial = toAbs(this.#library.root, joinRel(target, `.${uploadId}.${index}.imagery-partial`))
      await moveAcrossDevices(join(dir, String(index)), partial)
      staged.push(partial)
    }

    const assetId = this.#place(library, target, request, staged, date)
    if (uploader.contributor) this.#join(uploader.contributor, assetId)
    this.#discard(uploadId)
    return assetId
  }

  /** Copies a photo someone shares with the account from this library into the account's own: Save to Library. */
  async saveCopy(user: User, assetId: string): Promise<{ assetId: string; already: boolean }> {
    const source = this.#db.prepare('SELECT checksum, taken_local, taken_offset, taken_precision FROM asset WHERE id = ?').get(assetId) as {
      checksum: string
      taken_local: string
      taken_offset: number | null
      taken_precision: TakenDate['precision']
    }
    const files = this.#db
      .prepare("SELECT role, path FROM asset_file WHERE asset_id = ? AND role IN ('original', 'paired_video') ORDER BY role != 'original'")
      .all(assetId) as { role: 'original' | 'paired_video'; path: string }[]
    if (files[0]?.role !== 'original') throw new HttpError(404, 'the photo has no original')
    return this.save(user, {
      checksum: source.checksum,
      date: { local: source.taken_local, offset: source.taken_offset, precision: source.taken_precision, source: 'device' },
      files: files.map((f) => ({ role: f.role, name: basename(f.path), copy: (to) => copyFile(toAbs(this.#library.root, f.path), to) })),
    })
  }

  /**
   * Copies a photo, and a Live Photo's video, into the account's own library, filed by the date it
   * was taken as an upload is. A photo they already have is theirs already.
   */
  async save(user: User, source: CopySource): Promise<{ assetId: string; already: boolean }> {
    const libraryId = ownLibrary(this.#db, user)
    const library = this.#library.libraries().find((l) => l.id === libraryId)!
    const have = this.status(libraryId, source.checksum)
    if (have.status === 'present' && have.assetId) return { assetId: have.assetId, already: true }
    const { date } = source
    const target = renderTemplate(this.#library.template(), { account: library.folder, local: date.local, filename: source.files[0]!.name }).dir
    mkdirSync(toAbs(this.#library.root, target), { recursive: true })

    const id = uuidv7()
    const staged: string[] = []
    const request: CreateUploadRequest = { files: [] }
    try {
      for (const [index, f] of source.files.entries()) {
        const partial = toAbs(this.#library.root, joinRel(target, `.${id}.${index}.imagery-partial`))
        staged.push(partial)
        await f.copy(partial)
        if (source.fromAfar && !(await isMediaContent(partial))) throw new HttpError(415, `${f.name} isn't a photo or a video`)
        request.files.push({ role: f.role, name: f.name, size: (await stat(partial)).size, checksum: await sha256File(partial) })
      }
    } catch (err) {
      for (const path of staged) rmSync(path, { force: true })
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new HttpError(404, 'the file is missing from the library folder')
      throw err
    }
    // Read again after the copy: the same photo may have arrived meanwhile.
    const arrived = this.status(libraryId, request.files[0]!.checksum)
    if (arrived.status === 'present' && arrived.assetId) {
      for (const path of staged) rmSync(path, { force: true })
      return { assetId: arrived.assetId, already: true }
    }
    if (date.offset !== null) {
      request.takenAt = Date.parse(`${date.local}Z`) - date.offset * 60_000
      request.takenOffset = date.offset
    }
    return { assetId: this.#place(library, target, request, staged, date), already: false }
  }

  /** Everything here is synchronous, so the scanner can't see the files between the rename and the insert. */
  #place(library: LibraryRow, target: string, request: CreateUploadRequest, staged: string[], date: TakenDate): string {
    const taken = this.#library.namesIn(target)
    const names = request.files.map((f) => f.name)
    let n = 1
    while (names.some((name) => taken.has(withSuffix(cleanName(name), n).toLowerCase()))) n++
    const received: ReceivedFile[] = request.files.map((f, i) => {
      const rel = joinRel(target, withSuffix(cleanName(names[i]!), n))
      renameSync(staged[i]!, toAbs(this.#library.root, rel))
      return { role: f.role, rel, checksum: f.checksum }
    })
    // A browser's modified time is kept as a phone's clock is, so the metadata job doesn't later
    // prefer the month of the folder this very date chose.
    const modified = date.source === 'file' && request.modifiedAt !== undefined
    const hint = modified ? { takenAt: request.modifiedAt, takenOffset: date.offset ?? undefined } : { takenAt: request.takenAt, takenOffset: request.takenOffset }
    return this.#library.recordReceived(library, received, date, hint)
  }

  async #date(path: string, name: string, request: CreateUploadRequest): Promise<TakenDate> {
    const ext = extname(name)
    // exiftool decides how to read a file by its name, and the staged copy has none.
    const named = `${path}${ext}`
    await rename(path, named)
    try {
      const tags = await this.#exiftool.read(named)
      const fallback = () => request.takenOffset ?? null
      const embedded = dateFromTags(tags as never, name, fallback)
      if (embedded) return { ...embedded, precision: 'exact', source: 'embedded' }
    } catch {
      // Unreadable metadata files under the device's date or the name's.
    } finally {
      await rename(named, path)
    }
    if (request.takenAt !== undefined) {
      const offset = request.takenOffset ?? -new Date(request.takenAt).getTimezoneOffset()
      return { local: localAt(request.takenAt, offset), offset, precision: 'exact', source: 'device' }
    }
    const fromName = dateFromFilename(name)
    if (fromName) return { ...fromName, offset: null, source: 'filename' }
    const at = request.modifiedAt ?? Date.now()
    const offset = request.modifiedOffset ?? -new Date(at).getTimezoneOffset()
    return { local: localAt(at, offset), offset, precision: 'exact', source: 'file' }
  }

  /** Gives up uploads begun over a week ago and never completed (a tab closed, a phone gone), and their parts. */
  sweep(now = Date.now()): number {
    const old = this.#db.prepare('SELECT id FROM upload WHERE created_at < ?').all(now - ABANDONED_MS) as { id: string }[]
    for (const { id } of old) this.#discard(id)
    return old.length
  }

  #discard(uploadId: string): void {
    this.#db.prepare('DELETE FROM upload WHERE id = ?').run(uploadId)
    rmSync(this.#dir(uploadId), { recursive: true, force: true })
  }
}

const cleanName = (name: string) => sanitizeName(name)

async function moveAcrossDevices(from: string, to: string): Promise<void> {
  try {
    await rename(from, to)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err
    await copyFile(from, to)
    await rm(from)
  }
}
