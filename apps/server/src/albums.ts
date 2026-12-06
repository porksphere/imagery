import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import type { AlbumDetail, AlbumList, AlbumOp, AlbumV1, AssetV1, PersonAccess } from '@imagery/contracts'
import { loadAsset } from './assets.ts'
import { audienceOf, type Db, recordChangeFor } from './db.ts'
import { rememberPerson } from './federation/home.ts'
import { type AlbumRole, albumFor, assetFor, sharedAlbums, type Viewer } from './people.ts'
import type { LibraryRow } from './library/library.ts'
import { newer } from './library/marker.ts'
import { joinRel, META_DIR, sanitizeName, toAbs } from './library/paths.ts'
import { uuidv7 } from './ids.ts'

/** Where album files live: one folder per account, named as its library folder is. */
export const ALBUMS_DIR = `${META_DIR}/albums`

interface AlbumRow {
  id: string
  library_id: string
  name: string
  cover_id: string | null
  created_at: number
  updated_at: number
  deleted_at: number | null
  file: string | null
  hidden: number
}

/** The file an album is written to: readable by a person, and enough to rebuild it from. */
interface AlbumFile {
  imagery: 'album'
  version: 1
  id: string
  name: string
  created: string
  /** The cover's path, when one was chosen. */
  cover: string | null
  /** Its photos by path from the library's root, in the order they were added. */
  photos: string[]
  /** The accounts on this server it is shared with, by their folder. */
  people?: { account: string; access: PersonAccess }[]
  /** People on other servers it is shared with, as their domain answered for them, and their grant. */
  remote?: RemoteMember[]
}

interface RemoteMember {
  address: string
  name: string
  server: string
  instance: string
  access: PersonAccess
  grant: string
  /** When their server accepted, or null while invited. */
  accepted: string | null
}

function row(db: Db, id: string): AlbumRow | undefined {
  return db.prepare('SELECT * FROM album WHERE id = ?').get(id) as AlbumRow | undefined
}

export function loadAlbum(db: Db, id: string): AlbumV1 | null {
  const album = row(db, id)
  // An album made for a link is only the link's (sharing.ts): devices never list it.
  if (!album || album.deleted_at !== null || album.hidden) return null
  const members = db.prepare('SELECT asset_id FROM album_asset WHERE album_id = ? ORDER BY added_at, rowid').all(id) as { asset_id: string }[]
  return {
    id: album.id,
    libraryId: album.library_id,
    name: album.name,
    assetIds: members.map((m) => m.asset_id),
    coverId: album.cover_id,
    createdAt: album.created_at,
    updatedAt: album.updated_at,
  }
}

/**
 * Applies one album op inside `applyOps`' transaction; returns why it was refused, or null. An album
 * is its owner's to change; someone it is shared with to add to may add the photos they can see
 * and take out the ones they added.
 */
export function applyAlbumOp(db: Db, viewer: Viewer, op: AlbumOp): string | null {
  const now = Date.now()
  const album = row(db, op.albumId)
  if (op.type === 'CreateAlbum') {
    if (album) return album.library_id === viewer.own && album.deleted_at === null ? null : 'that album id is taken'
    db.prepare('INSERT INTO album (id, library_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(op.albumId, viewer.own, op.name, now, now)
    return null
  }
  if (!album || album.deleted_at !== null) return 'no such album'
  const role: AlbumRole | null =
    album.library_id === viewer.own
      ? 'owner'
      : album.hidden
        ? null
        : ((db.prepare('SELECT access FROM share_grant WHERE album_id = ? AND user_id = ? AND token IS NULL').get(op.albumId, viewer.userId) as
            | { access: PersonAccess }
            | undefined)?.access ?? null)
  if (!role) return 'no such album'
  if (role === 'view' || (role === 'add' && op.type !== 'AddToAlbum' && op.type !== 'RemoveFromAlbum')) return "only the album's owner can do that"
  const touch = () => db.prepare('UPDATE album SET updated_at = ? WHERE id = ?').run(now, op.albumId)
  // Those who see a photo through this album hear of one coming in or going out: only the change to
  // the album's list says so to the album's own readers, and someone it is shared with sees the
  // photo itself only through it.
  const audience = audienceOf(db, 'album', op.albumId)
  const tell = (ids: string[]) => {
    if (audience.length > 1) for (const id of ids) recordChangeFor(db, audience, id, 'upsert')
  }
  switch (op.type) {
    case 'RenameAlbum':
      db.prepare('UPDATE album SET name = ?, updated_at = ? WHERE id = ?').run(op.name, now, op.albumId)
      return null
    case 'DeleteAlbum': {
      // Gone from the feed now; the row waits for its file to be removed (the album job).
      db.prepare('UPDATE album SET deleted_at = ?, updated_at = ? WHERE id = ?').run(now, now, op.albumId)
      tell((db.prepare('SELECT asset_id FROM album_asset WHERE album_id = ?').all(op.albumId) as { asset_id: string }[]).map((m) => m.asset_id))
      return null
    }
    case 'AddToAlbum': {
      const ids = [...new Set(op.assetIds)]
      const marks = ids.map(() => '?').join(', ')
      const libs = viewer.libraries.map(() => '?').join(', ')
      const found = db
        .prepare(`SELECT id FROM asset WHERE id IN (${marks}) AND library_id IN (${libs}) AND deleted_at IS NULL`)
        .all(...ids, ...viewer.libraries) as { id: string }[]
      if (found.length !== ids.length) return 'a photo is not in your library, or is in the trash'
      const add = db.prepare('INSERT OR IGNORE INTO album_asset (album_id, asset_id, added_by, added_at) VALUES (?, ?, ?, ?)')
      const added = ids.filter((id) => add.run(op.albumId, id, viewer.userId, now).changes > 0)
      touch()
      tell(added)
      return null
    }
    case 'RemoveFromAlbum': {
      const ids = [...new Set(op.assetIds)]
      const marks = ids.map(() => '?').join(', ')
      if (role === 'add') {
        const others = db
          .prepare(`SELECT 1 FROM album_asset WHERE album_id = ? AND asset_id IN (${marks}) AND added_by IS NOT ?`)
          .get(op.albumId, ...ids, viewer.userId)
        if (others) return 'only a photo you added can be taken out'
      }
      const removed = db
        .prepare(`DELETE FROM album_asset WHERE album_id = ? AND asset_id IN (${marks}) RETURNING asset_id`)
        .all(op.albumId, ...ids) as { asset_id: string }[]
      if (album.cover_id && ids.includes(album.cover_id)) db.prepare('UPDATE album SET cover_id = NULL WHERE id = ?').run(op.albumId)
      touch()
      tell(removed.map((r) => r.asset_id))
      return null
    }
    case 'SetAlbumCover':
      if (op.assetId !== null && !db.prepare('SELECT 1 FROM album_asset WHERE album_id = ? AND asset_id = ?').get(op.albumId, op.assetId)) {
        return 'the cover must be a photo in the album'
      }
      db.prepare('UPDATE album SET cover_id = ?, updated_at = ? WHERE id = ?').run(op.assetId, now, op.albumId)
      return null
  }
}

/** The originals' paths of an album's photos that aren't in the trash, in the order they were added. */
function memberPaths(db: Db, id: string): { asset_id: string; path: string }[] {
  return db
    .prepare(
      `SELECT m.asset_id, f.path FROM album_asset m
       JOIN asset a ON a.id = m.asset_id AND a.deleted_at IS NULL
       JOIN asset_file f ON f.asset_id = a.id AND f.role = 'original'
       WHERE m.album_id = ? ORDER BY m.added_at, m.rowid`,
    )
    .all(id) as { asset_id: string; path: string }[]
}

/**
 * Writes an album's file as the database has it now, under a name made safe for every filesystem
 * and kept apart from the account's other albums' files; a rename moves it, a delete removes it.
 * Run as the 'album' job, after the change that asked for it has committed.
 */
export function writeAlbumFile(db: Db, root: string, id: string): void {
  const album = db.prepare('SELECT a.*, l.folder FROM album a JOIN library l ON l.id = a.library_id WHERE a.id = ?').get(id) as
    | (AlbumRow & { folder: string })
    | undefined
  if (!album) return
  if (album.deleted_at !== null) {
    if (album.file) rmSync(toAbs(root, album.file), { force: true })
    db.prepare('DELETE FROM album WHERE id = ? AND deleted_at IS NOT NULL').run(id)
    return
  }
  if (album.hidden) return
  const dir = joinRel(ALBUMS_DIR, sanitizeName(album.folder, 'library'))
  mkdirSync(toAbs(root, dir), { recursive: true })
  const taken = new Set<string>()
  for (const other of db.prepare('SELECT file FROM album WHERE id != ? AND file IS NOT NULL').all(id) as { file: string }[]) {
    taken.add(other.file.toLowerCase())
  }
  // A file nobody's album claims (made by hand, or copied in) is left alone, not written over.
  for (const name of readdirSync(toAbs(root, dir))) {
    const rel = joinRel(dir, name)
    if (rel.toLowerCase() !== album.file?.toLowerCase()) taken.add(rel.toLowerCase())
  }
  const stem = sanitizeName(album.name, 'Album')
  let rel = joinRel(dir, `${stem}.json`)
  for (let n = 2; taken.has(rel.toLowerCase()); n++) rel = joinRel(dir, `${stem} (${n}).json`)

  const members = memberPaths(db, id)
  const granted = db
    .prepare(
      `SELECT l.folder AS account, g.access FROM share_grant g JOIN library l ON l.owner_id = g.user_id
       WHERE g.album_id = ? AND g.token IS NULL ORDER BY g.created_at, g.rowid`,
    )
    .all(id) as { account: string; access: PersonAccess }[]
  // Someone not on the server yet stays in the file, with what they had added, until they are.
  const pending = db.prepare('SELECT folder AS account, access, photos FROM album_person_pending WHERE album_id = ? ORDER BY rowid').all(id) as {
    account: string
    access: PersonAccess
    photos: string
  }[]
  const people = [...granted, ...pending.map(({ account, access }) => ({ account, access }))]
  const remote = (
    db
      .prepare(
        `SELECT p.address, p.name, p.server, p.instance, r.access, r.id AS grant_id, r.accepted_at FROM remote_grant r
         JOIN remote_person p ON p.id = r.person_id WHERE r.album_id = ? ORDER BY r.created_at, r.rowid`,
      )
      .all(id) as (Omit<RemoteMember, 'grant' | 'accepted'> & { grant_id: string; accepted_at: number | null })[]
  ).map(({ grant_id, accepted_at, ...r }) => ({ ...r, grant: grant_id, accepted: accepted_at === null ? null : new Date(accepted_at).toISOString() }))
  const file: AlbumFile = {
    imagery: 'album',
    version: 1,
    id: album.id,
    name: album.name,
    created: new Date(album.created_at).toISOString(),
    cover: members.find((m) => m.asset_id === album.cover_id)?.path ?? null,
    photos: [...members.map((m) => m.path), ...pending.flatMap((p) => JSON.parse(p.photos) as string[])],
    ...(people.length && { people }),
    ...(remote.length && { remote }),
  }
  const abs = toAbs(root, rel)
  const temp = `${abs}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify(file, null, 2)}\n`)
  renameSync(temp, abs)
  if (album.file && album.file.toLowerCase() !== rel.toLowerCase()) rmSync(toAbs(root, album.file), { force: true })
  if (album.file !== rel) db.prepare('UPDATE album SET file = ? WHERE id = ?').run(rel, id)
}

function parseAlbumFile(text: string): AlbumFile | null {
  try {
    const data = JSON.parse(text) as Partial<AlbumFile>
    if (data.imagery !== 'album' || newer(data.version) || typeof data.id !== 'string' || !/^[0-9A-Za-z-]{8,64}$/.test(data.id)) return null
    if (typeof data.name !== 'string' || data.name.trim() === '' || !Array.isArray(data.photos)) return null
    return {
      imagery: 'album',
      version: 1,
      id: data.id,
      name: data.name.trim().slice(0, 120),
      created: typeof data.created === 'string' ? data.created : new Date().toISOString(),
      cover: typeof data.cover === 'string' ? data.cover : null,
      photos: data.photos.filter((p): p is string => typeof p === 'string'),
      people: (Array.isArray(data.people) ? data.people : []).filter(
        (p): p is { account: string; access: PersonAccess } =>
          typeof p === 'object' && p !== null && typeof p.account === 'string' && (p.access === 'view' || p.access === 'add'),
      ),
      remote: (Array.isArray(data.remote) ? data.remote : []).filter(
        (r): r is RemoteMember =>
          typeof r === 'object' &&
          r !== null &&
          ['address', 'name', 'server', 'instance', 'grant'].every((k) => typeof (r as unknown as Record<string, unknown>)[k] === 'string') &&
          /^https:\/\//.test(r.server) &&
          (r.access === 'view' || r.access === 'add') &&
          (r.accepted === null || typeof r.accepted === 'string'),
      ),
    }
  } catch {
    return null
  }
}

/**
 * Takes in the album files the database doesn't know: a library whose database was lost gets its
 * albums back from the folder, as it gets everything else. Runs after a full scan, once every
 * photo a file names has been found. An album the database already has is the database's.
 */
export function importAlbumFiles(db: Db, root: string, libraries: LibraryRow[]): number {
  let entries: string[]
  try {
    entries = readdirSync(toAbs(root, ALBUMS_DIR))
  } catch {
    return 0
  }
  let imported = 0
  for (const entry of entries) {
    const library = libraries.find((l) => sanitizeName(l.folder, 'library').toLowerCase() === entry.toLowerCase())
    if (!library) continue
    const dir = joinRel(ALBUMS_DIR, entry)
    let names: string[]
    try {
      names = readdirSync(toAbs(root, dir)).filter((n) => n.toLowerCase().endsWith('.json'))
    } catch {
      continue
    }
    for (const name of names) {
      const rel = joinRel(dir, name)
      let file: AlbumFile | null
      try {
        file = parseAlbumFile(readFileSync(toAbs(root, rel), 'utf8'))
      } catch {
        file = null
      }
      if (!file || db.prepare('SELECT 1 FROM album WHERE id = ?').get(file.id)) continue
      db.transaction(() => {
        const now = Date.now()
        const created = Date.parse(file.created)
        db.prepare('INSERT INTO album (id, library_id, name, created_at, updated_at, file) VALUES (?, ?, ?, ?, ?, ?)').run(
          file.id,
          library.id,
          file.name,
          Number.isNaN(created) ? now : created,
          now,
          rel,
        )
        const find = db.prepare(
          `SELECT f.asset_id, l.owner_id FROM asset_file f JOIN asset a ON a.id = f.asset_id JOIN library l ON l.id = a.library_id
           WHERE f.path = ? AND f.role = 'original'`,
        )
        const add = db.prepare('INSERT OR IGNORE INTO album_asset (album_id, asset_id, added_by, added_at, added_by_name) VALUES (?, ?, ?, ?, ?)')
        // Someone the album is shared with added the photos the file lists from their own folder.
        const grant = db.prepare('INSERT OR IGNORE INTO share_grant (id, album_id, user_id, access, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        const ownerOf = db.prepare('SELECT owner_id FROM library WHERE folder = ?')
        const owner = (ownerOf.get(library.folder) as { owner_id: string | null }).owner_id
        const waiting: { account: string; access: PersonAccess; photos: string[] }[] = []
        for (const person of file.people ?? []) {
          const account = (ownerOf.get(person.account) as { owner_id: string | null } | undefined)?.owner_id
          if (account && owner && account !== owner) grant.run(uuidv7(), file.id, account, person.access, owner, now)
          else if (!account) waiting.push({ ...person, photos: [] })
        }
        file.photos.forEach((path, i) => {
          const hit = find.get(path) as { asset_id: string; owner_id: string | null } | undefined
          const theirs = waiting.find((w) => path.toLowerCase().startsWith(`${w.account.toLowerCase()}/`))
          if (hit) {
            const by = hit.owner_id && hit.owner_id !== owner ? hit.owner_id : null
            add.run(file.id, hit.asset_id, by, now + i, contributor(library.folder, path))
          } else if (theirs) theirs.photos.push(path)
        })
        const wait = db.prepare('INSERT OR IGNORE INTO album_person_pending (album_id, folder, access, photos) VALUES (?, ?, ?, ?)')
        for (const w of waiting) wait.run(file.id, w.account, w.access, JSON.stringify(w.photos))
        const cover = file.cover ? (find.get(file.cover) as { asset_id: string } | undefined) : undefined
        if (cover) db.prepare('UPDATE album SET cover_id = ? WHERE id = ?').run(cover.asset_id, file.id)
        // Their grant keeps its id, so their server goes on reading the album with it, from the start
        // (`grantFeedFrom`); what they added, in a folder named for them, is theirs to take out again.
        for (const r of owner ? (file.remote ?? []) : []) {
          const personId = rememberPerson(db, { address: r.address.toLowerCase(), name: r.name, server: r.server, instance: r.instance })
          const accepted = r.accepted === null ? null : Date.parse(r.accepted) || now
          db.prepare(
            'INSERT OR IGNORE INTO remote_grant (id, album_id, person_id, access, accepted_at, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          ).run(r.grant, file.id, personId, r.access, accepted, owner, now)
          db.prepare('UPDATE album_asset SET added_by_remote = ?, added_by_name = ? WHERE album_id = ? AND added_by_remote IS NULL AND added_by_name = ?').run(
            personId,
            r.name,
            file.id,
            sanitizeName(r.address.toLowerCase(), 'Someone'),
          )
        }
        const audience = audienceOf(db, 'album', file.id)
        recordChangeFor(db, audience, file.id, 'upsert', 'album')
        if (audience.length > 1) {
          for (const m of db.prepare('SELECT asset_id FROM album_asset WHERE album_id = ?').all(file.id) as { asset_id: string }[]) {
            recordChangeFor(db, audience, m.asset_id, 'upsert')
          }
        }
      })()
      imported++
    }
  }
  return imported
}

/** Who added a photo through a link, from its place: `<account>/Contributions/<album>/<guest>/…`. */
function contributor(folder: string, path: string): string | null {
  const prefix = `${folder}/Contributions/`
  if (path.slice(0, prefix.length).toLowerCase() !== prefix.toLowerCase()) return null
  const rest = path.slice(prefix.length).split('/')
  return rest.length >= 3 ? rest[1]! : null
}

/** An account's albums for a list, how many photos each shows and the one on its card, and the albums others share with it. */
export function listAlbums(db: Db, viewer: Viewer): AlbumList {
  const rows = db
    .prepare(
      `SELECT al.id, al.name, al.updated_at,
         (SELECT count(*) FROM album_asset m JOIN asset a ON a.id = m.asset_id
            WHERE m.album_id = al.id AND a.deleted_at IS NULL AND a.ready = 1) AS count,
         coalesce(al.cover_id, (SELECT a.id FROM album_asset m JOIN asset a ON a.id = m.asset_id
            WHERE m.album_id = al.id AND a.deleted_at IS NULL AND a.ready = 1
            ORDER BY a.taken_local DESC, a.id DESC LIMIT 1)) AS cover,
         (SELECT count(*) FROM share_grant g WHERE g.album_id = al.id AND g.token IS NULL)
           + (SELECT count(*) FROM remote_grant r WHERE r.album_id = al.id) AS people
       FROM album al WHERE al.library_id = ? AND al.deleted_at IS NULL AND al.hidden = 0
       ORDER BY al.updated_at DESC`,
    )
    .all(viewer.own) as { id: string; name: string; updated_at: number; count: number; cover: string | null; people: number }[]
  return {
    albums: rows.map((r) => ({ id: r.id, name: r.name, count: r.count, coverId: r.cover, updatedAt: r.updated_at, ...(r.people && { people: r.people }) })),
    shared: sharedAlbums(db, viewer),
  }
}

/** An album the reader owns or is shared, and its photos that are showing, newest first. */
export function albumDetail(db: Db, viewer: Viewer, id: string): AlbumDetail | null {
  const album = albumFor(db, viewer, id)
  if (!album) return null
  const assets: AssetV1[] = []
  for (const assetId of album.assetIds) {
    const asset = loadAsset(db, assetId)
    const shown = asset && asset.deletedAt === null ? assetFor(db, viewer, asset) : null
    if (shown) assets.push(shown)
  }
  assets.sort((a, b) => (a.takenLocal === b.takenLocal ? b.id.localeCompare(a.id) : b.takenLocal.localeCompare(a.takenLocal)))
  return { album, assets }
}
