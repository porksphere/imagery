import type { AlbumList, AlbumMember, AlbumV1, AssetV1, Person, PersonAccess, User } from '@imagery/contracts'
import { loadAlbum } from './albums.ts'
import { type LoadedAsset, nameShown } from './assets.ts'
import { HttpError, ownLibrary, visibleLibraries } from './auth.ts'
import { audienceOf, cached, type Db, getState, recordChange, recordChangeFor } from './db.ts'
import { uuidv7 } from './ids.ts'
import type { JobKind } from './jobs.ts'
import { mimeFor } from './media/mime.ts'

/**
 * Sharing an album with accounts on this server (docs/SHARING.md → On one server). A grant is a
 * `share_grant` row with a `user_id`; it puts the album, and the photos in it, in that person's
 * feed, through `recordChange`'s audience.
 */

/** Who is reading: their own library, every library they see whole, and who they are. */
export interface Viewer {
  userId: string
  own: string
  libraries: string[]
}

export const viewerOf = (db: Db, user: User): Viewer => ({ userId: user.id, own: ownLibrary(db, user), libraries: visibleLibraries(db, user) })

export type AlbumRole = 'owner' | PersonAccess

/** An account's name as the part of its address before the @: lowercase letters, digits, dots and hyphens. */
export function handleOf(name: string): string {
  const handle = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/^[.-]+|[.-]+$/g, '')
  return handle || 'user'
}

export function addressDomain(db: Db): string | null {
  const url = getState(db, 'public_url')
  if (!url) return null
  try {
    return new URL(url).host
  } catch {
    return null
  }
}

export const personOf = (row: { id: string; name: string }, domain: string | null): Person => ({
  id: row.id,
  name: row.name,
  address: domain ? `${handleOf(row.name)}@${domain}` : null,
})

/** The other accounts on this server, to share with. */
export function people(db: Db, user: User): Person[] {
  const domain = addressDomain(db)
  const rows = db.prepare('SELECT id, name FROM user WHERE id != ? ORDER BY name COLLATE NOCASE').all(user.id) as { id: string; name: string }[]
  return rows.map((r) => personOf(r, domain))
}

/** What the reader is to an album: its owner, someone it is shared with, or nobody. */
export function albumRole(db: Db, viewer: Viewer, albumId: string): AlbumRole | null {
  const row = db
    .prepare(
      `SELECT al.library_id, g.access FROM album al
       LEFT JOIN share_grant g ON g.album_id = al.id AND g.user_id = ? AND g.token IS NULL
       WHERE al.id = ? AND al.deleted_at IS NULL AND al.hidden = 0`,
    )
    .get(viewer.userId, albumId) as { library_id: string; access: PersonAccess | null } | undefined
  if (!row) return null
  return row.library_id === viewer.own ? 'owner' : row.access
}

/**
 * What of a partner's library the reader sees (docs/SHARING.md → Partners): the library's own photos
 * from the grant's day on, never its archive, its trash or what guests added to its albums. Columns
 * are an asset's, under `a`, and a grant's, under `p`.
 */
export const PARTNER_SEES = 'a.deleted_at IS NULL AND a.archived = 0 AND a.album_only = 0 AND (p.since IS NULL OR a.taken_local >= p.since)'

/** The reader's grant on the library a photo is in, when it shows them the photo. */
function partnerSight(db: Db, viewer: Viewer, assetId: string): { in_photos: number } | undefined {
  return cached(db, `SELECT p.in_photos FROM asset a JOIN partner p ON p.library_id = a.library_id AND p.user_id = ? WHERE a.id = ? AND ${PARTNER_SEES}`).get(
    viewer.userId,
    assetId,
  ) as { in_photos: number } | undefined
}

/**
 * Whether the reader sees a photo: as one of their own (their library, or Shared/), from a partner's
 * library shared with them, or through an album shared between them. Either of the last two is
 * someone else's, and never in the trash.
 */
export function seesAsset(db: Db, viewer: Viewer, asset: Pick<AssetV1, 'id' | 'libraryId' | 'deletedAt'>): 'own' | 'partner' | 'shared' | null {
  if (viewer.libraries.includes(asset.libraryId)) return 'own'
  if (asset.deletedAt !== null) return null
  if (partnerSight(db, viewer, asset.id)) return 'partner'
  const through = cached(
    db,
    `SELECT 1 FROM album_asset m JOIN album al ON al.id = m.album_id AND al.deleted_at IS NULL AND al.hidden = 0
     WHERE m.asset_id = ? AND (al.library_id = ?
       OR EXISTS (SELECT 1 FROM share_grant g WHERE g.album_id = al.id AND g.user_id = ? AND g.token IS NULL))
     LIMIT 1`,
  ).get(asset.id, viewer.own, viewer.userId)
  return through ? 'shared' : null
}

/**
 * Someone else's photo as the reader is shown it: in their albums alone, with none of its owner's own
 * marks, and as it is now. An edited one is its edit and nothing more: a file of the edit's kind,
 * and a still, since a Live Photo's video is of what the edit may have cut away.
 */
export function asShared(asset: LoadedAsset): AssetV1 {
  const { ready: _, shown, ...rest } = asset
  return {
    ...rest,
    ...(rest.edited && { kind: rest.kind === 'live' ? 'photo' : rest.kind, mime: mimeFor(shown) }),
    favorite: false,
    archived: false,
    rating: null,
    edited: false,
    albumOnly: true,
    shared: true,
    path: nameShown(asset),
  }
}

/** Who added each photo, where it was someone other than the album's owner. */
export function addedBy(db: Db, albumId: string): Record<string, string> | undefined {
  const rows = db
    .prepare(
      `SELECT m.asset_id, coalesce(m.added_by_name, g.name, CASE WHEN m.added_by != l.owner_id THEN u.name END) AS who
       FROM album_asset m JOIN album al ON al.id = m.album_id JOIN library l ON l.id = al.library_id
       LEFT JOIN guest g ON g.id = m.added_by_guest LEFT JOIN user u ON u.id = m.added_by
       WHERE m.album_id = ?`,
    )
    .all(albumId) as { asset_id: string; who: string | null }[]
  const named = rows.filter((r) => r.who !== null)
  return named.length ? Object.fromEntries(named.map((r) => [r.asset_id, r.who!])) : undefined
}

function sharedWith(db: Db, albumId: string): AlbumMember[] {
  const domain = addressDomain(db)
  const rows = db
    .prepare(
      `SELECT u.id, u.name, g.access FROM share_grant g JOIN user u ON u.id = g.user_id
       WHERE g.album_id = ? AND g.token IS NULL ORDER BY g.created_at, g.rowid`,
    )
    .all(albumId) as { id: string; name: string; access: PersonAccess }[]
  const remote = db
    .prepare(
      `SELECT p.id, p.name, p.address, r.access, r.accepted_at FROM remote_grant r JOIN remote_person p ON p.id = r.person_id
       WHERE r.album_id = ? ORDER BY r.created_at, r.rowid`,
    )
    .all(albumId) as { id: string; name: string; address: string; access: PersonAccess; accepted_at: number | null }[]
  return [
    ...rows.map((r) => ({ ...personOf(r, domain), access: r.access })),
    ...remote.map((r) => ({ id: r.id, name: r.name, address: r.address, access: r.access, ...(r.accepted_at === null && { pending: true }) })),
  ]
}

/** An album as the reader is shown it, or null when it isn't theirs and isn't shared with them. */
export function albumFor(db: Db, viewer: Viewer, id: string): AlbumV1 | null {
  const album = loadAlbum(db, id)
  if (!album) return null
  const role = albumRole(db, viewer, id)
  if (!role) return null
  const added = addedBy(db, id)
  if (role === 'owner') {
    const members = sharedWith(db, id)
    return { ...album, ...(members.length && { sharedWith: members }), ...(added && { addedBy: added }) }
  }
  const owner = db
    .prepare('SELECT u.id, u.name FROM album al JOIN library l ON l.id = al.library_id JOIN user u ON u.id = l.owner_id WHERE al.id = ?')
    .get(id) as { id: string; name: string }
  return { ...album, owner: personOf(owner, addressDomain(db)), access: role, ...(added && { addedBy: added }) }
}

/** A photo as the reader is shown it, or null when they don't see it (or it isn't ready to be shown). */
export function assetFor(db: Db, viewer: Viewer, asset: LoadedAsset): AssetV1 | null {
  const { ready, shown: _, ...own } = asset
  if (!ready) return null
  const sees = seesAsset(db, viewer, own)
  if (sees === 'partner') {
    const inPhotos = partnerSight(db, viewer, own.id)?.in_photos === 1
    return { ...asShared(asset), albumOnly: !inPhotos, partner: true }
  }
  return sees === 'own' ? own : sees === 'shared' ? asShared(asset) : null
}

/** The albums other accounts on the server share with the reader, newest change first. */
export function sharedAlbums(db: Db, viewer: Viewer): NonNullable<AlbumList['shared']> {
  const rows = db
    .prepare(
      `SELECT al.id, al.name, al.updated_at, u.name AS owner, g.access,
         (SELECT count(*) FROM album_asset m JOIN asset a ON a.id = m.asset_id
            WHERE m.album_id = al.id AND a.deleted_at IS NULL AND a.ready = 1) AS count,
         coalesce(al.cover_id, (SELECT a.id FROM album_asset m JOIN asset a ON a.id = m.asset_id
            WHERE m.album_id = al.id AND a.deleted_at IS NULL AND a.ready = 1
            ORDER BY a.taken_local DESC, a.id DESC LIMIT 1)) AS cover
       FROM share_grant g JOIN album al ON al.id = g.album_id
       JOIN library l ON l.id = al.library_id JOIN user u ON u.id = l.owner_id
       WHERE g.user_id = ? AND g.token IS NULL AND al.deleted_at IS NULL AND al.hidden = 0
       ORDER BY al.updated_at DESC`,
    )
    .all(viewer.userId) as { id: string; name: string; updated_at: number; owner: string; access: PersonAccess; count: number; cover: string | null }[]
  return rows.map((r) => ({ id: r.id, name: r.name, count: r.count, coverId: r.cover, updatedAt: r.updated_at, owner: r.owner, access: r.access }))
}

function ownAlbum(db: Db, viewer: Viewer, albumId: string): { id: string; library_id: string; cover_id: string | null } {
  const album = db
    .prepare('SELECT id, library_id, cover_id FROM album WHERE id = ? AND library_id = ? AND deleted_at IS NULL AND hidden = 0')
    .get(albumId, viewer.own) as { id: string; library_id: string; cover_id: string | null } | undefined
  if (!album) throw new HttpError(404, 'no such album')
  return album
}

/**
 * Shares the reader's album with another account, or changes what they may do in it. Someone newly
 * in it is sent the album and every photo in it.
 */
export function sharePerson(db: Db, owner: User, albumId: string, userId: string, access: PersonAccess, enqueue: (kind: JobKind, id: string) => void): AlbumV1 {
  const viewer = viewerOf(db, owner)
  return db.transaction(() => {
    ownAlbum(db, viewer, albumId)
    if (userId === owner.id) throw new HttpError(400, 'the album is already yours')
    const person = db.prepare('SELECT l.id AS library_id FROM user u JOIN library l ON l.owner_id = u.id WHERE u.id = ?').get(userId) as
      | { library_id: string }
      | undefined
    if (!person) throw new HttpError(404, 'no such person on this server')
    const now = Date.now()
    const existing = db.prepare('SELECT id, access FROM share_grant WHERE album_id = ? AND user_id = ? AND token IS NULL').get(albumId, userId) as
      | { id: string; access: PersonAccess }
      | undefined
    if (existing?.access === access) return albumFor(db, viewer, albumId)!
    if (existing) db.prepare('UPDATE share_grant SET access = ? WHERE id = ?').run(access, existing.id)
    else {
      db.prepare('INSERT INTO share_grant (id, album_id, user_id, access, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
        uuidv7(),
        albumId,
        userId,
        access,
        owner.id,
        now,
      )
      const members = db.prepare('SELECT asset_id FROM album_asset WHERE album_id = ?').all(albumId) as { asset_id: string }[]
      for (const m of members) recordChangeFor(db, [person.library_id], m.asset_id, 'upsert')
    }
    db.prepare('UPDATE album SET updated_at = ? WHERE id = ?').run(now, albumId)
    recordChange(db, viewer.own, albumId, 'upsert', 'album')
    enqueue('album', albumId)
    return albumFor(db, viewer, albumId)!
  })()
}

/**
 * Ends someone's share of an album: its owner taking them out, or them leaving it. The photos they
 * added leave with them; they stay in their own library.
 */
export function unsharePerson(db: Db, actor: User, albumId: string, userId: string, enqueue: (kind: JobKind, id: string) => void): void {
  const viewer = viewerOf(db, actor)
  db.transaction(() => {
    const role = albumRole(db, viewer, albumId)
    if (!role || (role !== 'owner' && userId !== actor.id)) throw new HttpError(404, 'no such album')
    const grant = db.prepare('SELECT id FROM share_grant WHERE album_id = ? AND user_id = ? AND token IS NULL').get(albumId, userId) as
      | { id: string }
      | undefined
    if (!grant) throw new HttpError(404, 'the album is not shared with them')
    const leaver = db.prepare('SELECT id FROM library WHERE owner_id = ?').get(userId) as { id: string }
    const audience = audienceOf(db, 'album', albumId)
    const members = db.prepare('SELECT asset_id, added_by FROM album_asset WHERE album_id = ?').all(albumId) as { asset_id: string; added_by: string | null }[]
    const theirs = members.filter((m) => m.added_by === userId).map((m) => m.asset_id)
    db.prepare('DELETE FROM album_asset WHERE album_id = ? AND added_by = ?').run(albumId, userId)
    db.prepare('DELETE FROM share_grant WHERE id = ?').run(grant.id)
    const now = Date.now()
    db.prepare('UPDATE album SET cover_id = CASE WHEN cover_id IN (SELECT value FROM json_each(?)) THEN NULL ELSE cover_id END, updated_at = ? WHERE id = ?').run(
      JSON.stringify(theirs),
      now,
      albumId,
    )
    recordChangeFor(db, audience, albumId, 'upsert', 'album')
    for (const m of members) recordChangeFor(db, [leaver.id], m.asset_id, 'upsert')
    for (const id of theirs) recordChangeFor(db, audience, id, 'upsert')
    enqueue('album', albumId)
  })()
}

/**
 * Makes the grants an album file named for an account that wasn't on the server when the album was
 * read back (albums.ts → importAlbumFiles), once it is, with the photos it had added from its own
 * folder, which only now have been found.
 */
export function claimPending(db: Db, user: User, enqueue: (kind: JobKind, id: string) => void): void {
  db.transaction(() => {
    const pending = db
      .prepare(
        `SELECT p.album_id, p.access, p.photos, al.library_id, l.owner_id FROM album_person_pending p
         JOIN album al ON al.id = p.album_id JOIN library l ON l.id = al.library_id
         WHERE p.folder = ? AND al.deleted_at IS NULL`,
      )
      .all(user.folder) as { album_id: string; access: PersonAccess; photos: string; library_id: string; owner_id: string }[]
    const find = db.prepare("SELECT asset_id FROM asset_file WHERE path = ? AND role = 'original'")
    for (const p of pending) {
      db.prepare('INSERT OR IGNORE INTO share_grant (id, album_id, user_id, access, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
        uuidv7(),
        p.album_id,
        user.id,
        p.access,
        p.owner_id,
        Date.now(),
      )
      const add = db.prepare('INSERT OR IGNORE INTO album_asset (album_id, asset_id, added_by, added_at) VALUES (?, ?, ?, ?)')
      const now = Date.now()
      ;(JSON.parse(p.photos) as string[]).forEach((path, i) => {
        const hit = find.get(path) as { asset_id: string } | undefined
        if (hit) add.run(p.album_id, hit.asset_id, user.id, now + i)
      })
      db.prepare('DELETE FROM album_person_pending WHERE album_id = ? AND folder = ?').run(p.album_id, user.folder)
      recordChange(db, p.library_id, p.album_id, 'upsert', 'album')
      const audience = audienceOf(db, 'album', p.album_id)
      for (const m of db.prepare('SELECT asset_id FROM album_asset WHERE album_id = ?').all(p.album_id) as { asset_id: string }[]) {
        recordChangeFor(db, audience, m.asset_id, 'upsert')
      }
      enqueue('album', p.album_id)
    }
  })()
}
