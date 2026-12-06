import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import type { PartnerLibrary, PartnerList, PartnerV1, User } from '@imagery/contracts'
import { HttpError, ownLibrary } from './auth.ts'
import { type Db, recordChangeFor } from './db.ts'
import { librariesInPhotos, libraryShareOf, remoteLibraries, remotePartnerFor } from './federation/member.ts'
import {
  importPartnerGrants,
  partnerGrantEntries,
  partnerGrantFor,
  partnerGrantsOf,
  readPartnerGrantEntries,
  type RemotePartnerEntry,
} from './federation/partners.ts'
import type { JobKind } from './jobs.ts'
import type { LibraryRow } from './library/library.ts'
import { newer } from './library/marker.ts'
import { joinRel, META_DIR, sanitizeName, toAbs } from './library/paths.ts'
import { addressDomain, PARTNER_SEES, personOf, type Viewer } from './people.ts'

/**
 * Partner sharing (docs/SHARING.md → Partners): an account's whole library shown to someone else on
 * this server, as Google Photos and Immich share one. A `partner` row is the grant; the photos reach
 * the partner's feed through `recordChange`, which adds everyone a library is shared with. Someone on
 * another server is shared with through a grant of `federation/partners.ts`, and a library from
 * another server is a share of `federation/member.ts`: both are listed here beside these.
 */

/** Where each account's partner sharing is kept in the folder, so a rebuild keeps it. */
export const PARTNERS_DIR = `${META_DIR}/partners`

interface PartnerRow {
  library_id: string
  user_id: string
  since: string | null
  in_photos: number
}

type Enqueue = (kind: JobKind, id: string) => void

export const partnerId = (libraryId: string, userId: string) => `${libraryId}:${userId}`

function libraryOf(db: Db, userId: string): string | null {
  return (db.prepare('SELECT id FROM library WHERE owner_id = ?').get(userId) as { id: string } | undefined)?.id ?? null
}

function ownerOf(db: Db, libraryId: string): { id: string; name: string } | null {
  return (db.prepare('SELECT u.id, u.name FROM library l JOIN user u ON u.id = l.owner_id WHERE l.id = ?').get(libraryId) as
    | { id: string; name: string }
    | undefined) ?? null
}

function userOf(db: Db, userId: string): { id: string; name: string } {
  const row = db.prepare('SELECT id, name FROM user WHERE id = ?').get(userId) as { id: string; name: string } | undefined
  if (!row) throw new HttpError(404, 'no such person')
  return row
}

function view(db: Db, viewer: Viewer, row: PartnerRow): PartnerV1 | null {
  const domain = addressDomain(db)
  const base = { id: partnerId(row.library_id, row.user_id), libraryId: row.library_id, since: row.since, inPhotos: row.in_photos === 1 }
  if (row.library_id === viewer.own) return { ...base, library: 'yours', person: personOf(userOf(db, row.user_id), domain) }
  if (row.user_id === viewer.userId) {
    const owner = ownerOf(db, row.library_id)
    return owner ? { ...base, library: 'theirs', person: personOf(owner, domain) } : null
  }
  return null
}

/** A partner grant as the reader is shown it, or null when they are on neither side of it. */
export function partnerFor(db: Db, viewer: Viewer, id: string): PartnerV1 | null {
  if (!id.includes(':')) return partnerGrantFor(db, viewer.own, id) ?? remotePartnerFor(db, viewer, id)
  const [libraryId, userId] = id.split(':')
  const row = db.prepare('SELECT * FROM partner WHERE library_id = ? AND user_id = ?').get(libraryId, userId) as PartnerRow | undefined
  return row ? view(db, viewer, row) : null
}

export function listPartners(db: Db, viewer: Viewer): PartnerList {
  const yours = (db.prepare('SELECT * FROM partner WHERE library_id = ? ORDER BY created_at').all(viewer.own) as PartnerRow[])
    .map((row) => view(db, viewer, row))
    .filter((p): p is PartnerV1 => p !== null)
  const rows = db.prepare('SELECT * FROM partner WHERE user_id = ? ORDER BY created_at').all(viewer.userId) as PartnerRow[]
  const theirs: PartnerLibrary[] = []
  for (const row of rows) {
    const partner = view(db, viewer, row)
    if (!partner) continue
    const shown = db
      .prepare(
        `SELECT count(*) AS count, (SELECT a.id FROM asset a JOIN partner p ON p.library_id = a.library_id AND p.user_id = ?
           WHERE a.library_id = ? AND a.ready = 1 AND ${PARTNER_SEES} ORDER BY a.taken_local DESC, a.id DESC LIMIT 1) AS cover
         FROM asset a JOIN partner p ON p.library_id = a.library_id AND p.user_id = ?
         WHERE a.library_id = ? AND a.ready = 1 AND ${PARTNER_SEES}`,
      )
      .get(viewer.userId, row.library_id, viewer.userId, row.library_id) as { count: number; cover: string | null }
    theirs.push({ ...partner, count: shown.count, coverId: shown.cover })
  }
  return { yours: [...yours, ...partnerGrantsOf(db, viewer.own)], theirs: [...theirs, ...remoteLibraries(db, viewer)] }
}

/**
 * Tells the partner's feed about every photo of the library that may have come into their view or
 * left it: the feed sends each as they are shown it now, or tells them it is gone.
 */
function retell(db: Db, libraryId: string, partnerLibrary: string): void {
  const ids = db.prepare('SELECT id FROM asset WHERE library_id = ? AND deleted_at IS NULL AND archived = 0 AND album_only = 0').all(libraryId) as {
    id: string
  }[]
  for (const { id } of ids) recordChangeFor(db, [partnerLibrary], id, 'upsert')
}

function partnerLibraryOf(db: Db, userId: string): string {
  const library = libraryOf(db, userId)
  if (!library) throw new HttpError(404, 'that account has no library')
  return library
}

/** Shares the account's library with someone on the server, or changes from which day. */
export function sharePartner(db: Db, user: User, userId: string, since: string | null, enqueue: Enqueue): PartnerV1 {
  if (userId === user.id) throw new HttpError(400, "you can't share your library with yourself")
  userOf(db, userId)
  const library = ownLibrary(db, user)
  const theirs = partnerLibraryOf(db, userId)
  return db.transaction(() => {
    const before = db.prepare('SELECT * FROM partner WHERE library_id = ? AND user_id = ?').get(library, userId) as PartnerRow | undefined
    if (!before) {
      db.prepare('INSERT INTO partner (library_id, user_id, since, created_at) VALUES (?, ?, ?, ?)').run(library, userId, since, Date.now())
    } else if (before.since !== since) {
      db.prepare('UPDATE partner SET since = ? WHERE library_id = ? AND user_id = ?').run(since, library, userId)
    }
    if (!before || before.since !== since) {
      retell(db, library, theirs)
      recordChangeFor(db, [library, theirs], partnerId(library, userId), 'upsert', 'partner')
      enqueue('partners', library)
    }
    return partnerFor(db, { userId: user.id, own: library, libraries: [library] }, partnerId(library, userId))!
  })()
}

/** Ends a partner grant, from either side: the sharer stopping, or the partner no longer looking. */
function endPartner(db: Db, library: string, userId: string, enqueue: Enqueue): void {
  const theirs = partnerLibraryOf(db, userId)
  db.transaction(() => {
    const gone = db.prepare('DELETE FROM partner WHERE library_id = ? AND user_id = ?').run(library, userId)
    if (gone.changes === 0) return
    retell(db, library, theirs)
    recordChangeFor(db, [library, theirs], partnerId(library, userId), 'delete', 'partner')
    enqueue('partners', library)
    enqueue('partners', theirs)
  })()
}

export function unsharePartner(db: Db, user: User, userId: string, enqueue: Enqueue): void {
  endPartner(db, ownLibrary(db, user), userId, enqueue)
}

/** Stops seeing a library someone shares with the account. */
export function leavePartner(db: Db, user: User, ownerId: string, enqueue: Enqueue): void {
  endPartner(db, partnerLibraryOf(db, ownerId), user.id, enqueue)
}

/** Puts a partner's photos in the account's Photos, or keeps them in their library's view. */
export function setPartnerView(db: Db, user: User, ownerId: string, inPhotos: boolean, enqueue: Enqueue): PartnerV1 {
  const library = partnerLibraryOf(db, ownerId)
  const own = ownLibrary(db, user)
  return db.transaction(() => {
    const row = db.prepare('SELECT * FROM partner WHERE library_id = ? AND user_id = ?').get(library, user.id) as PartnerRow | undefined
    if (!row) throw new HttpError(404, "that library isn't shared with you")
    if ((row.in_photos === 1) !== inPhotos) {
      db.prepare('UPDATE partner SET in_photos = ? WHERE library_id = ? AND user_id = ?').run(inPhotos ? 1 : 0, library, user.id)
      retell(db, library, own)
      recordChangeFor(db, [library, own], partnerId(library, user.id), 'upsert', 'partner')
      enqueue('partners', own)
    }
    return partnerFor(db, { userId: user.id, own, libraries: [own] }, partnerId(library, user.id))!
  })()
}

/**
 * Where a viewer's photos are, for the lists the server answers itself (the timeline, the map,
 * search): as SQL over an asset under `a`, with what it binds, and which libraries are the
 * viewer's own, whose favorites are theirs to show; and the libraries from other servers in it, by
 * their shares, whose photos are kept as their servers sent them.
 */
export interface PhotoScope {
  where: string
  params: unknown[]
  /** The libraries here it holds, and the day a partner's is shown from. */
  libraries: { id: string; since: string | null }[]
  own: Set<string>
  remote: string[]
}

function scopeOf(own: string[], partners: { library_id: string; since: string | null }[], remote: string[] = []): PhotoScope {
  const parts = own.length ? [`a.library_id IN (${own.map(() => '?').join(', ')})`] : []
  const params: unknown[] = [...own]
  for (const p of partners) {
    parts.push(p.since ? '(a.library_id = ? AND a.taken_local >= ?)' : 'a.library_id = ?')
    params.push(p.library_id, ...(p.since ? [p.since] : []))
  }
  const libraries = [...own.map((id) => ({ id, since: null })), ...partners.map((p) => ({ id: p.library_id, since: p.since }))]
  return { where: parts.length ? `(${parts.join(' OR ')})` : '0', params, libraries, own: new Set(own), remote }
}

/** The viewer's Photos: their own libraries, and the partners' they chose to have there. */
export function photosOf(db: Db, viewer: Viewer): PhotoScope {
  const partners = db.prepare('SELECT library_id, since FROM partner WHERE user_id = ? AND in_photos = 1').all(viewer.userId) as {
    library_id: string
    since: string | null
  }[]
  return scopeOf(viewer.libraries, partners, librariesInPhotos(db, viewer))
}

/** One partner's library as the viewer is shown it, by its owner here or on another server. */
export function partnerPhotos(db: Db, viewer: Viewer, ownerId: string): PhotoScope {
  const remote = libraryShareOf(db, viewer, ownerId)
  if (remote) return scopeOf([], [], [remote])
  const library = libraryOf(db, ownerId)
  const row = library
    ? (db.prepare('SELECT library_id, since FROM partner WHERE library_id = ? AND user_id = ?').get(library, viewer.userId) as
        | { library_id: string; since: string | null }
        | undefined)
    : undefined
  if (!row) throw new HttpError(404, "that library isn't shared with you")
  return scopeOf([], [row])
}

/**
 * The file an account's partner sharing is kept in: who it shares its library with, here and on other
 * servers, and whose it shows in its Photos.
 */
interface PartnersFile {
  imagery: 'partners'
  version: 1
  sharedWith: { account: string; since: string | null }[]
  inPhotos: string[]
  remote?: RemotePartnerEntry[]
}

export function writePartnersFile(db: Db, root: string, libraryId: string): void {
  const library = db.prepare('SELECT folder, owner_id FROM library WHERE id = ?').get(libraryId) as { folder: string; owner_id: string | null } | undefined
  if (!library?.owner_id) return
  const sharedWith = db
    .prepare(
      `SELECT l.folder AS account, p.since FROM partner p JOIN library l ON l.owner_id = p.user_id
       WHERE p.library_id = ? ORDER BY p.created_at`,
    )
    .all(libraryId) as { account: string; since: string | null }[]
  const inPhotos = (
    db
      .prepare('SELECT l.folder FROM partner p JOIN library l ON l.id = p.library_id WHERE p.user_id = ? AND p.in_photos = 1 ORDER BY p.created_at')
      .all(library.owner_id) as { folder: string }[]
  ).map((r) => r.folder)
  const abs = toAbs(root, joinRel(PARTNERS_DIR, `${sanitizeName(library.folder, 'library')}.json`))
  // After a rebuild the file can name accounts not made again yet: they keep their place until they are.
  const folders = new Set((db.prepare('SELECT folder FROM library').all() as { folder: string }[]).map((l) => l.folder.toLowerCase()))
  const absent = (folder: string) => !folders.has(folder.toLowerCase())
  const before = readPartnersFile(abs)
  if (before) {
    sharedWith.push(...before.sharedWith.filter((s) => absent(s.account)))
    inPhotos.push(...before.inPhotos.filter(absent))
  }
  const remote = partnerGrantEntries(db, libraryId)
  if (sharedWith.length === 0 && inPhotos.length === 0 && remote.length === 0) {
    rmSync(abs, { force: true })
    return
  }
  mkdirSync(toAbs(root, PARTNERS_DIR), { recursive: true })
  const file: PartnersFile = { imagery: 'partners', version: 1, sharedWith, inPhotos, ...(remote.length && { remote }) }
  const temp = `${abs}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify(file, null, 2)}\n`)
  renameSync(temp, abs)
}

function readPartnersFile(abs: string): PartnersFile | null {
  try {
    const data = JSON.parse(readFileSync(abs, 'utf8')) as Partial<PartnersFile>
    if (data.imagery !== 'partners' || newer(data.version)) return null
    return {
      imagery: 'partners',
      version: 1,
      sharedWith: (Array.isArray(data.sharedWith) ? data.sharedWith : [])
        .filter((s): s is { account: string; since: string | null } => typeof s === 'object' && s !== null && typeof s.account === 'string')
        .map((s) => ({ account: s.account, since: typeof s.since === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s.since) ? s.since : null })),
      inPhotos: (Array.isArray(data.inPhotos) ? data.inPhotos : []).filter((f): f is string => typeof f === 'string'),
      remote: readPartnerGrantEntries(data.remote),
    }
  } catch {
    return null
  }
}

/**
 * Reads partner sharing back from the folder, for a database rebuilt from it: run after a scan, and
 * again when an account is made, since a file can name an account that doesn't exist yet. Only adds:
 * a grant the database has and the file lacks is one whose file is about to be written.
 */
export function importPartnersFiles(db: Db, root: string, libraries: LibraryRow[]): void {
  let names: string[]
  try {
    names = readdirSync(toAbs(root, PARTNERS_DIR)).filter((n) => n.toLowerCase().endsWith('.json'))
  } catch {
    return
  }
  const byFolder = (folder: string) => libraries.find((l) => sanitizeName(l.folder, 'library').toLowerCase() === folder.toLowerCase())
  const ownerOfLibrary = db.prepare('SELECT owner_id FROM library WHERE id = ?')
  const files: { library: LibraryRow; owner: string; file: PartnersFile }[] = []
  for (const name of names) {
    const library = byFolder(name.slice(0, -'.json'.length))
    const owner = library && (ownerOfLibrary.get(library.id) as { owner_id: string | null } | undefined)?.owner_id
    if (!library || !owner) continue
    if (db.prepare("SELECT 1 FROM job WHERE kind = 'partners' AND asset_id = ?").get(library.id)) continue
    const file = readPartnersFile(toAbs(root, joinRel(PARTNERS_DIR, name)))
    if (file) files.push({ library, owner, file })
  }
  db.transaction(() => {
    for (const { library, file } of files) {
      for (const entry of file.sharedWith) {
        const partner = byFolder(entry.account)
        const userId = partner && (ownerOfLibrary.get(partner.id) as { owner_id: string | null } | undefined)?.owner_id
        if (!partner || !userId || partner.id === library.id) continue
        const made = db
          .prepare('INSERT OR IGNORE INTO partner (library_id, user_id, since, created_at) VALUES (?, ?, ?, ?)')
          .run(library.id, userId, entry.since, Date.now())
        if (made.changes === 0) continue
        retell(db, library.id, partner.id)
        recordChangeFor(db, [library.id, partner.id], partnerId(library.id, userId), 'upsert', 'partner')
      }
    }
    for (const { library, file } of files) importPartnerGrants(db, library.id, file.remote ?? [])
    for (const { library, owner, file } of files) {
      for (const folder of file.inPhotos) {
        const shared = byFolder(folder)
        if (!shared) continue
        const changed = db.prepare('UPDATE partner SET in_photos = 1 WHERE library_id = ? AND user_id = ? AND in_photos = 0').run(shared.id, owner)
        if (changed.changes === 0) continue
        retell(db, shared.id, library.id)
        recordChangeFor(db, [shared.id, library.id], partnerId(shared.id, owner), 'upsert', 'partner')
      }
    }
  })()
}
