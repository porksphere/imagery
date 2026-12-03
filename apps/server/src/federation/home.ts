import { type Address, type AlbumV1, type AssetV1, type FederatedInvite, federation, type FeedEvent, type PersonAccess, type User } from '@imagery/contracts'
import { loadAlbum } from '../albums.ts'
import { loadAsset } from '../assets.ts'
import { HttpError } from '../auth.ts'
import { type Db, grantFeed, recordChange, recordChangeFor } from '../db.ts'
import { uuidv7 } from '../ids.ts'
import type { JobKind } from '../jobs.ts'
import { addedBy, addressDomain, albumFor, albumRole, asShared, handleOf, personOf, sharePerson, viewerOf } from '../people.ts'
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

/** Ends a grant, from either side: what its server read for it goes, and the album says so to everyone else. */
function endGrant(db: Db, grant: GrantRow, enqueue: (kind: JobKind, id: string) => void): void {
  db.prepare('DELETE FROM remote_grant WHERE id = ?').run(grant.id)
  db.prepare('DELETE FROM change_log WHERE library_id = ?').run(grantFeed(grant.id))
  db.prepare("DELETE FROM job WHERE kind = 'ping' AND asset_id = ?").run(grant.id)
  const album = db.prepare('SELECT library_id FROM album WHERE id = ?').get(grant.album_id) as { library_id: string }
  db.prepare('UPDATE album SET updated_at = ? WHERE id = ?').run(Date.now(), grant.album_id)
  recordChange(db, album.library_id, grant.album_id, 'upsert', 'album')
  enqueue('album', grant.album_id)
}

/** The owner takes someone on another server out of the album; their server is told, and drops it. */
export function revokeRemote(db: Db, owner: User, albumId: string, personId: string, enqueue: (kind: JobKind, id: string) => void): void {
  const viewer = viewerOf(db, owner)
  db.transaction(() => {
    const grant = remoteGrantOf(db, albumId, personId)
    if (!grant || albumRole(db, viewer, albumId) !== 'owner') throw new HttpError(404, 'the album is not shared with them')
    endGrant(db, grant, enqueue)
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
    db.prepare('UPDATE remote_grant SET accepted_at = ? WHERE id = ?').run(Date.now(), id)
    const feed = [grantFeed(id)]
    recordChangeFor(db, feed, grant.album_id, 'upsert', 'album')
    for (const m of db.prepare('SELECT asset_id FROM album_asset WHERE album_id = ? ORDER BY added_at, rowid').all(grant.album_id) as { asset_id: string }[]) {
      recordChangeFor(db, feed, m.asset_id, 'upsert')
    }
    const album = db.prepare('SELECT library_id FROM album WHERE id = ?').get(grant.album_id) as { library_id: string }
    recordChange(db, album.library_id, grant.album_id, 'upsert', 'album')
  })()
}

/** Their server says the person declined the album, or left it. */
export function leaveGrant(db: Db, signer: Verified, id: string, enqueue: (kind: JobKind, id: string) => void): void {
  db.transaction(() => endGrant(db, grantFor(db, signer, id, false), enqueue))()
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

/** The 'ping' job: tells a grant's server its album changed. Lost, it costs a pull at that server's next look. */
export async function ping(fed: Federation, db: Db, grantId: string): Promise<void> {
  const grant = loadGrant(db, grantId)
  if (!grant?.accepted_at) return
  try {
    const res = await fed.request(`${grant.server}${federation.pings}`, 'POST', { grants: [grantId] })
    await res.body?.cancel()
  } catch {
    // Their server reads the album on a timer too.
  }
}
