import { type Address, type AssetV1, type FederatedPartnerInvite, federation, type FeedEvent, type PartnerV1, type User } from '@imagery/contracts'
import { loadAsset } from '../assets.ts'
import { HttpError, ownLibrary } from '../auth.ts'
import { type Db, grantFeed, recordChangeFor } from '../db.ts'
import { uuidv7 } from '../ids.ts'
import { addressDomain, asShared, personOf } from '../people.ts'
import type { Federation, Verified } from './federation.ts'
import { ownAddress, rememberPerson } from './home.ts'
import { sendLater } from './outbox.ts'

/**
 * A library here shared whole with someone on another server (docs/SHARING.md → Partners between
 * servers): the grant, the invitation their server is sent, and the feed of the library's photos
 * their server reads with it, at the same paths an album's grant is read at.
 */

export interface PartnerGrantRow {
  id: string
  library_id: string
  person_id: string
  since: string | null
  accepted_at: number | null
  address: string
  name: string
  server: string
  instance: string
}

const PARTNER_GRANT = `SELECT r.id, r.library_id, r.person_id, r.since, r.accepted_at, p.address, p.name, p.server, p.instance
  FROM remote_partner r JOIN remote_person p ON p.id = r.person_id`

const loadPartnerGrant = (db: Db, id: string) => db.prepare(`${PARTNER_GRANT} WHERE r.id = ?`).get(id) as PartnerGrantRow | undefined

/** Whether a grant id is a library's rather than an album's. */
export const isPartnerGrant = (db: Db, id: string) => db.prepare('SELECT 1 FROM remote_partner WHERE id = ?').get(id) !== undefined

/** The account's grant to someone on another server, by the id the account knows them by. */
export const ownPartnerGrant = (db: Db, libraryId: string, personId: string) =>
  db.prepare(`${PARTNER_GRANT} WHERE r.library_id = ? AND r.person_id = ?`).get(libraryId, personId) as PartnerGrantRow | undefined

/** A grant as the account sharing its library is shown it. */
export function partnerGrantView(grant: PartnerGrantRow): PartnerV1 {
  return {
    id: grant.id,
    library: 'yours',
    libraryId: grant.library_id,
    person: { id: grant.person_id, name: grant.name, address: grant.address },
    since: grant.since,
    inPhotos: false,
    ...(grant.accepted_at === null && { pending: true }),
  }
}

/** The account's grants to people on other servers, oldest first. */
export const partnerGrantsOf = (db: Db, libraryId: string) =>
  (db.prepare(`${PARTNER_GRANT} WHERE r.library_id = ? ORDER BY r.created_at, r.rowid`).all(libraryId) as PartnerGrantRow[]).map(partnerGrantView)

/** A grant as its own library's devices are shown it, or null when it isn't the reader's. */
export function partnerGrantFor(db: Db, own: string, id: string): PartnerV1 | null {
  const grant = loadPartnerGrant(db, id)
  return grant?.library_id === own ? partnerGrantView(grant) : null
}

/**
 * Puts every photo of the library that may have come into the grant's view or left it in its feed,
 * the grant itself first: the feed sends each as it is shown now, or says it is gone.
 */
function retell(db: Db, grant: Pick<PartnerGrantRow, 'id' | 'library_id'>): void {
  const feed = [grantFeed(grant.id)]
  recordChangeFor(db, feed, grant.id, 'upsert', 'partner')
  const ids = db
    .prepare('SELECT id FROM asset WHERE library_id = ? AND deleted_at IS NULL AND archived = 0 AND album_only = 0 ORDER BY taken_local DESC, id DESC')
    .all(grant.library_id) as { id: string }[]
  for (const { id } of ids) recordChangeFor(db, feed, id, 'upsert')
}

const invitation = (db: Db, owner: Pick<User, 'name'>, grant: PartnerGrantRow, handle: string): FederatedPartnerInvite => ({
  grant: grant.id,
  from: { address: ownAddress(db, owner), name: owner.name },
  to: handle,
  since: grant.since,
})

/**
 * Shares the account's library with someone on another server, found through their address, or
 * changes from which day. Their server is sent an invitation; once they accept, it reads the library.
 * `local` shares it with an account here, for an address that turns out to be this server's.
 */
export async function sharePartnerWithAddress(
  fed: Federation,
  db: Db,
  owner: User,
  address: Address,
  since: string | null,
  local: (userId: string) => PartnerV1,
): Promise<PartnerV1> {
  const handle = address.slice(0, address.lastIndexOf('@'))
  const here = () => {
    const account = fed.localAccount(handle)
    if (!account) throw new HttpError(404, `there is no ${address} on this server`)
    return local(account.id)
  }
  if (fed.isLocal(address)) return here()
  if (!fed.server()) throw new HttpError(409, 'set this server’s public address first, under Settings → Sharing')
  const person = await fed.discover(address)
  if (person.server === fed.server()) return here()
  return db.transaction(() => {
    const library = ownLibrary(db, owner)
    const personId = rememberPerson(db, person)
    const existing = ownPartnerGrant(db, library, personId)
    if (existing) return setPartnerGrantSince(db, owner, existing, since)
    const id = uuidv7()
    db.prepare('INSERT INTO remote_partner (id, library_id, person_id, since, created_at) VALUES (?, ?, ?, ?, ?)').run(id, library, personId, since, Date.now())
    const grant = loadPartnerGrant(db, id)!
    sendLater(db, person.server, 'POST', federation.partnerInvites, invitation(db, owner, grant, handle))
    recordChangeFor(db, [library], id, 'upsert', 'partner')
    return partnerGrantView(grant)
  })()
}

/**
 * Changes from which day someone on another server sees the library, inside the caller's
 * transaction: an accepted grant's feed is told about every photo that may have come or gone, an
 * invitation not yet answered is sent again as it now is.
 */
export function setPartnerGrantSince(db: Db, owner: User, grant: PartnerGrantRow, since: string | null): PartnerV1 {
  if (grant.since === since) return partnerGrantView(grant)
  db.prepare('UPDATE remote_partner SET since = ? WHERE id = ?').run(since, grant.id)
  const changed = { ...grant, since }
  if (grant.accepted_at !== null) retell(db, changed)
  else sendLater(db, grant.server, 'POST', federation.partnerInvites, invitation(db, owner, changed, grant.address.slice(0, grant.address.lastIndexOf('@'))))
  recordChangeFor(db, [grant.library_id], grant.id, 'upsert', 'partner')
  return partnerGrantView(changed)
}

/** Ends a grant, from either side, inside the caller's transaction: what its server read for it goes. */
function endPartnerGrant(db: Db, grant: PartnerGrantRow): void {
  db.prepare('DELETE FROM remote_partner WHERE id = ?').run(grant.id)
  db.prepare('DELETE FROM change_log WHERE library_id = ?').run(grantFeed(grant.id))
  db.prepare("DELETE FROM job WHERE kind = 'ping' AND asset_id = ?").run(grant.id)
  recordChangeFor(db, [grant.library_id], grant.id, 'delete', 'partner')
}

/** Changes from which day someone on another server sees the account's library; null when it isn't shared with them. */
export function changePartnerGrant(db: Db, owner: User, personId: string, since: string | null): PartnerV1 | null {
  return db.transaction(() => {
    const grant = ownPartnerGrant(db, ownLibrary(db, owner), personId)
    return grant ? setPartnerGrantSince(db, owner, grant, since) : null
  })()
}

/**
 * The account stops sharing its library with someone on another server; their server is told, and
 * drops it. False when it wasn't shared with them.
 */
export function revokePartnerGrant(db: Db, owner: User, personId: string): boolean {
  return db.transaction(() => {
    const grant = ownPartnerGrant(db, ownLibrary(db, owner), personId)
    if (!grant) return false
    endPartnerGrant(db, grant)
    sendLater(db, grant.server, 'POST', federation.revoked, { grant: grant.id })
    return true
  })()
}

/** Ends every library shared with someone on a server an admin blocked, inside the caller's transaction, without a word to it. */
export function endPartnerGrantsTo(db: Db, blocked: (server: string) => boolean): void {
  for (const grant of (db.prepare(PARTNER_GRANT).all() as PartnerGrantRow[]).filter((g) => blocked(g.server))) endPartnerGrant(db, grant)
}

/** A grant as the server it was given to asks for it: signed by that server, from the library it was given to. */
export function signedPartnerGrant(db: Db, signer: Verified, id: string, accepted = true): PartnerGrantRow {
  const grant = loadPartnerGrant(db, id)
  if (!grant || grant.server !== signer.server || grant.instance !== signer.instance || (accepted && grant.accepted_at === null)) {
    throw new HttpError(404, 'no such grant')
  }
  return grant
}

/** Their server says the person accepted the library: it is put in the grant's feed, every photo with it. */
export function acceptPartnerGrant(db: Db, signer: Verified, id: string, address: string): void {
  db.transaction(() => {
    const grant = signedPartnerGrant(db, signer, id, false)
    if (grant.address !== address.toLowerCase()) throw new HttpError(404, 'no such grant')
    if (grant.accepted_at !== null) return
    db.prepare('UPDATE remote_partner SET accepted_at = ? WHERE id = ?').run(Date.now(), id)
    retell(db, grant)
    recordChangeFor(db, [grant.library_id], id, 'upsert', 'partner')
  })()
}

/** Their server says the person declined the library, or no longer looks at it. */
export function leavePartnerGrant(db: Db, signer: Verified, id: string): void {
  db.transaction(() => endPartnerGrant(db, signedPartnerGrant(db, signer, id, false)))()
}

/** A photo as the grant's server is shown it: the library's own, from the grant's day on, never archived or in the trash. */
export function assetForPartnerGrant(db: Db, grant: PartnerGrantRow, assetId: string): (AssetV1 & { ready: boolean }) | null {
  const asset = loadAsset(db, assetId)
  if (!asset?.ready || asset.deletedAt !== null || asset.libraryId !== grant.library_id || asset.archived || asset.albumOnly) return null
  return grant.since === null || asset.takenLocal >= grant.since ? asset : null
}

/** How the grant's feed renders each change: the grant, as the person's server takes it, and the photos. */
export function partnerGrantEvent(db: Db, grant: PartnerGrantRow, entity: string, id: string, op: string): FeedEvent {
  if (entity === 'partner') {
    if (op === 'delete') return { type: 'PartnerDeleteV1', data: { id } }
    const owner = db.prepare('SELECT u.id, u.name FROM library l JOIN user u ON u.id = l.owner_id WHERE l.id = ?').get(grant.library_id) as { id: string; name: string }
    return {
      type: 'PartnerV1',
      data: { id: grant.id, library: 'theirs', libraryId: grant.library_id, person: personOf(owner, addressDomain(db)), since: grant.since, inPhotos: false },
    }
  }
  const asset = op === 'delete' ? null : assetForPartnerGrant(db, grant, id)
  if (!asset) return { type: 'AssetDeleteV1', data: { id } }
  const { ready: _, ...shown } = asset
  return { type: 'AssetV1', data: asShared(shown) }
}

/** The file record of the grants: who on other servers the library is shared with, from when, and their grant. */
export interface RemotePartnerEntry {
  address: string
  name: string
  server: string
  instance: string
  since: string | null
  grant: string
  /** When their server accepted, or null while invited. */
  accepted: string | null
}

export function partnerGrantEntries(db: Db, libraryId: string): RemotePartnerEntry[] {
  return (db.prepare(`${PARTNER_GRANT} WHERE r.library_id = ? ORDER BY r.created_at, r.rowid`).all(libraryId) as PartnerGrantRow[]).map((g) => ({
    address: g.address,
    name: g.name,
    server: g.server,
    instance: g.instance,
    since: g.since,
    grant: g.id,
    accepted: g.accepted_at === null ? null : new Date(g.accepted_at).toISOString(),
  }))
}

export function readPartnerGrantEntries(value: unknown): RemotePartnerEntry[] {
  const text = (v: unknown): v is string => typeof v === 'string'
  return (Array.isArray(value) ? value : []).flatMap((r: Record<string, unknown> | null) => {
    if (typeof r !== 'object' || r === null) return []
    if (![r.address, r.name, r.server, r.instance, r.grant].every(text) || !/^https:\/\//.test(r.server as string)) return []
    return [
      {
        address: (r.address as string).toLowerCase(),
        name: r.name as string,
        server: r.server as string,
        instance: r.instance as string,
        since: text(r.since) && /^\d{4}-\d{2}-\d{2}$/.test(r.since) ? r.since : null,
        grant: r.grant as string,
        accepted: text(r.accepted) ? r.accepted : null,
      },
    ]
  })
}

/**
 * Puts a library's grants back from its file after a rebuild, inside the caller's transaction. Each
 * keeps its id, so their server goes on reading the library with it, from the start (`grantFeedFrom`).
 */
export function importPartnerGrants(db: Db, libraryId: string, entries: RemotePartnerEntry[]): void {
  const now = Date.now()
  for (const entry of entries) {
    const personId = rememberPerson(db, entry)
    const accepted = entry.accepted === null ? null : Date.parse(entry.accepted) || now
    const made = db
      .prepare('INSERT OR IGNORE INTO remote_partner (id, library_id, person_id, since, accepted_at, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(entry.grant, libraryId, personId, entry.since, accepted, now)
    if (made.changes === 0) continue
    if (accepted !== null) retell(db, { id: entry.grant, library_id: libraryId })
    recordChangeFor(db, [libraryId], entry.grant, 'upsert', 'partner')
  }
}
