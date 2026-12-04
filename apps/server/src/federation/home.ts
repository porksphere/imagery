import {
  type Address,
  type AlbumV1,
  type AssetV1,
  type FederatedInvite,
  type FederatedJoined,
  type FederatedLinkPreview,
  type FederatedLinkRefusal,
  type FederatedRefusal,
  federation,
  type FeedEvent,
  type PersonAccess,
  type User,
} from '@imagery/contracts'
import { loadAlbum } from '../albums.ts'
import { changeFeed, loadAsset } from '../assets.ts'
import { HttpError } from '../auth.ts'
import { audienceOf, type Db, getState, grantFeed, recordChange, recordChangeFor, setState } from '../db.ts'
import { uuidv7 } from '../ids.ts'
import type { JobKind } from '../jobs.ts'
import type { Library } from '../library/library.ts'
import { joinRel, sanitizeName } from '../library/paths.ts'
import { addedBy, addressDomain, albumFor, albumRole, asShared, handleOf, personOf, sharePerson, viewerOf } from '../people.ts'
import { checkLinkPassword, type OpenLink, openLink, trashIfOnlyAdded } from '../sharing.ts'
import type { Uploader } from '../uploads.ts'
import type { Federation, Verified } from './federation.ts'
import { sendLater } from './outbox.ts'

/**
 * An album here shared with someone on another server (docs/SHARING.md → Between servers): the grant,
 * the invitation their server is sent, and the feed and photos their server then reads with it.
 */

export interface GrantRow {
  id: string
  album_id: string
  person_id: string
  access: PersonAccess
  accepted_at: number | null
  address: string
  server: string
  instance: string
}

const GRANT = `SELECT r.id, r.album_id, r.person_id, r.access, r.accepted_at, p.address, p.server, p.instance
  FROM remote_grant r JOIN remote_person p ON p.id = r.person_id`

const loadGrant = (db: Db, id: string) => db.prepare(`${GRANT} WHERE r.id = ?`).get(id) as GrantRow | undefined

/** Keeps what someone's domain answered for them, the one row every grant and share of theirs names. */
export function rememberPerson(db: Db, person: { address: string; name: string; server: string; instance: string }): string {
  const row = db
    .prepare(
      `INSERT INTO remote_person (id, address, name, server, instance, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (address) DO UPDATE SET name = excluded.name, server = excluded.server, instance = excluded.instance, updated_at = excluded.updated_at
       RETURNING id`,
    )
    .get(uuidv7(), person.address, person.name, person.server, person.instance, Date.now()) as { id: string }
  return row.id
}

export const ownAddress = (db: Db, user: Pick<User, 'name'>) => `${handleOf(user.name)}@${addressDomain(db)}`

/**
 * Shares the owner's album with someone by their address. An address on this server is an account
 * here; any other is found through its domain and sent an invitation, which their server answers.
 */
export async function shareWithAddress(
  fed: Federation,
  db: Db,
  owner: User,
  albumId: string,
  address: Address,
  access: PersonAccess,
  enqueue: (kind: JobKind, id: string) => void,
): Promise<AlbumV1> {
  const viewer = viewerOf(db, owner)
  if (albumRole(db, viewer, albumId) !== 'owner') throw new HttpError(404, 'no such album')
  const local = (handle: string) => {
    const account = fed.localAccount(handle)
    if (!account) throw new HttpError(404, `there is no ${address} on this server`)
    return sharePerson(db, owner, albumId, account.id, access, enqueue)
  }
  const handle = address.slice(0, address.lastIndexOf('@'))
  if (fed.isLocal(address)) return local(handle)
  if (!fed.server()) throw new HttpError(409, 'set this server’s public address first, under Settings → Sharing')
  const person = await fed.discover(address)
  if (person.server === fed.server()) return local(handle)
  return db.transaction(() => {
    const album = loadAlbum(db, albumId)
    if (!album || albumRole(db, viewer, albumId) !== 'owner') throw new HttpError(404, 'no such album')
    const personId = rememberPerson(db, person)
    const existing = db.prepare('SELECT id, access FROM remote_grant WHERE album_id = ? AND person_id = ?').get(albumId, personId) as
      | { id: string; access: PersonAccess }
      | undefined
    if (existing?.access === access) return albumFor(db, viewer, albumId)!
    if (existing) db.prepare('UPDATE remote_grant SET access = ? WHERE id = ?').run(access, existing.id)
    else {
      const id = uuidv7()
      db.prepare('INSERT INTO remote_grant (id, album_id, person_id, access, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
        id,
        albumId,
        personId,
        access,
        owner.id,
        Date.now(),
      )
      const invite: FederatedInvite = {
        grant: id,
        album: { id: albumId, name: album.name },
        from: { address: ownAddress(db, owner), name: owner.name },
        to: handle,
        access,
      }
      sendLater(db, person.server, 'POST', federation.invites, invite)
    }
    db.prepare('UPDATE album SET updated_at = ? WHERE id = ?').run(Date.now(), albumId)
    recordChange(db, viewer.own, albumId, 'upsert', 'album')
    return albumFor(db, viewer, albumId)!
  })()
}

const remoteGrantOf = (db: Db, albumId: string, personId: string) =>
  db.prepare(`${GRANT} WHERE r.album_id = ? AND r.person_id = ?`).get(albumId, personId) as GrantRow | undefined

/** Whether someone an album is shared with is on another server, by the id the album lists them under. */
export const isRemoteMember = (db: Db, albumId: string, personId: string) => remoteGrantOf(db, albumId, personId) !== undefined

/** Changes what someone on another server may do in the owner's album; their server hears it through the album's feed. */
export function setRemoteAccess(db: Db, owner: User, albumId: string, personId: string, access: PersonAccess): AlbumV1 {
  const viewer = viewerOf(db, owner)
  return db.transaction(() => {
    const grant = remoteGrantOf(db, albumId, personId)
    if (!grant || albumRole(db, viewer, albumId) !== 'owner') throw new HttpError(404, 'the album is not shared with them')
    if (grant.access !== access) {
      db.prepare('UPDATE remote_grant SET access = ? WHERE id = ?').run(access, grant.id)
      db.prepare('UPDATE album SET updated_at = ? WHERE id = ?').run(Date.now(), albumId)
      recordChange(db, viewer.own, albumId, 'upsert', 'album')
    }
    return albumFor(db, viewer, albumId)!
  })()
}

/**
 * Photos the grant's person added leave the album, and those the library kept only for it go to the
 * trash; everyone else the album is shared with hears of it.
 */
function takeOut(db: Db, folder: Library, grant: GrantRow, assetIds: string[] | null): string[] {
  const removed = db
    .prepare(
      `DELETE FROM album_asset WHERE album_id = ? AND added_by_remote = ? AND (? IS NULL OR asset_id IN (SELECT value FROM json_each(?)))
       RETURNING asset_id`,
    )
    .all(grant.album_id, grant.person_id, assetIds && JSON.stringify(assetIds), assetIds && JSON.stringify(assetIds)) as { asset_id: string }[]
  if (!removed.length) return []
  const ids = removed.map((r) => r.asset_id)
  const audience = audienceOf(db, 'album', grant.album_id)
  for (const id of ids) recordChangeFor(db, audience, id, 'upsert')
  db.prepare('UPDATE album SET cover_id = NULL WHERE id = ? AND cover_id IN (SELECT value FROM json_each(?))').run(grant.album_id, JSON.stringify(ids))
  // An offline folder keeps them out of the album and in Contributions, to be trashed by hand.
  for (const id of ids) trashIfOnlyAdded(db, folder, id)
  return ids
}

/** Ends a grant, from either side: what its server read for it goes, and the album says so to everyone else. */
function endGrant(db: Db, folder: Library, grant: GrantRow, enqueue: (kind: JobKind, id: string) => void): void {
  db.prepare('DELETE FROM remote_grant WHERE id = ?').run(grant.id)
  db.prepare('DELETE FROM change_log WHERE library_id = ?').run(grantFeed(grant.id))
  db.prepare("DELETE FROM job WHERE kind = 'ping' AND asset_id = ?").run(grant.id)
  takeOut(db, folder, grant, null)
  const album = db.prepare('SELECT library_id FROM album WHERE id = ?').get(grant.album_id) as { library_id: string }
  db.prepare('UPDATE album SET updated_at = ? WHERE id = ?').run(Date.now(), grant.album_id)
  recordChange(db, album.library_id, grant.album_id, 'upsert', 'album')
  enqueue('album', grant.album_id)
}

/**
 * Ends every grant given to someone on a server an admin blocked, inside the caller's transaction,
 * without a word to it: what it asks for next it is told is not there, and it drops the album.
 */
export function endGrantsTo(db: Db, folder: Library, blocked: (server: string) => boolean, enqueue: (kind: JobKind, id: string) => void): void {
  for (const grant of (db.prepare(GRANT).all() as GrantRow[]).filter((g) => blocked(g.server))) endGrant(db, folder, grant, enqueue)
}

/** The owner takes someone on another server out of the album, and what they added with them; their server is told, and drops it. */
export function revokeRemote(db: Db, folder: Library, owner: User, albumId: string, personId: string, enqueue: (kind: JobKind, id: string) => void): void {
  const viewer = viewerOf(db, owner)
  db.transaction(() => {
    const grant = remoteGrantOf(db, albumId, personId)
    if (!grant || albumRole(db, viewer, albumId) !== 'owner') throw new HttpError(404, 'the album is not shared with them')
    endGrant(db, folder, grant, enqueue)
    sendLater(db, grant.server, 'POST', federation.revoked, { grant: grant.id })
  })()
}

/** A grant as the server it was given to asks for it: signed by that server, from the library it was given to. */
export function grantFor(db: Db, signer: Verified, id: string, accepted = true): GrantRow {
  const grant = loadGrant(db, id)
  if (!grant || grant.server !== signer.server || grant.instance !== signer.instance || (accepted && grant.accepted_at === null)) {
    throw new HttpError(404, 'no such grant')
  }
  return grant
}

/** Their server says the person accepted the album: it is put in the grant's feed, every photo with it. */
export function acceptGrant(db: Db, signer: Verified, id: string, address: string): void {
  db.transaction(() => {
    const grant = grantFor(db, signer, id, false)
    if (grant.address !== address.toLowerCase()) throw new HttpError(404, 'no such grant')
    if (grant.accepted_at !== null) return
    accepted(db, id, grant.album_id)
  })()
}

function accepted(db: Db, grantId: string, albumId: string): void {
  db.prepare('UPDATE remote_grant SET accepted_at = ? WHERE id = ?').run(Date.now(), grantId)
  const feed = [grantFeed(grantId)]
  recordChangeFor(db, feed, albumId, 'upsert', 'album')
  for (const m of db.prepare('SELECT asset_id FROM album_asset WHERE album_id = ? ORDER BY added_at, rowid').all(albumId) as { asset_id: string }[]) {
    recordChangeFor(db, feed, m.asset_id, 'upsert')
  }
  const album = db.prepare('SELECT library_id FROM album WHERE id = ?').get(albumId) as { library_id: string }
  recordChange(db, album.library_id, albumId, 'upsert', 'album')
}

const linkRefusal = (status: number, message: string, reason: FederatedLinkRefusal['reason']) =>
  new HttpError(status, message, { reason, ...(reason === 'locked' && { passwordRequired: true }) })

/**
 * A link as it can be joined: one to an album, not to a few photos, that offers the originals. A
 * member's server fetches originals, which carry where a photo was taken, so joining gives nothing
 * a link that offers them hasn't already; a link that holds them back is only for looking at.
 */
export function joinableLink(db: Db, token: string, password: string | undefined, wrongPassword: () => void): OpenLink {
  const link = openLink(db, token)
  if (!link) throw new HttpError(404, 'this link has been turned off, or never was')
  if (link.expired) throw new HttpError(410, 'this link has expired')
  if (link.album.hidden) throw linkRefusal(403, 'a link to a few photos can only be looked at', 'photos')
  if (!link.grant.allow_download) throw linkRefusal(403, 'this link doesn’t offer the photos to download, so it can only be looked at', 'downloads')
  if (link.grant.password_hash !== null) {
    if (password === undefined) throw linkRefusal(401, 'this link has a password', 'locked')
    if (!checkLinkPassword(link.grant, password)) {
      wrongPassword()
      throw linkRefusal(403, 'that is not the password', 'password')
    }
  }
  return link
}

const photoCount = (db: Db, albumId: string) =>
  (
    db
      .prepare('SELECT count(*) AS n FROM album_asset m JOIN asset a ON a.id = m.asset_id AND a.deleted_at IS NULL AND a.ready = 1 WHERE m.album_id = ?')
      .get(albumId) as { n: number }
  ).n

/** What a link's album is, for an account on another server to see before it joins. */
export function linkAlbum(db: Db, link: OpenLink): FederatedLinkPreview {
  return {
    name: link.album.name,
    from: { address: ownAddress(db, link.owner), name: link.owner.name },
    access: link.grant.access,
    count: photoCount(db, link.album.id),
  }
}

/**
 * Someone on the server that signed joins a link's album: they are given a grant as an invitation
 * gives one, already accepted, since holding the link and asking to join is their answer. A grant
 * they had keeps the more it allows.
 */
export async function redeemLink(
  fed: Federation,
  db: Db,
  signer: Verified,
  token: string,
  password: string | undefined,
  address: Address,
  wrongPassword: () => void,
): Promise<FederatedJoined> {
  joinableLink(db, token, password, wrongPassword)
  const person = await fed.discover(address)
  if (person.server !== signer.server || person.instance !== signer.instance) throw new HttpError(403, `${address} is not on the server that sent this`)
  return db.transaction(() => {
    const link = joinableLink(db, token, password, wrongPassword)
    const personId = rememberPerson(db, person)
    const existing = db.prepare('SELECT id, access, accepted_at FROM remote_grant WHERE album_id = ? AND person_id = ?').get(link.album.id, personId) as
      | { id: string; access: PersonAccess; accepted_at: number | null }
      | undefined
    const access: PersonAccess = existing?.access === 'add' ? 'add' : link.grant.access
    const id = existing?.id ?? uuidv7()
    if (!existing) {
      db.prepare('INSERT INTO remote_grant (id, album_id, person_id, access, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
        id,
        link.album.id,
        personId,
        access,
        link.grant.created_by,
        Date.now(),
      )
    } else if (existing.access !== access) db.prepare('UPDATE remote_grant SET access = ? WHERE id = ?').run(access, id)
    db.prepare('UPDATE album SET updated_at = ? WHERE id = ?').run(Date.now(), link.album.id)
    if (!existing || existing.accepted_at === null) accepted(db, id, link.album.id)
    else {
      recordChangeFor(db, [grantFeed(id)], link.album.id, 'upsert', 'album')
      recordChange(db, link.album.library_id, link.album.id, 'upsert', 'album')
    }
    return { grant: id, album: { id: link.album.id, name: link.album.name }, from: { address: ownAddress(db, link.owner), name: link.owner.name }, access }
  })()
}

/** Their server says the person declined the album, or left it, taking out what they added. */
export function leaveGrant(db: Db, folder: Library, signer: Verified, id: string, enqueue: (kind: JobKind, id: string) => void): void {
  db.transaction(() => endGrant(db, folder, grantFor(db, signer, id, false), enqueue))()
}

/**
 * The grant of someone who may add to its album, as the uploads their server sends go: into the
 * owner's library, under `Contributions/<album>/<their address>`, and into the album.
 */
export function remoteUploader(db: Db, signer: Verified, id: string): Uploader {
  const grant = grantFor(db, signer, id)
  if (grant.access !== 'add') throw new HttpError(403, 'they may only look at this album')
  const album = db
    .prepare(
      `SELECT al.name, al.library_id, l.folder, l.owner_id, p.name AS person FROM album al JOIN library l ON l.id = al.library_id
       JOIN remote_person p ON p.id = ? WHERE al.id = ? AND al.deleted_at IS NULL`,
    )
    .get(grant.person_id, grant.album_id) as { name: string; library_id: string; folder: string; owner_id: string; person: string } | undefined
  if (!album) throw new HttpError(404, 'no such grant')
  return {
    userId: album.owner_id,
    libraryId: album.library_id,
    contributor: {
      albumId: grant.album_id,
      name: album.person,
      dir: joinRel(album.folder, 'Contributions', sanitizeName(album.name, 'Album'), sanitizeName(grant.address, 'Someone')),
      remote: grant.person_id,
    },
  }
}

const GiB = 1024 ** 3

/**
 * What people on other servers may add to albums here, at their owners' expense: each person to each
 * album, and everyone on one server together, across every album here. More generous than a link's
 * guests get, since each of them was invited by name.
 */
export const REMOTE_CONTRIBUTION_LIMITS = {
  maxItemsPerPerson: 5000,
  maxBytesPerPerson: 50 * GiB,
  maxBytesPerServer: 250 * GiB,
  maxFileBytes: 4 * GiB,
} as const

/** Refuses an upload from someone on another server that would take them, or their server, past what albums here take. */
export function checkRemoteRoom(db: Db, signer: Verified, uploader: Uploader, sizes: number[]): void {
  const limits = REMOTE_CONTRIBUTION_LIMITS
  const { albumId, remote } = uploader.contributor!
  const refuse = (message: string, limit: FederatedRefusal['limit'], max: number) => new HttpError(413, message, { limit, max })
  if (sizes.some((size) => size > limits.maxFileBytes)) throw refuse('a file is larger than an album here takes', 'file', limits.maxFileBytes)
  // Each photo once, though it may be in several albums.
  const added = (where: string, ...args: string[]) =>
    db
      .prepare(
        `SELECT count(*) AS items, coalesce(sum((SELECT sum(f.size) FROM asset_file f WHERE f.asset_id = a.asset_id)), 0) AS bytes
         FROM (SELECT DISTINCT m.asset_id FROM album_asset m JOIN remote_person p ON p.id = m.added_by_remote WHERE ${where}) a`,
      )
      .get(...args) as { items: number; bytes: number }
  const bytes = sizes.reduce((sum, size) => sum + size, 0)
  const theirs = added('m.album_id = ? AND p.id = ?', albumId, remote!)
  if (theirs.items + 1 > limits.maxItemsPerPerson) {
    throw refuse(`they have added the ${limits.maxItemsPerPerson} photos an album here takes from each person`, 'photos', limits.maxItemsPerPerson)
  }
  if (theirs.bytes + bytes > limits.maxBytesPerPerson) throw refuse('they have added as much as an album here takes from each person', 'bytes', limits.maxBytesPerPerson)
  if (added('p.server = ?', signer.server).bytes + bytes > limits.maxBytesPerServer) {
    throw refuse(`people on ${new URL(signer.server).host} have added as much as this server takes from them`, 'server', limits.maxBytesPerServer)
  }
}

/** The grant's person takes a photo they added back out of the album. */
export function takeBack(db: Db, folder: Library, signer: Verified, id: string, assetId: string, enqueue: (kind: JobKind, id: string) => void): void {
  db.transaction(() => {
    const grant = grantFor(db, signer, id)
    if (!takeOut(db, folder, grant, [assetId]).length) throw new HttpError(404, 'no photo of theirs in the album')
    const album = db.prepare('UPDATE album SET updated_at = ? WHERE id = ? RETURNING library_id').get(Date.now(), grant.album_id) as { library_id: string }
    recordChange(db, album.library_id, grant.album_id, 'upsert', 'album')
    enqueue('album', grant.album_id)
  })()
}

/** The album as its grant's server is shown it: with its owner, what the grant allows, and who added what. */
function albumForGrant(db: Db, grant: GrantRow): AlbumV1 | null {
  const album = loadAlbum(db, grant.album_id)
  if (!album) return null
  const owner = db
    .prepare('SELECT u.id, u.name FROM album al JOIN library l ON l.id = al.library_id JOIN user u ON u.id = l.owner_id WHERE al.id = ?')
    .get(grant.album_id) as { id: string; name: string }
  const added = addedBy(db, grant.album_id)
  return { ...album, owner: personOf(owner, addressDomain(db)), access: grant.access, ...(added && { addedBy: added }) }
}

/** A photo as the grant's server is shown it, while it is in the album and not in the trash. */
export function assetForGrant(db: Db, grant: GrantRow, assetId: string): (AssetV1 & { ready: boolean }) | null {
  const asset = loadAsset(db, assetId)
  if (!asset?.ready || asset.deletedAt !== null) return null
  const member = db.prepare('SELECT 1 FROM album_asset WHERE album_id = ? AND asset_id = ?').get(grant.album_id, assetId)
  return member ? asset : null
}

/** How the grant's feed renders each change, for `changeFeed`. */
export function grantEvent(db: Db, grant: GrantRow, entity: string, id: string, op: string): FeedEvent {
  if (entity === 'album') {
    const album = op === 'delete' ? null : albumForGrant(db, grant)
    return album ? { type: 'AlbumV1', data: album } : { type: 'AlbumDeleteV1', data: { id } }
  }
  const asset = op === 'delete' ? null : assetForGrant(db, grant, id)
  if (!asset) return { type: 'AssetDeleteV1', data: { id } }
  const { ready: _, ...shown } = asset
  return { type: 'AssetV1', data: asShared(shown) }
}

/**
 * A grant's feed from its server's cursor, `<epoch>:<seq>`, each change rendered as the grant shows
 * it. The epoch is this database's: a cursor from before the database was rebuilt from the folder
 * counts in a change log that is gone, so that server starts again from the beginning.
 */
export async function* grantFeedFrom(
  db: Db,
  grantId: string,
  cursor: string,
  render: (entity: string, id: string, op: string) => FeedEvent,
): AsyncGenerator<FeedEvent> {
  let epoch = getState(db, 'feed_epoch')
  if (!epoch) {
    epoch = uuidv7()
    setState(db, 'feed_epoch', epoch)
  }
  const at = /^([0-9a-f-]+):(\d+)$/.exec(cursor)
  if (cursor !== '0' && at?.[1] !== epoch) {
    yield { type: 'ResetRequiredV1' }
    return
  }
  for await (const event of changeFeed(db, [grantFeed(grantId)], at ? Number(at[2]) : 0, render)) {
    yield event.type === 'CursorV1' ? { ...event, cursor: `${epoch}:${event.cursor}` } : event
  }
}

/**
 * The 'ping' job: tells a grant's server its album, or its library, changed. Lost, it costs a pull at
 * that server's next look.
 */
export async function ping(fed: Federation, db: Db, grantId: string): Promise<void> {
  const grant = db
    .prepare(
      `SELECT p.server, r.accepted_at FROM remote_grant r JOIN remote_person p ON p.id = r.person_id WHERE r.id = @id
       UNION ALL SELECT p.server, r.accepted_at FROM remote_partner r JOIN remote_person p ON p.id = r.person_id WHERE r.id = @id`,
    )
    .get({ id: grantId }) as { server: string; accepted_at: number | null } | undefined
  if (!grant?.accepted_at || !fed.enabled()) return
  try {
    const res = await fed.request(`${grant.server}${federation.pings}`, 'POST', { grants: [grantId] })
    await res.body?.cancel()
  } catch {
    // Their server reads the album on a timer too.
  }
}
