import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { statfs } from 'node:fs/promises'
import type { CreateLinkRequest, PlaceV1, SharedAsset, ShareGuest, ShareLink, ShareLinkList, ShareView, UpdateLinkRequest, User } from '@imagery/contracts'
import { isEditedCopy } from '@imagery/contracts/files'
import { versionOf } from './assets.ts'
import { hashPassword, HttpError, ownLibrary, verifyPassword, visibleLibraries } from './auth.ts'
import type { Config } from './config.ts'
import { audienceOf, type Db, getState, recordChange, recordChangeFor, setState } from './db.ts'
import { sha256, uuidv7 } from './ids.ts'
import type { JobKind } from './jobs.ts'
import type { Library } from './library/library.ts'
import { joinRel, sanitizeName } from './library/paths.ts'

const GiB = 1024 ** 3

/**
 * What a link that lets people add photos allows unless its owner says otherwise. In one place, so
 * they are easy to change (docs/SHARING.md → Collect links).
 */
export const COLLECT_LINK_DEFAULTS = {
  expiresAfterDays: 30,
  maxItemsPerGuest: 500,
  maxBytesPerGuest: 10 * GiB,
  maxBytesPerLink: 50 * GiB,
  maxFileBytes: 4 * GiB,
} as const

/**
 * Refuses an upload from outside the library's accounts (a guest's, or one from another server) that
 * would leave its disk with less room than the accounts' own photos are kept. Not for good: a 507,
 * which a server sending it tries again later.
 */
export async function checkDiskRoom(config: Pick<Config, 'libraryRoot' | 'keepFreeBytes'>, sizes: number[]): Promise<void> {
  const disk = await statfs(config.libraryRoot).catch(() => null)
  if (!disk) return
  const keep = config.keepFreeBytes ?? Math.min(10 * GiB, (disk.blocks * disk.bsize) / 20)
  if (disk.bavail * disk.bsize - sizes.reduce((sum, size) => sum + size, 0) < keep) throw new HttpError(507, 'the server is nearly out of room')
}

export interface GrantRow {
  id: string
  album_id: string
  token: string | null
  access: 'view' | 'add'
  allow_download: number
  show_location: number
  password_hash: string | null
  expires_at: number | null
  created_by: string
  created_at: number
  revoked_at: number | null
}

export interface OpenLink {
  grant: GrantRow
  album: { id: string; name: string; hidden: number; library_id: string; folder: string }
  owner: { id: string; name: string }
}

/** A link's secret: 128 random bits, short enough to read aloud in a pinch. */
const newToken = () => randomBytes(16).toString('base64url')

/** What a page calls a few photos shared by link, since their album has no name. */
const selectionName = (count: number) => (count === 1 ? '1 photo' : `${count.toLocaleString('en')} photos`)

function linkOf(db: Db, grant: GrantRow, publicUrl: string | null): ShareLink {
  const album = db.prepare('SELECT name, hidden, cover_id FROM album WHERE id = ?').get(grant.album_id) as {
    name: string
    hidden: number
    cover_id: string | null
  }
  const shown = db
    .prepare(
      `SELECT a.id FROM album_asset m JOIN asset a ON a.id = m.asset_id
       WHERE m.album_id = ? AND a.deleted_at IS NULL AND a.ready = 1 ORDER BY a.taken_local DESC, a.id DESC`,
    )
    .all(grant.album_id) as { id: string }[]
  const guests = (db.prepare('SELECT count(*) AS n FROM guest WHERE grant_id = ?').get(grant.id) as { n: number }).n
  return {
    id: grant.id,
    token: grant.token!,
    url: publicUrl ? `${publicUrl.replace(/\/+$/, '')}/s/${grant.token}` : null,
    albumId: grant.album_id,
    name: album.hidden ? selectionName(shown.length) : album.name,
    selection: album.hidden === 1,
    count: shown.length,
    coverId: shown.some((s) => s.id === album.cover_id) ? album.cover_id : (shown[0]?.id ?? null),
    access: grant.access,
    allowDownload: grant.allow_download === 1,
    showLocation: grant.show_location === 1,
    hasPassword: grant.password_hash !== null,
    expiresAt: grant.expires_at,
    createdAt: grant.created_at,
    guests,
  }
}

export const publicUrl = (db: Db) => getState(db, 'public_url')
export const setPublicUrl = (db: Db, url: string | null) => setState(db, 'public_url', url ? url.replace(/\/+$/, '') : null)

/** A link the account may change: on one of its own albums, and not revoked. */
function ownGrant(db: Db, user: User, id: string): GrantRow {
  const grant = db
    .prepare(
      `SELECT g.* FROM share_grant g JOIN album a ON a.id = g.album_id
       WHERE g.id = ? AND g.token IS NOT NULL AND g.revoked_at IS NULL AND a.library_id = ? AND a.deleted_at IS NULL`,
    )
    .get(id, ownLibrary(db, user)) as GrantRow | undefined
  if (!grant) throw new HttpError(404, 'no such link')
  return grant
}

/**
 * Makes a link to one of the account's albums, or to a few of the photos it can see, which become
 * an album of their own that only the link shows. A link that lets people add photos ends after
 * 30 days unless its owner says when.
 */
export function createLink(db: Db, user: User, request: CreateLinkRequest): ShareLink {
  const library = ownLibrary(db, user)
  const now = Date.now()
  const defaultExpiry = request.access === 'add' ? now + COLLECT_LINK_DEFAULTS.expiresAfterDays * 86_400_000 : null
  const grant = db.transaction(() => {
    let albumId = request.albumId
    if (albumId === undefined) {
      const ids = [...new Set(request.assetIds!)]
      const visible = visibleLibraries(db, user)
      const found = db
        .prepare(
          `SELECT id FROM asset WHERE id IN (${ids.map(() => '?').join(', ')}) AND library_id IN (${visible.map(() => '?').join(', ')})
           AND deleted_at IS NULL`,
        )
        .all(...ids, ...visible) as { id: string }[]
      if (found.length !== ids.length) throw new HttpError(400, 'a photo is not in your library, or is in the trash')
      albumId = uuidv7()
      db.prepare('INSERT INTO album (id, library_id, name, created_at, updated_at, hidden) VALUES (?, ?, ?, ?, ?, 1)').run(albumId, library, '', now, now)
      const add = db.prepare('INSERT INTO album_asset (album_id, asset_id, added_by, added_at) VALUES (?, ?, ?, ?)')
      ids.forEach((id, i) => add.run(albumId, id, user.id, now + i))
    } else if (!db.prepare('SELECT 1 FROM album WHERE id = ? AND library_id = ? AND deleted_at IS NULL').get(albumId, library)) {
      throw new HttpError(404, 'no such album')
    }
    const row: GrantRow = {
      id: uuidv7(),
      album_id: albumId,
      token: newToken(),
      access: request.access,
      allow_download: request.allowDownload === false ? 0 : 1,
      show_location: request.showLocation ? 1 : 0,
      password_hash: request.password ? hashPassword(request.password) : null,
      expires_at: request.expiresAt === undefined ? defaultExpiry : request.expiresAt,
      created_by: user.id,
      created_at: now,
      revoked_at: null,
    }
    db.prepare(
      `INSERT INTO share_grant (id, album_id, token, access, allow_download, show_location, password_hash, expires_at, created_by, created_at)
       VALUES (@id, @album_id, @token, @access, @allow_download, @show_location, @password_hash, @expires_at, @created_by, @created_at)`,
    ).run(row)
    return row
  })()
  return linkOf(db, grant, publicUrl(db))
}

/** The account's links, the newest first, an ended one included so it can be brought back. */
export function listLinks(db: Db, user: User, albumId?: string): ShareLinkList {
  const rows = db
    .prepare(
      `SELECT g.* FROM share_grant g JOIN album a ON a.id = g.album_id
       WHERE g.token IS NOT NULL AND g.revoked_at IS NULL AND a.library_id = ? AND a.deleted_at IS NULL AND (? IS NULL OR a.id = ?)
       ORDER BY g.created_at DESC`,
    )
    .all(ownLibrary(db, user), albumId ?? null, albumId ?? null) as GrantRow[]
  const url = publicUrl(db)
  return { links: rows.map((g) => linkOf(db, g, url)) }
}

/**
 * Changes what a link allows. A few photos shared by link become one of the account's albums once
 * given a name, which then shows among its albums, in the feed and in the folder.
 */
export function updateLink(db: Db, user: User, id: string, patch: UpdateLinkRequest & { albumName?: string }, enqueue: (kind: JobKind, id: string) => void): ShareLink {
  const grant = ownGrant(db, user, id)
  db.transaction(() => {
    const set = (column: string, value: unknown) => db.prepare(`UPDATE share_grant SET ${column} = ? WHERE id = ?`).run(value, id)
    if (patch.access !== undefined) set('access', patch.access)
    if (patch.allowDownload !== undefined) set('allow_download', patch.allowDownload ? 1 : 0)
    if (patch.showLocation !== undefined) set('show_location', patch.showLocation ? 1 : 0)
    if (patch.expiresAt !== undefined) set('expires_at', patch.expiresAt)
    if (patch.password !== undefined) set('password_hash', patch.password === null ? null : hashPassword(patch.password))
    const name = patch.albumName?.trim()
    if (name) {
      const album = db.prepare('UPDATE album SET name = ?, hidden = 0, updated_at = ? WHERE id = ? RETURNING library_id').get(name.slice(0, 120), Date.now(), grant.album_id) as {
        library_id: string
      }
      recordChange(db, album.library_id, grant.album_id, 'upsert', 'album')
      enqueue('album', grant.album_id)
    }
  })()
  return linkOf(db, ownGrant(db, user, id), publicUrl(db))
}

/**
 * Ends a link at once. A few photos shared by link were an album only for it, and go with it; the
 * photos stay in the library, and what guests added stays with them.
 */
export function revokeLink(db: Db, user: User, id: string, enqueue: (kind: JobKind, id: string) => void): void {
  const grant = ownGrant(db, user, id)
  db.transaction(() => {
    const now = Date.now()
    db.prepare('UPDATE share_grant SET revoked_at = ? WHERE id = ?').run(now, id)
    const album = db.prepare('SELECT hidden, library_id FROM album WHERE id = ?').get(grant.album_id) as { hidden: number; library_id: string }
    const others = db.prepare('SELECT 1 FROM share_grant WHERE album_id = ? AND revoked_at IS NULL').get(grant.album_id)
    if (album.hidden && !others) {
      db.prepare('UPDATE album SET deleted_at = ?, updated_at = ? WHERE id = ?').run(now, now, grant.album_id)
      recordChange(db, album.library_id, grant.album_id, 'delete', 'album')
      enqueue('album', grant.album_id)
    }
  })()
}

/** The link a secret opens, whether it has ended, or null for a secret nobody holds. */
export function openLink(db: Db, token: string): (OpenLink & { expired: boolean }) | null {
  const grant = db.prepare('SELECT * FROM share_grant WHERE token = ? AND revoked_at IS NULL').get(token) as GrantRow | undefined
  if (!grant) return null
  const album = db
    .prepare(
      `SELECT a.id, a.name, a.hidden, a.library_id, l.folder, u.id AS owner_id, u.name AS owner_name
       FROM album a JOIN library l ON l.id = a.library_id JOIN user u ON u.id = l.owner_id
       WHERE a.id = ? AND a.deleted_at IS NULL`,
    )
    .get(grant.album_id) as (OpenLink['album'] & { owner_id: string; owner_name: string }) | undefined
  if (!album) return null
  return {
    grant,
    album: { id: album.id, name: album.name, hidden: album.hidden, library_id: album.library_id, folder: album.folder },
    owner: { id: album.owner_id, name: album.owner_name },
    expired: grant.expires_at !== null && grant.expires_at <= Date.now(),
  }
}

function secret(db: Db): Buffer {
  let value = getState(db, 'share_secret')
  if (!value) {
    value = randomBytes(32).toString('base64')
    setState(db, 'share_secret', value)
  }
  return Buffer.from(value, 'base64')
}

/** What a browser keeps once it has given a link's password: worthless once the password changes. */
export function unlockValue(db: Db, grant: GrantRow): string {
  return createHmac('sha256', secret(db)).update(`${grant.id}:${grant.password_hash ?? ''}`).digest('base64url')
}

export function isUnlocked(db: Db, grant: GrantRow, presented: string | undefined): boolean {
  if (grant.password_hash === null) return true
  if (!presented) return false
  const expected = Buffer.from(unlockValue(db, grant))
  const given = Buffer.from(presented)
  return expected.length === given.length && timingSafeEqual(expected, given)
}

export const checkLinkPassword = (grant: GrantRow, password: string) => grant.password_hash !== null && verifyPassword(password, grant.password_hash)

export interface Guest extends ShareGuest {
  /** Their folder under the album's in Contributions. */
  folder: string
}

/**
 * A guest joins a link that lets them add photos, by a name; their token is how they are known
 * after, never the name. Two people may give the same one, so a name another guest of the album
 * already has gets a number, as a file's does, and the guest's folder takes it too: Sam, Sam (2).
 */
export function joinLink(db: Db, link: OpenLink, name: string): { guest: ShareGuest; token: string } {
  if (link.grant.access !== 'add') throw new HttpError(403, 'this link is for looking only')
  const taken = db
    .prepare('SELECT g.name, g.folder FROM guest g JOIN share_grant s ON s.id = g.grant_id WHERE s.album_id = ?')
    .all(link.album.id) as { name: string; folder: string | null }[]
  const names = new Set(taken.map((t) => t.name.toLowerCase()))
  const folders = new Set(taken.map((t) => (t.folder ?? '').toLowerCase()))
  const base = name.trim()
  let unique = base
  for (let n = 2; names.has(unique.toLowerCase()) || folders.has(sanitizeName(unique, 'Guest').toLowerCase()); n++) unique = `${base} (${n})`
  const token = randomBytes(32).toString('base64url')
  const guest = { id: uuidv7(), name: unique }
  db.prepare('INSERT INTO guest (id, grant_id, name, folder, token_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    guest.id,
    link.grant.id,
    guest.name,
    sanitizeName(unique, 'Guest'),
    sha256(token),
    Date.now(),
  )
  return { guest, token }
}

export function guestOf(db: Db, link: OpenLink, token: string | undefined): Guest | null {
  if (!token) return null
  const row = db.prepare('SELECT id, name, folder FROM guest WHERE grant_id = ? AND token_hash = ?').get(link.grant.id, sha256(token)) as
    | { id: string; name: string; folder: string | null }
    | undefined
  return row ? { id: row.id, name: row.name, folder: row.folder ?? sanitizeName(row.name, 'Guest') } : null
}

/**
 * Where a guest's photos go: the owner's folder, under Contributions, the album's name and the
 * guest's own (docs/LIBRARY.md), so the folder itself says who added what.
 */
export function contributionsDir(link: OpenLink, guest: Guest): string {
  const name = link.album.hidden ? `Shared ${new Date(link.grant.created_at).toISOString().slice(0, 10)}` : link.album.name
  return joinRel(link.album.folder, 'Contributions', sanitizeName(name, 'Album'), guest.folder)
}

/** Refuses an upload that would take a guest or their link past what it may add. */
export function checkRoom(db: Db, link: OpenLink, guest: ShareGuest, sizes: number[]): void {
  const limits = COLLECT_LINK_DEFAULTS
  if (sizes.some((size) => size > limits.maxFileBytes)) throw new HttpError(413, 'a file is larger than this link takes')
  const added = (where: string, id: string) =>
    db
      .prepare(
        `SELECT count(DISTINCT m.asset_id) AS items, coalesce(sum(f.size), 0) AS bytes FROM album_asset m
         JOIN guest g ON g.id = m.added_by_guest JOIN asset_file f ON f.asset_id = m.asset_id
         WHERE ${where} = ?`,
      )
      .get(id) as { items: number; bytes: number }
  const bytes = sizes.reduce((sum, size) => sum + size, 0)
  const mine = added('g.id', guest.id)
  if (mine.items + 1 > limits.maxItemsPerGuest) throw new HttpError(413, `you have added the ${limits.maxItemsPerGuest} photos this link takes from each person`)
  if (mine.bytes + bytes > limits.maxBytesPerGuest) throw new HttpError(413, 'you have added as much as this link takes from each person')
  if (added('g.grant_id', link.grant.id).bytes + bytes > limits.maxBytesPerLink) throw new HttpError(413, 'this link has taken as much as it can')
}

interface SharedRow {
  id: string
  kind: SharedAsset['kind']
  checksum: string
  drawn: string | null
  taken_local: string
  width: number | null
  height: number | null
  duration_ms: number | null
  thumbhash: string | null
  place_city: string | null
  place_area: string | null
  place_region: string | null
  place_country: string | null
  added_by_guest: string | null
  added_by_name: string | null
  guest_name: string | null
  user_name: string | null
  live_path: string | null
  live_edit: string | null
}

const FILE_OF = (role: string) => `CASE WHEN a.kind = 'live' THEN (SELECT f.path FROM asset_file f WHERE f.asset_id = a.id AND f.role = '${role}') END`
const SHARED_SELECT = `
  SELECT a.id, a.kind, a.checksum, a.drawn, a.taken_local, a.width, a.height, a.duration_ms, a.thumbhash,
    a.place_city, a.place_area, a.place_region, a.place_country, m.added_by_guest, m.added_by_name, g.name AS guest_name, u.name AS user_name,
    ${FILE_OF('original')} AS live_path, ${FILE_OF('rendition')} AS live_edit
  FROM album_asset m
  JOIN asset a ON a.id = m.asset_id AND a.deleted_at IS NULL AND a.ready = 1
  LEFT JOIN guest g ON g.id = m.added_by_guest
  LEFT JOIN user u ON u.id = m.added_by
  WHERE m.album_id = ?`

function sharedAsset(row: SharedRow, link: OpenLink, guest: ShareGuest | null): SharedAsset {
  const place: PlaceV1 | null =
    link.grant.show_location && row.place_country
      ? { city: row.place_city, area: row.place_area, region: row.place_region, country: row.place_country }
      : null
  return {
    id: row.id,
    version: versionOf(row),
    // An edited Live Photo is a still to anyone but its owner: its video is of what the edit may have cut away.
    kind: row.live_path && row.live_edit && isEditedCopy(row.live_path, row.live_edit) ? 'photo' : row.kind,
    takenLocal: row.taken_local,
    width: row.width,
    height: row.height,
    durationMs: row.duration_ms,
    thumbhash: row.thumbhash,
    place,
    addedBy: row.guest_name ?? row.added_by_name ?? row.user_name ?? link.owner.name,
    yours: guest !== null && row.added_by_guest === guest.id,
  }
}

/** The album as a link shows it: its photos that are ready and not in the trash, newest first. */
export function shareView(db: Db, link: OpenLink, guest: ShareGuest | null): ShareView {
  const rows = db.prepare(`${SHARED_SELECT} ORDER BY a.taken_local DESC, a.id DESC`).all(link.album.id) as SharedRow[]
  return {
    name: link.album.hidden ? selectionName(rows.length) : link.album.name,
    owner: link.owner.name,
    access: link.grant.access,
    allowDownload: link.grant.allow_download === 1,
    expiresAt: link.grant.expires_at,
    assets: rows.map((r) => sharedAsset(r, link, guest)),
    guest: guest && { id: guest.id, name: guest.name },
  }
}

export function sharedAssetOf(db: Db, link: OpenLink, guest: ShareGuest | null, assetId: string): SharedAsset | null {
  const row = db.prepare(`${SHARED_SELECT} AND a.id = ?`).get(link.album.id, assetId) as SharedRow | undefined
  return row ? sharedAsset(row, link, guest) : null
}

/** The photo a link's page leads with: the album's cover if it still shows, else its newest. */
export function linkCover(db: Db, link: OpenLink): { id: string; version: string } | null {
  const rows = db.prepare(`${SHARED_SELECT} ORDER BY a.taken_local DESC, a.id DESC`).all(link.album.id) as SharedRow[]
  const cover = db.prepare('SELECT cover_id FROM album WHERE id = ?').get(link.album.id) as { cover_id: string | null }
  const row = rows.find((r) => r.id === cover.cover_id) ?? rows[0]
  return row ? { id: row.id, version: versionOf(row) } : null
}

export interface LinkPreview {
  title: string
  description: string
  /** Whether the page may show its cover: never for a link with a password. */
  image: boolean
}

/**
 * What a messenger shows for a link pasted into it, read from the page's tags: the album's name,
 * how many photos and whose, and its cover. A link with a password says only that it is an album.
 */
export function linkPreview(db: Db, token: string): LinkPreview {
  const link = openLink(db, token)
  if (!link || link.expired) return { title: 'Imagery', description: 'This link has ended.', image: false }
  if (link.grant.password_hash) return { title: 'Shared album', description: 'Open it to give its password.', image: false }
  const count = (db.prepare(`SELECT count(*) AS n FROM (${SHARED_SELECT})`).get(link.album.id) as { n: number }).n
  const items = count === 1 ? '1 item' : `${count.toLocaleString('en')} items`
  return {
    title: link.album.hidden ? selectionName(count) : link.album.name,
    description: `${items} shared by ${link.owner.name}${link.grant.access === 'add' ? ' · Add yours too' : ''}`,
    image: count > 0,
  }
}

/** Whether a photo is one the link shows: in its album, processed, and not in the trash. */
export function linkShows(db: Db, link: OpenLink, assetId: string): boolean {
  return Boolean(db.prepare(`${SHARED_SELECT} AND a.id = ?`).get(link.album.id, assetId))
}

/**
 * A guest takes back a photo they added. It leaves the album, and goes to the owner's trash for its
 * 30 days unless the owner has put it in an album of their own since, which says they meant to keep it.
 */
export function removeOwn(db: Db, folder: Library, link: OpenLink, guest: ShareGuest, assetId: string, enqueue: (kind: JobKind, id: string) => void): void {
  db.transaction(() => {
    const audience = audienceOf(db, 'album', link.album.id)
    const removed = db.prepare('DELETE FROM album_asset WHERE album_id = ? AND asset_id = ? AND added_by_guest = ?').run(link.album.id, assetId, guest.id)
    if (removed.changes === 0) throw new HttpError(403, 'only a photo you added can be removed')
    recordChangeFor(db, audience, assetId, 'upsert')
    db.prepare('UPDATE album SET cover_id = CASE WHEN cover_id = ? THEN NULL ELSE cover_id END, updated_at = ? WHERE id = ?').run(assetId, Date.now(), link.album.id)
    recordChange(db, link.album.library_id, link.album.id, 'upsert', 'album')
    enqueue('album', link.album.id)
    const error = trashIfOnlyAdded(db, folder, assetId)
    if (error) throw new HttpError(409, error)
  })()
}

/**
 * A photo someone added from outside the library, a guest or someone on another server, goes to the
 * trash once it is in no album: it was kept only for the album. One the owner already had, which
 * their copy joined, is the owner's and stays. Returns why it couldn't be trashed.
 */
export function trashIfOnlyAdded(db: Db, folder: Library, assetId: string): string | null {
  const asset = db.prepare('SELECT library_id, album_only FROM asset WHERE id = ? AND deleted_at IS NULL').get(assetId) as
    | { library_id: string; album_only: number }
    | undefined
  if (asset?.album_only !== 1 || db.prepare('SELECT 1 FROM album_asset WHERE asset_id = ?').get(assetId)) return null
  const error = folder.trash(assetId)
  if (!error) recordChange(db, asset.library_id, assetId, 'upsert')
  return error
}
