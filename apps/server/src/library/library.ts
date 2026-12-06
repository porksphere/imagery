import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { dirname, extname } from 'node:path'
import watcher from '@parcel/watcher'
import type { LibraryState } from '@imagery/contracts'
import { filedNames, isEditedCopy } from '@imagery/contracts/files'
import { importAlbumFiles } from '../albums.ts'
import { importRemoteFiles } from '../federation/member.ts'
import { importPartnersFiles } from '../partners.ts'
import type { Config } from '../config.ts'
import { type Db, getState, recordChange, setState } from '../db.ts'
import { uuidv7 } from '../ids.ts'
import type { JobKind } from '../jobs.ts'
import { dateFromFileTime, dateFromFilename, dateFromFolder, type TakenDate } from '../media/dates.ts'
import { mimeFor } from '../media/mime.ts'
import { type DiskFile, type FileGroup, groupFolder, secondaries } from './groups.ts'
import { sha256File } from './hash.ts'
import { IGNORE_FILE, type IgnoreRules, parseIgnore } from './ignore.ts'
import { createMarker, LibraryLock, readMarker } from './marker.ts'
import { baseOf, classify, dirOf, isIgnoredName, isIgnoredRel, joinRel, META_DIR, toAbs, toRel } from './paths.ts'

export interface FileRow {
  id: number
  asset_id: string
  role: string
  path: string
  dir: string
  file_id: string | null
  size: number
  mtime_ms: number
  checksum: string | null
}

interface AssetRow {
  id: string
  library_id: string
  kind: string
  checksum: string
  missing_since: number | null
  deleted_at: number | null
  deleted_reason: string | null
}

export interface LibraryRow {
  id: string
  folder: string
}

export interface ReceivedFile {
  role: 'original' | 'paired_video' | 'rendition' | 'adjustments'
  rel: string
  checksum: string
}

/** Everyone on the server sees what is in this folder. */
export const SHARED_FOLDER = 'Shared'

const NEEDS_CONFIRMATION = 'missing_needs_confirmation'
/** Where Imagery's own trash keeps deleted photos, each under the path it had (docs/LIBRARY.md). */
export const TRASH_DIR = `${META_DIR}/trash`
/** How long a deleted photo stays in the trash before it is gone for good. */
export const TRASH_DAYS = 30
/** Where an edit taken off its photo waits out the same days, in a folder named for when and whose. */
export const EDITS_TRASH = `${TRASH_DIR}/edits`
/** What an iPhone calls an edit and its adjustments, which is what they were filed as before uploads were named. */
const UNNAMED_EDIT = /^fullsizerender((?: \(\d+\))?)\.\w+$/i

/** A file sent as a photo's edit, or as the adjustments that made it, wherever it waits. */
export interface EditFile {
  role: 'rendition' | 'adjustments'
  from: string
  name: string
  checksum: string
}
const CONFIRMED_AT = 'missing_confirmed_at'
const LAST_SCAN = 'last_scan_at'

/**
 * The folder is the library (docs/LIBRARY.md). This class follows it: what appears, changes, moves
 * or disappears on disk becomes an asset created, a new version, a new path, or, after a grace
 * period and only while the folder is clearly still there, an asset in the trash.
 */
export class Library {
  readonly root: string
  readonly #db: Db
  readonly #config: Config
  readonly #enqueue: (kind: JobKind, assetId: string) => void
  readonly #lock: LibraryLock
  #expectedId: string | null = null
  #subscription: watcher.AsyncSubscription | null = null
  readonly #pending = new Map<string, NodeJS.Timeout>()
  #chain: Promise<void> = Promise.resolve()
  readonly #unassigned = new Map<string, number>()
  readonly #intervals: NodeJS.Timeout[] = []
  #rules: IgnoreRules = parseIgnore('')

  constructor(db: Db, config: Config, enqueue: (kind: JobKind, assetId: string) => void) {
    this.root = config.libraryRoot
    this.#db = db
    this.#config = config
    this.#enqueue = enqueue
    this.#lock = new LibraryLock(this.root)
  }

  open(): void {
    const stored = getState(this.#db, 'library_id')
    const marker = readMarker(this.root)
    if (marker && stored && marker.id !== stored) {
      throw new Error(`${this.root} is a different library from the one this database indexes`)
    }
    if (!marker && !stored) {
      mkdirSync(this.root, { recursive: true })
      this.#expectedId = createMarker(this.root).id
      setState(this.#db, 'library_id', this.#expectedId)
    } else {
      this.#expectedId = stored ?? marker!.id
      if (!stored) setState(this.#db, 'library_id', this.#expectedId)
    }
    if (!this.#db.prepare('SELECT 1 FROM library WHERE folder = ?').get(SHARED_FOLDER)) {
      this.#db.prepare('INSERT INTO library (id, owner_id, folder, created_at) VALUES (?, NULL, ?, ?)').run(uuidv7(), SHARED_FOLDER, Date.now())
    }
    if (this.online()) {
      this.#lock.acquire()
      mkdirSync(toAbs(this.root, SHARED_FOLDER), { recursive: true })
      this.#loadRules()
    }
  }

  #loadRules(): void {
    try {
      this.#rules = parseIgnore(readFileSync(toAbs(this.root, IGNORE_FILE), 'utf8'))
    } catch {
      this.#rules = parseIgnore('')
    }
  }

  #excluded(rel: string, isDir: boolean): boolean {
    return isIgnoredRel(rel) || this.#rules.ignores(rel, isDir)
  }

  async close(): Promise<void> {
    for (const t of this.#pending.values()) clearTimeout(t)
    this.#pending.clear()
    for (const t of this.#intervals) clearInterval(t)
    await this.#subscription?.unsubscribe()
    this.#subscription = null
    await this.#chain
    this.#lock.release()
  }

  /** The folder is there and is still this library. An unplugged drive must never read as everything deleted. */
  online(): boolean {
    try {
      return readMarker(this.root)?.id === this.#expectedId
    } catch {
      return false
    }
  }

  state(): LibraryState {
    if (!this.online()) return 'offline'
    if (getState(this.#db, NEEDS_CONFIRMATION)) return 'needs_confirmation'
    return 'online'
  }

  template(): string {
    return readMarker(this.root)?.template ?? '{account}/{yyyy}/{yyyy}-{mm}/{filename}'
  }

  unassignedFiles(): number {
    let n = 0
    for (const v of this.#unassigned.values()) n += v
    return n
  }

  lastScanAt(): number | null {
    const v = getState(this.#db, LAST_SCAN)
    return v ? Number(v) : null
  }

  libraries(): LibraryRow[] {
    return this.#db.prepare('SELECT id, folder FROM library').all() as LibraryRow[]
  }

  libraryFor(rel: string, libraries = this.libraries()): LibraryRow | null {
    const lower = rel.toLowerCase()
    let best: LibraryRow | null = null
    for (const lib of libraries) {
      const folder = lib.folder.toLowerCase()
      if ((lower === folder || lower.startsWith(`${folder}/`)) && (!best || folder.length > best.folder.length)) best = lib
    }
    return best
  }

  /** Runs one piece of folder work at a time, in order. */
  #serial(work: () => Promise<void>): Promise<void> {
    const next = this.#chain.then(work, work)
    this.#chain = next.catch((err) => console.error('library work failed:', err))
    return next
  }

  async scanAll(): Promise<void> {
    await this.#serial(async () => {
      if (!this.online()) return
      this.#loadRules()
      const visited = new Set<string>()
      const queue = ['']
      while (queue.length) {
        const dir = queue.pop()!
        visited.add(dir)
        queue.push(...(await this.#reconcile(dir)))
      }
      const known = this.#db.prepare('SELECT DISTINCT dir FROM asset_file').all() as { dir: string }[]
      for (const { dir } of known) if (!visited.has(dir)) await this.#reconcile(dir)
      importAlbumFiles(this.#db, this.root, this.libraries())
      importPartnersFiles(this.#db, this.root, this.libraries())
      importRemoteFiles(this.#db, this.root, this.libraries())
      setState(this.#db, LAST_SCAN, String(Date.now()))
    })
    this.sweepMissing()
  }

  async scanDir(dir: string): Promise<void> {
    await this.#serial(async () => {
      await this.#reconcile(dir)
    })
  }

  /** Reconciles a folder and everything under it, for a folder that appeared or was moved in. */
  async scanTree(dir: string): Promise<void> {
    await this.#serial(async () => {
      const queue = [dir]
      while (queue.length) queue.push(...(await this.#reconcile(queue.pop()!)))
    })
  }

  /** Waits for every folder change seen so far to be reconciled. */
  async settled(): Promise<void> {
    while (this.#pending.size > 0) await new Promise((r) => setTimeout(r, 20))
    await this.#chain
  }

  async watch(): Promise<void> {
    if (!this.online()) return
    this.#subscription = await watcher.subscribe(
      this.root,
      (err, events) => {
        if (err) {
          console.warn('watcher:', err.message)
          return
        }
        for (const event of events) {
          const rel = toRel(this.root, event.path)
          if (rel === IGNORE_FILE) {
            void this.scanAll()
            continue
          }
          if (rel.startsWith('..') || this.#excluded(rel, false)) continue
          this.#schedule(dirOf(rel))
          if (event.type === 'delete') this.#schedule(rel)
          else if (classify(baseOf(rel)) === 'other') {
            stat(event.path)
              .then((s) => {
                if (s.isDirectory()) void this.scanTree(rel)
              })
              .catch(() => {})
          }
        }
      },
      { ignore: [META_DIR] },
    )
  }

  startTimers(): void {
    this.purgeTrash()
    this.#intervals.push(setInterval(() => void this.scanAll(), this.#config.scanIntervalMs))
    this.#intervals.push(setInterval(() => this.sweepMissing(), Math.min(this.#config.missingGraceMs / 4, 5 * 60_000)))
    this.#intervals.push(setInterval(() => this.purgeTrash(), 60 * 60_000))
    for (const t of this.#intervals) t.unref()
  }

  #schedule(dir: string): void {
    const existing = this.#pending.get(dir)
    if (existing) clearTimeout(existing)
    this.#pending.set(
      dir,
      setTimeout(() => {
        this.#pending.delete(dir)
        void this.scanDir(dir)
      }, this.#config.settleMs),
    )
  }

  /** Reconciles one folder with the database and returns its subfolders. */
  async #reconcile(dir: string): Promise<string[]> {
    if (!this.online()) return []
    // The trash is Imagery's own: what is in it is in the database already, and stays there.
    if (dir === TRASH_DIR || dir.startsWith(`${TRASH_DIR}/`)) return []
    const abs = toAbs(this.root, dir)
    let entries: import('node:fs').Dirent[] = []
    // A folder the ignore rules exclude reads as empty, so what it held leaves the library.
    if (dir === '' || !this.#excluded(dir, true)) {
      try {
        entries = await readdir(abs, { withFileTypes: true })
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code
        if (code !== 'ENOENT' && code !== 'ENOTDIR') throw err
      }
    }

    const now = Date.now()
    const files: DiskFile[] = []
    const subdirs: string[] = []
    const unsettled = new Set<string>()
    for (const entry of entries) {
      const name = entry.name.normalize('NFC')
      if (isIgnoredName(name) || (dir === '' && name === META_DIR)) continue
      const rel = joinRel(dir, name)
      if (this.#rules.ignores(rel, entry.isDirectory())) continue
      if (entry.isDirectory()) {
        subdirs.push(rel)
        continue
      }
      if (!entry.isFile() || classify(name) === 'other') continue
      let st: import('node:fs').BigIntStats
      try {
        st = await stat(toAbs(this.root, rel), { bigint: true })
      } catch {
        continue
      }
      const mtimeMs = Number(st.mtimeMs)
      const age = now - mtimeMs
      // A file still being copied in is read once it holds still. One dated in the future is a skewed
      // clock, not a copy in progress, and would otherwise never settle.
      if (age >= 0 && age < this.#config.settleMs) {
        unsettled.add(rel)
        continue
      }
      files.push({ name, rel, size: Number(st.size), mtimeMs: Math.floor(mtimeMs), fileId: st.ino === 0n ? '' : `${st.dev}:${st.ino}` })
    }

    const groups = groupFolder(files)
    const libraries = this.libraries()
    const assigned = groups.filter((g) => this.libraryFor(g.original.rel, libraries))
    this.#unassigned.set(dir, groups.length - assigned.length)

    const hashes = new Map<string, string>()
    for (const group of assigned) {
      for (const file of [group.original, group.pairedVideo, group.rendition]) {
        if (!file) continue
        const row = this.#fileByPath(file.rel)
        if (row?.checksum && sameFile(row, file)) hashes.set(file.rel, row.checksum)
        else {
          try {
            hashes.set(file.rel, await sha256File(toAbs(this.root, file.rel)))
          } catch {
            // Gone or locked since it was listed: the folder is looked at again shortly.
          }
        }
      }
    }

    let retry = unsettled.size > 0
    this.#db.transaction(() => {
      const present = new Set<string>()
      for (const group of assigned) {
        // Listed before the hashing awaited: a file moved since, into the trash or anywhere, is
        // looked at again rather than placed from a stale listing.
        if (!existsSync(toAbs(this.root, group.original.rel))) {
          retry = true
          continue
        }
        const lib = this.libraryFor(group.original.rel, libraries)!
        const assetId = this.#placeOriginal(group, lib, hashes)
        if (!assetId) {
          retry = true
          continue
        }
        present.add(group.original.rel)
        for (const [, f] of secondaries(group)) present.add(f.rel)
        this.#syncSecondaries(assetId, group, hashes)
      }
      for (const row of this.#db.prepare('SELECT * FROM asset_file WHERE dir = ?').all(dir) as FileRow[]) {
        if (present.has(row.path) || unsettled.has(row.path)) continue
        if (!this.#db.prepare('SELECT 1 FROM asset_file WHERE id = ?').get(row.id)) continue
        if (existsSync(toAbs(this.root, row.path)) && this.#excluded(row.path, false)) {
          // Ignored now: out of the library, and its file left exactly where it is.
          if (row.role === 'original') this.#remove(row.asset_id)
          else this.#dropSecondary(row)
          continue
        }
        if (existsSync(toAbs(this.root, row.path)) && row.role !== 'original') {
          // Still on disk but no longer grouped with this asset: it is reconciled as its own group.
          this.#dropSecondary(row)
          continue
        }
        if (existsSync(toAbs(this.root, row.path))) continue
        if (row.role === 'original') {
          this.#db.prepare('UPDATE asset SET missing_since = ? WHERE id = ? AND missing_since IS NULL').run(now, row.asset_id)
        } else {
          this.#dropSecondary(row)
        }
      }
    })()

    if (retry) this.#schedule(dir)
    return subdirs
  }

  #fileByPath(rel: string): FileRow | undefined {
    return this.#db.prepare('SELECT * FROM asset_file WHERE path = ?').get(rel) as FileRow | undefined
  }

  #asset(id: string): AssetRow {
    return this.#db.prepare('SELECT * FROM asset WHERE id = ?').get(id) as AssetRow
  }

  /** Finds the asset a group's original belongs to: the same path, a moved file, or a new photo. */
  #placeOriginal(group: FileGroup, lib: LibraryRow, hashes: Map<string, string>): string | null {
    const file = group.original
    const checksum = hashes.get(file.rel)
    if (!checksum) return null
    const row = this.#fileByPath(file.rel)

    if (row && row.role !== 'original') this.#dropSecondary(row)
    else if (row) {
      const asset = this.#asset(row.asset_id)
      if (!sameFile(row, file) || row.checksum !== checksum) {
        this.#db
          .prepare('UPDATE asset_file SET size = ?, mtime_ms = ?, file_id = ?, checksum = ? WHERE id = ?')
          .run(file.size, file.mtimeMs, file.fileId || null, checksum, row.id)
        if (row.checksum !== checksum) this.#newVersion(asset, checksum)
      }
      if (asset.deleted_reason === 'outside') {
        this.#db
          .prepare('UPDATE asset SET deleted_at = NULL, deleted_reason = NULL, missing_since = NULL, updated_at = ? WHERE id = ?')
          .run(Date.now(), asset.id)
        recordChange(this.#db, asset.library_id, asset.id, 'upsert')
      } else if (asset.missing_since !== null) {
        this.#db.prepare('UPDATE asset SET missing_since = NULL WHERE id = ?').run(asset.id)
      }
      return asset.id
    }

    const moved = this.#movedFrom(file, checksum)
    if (moved) {
      this.#move(moved, file, checksum, lib)
      return moved.asset_id
    }
    return this.#create(group, lib, checksum)
  }

  /** A record whose file is gone, and which this new file is: the same file id, or failing that the same bytes. */
  #movedFrom(file: DiskFile, checksum: string): FileRow | null {
    const gone = (r: FileRow) => !existsSync(toAbs(this.root, r.path))
    if (file.fileId) {
      const byId = this.#db.prepare("SELECT * FROM asset_file WHERE file_id = ? AND role = 'original'").all(file.fileId) as FileRow[]
      const hit = byId.find(gone)
      if (hit) return hit
    }
    const bySum = this.#db
      .prepare(
        `SELECT f.* FROM asset_file f JOIN asset a ON a.id = f.asset_id
         WHERE f.checksum = ? AND f.role = 'original' AND (a.deleted_at IS NULL OR a.deleted_reason = 'outside')`,
      )
      .all(checksum) as FileRow[]
    return bySum.find(gone) ?? null
  }

  #move(from: FileRow, file: DiskFile, checksum: string, lib: LibraryRow): void {
    const asset = this.#asset(from.asset_id)
    this.#db
      .prepare('UPDATE asset_file SET path = ?, dir = ?, file_id = ?, size = ?, mtime_ms = ?, checksum = ? WHERE id = ?')
      .run(file.rel, dirOf(file.rel), file.fileId || null, file.size, file.mtimeMs, checksum, from.id)
    if (from.checksum !== checksum) this.#newVersion(asset, checksum)
    this.#db
      .prepare(
        `UPDATE asset SET missing_since = NULL, library_id = ?, updated_at = ?,
           deleted_at = CASE WHEN deleted_reason = 'outside' THEN NULL ELSE deleted_at END,
           deleted_reason = CASE WHEN deleted_reason = 'outside' THEN NULL ELSE deleted_reason END
         WHERE id = ?`,
      )
      .run(lib.id, Date.now(), asset.id)
    this.#bringSidecarAlong(from.path, file.rel)
    if (asset.library_id !== lib.id) recordChange(this.#db, asset.library_id, asset.id, 'delete')
    recordChange(this.#db, lib.id, asset.id, 'upsert')
    this.#enqueue('metadata', asset.id)
  }

  /** A sidecar left behind when its photo was moved goes after it. */
  #bringSidecarAlong(oldRel: string, newRel: string): void {
    const oldStem = oldRel.slice(0, oldRel.length - extname(oldRel).length)
    const newStem = newRel.slice(0, newRel.length - extname(newRel).length)
    for (const [from, to] of [
      [`${oldRel}.xmp`, `${newRel}.xmp`],
      [`${oldStem}.xmp`, `${newStem}.xmp`],
    ] as const) {
      const src = toAbs(this.root, from)
      const dst = toAbs(this.root, to)
      if (existsSync(src) && !existsSync(dst)) {
        try {
          renameSync(src, dst)
        } catch {
          // Left where it is; it still holds what it held.
        }
      }
    }
  }

  #newVersion(asset: AssetRow, checksum: string): void {
    const now = Date.now()
    this.#db.prepare('UPDATE asset SET checksum = ?, updated_at = ? WHERE id = ?').run(checksum, now, asset.id)
    this.#db.prepare('INSERT OR IGNORE INTO asset_version (asset_id, checksum, seen_at) VALUES (?, ?, ?)').run(asset.id, checksum, now)
    recordChange(this.#db, asset.library_id, asset.id, 'upsert')
    this.#enqueue('metadata', asset.id)
  }

  #create(group: FileGroup, lib: LibraryRow, checksum: string): string {
    const file = group.original
    const date = quickDate(file)
    const id = uuidv7()
    const now = Date.now()
    const kind = group.pairedVideo ? 'live' : classify(file.name) === 'video' ? 'video' : 'photo'
    this.#db
      .prepare(
        `INSERT INTO asset (id, library_id, kind, checksum, mime, taken_local, taken_offset, taken_precision, date_source, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, lib.id, kind, checksum, mimeFor(file.name), date.local, date.offset, date.precision, date.source, now, now)
    this.#insertFile(id, 'original', file, checksum)
    this.#db.prepare('INSERT INTO asset_version (asset_id, checksum, seen_at) VALUES (?, ?, ?)').run(id, checksum, now)
    recordChange(this.#db, lib.id, id, 'upsert')
    this.#enqueue('metadata', id)
    return id
  }

  #insertFile(assetId: string, role: string, file: DiskFile, checksum: string | null): void {
    this.#db
      .prepare(
        'INSERT INTO asset_file (asset_id, role, path, dir, file_id, size, mtime_ms, checksum) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(assetId, role, file.rel, dirOf(file.rel), file.fileId || null, file.size, file.mtimeMs, checksum)
  }

  #syncSecondaries(assetId: string, group: FileGroup, hashes: Map<string, string>): void {
    let dirty = false
    const wanted = secondaries(group)
    const wantedPaths = new Set(wanted.map(([, f]) => f.rel))
    for (const [role, file] of wanted) {
      const checksum = hashes.get(file.rel) ?? null
      const row = this.#fileByPath(file.rel)
      if (row && row.asset_id === assetId && row.role === role) {
        if (!sameFile(row, file)) {
          this.#db
            .prepare('UPDATE asset_file SET size = ?, mtime_ms = ?, file_id = ?, checksum = ? WHERE id = ?')
            .run(file.size, file.mtimeMs, file.fileId || null, checksum, row.id)
          dirty = true
        }
        continue
      }
      if (row?.role === 'original') this.#remove(row.asset_id)
      else if (row) this.#db.prepare('DELETE FROM asset_file WHERE id = ?').run(row.id)
      this.#insertFile(assetId, role, file, checksum)
      dirty = true
    }
    const stale = this.#db
      .prepare("SELECT * FROM asset_file WHERE asset_id = ? AND role != 'original'")
      .all(assetId) as FileRow[]
    for (const row of stale) {
      if (wantedPaths.has(row.path) || dirOf(row.path) !== dirOf(group.original.rel)) continue
      if (existsSync(toAbs(this.root, row.path))) {
        this.#db.prepare('DELETE FROM asset_file WHERE id = ?').run(row.id)
        dirty = true
      }
    }
    const kind = group.pairedVideo ? 'live' : classify(group.original.name) === 'video' ? 'video' : 'photo'
    const asset = this.#asset(assetId)
    if (asset.kind !== kind) {
      this.#db.prepare('UPDATE asset SET kind = ?, updated_at = ? WHERE id = ?').run(kind, Date.now(), assetId)
      recordChange(this.#db, asset.library_id, assetId, 'upsert')
      dirty = true
    }
    if (dirty) this.#enqueue('metadata', assetId)
  }

  /**
   * Takes an asset out of the library without touching its file: a Live Photo's video found before
   * its still, which now belongs to the still, or a file the ignore rules now exclude.
   */
  #remove(assetId: string): void {
    const asset = this.#asset(assetId)
    this.#db.prepare('DELETE FROM asset WHERE id = ?').run(assetId)
    recordChange(this.#db, asset.library_id, assetId, 'delete')
  }

  #dropSecondary(row: FileRow): void {
    this.#db.prepare('DELETE FROM asset_file WHERE id = ?').run(row.id)
    const asset = this.#asset(row.asset_id)
    if (row.role === 'paired_video' && asset.kind === 'live') {
      this.#db.prepare("UPDATE asset SET kind = 'photo', updated_at = ? WHERE id = ?").run(Date.now(), asset.id)
      recordChange(this.#db, asset.library_id, asset.id, 'upsert')
    }
    this.#enqueue('metadata', asset.id)
  }

  /**
   * Trashes originals missing longer than the grace period. Never while the folder is offline, and
   * never for a mass disappearance until someone confirms it: that is far likelier a drive than a
   * person deleting thousands of photos.
   */
  sweepMissing(): void {
    if (!this.online()) return
    const cutoff = Date.now() - this.#config.missingGraceMs
    const candidates = this.#db
      .prepare(
        `SELECT a.id, a.library_id, f.path FROM asset a JOIN asset_file f ON f.asset_id = a.id AND f.role = 'original'
         WHERE a.missing_since IS NOT NULL AND a.missing_since <= ? AND a.deleted_at IS NULL`,
      )
      .all(cutoff) as { id: string; library_id: string; path: string }[]
    const back = candidates.filter((c) => existsSync(toAbs(this.root, c.path)))
    const gone = candidates.filter((c) => !back.includes(c))
    const total = (this.#db.prepare('SELECT count(*) AS n FROM asset WHERE deleted_at IS NULL').get() as { n: number }).n
    const threshold = Math.max(this.#config.massMissingMin, Math.ceil(total * this.#config.massMissingRatio))
    const confirmedAt = Number(getState(this.#db, CONFIRMED_AT) ?? 0)
    const confirmed = Date.now() - confirmedAt < 60 * 60_000

    this.#db.transaction(() => {
      for (const c of back) this.#db.prepare('UPDATE asset SET missing_since = NULL WHERE id = ?').run(c.id)
      if (gone.length > threshold && !confirmed) {
        setState(this.#db, NEEDS_CONFIRMATION, String(gone.length))
        return
      }
      const now = Date.now()
      for (const c of gone) {
        this.#db
          .prepare("UPDATE asset SET deleted_at = ?, deleted_reason = 'outside', updated_at = ? WHERE id = ?")
          .run(now, now, c.id)
        recordChange(this.#db, c.library_id, c.id, 'upsert')
      }
      setState(this.#db, NEEDS_CONFIRMATION, null)
      if (confirmed) setState(this.#db, CONFIRMED_AT, null)
    })()
  }

  /**
   * Deletes a photo the way Imagery does: its files, its sidecars with them, move into the trash
   * under the paths they had, and the asset is marked deleted. Called inside the op's transaction,
   * so no scan sees the files half moved. Says why not, or null.
   */
  trash(assetId: string): string | null {
    if (!this.online()) return 'the library folder is offline'
    const rows = this.#db.prepare('SELECT * FROM asset_file WHERE asset_id = ?').all(assetId) as FileRow[]
    const original = rows.find((r) => r.role === 'original')
    if (!original) return 'the photo has no file'
    // A folder of its own in the trash, so nothing there is ever renamed: it goes back exactly.
    const place = (rel: string) => joinRel(TRASH_DIR, assetId, rel)
    const moves: [string, string][] = []
    for (const sidecar of sidecarsOf(original.path)) {
      if (existsSync(toAbs(this.root, sidecar))) moves.push([sidecar, place(sidecar)])
    }
    for (const row of rows) {
      if (existsSync(toAbs(this.root, row.path))) moves.push([row.path, place(row.path)])
    }
    const failed = this.#moveAll(moves)
    if (failed) return failed
    for (const row of rows) {
      const target = place(row.path)
      this.#db.prepare('UPDATE asset_file SET path = ?, dir = ? WHERE id = ?').run(target, dirOf(target), row.id)
    }
    const now = Date.now()
    this.#db
      .prepare("UPDATE asset SET deleted_at = ?, deleted_reason = 'user', missing_since = NULL, updated_at = ? WHERE id = ?")
      .run(now, now, assetId)
    return null
  }

  /** Puts a photo deleted in Imagery back where it was, with its sidecars. Says why not, or null. */
  restore(assetId: string): string | null {
    if (!this.online()) return 'the library folder is offline'
    const rows = this.#db.prepare('SELECT * FROM asset_file WHERE asset_id = ?').all(assetId) as FileRow[]
    const original = rows.find((r) => r.role === 'original')
    if (!original) return 'the photo has no file'
    const folder = `${joinRel(TRASH_DIR, assetId)}/`
    const home = (rel: string) => (rel.startsWith(folder) ? rel.slice(folder.length) : rel)
    const files = rows.map((row) => [row, home(row.path)] as const)
    const moves: [string, string][] = []
    for (const sidecar of sidecarsOf(original.path)) {
      if (existsSync(toAbs(this.root, sidecar))) moves.push([sidecar, home(sidecar)])
    }
    for (const [row, target] of files) {
      if (existsSync(toAbs(this.root, row.path))) moves.push([row.path, target])
    }
    // A photo is put back under its own name or not at all: a Live Photo's still and video share it.
    if (moves.some(([, target]) => existsSync(toAbs(this.root, target)))) return 'another file is where the photo was'
    const failed = this.#moveAll(moves)
    if (failed) return failed
    for (const [row, target] of files) {
      this.#db.prepare('UPDATE asset_file SET path = ?, dir = ? WHERE id = ?').run(target, dirOf(target), row.id)
    }
    this.#db
      .prepare('UPDATE asset SET deleted_at = NULL, deleted_reason = NULL, missing_since = NULL, updated_at = ? WHERE id = ?')
      .run(Date.now(), assetId)
    removeEmptyDirs(toAbs(this.root, joinRel(TRASH_DIR, assetId)))
    return null
  }

  /** Renames each pair in turn, and on a failure puts back what it moved. Says why, or null. */
  #moveAll(moves: [string, string][]): string | null {
    const done: [string, string][] = []
    // A sidecar can be one of the asset's files as well as found beside it: it is moved once.
    const once = [...new Map(moves.map((move) => [move[0], move] as const)).values()]
    try {
      for (const [from, to] of once) {
        mkdirSync(dirname(toAbs(this.root, to)), { recursive: true })
        renameSync(toAbs(this.root, from), toAbs(this.root, to))
        done.push([from, to])
      }
      return null
    } catch (err) {
      for (const [from, to] of done.reverse()) {
        try {
          renameSync(toAbs(this.root, to), toAbs(this.root, from))
        } catch {
          // Left in the trash folder, where it can be moved back by hand.
        }
      }
      return `couldn't move the photo's files: ${(err as Error).message}`
    }
  }

  /**
   * Empties what has been in the trash longer than its days: the files go for good, and the
   * library keeps each version's checksum as a tombstone, so a phone that still has the photo
   * doesn't upload it again. Returns the asset ids removed.
   */
  purgeTrash(now = Date.now()): string[] {
    if (!this.online()) return []
    const cutoff = now - TRASH_DAYS * 24 * 60 * 60_000
    const old = this.#db
      .prepare("SELECT id, library_id FROM asset WHERE deleted_reason = 'user' AND deleted_at <= ?")
      .all(cutoff) as { id: string; library_id: string }[]
    for (const asset of old) this.#purge(asset, now)
    let edits: string[] = []
    try {
      edits = readdirSync(toAbs(this.root, EDITS_TRASH))
    } catch {
      // No edit has been taken off a photo yet.
    }
    for (const name of edits) {
      if (Number.parseInt(name, 10) <= cutoff) rmSync(toAbs(this.root, joinRel(EDITS_TRASH, name)), { recursive: true, force: true })
    }
    return old.map((a) => a.id)
  }

  /** Deletes one photo in the trash for good, now rather than at the end of its days. Says why not, or null. */
  deleteForever(assetId: string): string | null {
    if (!this.online()) return 'the library folder is offline'
    const asset = this.#db.prepare('SELECT id, library_id, deleted_at FROM asset WHERE id = ?').get(assetId) as
      | { id: string; library_id: string; deleted_at: number | null }
      | undefined
    if (!asset) return 'no such photo'
    if (asset.deleted_at === null) return 'only a photo in the trash can be deleted for good'
    this.#purge(asset, Date.now())
    return null
  }

  #purge(asset: { id: string; library_id: string }, now: number): void {
    const rows = this.#db.prepare('SELECT path, role FROM asset_file WHERE asset_id = ?').all(asset.id) as { path: string; role: string }[]
    const original = rows.find((r) => r.role === 'original')
    const paths = [...rows.map((r) => r.path), ...(original ? sidecarsOf(original.path) : [])]
    const derivatives = this.#db.prepare('SELECT path FROM derivative WHERE asset_id = ?').all(asset.id) as { path: string }[]
    this.#db.transaction(() => {
      for (const v of this.#db.prepare('SELECT checksum FROM asset_version WHERE asset_id = ?').all(asset.id) as { checksum: string }[]) {
        this.#db
          .prepare('INSERT OR REPLACE INTO tombstone (library_id, checksum, deleted_at) VALUES (?, ?, ?)')
          .run(asset.library_id, v.checksum, now)
      }
      this.#db.prepare('DELETE FROM asset WHERE id = ?').run(asset.id)
      recordChange(this.#db, asset.library_id, asset.id, 'delete')
    })()
    for (const rel of paths) {
      if (rel.startsWith(`${TRASH_DIR}/`)) rmSync(toAbs(this.root, rel), { force: true })
    }
    rmSync(toAbs(this.root, joinRel(TRASH_DIR, asset.id)), { recursive: true, force: true })
    for (const d of derivatives) rmSync(toAbs(this.#config.dataDir, d.path), { force: true })
  }

  /** Whether a photo has an edit: an edited copy beside its original, as the folder names one. */
  #edit(rows: FileRow[]): FileRow | null {
    const original = rows.find((r) => r.role === 'original')
    const rendition = rows.find((r) => r.role === 'rendition')
    return original && rendition && isEditedCopy(original.path, rendition.path) ? rendition : null
  }

  #filesOf(assetId: string): FileRow[] {
    return this.#db.prepare('SELECT * FROM asset_file WHERE asset_id = ?').all(assetId) as FileRow[]
  }

  /** Moves files a photo no longer has into the trash, where they stay as long as a deleted photo does. Says why not, or null. */
  #setAside(assetId: string, rows: FileRow[]): string | null {
    if (rows.length === 0) return null
    let at = Date.now()
    while (existsSync(toAbs(this.root, joinRel(EDITS_TRASH, `${at}-${assetId}`)))) at++
    const present = rows.filter((r) => existsSync(toAbs(this.root, r.path)))
    const failed = this.#moveAll(present.map((r) => [r.path, joinRel(EDITS_TRASH, `${at}-${assetId}`, baseOf(r.path))]))
    if (failed) return failed
    for (const r of rows) this.#db.prepare('DELETE FROM asset_file WHERE id = ?').run(r.id)
    return null
  }

  /**
   * Reverts a photo to its original: its edited copy and the adjustments that made it go to the
   * trash for its days. Called inside the op's transaction. Says why not, or null.
   */
  revert(assetId: string): string | null {
    if (!this.online()) return 'the library folder is offline'
    const rows = this.#filesOf(assetId)
    if (!this.#edit(rows)) return null
    const failed = this.#setAside(assetId, rows.filter((r) => r.role === 'rendition' || r.role === 'adjustments'))
    if (failed) return failed
    this.#db.prepare('UPDATE asset SET updated_at = ? WHERE id = ?').run(Date.now(), assetId)
    this.#enqueue('metadata', assetId)
    return null
  }

  /** Whether a photo is shown as an edit of its original. */
  edited(assetId: string): boolean {
    return this.#edit(this.#filesOf(assetId)) !== null
  }

  /** The folder a photo's original is in, where what belongs with it goes; null for one that is gone or in the trash. */
  folderOf(assetId: string): string | null {
    const row = this.#db
      .prepare("SELECT f.dir FROM asset a JOIN asset_file f ON f.asset_id = a.id AND f.role = 'original' WHERE a.id = ? AND a.deleted_at IS NULL")
      .get(assetId) as { dir: string } | undefined
    return row?.dir ?? null
  }

  /**
   * What a photo would take of an edit sent for it: the edit, where it has none or has another, or
   * only the adjustments that made the one it has. Nothing in place of a RAW's JPEG from the
   * camera, which is no edit.
   */
  takesEdit(assetId: string, checksum: string): 'edit' | 'adjustments' | null {
    const asset = this.#asset(assetId) as AssetRow | undefined
    const rows = this.#filesOf(assetId)
    if (!asset || asset.deleted_at !== null || !rows.some((r) => r.role === 'original')) return null
    const rendition = rows.find((r) => r.role === 'rendition')
    if (!rendition) return 'edit'
    if (!this.#edit(rows)) return null
    if (rendition.checksum !== checksum) return 'edit'
    return rows.some((r) => r.role === 'adjustments') ? null : 'adjustments'
  }

  /**
   * A photo's edit that was filed as a photo of its own, under the name an iPhone gave it, before
   * uploads were named after their original: found by its bytes once the phone offers the edit
   * again. Only one nobody has done anything with, so nothing said of it is lost with it. With
   * it, the adjustments filed beside it under the same number, where they are the ones sent.
   */
  misfiledEdit(assetId: string, checksum: string, adjustments?: { size: number; checksum: string }): { assetId: string; files: EditFile[] } | null {
    const row = this.#db
      .prepare(
        `SELECT f.* FROM asset s JOIN asset_file f ON f.asset_id = s.id AND f.role = 'original'
         WHERE s.checksum = ? AND s.id != ? AND s.library_id = (SELECT library_id FROM asset WHERE id = ?)
           AND s.deleted_at IS NULL AND s.favorite = 0 AND s.archived = 0 AND s.album_only = 0 AND s.rating IS NULL AND s.description IS NULL
           AND NOT EXISTS (SELECT 1 FROM album_asset m WHERE m.asset_id = s.id)
           AND (SELECT count(*) FROM asset_file o WHERE o.asset_id = s.id) = 1`,
      )
      .get(checksum, assetId, assetId) as FileRow | undefined
    const named = row && UNNAMED_EDIT.exec(baseOf(row.path))
    if (!row || !named || sidecarsOf(row.path).some((rel) => existsSync(toAbs(this.root, rel)))) return null
    const files: EditFile[] = [{ role: 'rendition', from: toAbs(this.root, row.path), name: baseOf(row.path), checksum }]
    const plist = toAbs(this.root, joinRel(row.dir, `Adjustments${named[1]}.plist`))
    try {
      if (adjustments && statSync(plist).size === adjustments.size && createHash('sha256').update(readFileSync(plist)).digest('hex') === adjustments.checksum) {
        files.push({ role: 'adjustments', from: plist, name: baseOf(plist), checksum: adjustments.checksum })
      }
    } catch {
      // No adjustments beside it: the phone sends them.
    }
    return { assetId: row.asset_id, files }
  }

  /**
   * Gives a photo already in the library an edit sent for it: the files are named after the photo
   * and put beside it, and what they replace goes to the trash for its days. `instead` is the
   * photo the edit was filed as before, which goes. One synchronous step, as `recordReceived` is,
   * so the scanner never sees the files as someone else's. Says why not, or null.
   */
  receiveEdit(assetId: string, files: EditFile[], instead?: string): string | null {
    if (!this.online()) return 'the library folder is offline'
    return this.#db.transaction(() => {
      const asset = this.#asset(assetId) as AssetRow | undefined
      const rows = this.#filesOf(assetId)
      const original = rows.find((r) => r.role === 'original')
      if (!asset || asset.deleted_at !== null || !original) return 'the photo is no longer in the library'
      // New adjustments alone replace only the adjustments; a new edit replaces what made the old one too.
      const replaced = rows.filter((r) => (files.some((f) => f.role === 'rendition') ? r.role === 'rendition' || r.role === 'adjustments' : r.role === 'adjustments'))
      const names = filedNames([{ role: 'original', name: baseOf(original.path) }, ...files]).slice(1)
      const targets = names.map((name) => joinRel(original.dir, name))
      if (targets.some((rel) => existsSync(toAbs(this.root, rel)) && !replaced.some((r) => r.path === rel))) return 'another file is where the edit would go'
      const failed = this.#setAside(assetId, replaced)
      if (failed) return failed
      if (instead) this.#remove(instead)
      try {
        for (const [i, f] of files.entries()) {
          const rel = targets[i]!
          renameSync(f.from, toAbs(this.root, rel))
          this.#insertFile(assetId, f.role, { name: baseOf(rel), rel, ...statOf(toAbs(this.root, rel)) }, f.checksum)
        }
      } catch (err) {
        return `couldn't file the edit: ${(err as Error).message}`
      } finally {
        this.#db.prepare('UPDATE asset SET updated_at = ? WHERE id = ?').run(Date.now(), assetId)
        recordChange(this.#db, asset.library_id, assetId, 'upsert')
        this.#enqueue('metadata', assetId)
      }
      return null
    })()
  }

  waitingToTrash(): number {
    return Number(getState(this.#db, NEEDS_CONFIRMATION) ?? 0)
  }

  missingCount(): number {
    return (
      this.#db.prepare('SELECT count(*) AS n FROM asset WHERE missing_since IS NOT NULL AND deleted_at IS NULL').get() as {
        n: number
      }
    ).n
  }

  confirmMissing(): void {
    setState(this.#db, CONFIRMED_AT, String(Date.now()))
    this.sweepMissing()
  }

  /**
   * Records files Imagery itself just put in the folder. Called in the same synchronous step as the
   * rename that put them there, so the scanner can never see them as someone else's new files.
   */
  recordReceived(lib: LibraryRow, files: ReceivedFile[], date: TakenDate, hints: { takenAt?: number | undefined; takenOffset?: number | undefined }): string {
    const original = files[0]!
    const id = uuidv7()
    const now = Date.now()
    const kind = files.some((f) => f.role === 'paired_video') ? 'live' : classify(original.rel) === 'video' ? 'video' : 'photo'
    this.#db
      .prepare(
        `INSERT INTO asset (id, library_id, kind, checksum, mime, taken_local, taken_offset, taken_precision, date_source,
           hint_taken_at, hint_taken_offset, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        lib.id,
        kind,
        original.checksum,
        mimeFor(original.rel),
        date.local,
        date.offset,
        date.precision,
        date.source,
        hints.takenAt ?? null,
        hints.takenOffset ?? null,
        now,
        now,
      )
    for (const f of files) {
      const st = statOf(toAbs(this.root, f.rel))
      this.#insertFile(id, f.role, { name: baseOf(f.rel), rel: f.rel, ...st }, f.checksum)
    }
    this.#db.prepare('INSERT INTO asset_version (asset_id, checksum, seen_at) VALUES (?, ?, ?)').run(id, original.checksum, now)
    recordChange(this.#db, lib.id, id, 'upsert')
    this.#enqueue('metadata', id)
    return id
  }

  /** Names already used in a folder, lower-cased, on disk or in the database. */
  namesIn(dir: string): Set<string> {
    const names = new Set<string>()
    try {
      for (const n of readdirSync(toAbs(this.root, dir))) names.add(n.normalize('NFC').toLowerCase())
    } catch {
      // A folder that doesn't exist yet holds nothing.
    }
    for (const r of this.#db.prepare('SELECT path FROM asset_file WHERE dir = ?').all(dir) as { path: string }[]) {
      names.add(baseOf(r.path).toLowerCase())
    }
    return names
  }
}

/** The sidecars Imagery and other apps keep beside a photo: `IMG_1.jpg.xmp` and `IMG_1.xmp`. */
function sidecarsOf(rel: string): string[] {
  const stem = rel.slice(0, rel.length - extname(rel).length)
  return [`${rel}.xmp`, `${stem}.xmp`]
}

function sameFile(row: FileRow, file: DiskFile): boolean {
  return row.size === file.size && row.mtime_ms === file.mtimeMs && (row.file_id ?? '') === file.fileId
}

function statOf(abs: string): { size: number; mtimeMs: number; fileId: string } {
  const st = statSync(abs, { bigint: true })
  return { size: Number(st.size), mtimeMs: Math.floor(Number(st.mtimeMs)), fileId: st.ino === 0n ? '' : `${st.dev}:${st.ino}` }
}

/** A date good enough to file and sort by until the metadata job reads the real one. */
function quickDate(file: DiskFile): TakenDate {
  const fromName = dateFromFilename(file.name)
  if (fromName) return { ...fromName, offset: null, source: 'filename' }
  const fromFolder = dateFromFolder(dirOf(file.rel))
  if (fromFolder) return { ...fromFolder, offset: null, source: 'folder' }
  return dateFromFileTime(file.mtimeMs)
}

/** Removes a folder left empty, and the empty folders in it; anything else in it stays, and so does it. */
function removeEmptyDirs(abs: string): boolean {
  let entries: string[]
  try {
    entries = readdirSync(abs)
  } catch {
    return false
  }
  let empty = true
  for (const name of entries) {
    const child = `${abs}/${name}`
    let isDir = false
    try {
      isDir = statSync(child).isDirectory()
    } catch {
      empty = false
      continue
    }
    if (!isDir || !removeEmptyDirs(child)) empty = false
  }
  if (!empty) return false
  try {
    rmdirSync(abs)
    return true
  } catch {
    return false
  }
}
