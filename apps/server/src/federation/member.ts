import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { open, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import {
  type AlbumOp,
  type AlbumSummary,
  type AlbumV1,
  type AssetV1,
  type CreateUploadRequest,
  type FederatedInvite,
  type FederatedJoined,
  type FederatedPartnerInvite,
  FederatedRefusal,
  FederatedUpload,
  FederatedUploaded,
  federation,
  type FeedEvent,
  type InviteV1,
  type PartnerLibrary,
  type PartnerV1,
  type Person,
  type PersonAccess,
  readFeedLine,
  type User,
} from '@imagery/contracts'
import { extname, isMedia } from '@imagery/contracts/files'
import { filesToShare, loadAsset } from '../assets.ts'
import { HttpError } from '../auth.ts'
import { cached, type Db, queueJob, recordChangeFor } from '../db.ts'
import { uuidv7 } from '../ids.ts'
import type { JobKind } from '../jobs.ts'
import { sha256File } from '../library/hash.ts'
import type { LibraryRow } from '../library/library.ts'
import { newer } from '../library/marker.ts'
import { joinRel, META_DIR, sanitizeName, toAbs } from '../library/paths.ts'
import { assetFor, type Viewer } from '../people.ts'
import type { Uploads } from '../uploads.ts'
import { BUILD } from '../version.ts'
import { type Federation, hostOf, type Verified } from './federation.ts'
import { ownAddress, rememberPerson } from './home.ts'
import { sendLater } from './outbox.ts'

/**
 * An album on another server shared with an account here (docs/SHARING.md → Between servers): the
 * invitation, the answer, and the album read from its server's feed, which this server's own feed
 * hands on to the account's devices with ids of its own. A whole library shared from another server
 * is a share of the kind `library`, read the same way, whose photos are a partner's.
 */

type ShareKind = 'album' | 'library'

interface ShareRow {
  id: string
  user_id: string
  owner_id: string
  grant_id: string
  kind: ShareKind
  name: string
  access: PersonAccess
  album: string | null
  since: string | null
  in_photos: number
  accepted_at: number | null
  cursor: string
  created_at: number
  updated_at: number
  address: string
  owner_name: string
  server: string
  instance: string
}

const SHARE = `SELECT s.*, p.address, p.name AS owner_name, p.server, p.instance
  FROM remote_share s JOIN remote_person p ON p.id = s.owner_id`

const loadShare = (db: Db, id: string) => db.prepare(`${SHARE} WHERE s.id = ?`).get(id) as ShareRow | undefined

const libraryOf = (db: Db, userId: string) => (db.prepare('SELECT id FROM library WHERE owner_id = ?').get(userId) as { id: string }).id

const ownerOf = (share: ShareRow): Person => ({ id: share.owner_id, name: share.owner_name, address: share.address })

const inviteOf = (share: ShareRow): InviteV1 => ({
  id: share.id,
  name: share.name,
  owner: ownerOf(share),
  access: share.access,
  createdAt: share.created_at,
  ...(hostOf(share.server) && { server: hostOf(share.server)! }),
  ...(share.kind === 'library' && { kind: 'library' as const }),
})

/** What the account's devices hear an accepted share as: an album, or a partner's library. */
const entityOf = (share: Pick<ShareRow, 'kind' | 'accepted_at'>) => (share.accepted_at === null ? 'invite' : share.kind === 'library' ? 'partner' : 'remote_share')

/** The account's own share, by its id here: an invitation, or once accepted, an album or a library. */
function ownShare(db: Db, viewer: Viewer, id: string, accepted: boolean, kind?: ShareKind): ShareRow {
  const share = loadShare(db, id)
  if (!share || share.user_id !== viewer.userId || (share.accepted_at !== null) !== accepted || (kind && share.kind !== kind)) {
    throw new HttpError(404, !accepted ? 'no such invitation' : kind === 'library' ? "that library isn't shared with you" : 'no such album')
  }
  return share
}

/** Whether an id here is an album on another server shared with the account. */
export const isRemoteShare = (db: Db, viewer: Viewer, id: string) => {
  const share = loadShare(db, id)
  return share?.user_id === viewer.userId && share.accepted_at !== null && share.kind === 'album'
}

/**
 * Another server's account shares an album with one here. The invitation must come from the server
 * the sender's own domain names. Someone the account accepted before is accepted again at once;
 * someone it blocked is never heard.
 */
export function receiveInvite(fed: Federation, db: Db, dataDir: string, signer: Verified, invite: FederatedInvite): Promise<void> {
  return receive(fed, db, dataDir, signer, invite, { kind: 'album', name: invite.album.name, access: invite.access, since: null })
}

/**
 * Another server's account shares its whole library with one here, as `receiveInvite` an album. A
 * person's library is shared once: a new grant for it, as after their database was rebuilt without
 * its folder, takes the place of the one before.
 */
export function receivePartnerInvite(fed: Federation, db: Db, dataDir: string, signer: Verified, invite: FederatedPartnerInvite): Promise<void> {
  return receive(fed, db, dataDir, signer, invite, { kind: 'library', name: invite.from.name, access: 'view', since: invite.since })
}

async function receive(
  fed: Federation,
  db: Db,
  dataDir: string,
  signer: Verified,
  invite: { grant: string; from: { address: string }; to: string },
  shared: { kind: ShareKind; name: string; access: PersonAccess; since: string | null },
): Promise<void> {
  const account = fed.localAccount(invite.to)
  if (!account) throw new HttpError(404, 'there is no such account here')
  const from = await fed.discover(invite.from.address)
  if (from.server !== signer.server || from.instance !== signer.instance) throw new HttpError(403, `${invite.from.address} is not on the server that sent this`)
  const replaced = db.transaction(() => {
    const personId = rememberPerson(db, from)
    const contact = db.prepare('SELECT state FROM remote_contact WHERE user_id = ? AND person_id = ?').get(account.id, personId) as
      | { state: 'accepted' | 'blocked' }
      | undefined
    if (contact?.state === 'blocked') return []
    const now = Date.now()
    const existing = db.prepare('SELECT id, kind FROM remote_share WHERE owner_id = ? AND grant_id = ?').get(personId, invite.grant) as
      | { id: string; kind: ShareKind }
      | undefined
    if (existing && existing.kind !== shared.kind) throw new HttpError(409, 'that grant shares something else')
    const before =
      shared.kind === 'library'
        ? (db.prepare(`${SHARE} WHERE s.user_id = ? AND s.owner_id = ? AND s.kind = 'library' AND s.grant_id != ?`).all(account.id, personId, invite.grant) as ShareRow[])
        : []
    for (const share of before) drop(db, share)
    const id = existing?.id ?? uuidv7()
    if (existing) {
      db.prepare('UPDATE remote_share SET name = ?, access = ?, since = ?, updated_at = ? WHERE id = ?').run(shared.name, shared.access, shared.since, now, id)
    } else {
      db.prepare(
        'INSERT INTO remote_share (id, user_id, owner_id, grant_id, kind, name, access, since, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(id, account.id, personId, invite.grant, shared.kind, shared.name, shared.access, shared.since, now, now)
    }
    const share = loadShare(db, id)!
    if (contact?.state === 'accepted' && share.accepted_at === null) accept(db, share, account)
    else recordChangeFor(db, [libraryOf(db, account.id)], id, 'upsert', entityOf(share))
    return before.map((b) => b.id)
  })()
  for (const id of replaced) forgetShare(dataDir, id)
}

function accept(db: Db, share: ShareRow, user: Pick<User, 'id' | 'name'>): void {
  const now = Date.now()
  db.prepare('UPDATE remote_share SET accepted_at = ?, updated_at = ? WHERE id = ?').run(now, now, share.id)
  db.prepare(
    `INSERT INTO remote_contact (user_id, person_id, state) VALUES (?, ?, 'accepted')
     ON CONFLICT (user_id, person_id) DO UPDATE SET state = 'accepted'`,
  ).run(user.id, share.owner_id)
  sendLater(db, share.server, 'POST', federation.accept(share.grant_id), { address: ownAddress(db, user) }, share.id)
  const lib = [libraryOf(db, user.id)]
  recordChangeFor(db, lib, share.id, 'delete', 'invite')
  recordChangeFor(db, lib, share.id, 'upsert', entityOf({ ...share, accepted_at: now }))
}

/**
 * The album's server took the account in through a link: the share is accepted on both sides
 * already, so nothing more is sent, and the account's own asking is its answer to that person,
 * whatever it said before. Returns the share, to be read.
 */
export async function receiveJoined(fed: Federation, db: Db, user: User, at: { server: string; instance: string }, joined: FederatedJoined): Promise<string> {
  const from = await fed.discover(joined.from.address)
  if (from.server !== at.server || from.instance !== at.instance) throw new HttpError(502, `${joined.from.address} is not on the server the link is from`)
  return db.transaction(() => {
    const personId = rememberPerson(db, from)
    const now = Date.now()
    const existing = db.prepare('SELECT id, user_id, accepted_at FROM remote_share WHERE owner_id = ? AND grant_id = ?').get(personId, joined.grant) as
      | { id: string; user_id: string; accepted_at: number | null }
      | undefined
    if (existing && existing.user_id !== user.id) throw new HttpError(502, 'the album’s server gave this account a grant that is someone else’s here')
    const id = existing?.id ?? uuidv7()
    if (existing) {
      db.prepare('UPDATE remote_share SET name = ?, access = ?, accepted_at = coalesce(accepted_at, ?), updated_at = ? WHERE id = ?').run(
        joined.album.name,
        joined.access,
        now,
        now,
        id,
      )
    } else {
      db.prepare(
        'INSERT INTO remote_share (id, user_id, owner_id, grant_id, name, access, accepted_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(id, user.id, personId, joined.grant, joined.album.name, joined.access, now, now, now)
    }
    db.prepare(
      `INSERT INTO remote_contact (user_id, person_id, state) VALUES (?, ?, 'accepted')
       ON CONFLICT (user_id, person_id) DO UPDATE SET state = 'accepted'`,
    ).run(user.id, personId)
    const lib = [libraryOf(db, user.id)]
    if (existing && existing.accepted_at === null) recordChangeFor(db, lib, id, 'delete', 'invite')
    recordChangeFor(db, lib, id, 'upsert', 'remote_share')
    return id
  })()
}

/**
 * The account accepts an invitation: its album, or its library, arrives once its server has heard,
 * and what that person shares later arrives accepted.
 */
export function acceptInvite(db: Db, user: User, viewer: Viewer, id: string): AlbumV1 | PartnerV1 {
  return db.transaction(() => {
    const share = ownShare(db, viewer, id, false)
    accept(db, share, user)
    return share.kind === 'library' ? remotePartnerFor(db, viewer, id)! : remoteAlbumFor(db, viewer, id)!
  })()
}

/** The account declines an invitation, and with `block`, anything more from that person. Returns the server it came from. */
export function declineInvite(db: Db, viewer: Viewer, id: string, block: boolean): string {
  return db.transaction(() => {
    const share = ownShare(db, viewer, id, false)
    db.prepare('DELETE FROM remote_share WHERE id = ?').run(id)
    if (block) {
      db.prepare(
        `INSERT INTO remote_contact (user_id, person_id, state) VALUES (?, ?, 'blocked')
         ON CONFLICT (user_id, person_id) DO UPDATE SET state = 'blocked'`,
      ).run(viewer.userId, share.owner_id)
    }
    sendLater(db, share.server, 'DELETE', federation.grant(share.grant_id))
    recordChangeFor(db, [libraryOf(db, viewer.userId)], id, 'delete', 'invite')
    return share.server
  })()
}

/** Takes a share and everything read for it away from the account's devices. */
function drop(db: Db, share: ShareRow): void {
  const lib = [libraryOf(db, share.user_id)]
  for (const { id } of db.prepare('SELECT id FROM remote_asset WHERE share_id = ?').all(share.id) as { id: string }[]) {
    recordChangeFor(db, lib, id, 'delete', 'remote_asset')
  }
  db.prepare('DELETE FROM remote_share WHERE id = ?').run(share.id)
  recordChangeFor(db, lib, share.id, 'delete', entityOf(share))
}

const cacheDir = (dataDir: string, shareId: string) => join(dataDir, 'remote', shareId)

/** What was kept of a share's photos, once the share is gone. */
export const forgetShare = (dataDir: string, shareId: string) => rmSync(cacheDir(dataDir, shareId), { recursive: true, force: true })

/**
 * Takes every album and invitation from a server an admin blocked away from the accounts here,
 * without a word to it, inside the caller's transaction. Returns the shares, whose kept photos go
 * once it commits.
 */
export function dropSharesFrom(db: Db, blocked: (server: string) => boolean): string[] {
  const shares = (db.prepare(SHARE).all() as ShareRow[]).filter((share) => blocked(share.server))
  for (const share of shares) drop(db, share)
  return shares.map((share) => share.id)
}

/** The account leaves an album shared from another server, or stops seeing a library; its server is told. */
export function leaveShare(db: Db, dataDir: string, viewer: Viewer, id: string, kind: ShareKind = 'album'): void {
  db.transaction(() => {
    const share = ownShare(db, viewer, id, true, kind)
    drop(db, share)
    sendLater(db, share.server, 'DELETE', federation.grant(share.grant_id))
  })()
  forgetShare(dataDir, id)
}

/** The shares a grant names, as its own server, and only that server, may name them. */
const sharesOf = (db: Db, signer: Verified, grants: string[]) =>
  db
    .prepare(`${SHARE} WHERE s.grant_id IN (SELECT value FROM json_each(?)) AND p.server = ? AND p.instance = ?`)
    .all(JSON.stringify(grants), signer.server, signer.instance) as ShareRow[]

/** The album's owner took the account out of it, or took the invitation back. */
export function receiveRevoked(db: Db, dataDir: string, signer: Verified, grant: string): void {
  const shares = db.transaction(() => {
    const found = sharesOf(db, signer, [grant])
    for (const share of found) drop(db, share)
    return found
  })()
  for (const share of shares) forgetShare(dataDir, share.id)
}

/** Albums changed on the server that sent the ping: each accepted one is read again. */
export function receivePing(db: Db, signer: Verified, grants: string[], enqueue: (kind: JobKind, id: string) => void): void {
  for (const share of sharesOf(db, signer, grants)) if (share.accepted_at !== null) enqueue('pull', share.id)
}

/** Shares whose albums and libraries are read on a timer as well as on pings, since a ping may never arrive. */
export const acceptedShares = (db: Db) => (db.prepare('SELECT id FROM remote_share WHERE accepted_at IS NOT NULL').all() as { id: string }[]).map((r) => r.id)

/** A photo from another server, as this server keeps it: the owner's own marks gone, only its file name. */
function sanitize(asset: AssetV1): AssetV1 {
  const { partner: _, ...rest } = asset
  return { ...rest, favorite: false, archived: false, rating: null, edited: false, albumOnly: true, shared: true, path: asset.path.split('/').pop() ?? '' }
}

/**
 * Applies what the album's server sent; true when it asked to be read again from the start. `unread`
 * says the page held something this build couldn't read, a newer server's, and the share remembers
 * which build left it.
 */
function apply(db: Db, shareId: string, events: FeedEvent[], unread: boolean): { again: boolean; stale: string[]; gone: boolean } {
  return db.transaction(() => {
    const share = loadShare(db, shareId)
    if (!share?.accepted_at) return { again: false, stale: [], gone: true }
    if (unread) db.prepare('UPDATE remote_share SET unread = ? WHERE id = ?').run(BUILD, shareId)
    const lib = [libraryOf(db, share.user_id)]
    const stale: string[] = []
    let cursor = share.cursor
    let changed = false
    const find = db.prepare('SELECT id, data FROM remote_asset WHERE share_id = ? AND origin_id = ?')
    for (const event of events) {
      if (event.type === 'ResetRequiredV1') {
        for (const { id } of db.prepare('SELECT id FROM remote_asset WHERE share_id = ?').all(shareId) as { id: string }[]) {
          recordChangeFor(db, lib, id, 'delete', 'remote_asset')
          stale.push(id)
        }
        db.prepare('DELETE FROM remote_asset WHERE share_id = ?').run(shareId)
        db.prepare("UPDATE remote_share SET cursor = '0', updated_at = ? WHERE id = ?").run(Date.now(), shareId)
        return { again: true, stale, gone: false }
      }
      if (event.type === 'AlbumDeleteV1' || event.type === 'PartnerDeleteV1') {
        drop(db, share)
        return { again: false, stale, gone: true }
      }
      if (event.type === 'PartnerV1') {
        if (share.kind !== 'library') continue
        db.prepare('UPDATE remote_share SET name = ?, since = ?, updated_at = ? WHERE id = ?').run(event.data.person.name, event.data.since, Date.now(), shareId)
        recordChangeFor(db, lib, shareId, 'upsert', 'partner')
      } else if (event.type === 'AlbumV1') {
        if (share.kind !== 'album') continue
        db.prepare('UPDATE remote_share SET album = ?, name = ?, access = ?, updated_at = ? WHERE id = ?').run(
          JSON.stringify(event.data),
          event.data.name,
          event.data.access ?? share.access,
          Date.now(),
          shareId,
        )
        changed = true
      } else if (event.type === 'AssetV1') {
        const was = find.get(shareId, event.data.id) as { id: string; data: string } | undefined
        const id = was?.id ?? uuidv7()
        const data = JSON.stringify(sanitize(event.data))
        if (was) {
          if ((JSON.parse(was.data) as AssetV1).updatedAt !== event.data.updatedAt) stale.push(id)
          db.prepare('UPDATE remote_asset SET data = ? WHERE id = ?').run(data, id)
        } else db.prepare('INSERT INTO remote_asset (id, share_id, origin_id, data) VALUES (?, ?, ?, ?)').run(id, shareId, event.data.id, data)
        // A rebuilt database there gives its photos new ids: a photo the account added is still the
        // one with its bytes.
        db.prepare(
          `UPDATE remote_contribution SET origin_id = ? WHERE share_id = ? AND origin_id IS NOT NULL AND origin_id != ?
           AND asset_id IN (SELECT id FROM asset WHERE library_id = ? AND checksum = ?)`,
        ).run(event.data.id, shareId, event.data.id, lib[0], event.data.checksum)
        recordChangeFor(db, lib, id, 'upsert', 'remote_asset')
        changed = true
      } else if (event.type === 'AssetDeleteV1') {
        const was = find.get(shareId, event.data.id) as { id: string } | undefined
        if (was) {
          db.prepare('DELETE FROM remote_asset WHERE id = ?').run(was.id)
          recordChangeFor(db, lib, was.id, 'delete', 'remote_asset')
          stale.push(was.id)
          changed = true
        }
      } else if (event.type === 'CursorV1') cursor = event.cursor
    }
    db.prepare('UPDATE remote_share SET cursor = ? WHERE id = ?').run(cursor, shareId)
    if (changed && share.kind === 'album') recordChangeFor(db, lib, shareId, 'upsert', 'remote_share')
    return { again: false, stale, gone: false }
  })()
}

/**
 * The 'pull' job: reads a share's album or library from its server, from the cursor, exactly as a
 * phone reads its own feed. A server that no longer knows the grant took it away, if it is Imagery
 * that says so.
 */
export async function pull(fed: Federation, db: Db, dataDir: string, shareId: string): Promise<void> {
  if (!fed.enabled()) return
  // What another build of this server left unread, this one may read: from the start, which brings
  // every photo again and takes none away.
  db.prepare("UPDATE remote_share SET cursor = '0', unread = NULL WHERE id = ? AND unread IS NOT NULL AND unread != ?").run(shareId, BUILD)
  for (let round = 0; round < PULL_ROUNDS; round++) {
    const share = loadShare(db, shareId)
    if (!share?.accepted_at) return
    const res = await fed.request(`${share.server}${federation.feed(share.grant_id)}?cursor=${encodeURIComponent(share.cursor)}`, 'GET')
    if (res.status === 404 || res.status === 410) {
      await res.body?.cancel()
      if (!(await fed.answersAt(share.server))) throw new Error(`${share.server} answered ${res.status}, but not as Imagery`)
      db.transaction(() => {
        const fresh = loadShare(db, shareId)
        if (fresh) drop(db, fresh)
      })()
      forgetShare(dataDir, shareId)
      return
    }
    if (!res.ok) throw new Error(`${share.server} answered ${res.status}`)
    const read = await readPages(res, (events, unread) => {
      const done = apply(db, shareId, events, unread)
      if (done.gone) forgetShare(dataDir, shareId)
      else for (const id of done.stale) forget(dataDir, shareId, id)
      return done.gone ? 'gone' : done.again ? 'again' : null
    })
    if (read === 'done' || read === 'gone') return
  }
}

/** Requests one pull makes at most: a library's first read can take several. */
const PULL_ROUNDS = 20

/** What one request of a pull reads before it asks again from the last cursor. */
const FEED_MAX_BYTES = 256 * 1024 * 1024

/** More than any line of a feed: a server sending more is not to be read to the end. */
const LINE_MAX_BYTES = 16 * 1024 * 1024

/**
 * Reads a feed as it arrives, handing `take` each page as its cursor comes, so what was read is kept
 * however long the feed runs. Past `FEED_MAX_BYTES` it stops, for the next request to go on from the
 * last cursor; `take` stops it too, when what it applied says so.
 */
async function readPages(res: Response, take: (events: FeedEvent[], unread: boolean) => 'gone' | 'again' | null): Promise<'done' | 'more' | 'gone' | 'again'> {
  const reader = res.body?.getReader()
  if (!reader) return 'done'
  const decoder = new TextDecoder()
  let pending = ''
  let page: FeedEvent[] = []
  let unread = false
  const read = (line: string) => {
    const event = readFeedLine(line)
    if (event) page.push(event)
    else unread = true
    return event
  }
  let size = 0
  let pages = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    size += value.length
    pending += decoder.decode(value, { stream: true })
    const lines = pending.split('\n')
    pending = lines.pop()!
    if (size > FEED_MAX_BYTES || pending.length > LINE_MAX_BYTES) {
      await reader.cancel()
      if (pages === 0 || pending.length > LINE_MAX_BYTES) throw new Error('the server sent more than any page of a feed holds')
      return 'more'
    }
    for (const line of lines) {
      if (!line) continue
      const event = read(line)
      if (event?.type !== 'CursorV1' && event?.type !== 'ResetRequiredV1') continue
      const said = take(page, unread)
      page = []
      unread = false
      pages++
      if (said) {
        await reader.cancel()
        return said
      }
    }
  }
  pending += decoder.decode()
  if (pending) read(pending)
  return ((page.length || unread) && take(page, unread)) || 'done'
}

/** A response's body as text, refused past `max` bytes: any server can send anything. */
export async function capped(res: Response, max: number): Promise<string> {
  const reader = res.body?.getReader()
  if (!reader) return ''
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    size += value.length
    if (size > max) {
      await reader.cancel()
      throw new Error('the server sent more than this server reads from it')
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * The type an original from another server is served as: a photo or a video, as its server said,
 * and otherwise bytes to download. Never a page or a drawing that can carry a script.
 */
function servedAs(mime: string): string {
  return /^(image\/(?!svg)[\w.+-]+|video\/[\w.+-]+)$/.test(mime) ? mime : 'application/octet-stream'
}

const KINDS = ['thumbnail', 'preview'] as const

function forget(dataDir: string, shareId: string, id: string): void {
  for (const kind of KINDS) rmSync(join(cacheDir(dataDir, shareId), `${id}.${kind}.webp`), { force: true })
}

interface RemoteAssetRow {
  id: string
  share_id: string
  origin_id: string
  data: string
}

function remoteAssetRow(db: Db, viewer: Viewer, id: string): (RemoteAssetRow & ShareRow & { asset_id: string }) | undefined {
  return cached(
    db,
    `SELECT a.id AS asset_id, a.origin_id, a.data, s.*, p.address, p.name AS owner_name, p.server, p.instance
     FROM remote_asset a JOIN remote_share s ON s.id = a.share_id JOIN remote_person p ON p.id = s.owner_id
     WHERE a.id = ? AND s.user_id = ? AND s.accepted_at IS NOT NULL`,
  ).get(id, viewer.userId) as (RemoteAssetRow & ShareRow & { asset_id: string }) | undefined
}

const assetOf = (row: { id: string; share_id: string; data: string }): AssetV1 => ({ ...(JSON.parse(row.data) as AssetV1), id: row.id, libraryId: row.share_id })

/**
 * A photo from an album on another server, as the account's devices are shown it; from a library, a
 * partner's photo, in the account's Photos where it chose.
 */
export function remoteAssetFor(db: Db, viewer: Viewer, id: string): AssetV1 | null {
  const row = remoteAssetRow(db, viewer, id)
  if (!row) return null
  const asset = assetOf({ id: row.asset_id, share_id: row.id, data: row.data })
  return row.kind === 'library' ? { ...asset, albumOnly: row.in_photos !== 1, partner: true } : asset
}

function photosOf(db: Db, shareId: string): AssetV1[] {
  return (db.prepare('SELECT id, share_id, data FROM remote_asset WHERE share_id = ?').all(shareId) as RemoteAssetRow[]).map(assetOf)
}

const originAlbum = (share: ShareRow) => (share.album ? (JSON.parse(share.album) as AlbumV1) : null)

/**
 * The album as the account's devices are shown it: the photos by this server's ids, and a photo the
 * account added as its own photo here, by its own id, from the moment it is added, while it has it.
 */
function albumOf(db: Db, share: ShareRow): AlbumV1 {
  const origin = originAlbum(share)
  const ids = new Map(
    (db.prepare('SELECT id, origin_id FROM remote_asset WHERE share_id = ?').all(share.id) as { id: string; origin_id: string }[]).map((r) => [r.origin_id, r.id]),
  )
  const added = db
    .prepare(
      `SELECT c.asset_id, c.origin_id FROM remote_contribution c JOIN asset a ON a.id = c.asset_id AND a.deleted_at IS NULL
       WHERE c.share_id = ? ORDER BY c.added_at, c.rowid`,
    )
    .all(share.id) as { asset_id: string; origin_id: string | null }[]
  for (const c of added) if (c.origin_id) ids.set(c.origin_id, c.asset_id)
  const sending = added.filter((c) => c.origin_id === null).map((c) => c.asset_id)
  const me = (db.prepare('SELECT name FROM user WHERE id = ?').get(share.user_id) as { name: string }).name
  const addedBy = [
    ...Object.entries(origin?.addedBy ?? {}).flatMap(([originId, who]) => (ids.has(originId) ? [[ids.get(originId)!, who] as const] : [])),
    ...sending.map((id) => [id, me] as const),
  ]
  const refused = db.prepare('SELECT count(*) AS count, max(at) AS at FROM remote_refusal WHERE share_id = ?').get(share.id) as { count: number; at: number | null }
  const lastReason = refused.count ? (db.prepare('SELECT reason FROM remote_refusal WHERE share_id = ? ORDER BY at DESC LIMIT 1').get(share.id) as { reason: string }) : null
  return {
    id: share.id,
    libraryId: share.id,
    name: share.name,
    assetIds: [...(origin?.assetIds ?? []).flatMap((id) => (ids.has(id) ? [ids.get(id)!] : [])), ...sending],
    coverId: (origin?.coverId && ids.get(origin.coverId)) || null,
    createdAt: share.created_at,
    updatedAt: share.updated_at,
    owner: ownerOf(share),
    access: share.access,
    ...(addedBy.length && { addedBy: Object.fromEntries(addedBy) }),
    ...(lastReason && { refused: { count: refused.count, reason: lastReason.reason, at: refused.at! } }),
  }
}

/** The account has read why its photos were refused: the album stops saying so. */
export function dismissRefusals(db: Db, viewer: Viewer, id: string): void {
  db.transaction(() => {
    const share = ownShare(db, viewer, id, true, 'album')
    if (db.prepare('DELETE FROM remote_refusal WHERE share_id = ?').run(share.id).changes) {
      recordChangeFor(db, [libraryOf(db, share.user_id)], share.id, 'upsert', 'remote_share')
    }
  })()
}

/** An accepted album from another server, as the account's devices are shown it. */
export function remoteAlbumFor(db: Db, viewer: Viewer, id: string): AlbumV1 | null {
  const share = loadShare(db, id)
  return share?.user_id === viewer.userId && share.accepted_at !== null && share.kind === 'album' ? albumOf(db, share) : null
}

/** An invitation as the account's devices are shown it. */
export function inviteFor(db: Db, viewer: Viewer, id: string): InviteV1 | null {
  const share = loadShare(db, id)
  if (share?.user_id !== viewer.userId || share.accepted_at !== null) return null
  return inviteOf(share)
}

const newestFirst = (a: AssetV1, b: AssetV1) => (a.takenLocal === b.takenLocal ? b.id.localeCompare(a.id) : b.takenLocal.localeCompare(a.takenLocal))

/** The photos an album from another server shows, newest first: its server's, and the account's own it added. */
function shownIn(db: Db, viewer: Viewer, album: AlbumV1): AssetV1[] {
  const remote = new Map(photosOf(db, album.id).map((a) => [a.id, a]))
  return album.assetIds
    .flatMap((id) => {
      const copy = remote.get(id)
      if (copy) return [copy]
      const own = loadAsset(db, id)
      const shown = own && own.deletedAt === null ? assetFor(db, viewer, own) : null
      return shown ? [shown] : []
    })
    .sort(newestFirst)
}

/** An accepted album from another server and its photos, newest first. */
export function remoteAlbumDetail(db: Db, viewer: Viewer, id: string): { album: AlbumV1; assets: AssetV1[] } | null {
  const album = remoteAlbumFor(db, viewer, id)
  return album ? { album, assets: shownIn(db, viewer, album) } : null
}

/** The account's albums from other servers, and the invitations waiting for an answer. */
export function remoteShares(db: Db, viewer: Viewer): { shared: AlbumSummary[]; invites: InviteV1[] } {
  const rows = db.prepare(`${SHARE} WHERE s.user_id = ? ORDER BY s.updated_at DESC`).all(viewer.userId) as ShareRow[]
  const shared: AlbumSummary[] = []
  const invites: InviteV1[] = []
  for (const share of rows) {
    if (share.accepted_at === null) {
      invites.push(inviteOf(share))
      continue
    }
    if (share.kind !== 'album') continue
    const album = albumOf(db, share)
    const shown = shownIn(db, viewer, album)
    const newest = shown[0]
    shared.push({
      id: share.id,
      name: share.name,
      count: shown.length,
      coverId: album.coverId ?? newest?.id ?? null,
      updatedAt: share.updated_at,
      owner: share.owner_name,
      access: share.access,
    })
  }
  return { shared, invites }
}

/** A library from another server as the account's devices are shown it: a partner's, theirs. */
function partnerOf(share: ShareRow): PartnerV1 {
  return { id: share.id, library: 'theirs', libraryId: share.id, person: ownerOf(share), since: share.since, inPhotos: share.in_photos === 1 }
}

/** An accepted library from another server, as the account's devices are shown it. */
export function remotePartnerFor(db: Db, viewer: Viewer, id: string): PartnerV1 | null {
  const share = loadShare(db, id)
  return share?.user_id === viewer.userId && share.accepted_at !== null && share.kind === 'library' ? partnerOf(share) : null
}

/** The libraries from other servers shared with the account, with what each holds for a card. */
export function remoteLibraries(db: Db, viewer: Viewer): PartnerLibrary[] {
  const rows = db.prepare(`${SHARE} WHERE s.user_id = ? AND s.kind = 'library' AND s.accepted_at IS NOT NULL ORDER BY s.created_at, s.rowid`).all(viewer.userId) as ShareRow[]
  return rows.map((share) => {
    const held = db
      .prepare(
        `SELECT count(*) AS count, (SELECT id FROM remote_asset WHERE share_id = @id ORDER BY taken_local DESC, id DESC LIMIT 1) AS cover
         FROM remote_asset WHERE share_id = @id`,
      )
      .get({ id: share.id }) as { count: number; cover: string | null }
    return { ...partnerOf(share), count: held.count, coverId: held.cover }
  })
}

/** The account's library from someone on another server, by the id it knows them by. */
export function libraryShareOf(db: Db, viewer: Viewer, personId: string): string | null {
  const row = db
    .prepare("SELECT id FROM remote_share WHERE user_id = ? AND owner_id = ? AND kind = 'library' AND accepted_at IS NOT NULL")
    .get(viewer.userId, personId) as { id: string } | undefined
  return row?.id ?? null
}

/** The libraries from other servers the account has in its Photos. */
export const librariesInPhotos = (db: Db, viewer: Viewer) =>
  (
    db.prepare("SELECT id FROM remote_share WHERE user_id = ? AND kind = 'library' AND accepted_at IS NOT NULL AND in_photos = 1").all(viewer.userId) as {
      id: string
    }[]
  ).map((r) => r.id)

/** Puts a library from another server in the account's Photos, or keeps it on its own page: its photos are sent again as they are now shown. */
export function setLibraryView(db: Db, viewer: Viewer, id: string, inPhotos: boolean): PartnerV1 {
  return db.transaction(() => {
    const share = ownShare(db, viewer, id, true, 'library')
    if ((share.in_photos === 1) !== inPhotos) {
      db.prepare('UPDATE remote_share SET in_photos = ?, updated_at = ? WHERE id = ?').run(inPhotos ? 1 : 0, Date.now(), id)
      const lib = [libraryOf(db, share.user_id)]
      for (const { id: assetId } of db.prepare('SELECT id FROM remote_asset WHERE share_id = ?').all(id) as { id: string }[]) {
        recordChangeFor(db, lib, assetId, 'upsert', 'remote_asset')
      }
      recordChangeFor(db, lib, id, 'upsert', 'partner')
    }
    return remotePartnerFor(db, viewer, id)!
  })()
}

/** A row of a library from another server, for the lists the server answers itself: its timeline, map and search. */
export interface RemoteRow {
  id: string
  share_id: string
  data: string
}

/** The photos of these shares that the account's devices hold, newest first, each with the day it was taken for a range. */
export function remoteRows(db: Db, shareIds: string[], from?: string, to?: string): RemoteRow[] {
  if (!shareIds.length) return []
  const range = from !== undefined ? 'AND taken_local >= ? AND taken_local < ?' : ''
  return db
    .prepare(
      `SELECT id, share_id, data FROM remote_asset WHERE share_id IN (SELECT value FROM json_each(?)) ${range} ORDER BY taken_local DESC, id DESC`,
    )
    .all(JSON.stringify(shareIds), ...(from !== undefined ? [from, to] : [])) as RemoteRow[]
}

/** Whose each share is, by its owner's name. */
export const shareOwnerName = (db: Db, shareId: string) =>
  (db.prepare('SELECT p.name FROM remote_share s JOIN remote_person p ON p.id = s.owner_id WHERE s.id = ?').get(shareId) as { name: string } | undefined)?.name

export type RemoteMediaKind = 'thumbnail' | 'preview' | 'original' | 'paired-video'

/**
 * A photo from another server, fetched from it as this server: its small copies kept here once
 * fetched, an original handed on as it comes, in the ranges a player asks for. Null when the id is
 * not one of the account's photos from another server.
 */
export async function remoteMedia(fed: Federation, db: Db, dataDir: string, viewer: Viewer, id: string, kind: RemoteMediaKind, range?: string): Promise<Response | null> {
  const row = remoteAssetRow(db, viewer, id)
  if (!row) return null
  const url = `${row.server}${federation.asset(row.grant_id, row.origin_id, kind)}`
  if (kind === 'thumbnail' || kind === 'preview') {
    // Kept by what it was drawn from, so an edit made on its server since is fetched and not the picture from before.
    const { version, checksum } = JSON.parse(row.data) as AssetV1
    const file = join(cacheDir(dataDir, row.id), `${row.asset_id}.${version ?? checksum.slice(0, 12)}.${kind}.webp`)
    const headers = { 'content-type': 'image/webp', 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' }
    if (existsSync(file)) return new Response(readFileSync(file), { headers })
    const res = await fed.request(url, 'GET').catch(() => null)
    if (!res?.ok) {
      await res?.body?.cancel()
      throw new HttpError(res?.status === 404 ? 404 : 502, `couldn’t get the photo from ${new URL(row.server).host}`)
    }
    const bytes = new Uint8Array(await res.arrayBuffer())
    mkdirSync(cacheDir(dataDir, row.id), { recursive: true })
    writeFileSync(file, bytes)
    return new Response(bytes, { headers })
  }
  const res = await fed.request(url, 'GET', undefined, range ? { range } : {}).catch(() => null)
  if (!res || (!res.ok && res.status !== 416)) {
    await res?.body?.cancel()
    throw new HttpError(res?.status === 404 ? 404 : 502, `couldn’t get the photo from ${new URL(row.server).host}`)
  }
  const asset = JSON.parse(row.data) as AssetV1
  const headers = new Headers({
    'content-type': kind === 'paired-video' ? 'video/quicktime' : servedAs(asset.mime),
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; sandbox",
    'cache-control': 'private, no-cache',
  })
  for (const name of ['content-length', 'content-range', 'accept-ranges']) {
    const value = res.headers.get(name)
    if (value) headers.set(name, value)
  }
  return new Response(res.body, { status: res.status, headers })
}

/**
 * An album op on an album from another server, inside `applyOps`' transaction: where the account
 * may add, it adds photos of its own, which the 'contribute' job sends, and takes out the ones it
 * added; anything else is the owner's. Returns why it was refused, or null.
 */
export function applyRemoteAlbumOp(db: Db, viewer: Viewer, op: AlbumOp, enqueue: (kind: JobKind, id: string) => void): string | null {
  const share = ownShare(db, viewer, op.albumId, true, 'album')
  if (share.access !== 'add' || (op.type !== 'AddToAlbum' && op.type !== 'RemoveFromAlbum')) return "only the album's owner can do that"
  const ids = JSON.stringify([...new Set(op.assetIds)])
  if (op.type === 'AddToAlbum') {
    const own = db.prepare('SELECT id FROM asset WHERE id IN (SELECT value FROM json_each(?)) AND library_id = ? AND deleted_at IS NULL').all(ids, viewer.own)
    if (own.length !== new Set(op.assetIds).size) return 'only a photo of your own can be added to an album on another server'
    // A photo added again after its owner took it out is sent again.
    const listed = JSON.stringify(originAlbum(share)?.assetIds ?? [])
    const add = db.prepare(
      `INSERT INTO remote_contribution (share_id, asset_id, added_at) VALUES (?, ?, ?)
       ON CONFLICT (share_id, asset_id) DO UPDATE SET origin_id = NULL, added_at = excluded.added_at
       WHERE origin_id IS NOT NULL AND origin_id NOT IN (SELECT value FROM json_each(?))`,
    )
    for (const { id } of own as { id: string }[]) add.run(share.id, id, Date.now(), listed)
    db.prepare('DELETE FROM remote_refusal WHERE share_id = ? AND asset_id IN (SELECT value FROM json_each(?))').run(share.id, ids)
    enqueue('contribute', share.id)
  } else {
    const wanted = db
      .prepare(
        `SELECT c.asset_id, c.origin_id FROM remote_contribution c
         WHERE c.share_id = ? AND (c.asset_id IN (SELECT value FROM json_each(?))
           OR c.origin_id IN (SELECT r.origin_id FROM remote_asset r WHERE r.share_id = c.share_id AND r.id IN (SELECT value FROM json_each(?))))`,
      )
      .all(share.id, ids, ids) as { asset_id: string; origin_id: string | null }[]
    const covered = new Set(wanted.map((c) => c.asset_id))
    const copies = db.prepare('SELECT id, origin_id FROM remote_asset WHERE share_id = ? AND id IN (SELECT value FROM json_each(?))').all(share.id, ids) as {
      id: string
      origin_id: string
    }[]
    for (const c of copies) if (wanted.some((w) => w.origin_id === c.origin_id)) covered.add(c.id)
    if ((JSON.parse(ids) as string[]).some((id) => !covered.has(id))) return 'only a photo you added can be taken out'
    for (const c of wanted) {
      db.prepare('DELETE FROM remote_contribution WHERE share_id = ? AND asset_id = ?').run(share.id, c.asset_id)
      if (c.origin_id) sendLater(db, share.server, 'DELETE', federation.contribution(share.grant_id, c.origin_id), undefined, share.id)
    }
  }
  db.prepare('UPDATE remote_share SET updated_at = ? WHERE id = ?').run(Date.now(), share.id)
  recordChangeFor(db, [viewer.own], share.id, 'upsert', 'remote_share')
  return null
}

/** Shares with photos added and not yet sent, for the timer to send again after a failure. */
export const unsentContributions = (db: Db) =>
  (db.prepare('SELECT DISTINCT share_id FROM remote_contribution WHERE origin_id IS NULL').all() as { share_id: string }[]).map((r) => r.share_id)

/** An answer from the album's server that asking again won't change. */
const final = (status: number) => status >= 400 && status < 500 && status !== 408 && status !== 429

const GiB = 1024 ** 3
const amount = (bytes: number) => (bytes >= GiB ? `${Math.round((bytes / GiB) * 10) / 10} GB` : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`)

/**
 * Why the album's server refused a photo for good, as the account is told it: one of its limits in
 * our own words, else what it said, as plain text and not much of it, since any server can say anything.
 */
function refusalReason(share: ShareRow, status: number, body: string): string {
  const host = new URL(share.server).host
  let parsed: FederatedRefusal | null = null
  try {
    parsed = FederatedRefusal.parse(JSON.parse(body))
  } catch {}
  const max = parsed?.max ?? 0
  switch (parsed?.limit) {
    case 'file':
      return `${share.owner_name}’s server takes files of up to ${amount(max)}`
    case 'photos':
      return `${share.owner_name}’s server takes up to ${max.toLocaleString('en')} ${max === 1 ? 'photo' : 'photos'} from each person in an album`
    case 'bytes':
      return `${share.owner_name}’s server takes up to ${amount(max)} from each person in an album`
    case 'server':
      return `${host} takes up to ${amount(max)} from everyone on this server`
  }
  const said = parsed?.error.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim().slice(0, 200)
  return said ? `${host} refused it: ${said}` : `${host} refused it (${status})`
}

/**
 * The 'contribute' job: sends each photo the account added to a share's album, original and a Live
 * Photo's video, to the album's server in parts as a phone uploads to its own, then has the album
 * read again. One that server refuses for good leaves the album here too.
 */
export async function contribute(fed: Federation, db: Db, root: string, shareId: string, thenPull: () => void): Promise<void> {
  if (!fed.enabled()) return
  let sent = false
  // With a reason, the album tells the account so; without one the photo itself is gone.
  const giveUp = (assetId: string, reason?: string) =>
    db.transaction(() => {
      if (db.prepare('DELETE FROM remote_contribution WHERE share_id = ? AND asset_id = ?').run(shareId, assetId).changes === 0) return
      const share = loadShare(db, shareId)
      if (!share) return
      if (reason) {
        db.prepare('INSERT OR REPLACE INTO remote_refusal (share_id, asset_id, reason, at) VALUES (?, ?, ?, ?)').run(shareId, assetId, reason, Date.now())
      }
      recordChangeFor(db, [libraryOf(db, share.user_id)], shareId, 'upsert', 'remote_share')
    })()
  for (;;) {
    const share = loadShare(db, shareId)
    if (!share?.accepted_at) return
    const next = db
      .prepare('SELECT asset_id FROM remote_contribution WHERE share_id = ? AND origin_id IS NULL ORDER BY added_at, rowid LIMIT 1')
      .get(shareId) as { asset_id: string } | undefined
    if (!next) break
    const asset = db.prepare('SELECT taken_local, taken_offset FROM asset WHERE id = ? AND deleted_at IS NULL').get(next.asset_id) as
      | { taken_local: string; taken_offset: number | null }
      | undefined
    const files = filesToShare(db, next.asset_id)
    if (share.access !== 'add' || !asset || files.length === 0) {
      giveUp(next.asset_id, asset && share.access !== 'add' ? `${share.owner_name} changed the album so you can only look at it` : undefined)
      continue
    }
    const paths = files.map((f) => toAbs(root, f.path))
    const request: CreateUploadRequest = { files: [] }
    for (const [i, f] of files.entries()) {
      request.files.push({ role: f.role, name: f.name, size: (await stat(paths[i]!)).size, checksum: f.checksum ?? (await sha256File(paths[i]!)) })
    }
    if (asset.taken_offset !== null) {
      request.takenAt = Date.parse(`${asset.taken_local}Z`) - asset.taken_offset * 60_000
      request.takenOffset = asset.taken_offset
    }
    let refusal: string | undefined
    const ask = async (path: string, method: string, body?: unknown) => {
      const res = await fed.request(`${share.server}${path}`, method, body)
      if (res.ok) return res
      const said = await capped(res, 4096).catch(() => '')
      if (final(res.status) && (await fed.answersAt(share.server))) {
        refusal = refusalReason(share, res.status, said)
        return null
      }
      throw new Error(`${share.server} answered ${res.status}`)
    }
    const created = await ask(federation.uploads(share.grant_id), 'POST', request)
    const upload = created && FederatedUpload.parse(await created.json())
    let originId: string | null = upload?.status === 'present' ? upload.assetId : null
    if (upload?.status === 'upload') {
      let refused = false
      for (const f of upload.files) {
        const handle = await open(paths[f.index]!, 'r')
        try {
          for (let part = 0; part < f.parts && !refused; part++) {
            const bytes = new Uint8Array(Math.min(upload.partSize, request.files[f.index]!.size - part * upload.partSize))
            await handle.read(bytes, 0, bytes.length, part * upload.partSize)
            const put = await ask(federation.uploadPart(share.grant_id, upload.uploadId, f.index, part), 'PUT', bytes)
            if (put) await put.body?.cancel()
            else refused = true
          }
        } finally {
          await handle.close()
        }
      }
      const done = refused ? null : await ask(federation.uploadComplete(share.grant_id, upload.uploadId), 'POST')
      originId = done && FederatedUploaded.parse(await done.json()).assetId
    }
    if (!originId) {
      giveUp(next.asset_id, refusal)
      continue
    }
    const uploaded = originId
    db.transaction(() => {
      const kept = db.prepare('UPDATE remote_contribution SET origin_id = ? WHERE share_id = ? AND asset_id = ?').run(uploaded, shareId, next.asset_id)
      // Taken out again while it was on its way.
      if (kept.changes === 0) sendLater(db, share.server, 'DELETE', federation.contribution(share.grant_id, uploaded), undefined, shareId)
    })()
    sent = true
  }
  if (sent) thenPull()
}

/** Far more than any one photo or video: a server sending more is not to be read to the end. */
const ORIGINAL_MAX_BYTES = 64 * 1024 ** 3

/**
 * Save to Library on a photo from an album on another server: its files fetched from that server,
 * as this server, and filed in the account's library as an upload is. Null when the id is not one
 * of the account's photos from another server.
 */
export async function saveRemote(fed: Federation, db: Db, uploads: Uploads, user: User, viewer: Viewer, id: string): Promise<{ assetId: string; already: boolean } | null> {
  const row = remoteAssetRow(db, viewer, id)
  if (!row) return null
  const asset = JSON.parse(row.data) as AssetV1
  const name = asset.path
  if (!isMedia(name)) throw new HttpError(415, `${name} isn't a photo or a video`)
  const fetchTo = (kind: 'original' | 'paired-video') => async (to: string) => {
    const res = await fed.request(`${row.server}${federation.asset(row.grant_id, row.origin_id, kind)}`, 'GET').catch(() => null)
    if (!res?.ok || !res.body) {
      await res?.body?.cancel()
      throw new HttpError(res?.status === 404 ? 404 : 502, `couldn’t get the photo from ${new URL(row.server).host}`)
    }
    let size = 0
    const limit = new Transform({
      transform(chunk: Buffer, _, done) {
        size += chunk.length
        done(size > ORIGINAL_MAX_BYTES ? new HttpError(502, 'the photo’s server sent more than any photo holds') : null, chunk)
      },
    })
    await pipeline(Readable.fromWeb(res.body as never), limit, createWriteStream(to))
  }
  const files: Parameters<Uploads['save']>[1]['files'] = [{ role: 'original', name, copy: fetchTo('original') }]
  if (asset.kind === 'live') files.push({ role: 'paired_video', name: `${name.slice(0, -extname(name).length || undefined)}.mov`, copy: fetchTo('paired-video') })
  return uploads.save(user, {
    checksum: asset.checksum,
    date: { local: asset.takenLocal, offset: asset.takenOffset, precision: asset.takenPrecision, source: 'device' },
    files,
    fromAfar: true,
  })
}

/** Where an account's albums from other servers are kept in the folder, a file per account. */
export const REMOTE_DIR = `${META_DIR}/remote`

interface RemotePersonEntry {
  address: string
  name: string
  server: string
  instance: string
}

/** The file an account's albums and libraries from other servers are kept in, enough to read them again after a rebuild. */
interface RemoteFile {
  imagery: 'remote'
  version: 1
  shares: {
    owner: RemotePersonEntry
    grant: string
    /** `library` for a whole library; absent for an album. */
    kind?: 'library'
    name: string
    access: PersonAccess
    /** A library's: from which day its photos are shared, and whether the account has them in its Photos. */
    since?: string | null
    inPhotos?: boolean
    /** When the account accepted, or null while it is an invitation. */
    accepted: string | null
    /** The account's own photos it added, by path, and the album's server's id for each once it has it. */
    added: { photo: string; origin: string | null }[]
  }[]
  contacts: (RemotePersonEntry & { state: 'accepted' | 'blocked' })[]
}

const remoteFilePath = (root: string, folder: string) => toAbs(root, joinRel(REMOTE_DIR, `${sanitizeName(folder, 'library')}.json`))

/** The 'remote' job: writes an account's file as the database has it now, or removes it when there is nothing in it. */
export function writeRemoteFile(db: Db, root: string, libraryId: string): void {
  const library = db.prepare('SELECT folder, owner_id FROM library WHERE id = ?').get(libraryId) as { folder: string; owner_id: string | null } | undefined
  if (!library?.owner_id) return
  const added = db.prepare(
    `SELECT f.path AS photo, c.origin_id AS origin FROM remote_contribution c JOIN asset_file f ON f.asset_id = c.asset_id AND f.role = 'original'
     WHERE c.share_id = ? ORDER BY c.added_at, c.rowid`,
  )
  const shares = (db.prepare(`${SHARE} WHERE s.user_id = ? ORDER BY s.created_at, s.rowid`).all(library.owner_id) as ShareRow[]).map((share) => ({
    owner: { address: share.address, name: share.owner_name, server: share.server, instance: share.instance },
    grant: share.grant_id,
    ...(share.kind === 'library' && { kind: 'library' as const }),
    name: share.name,
    access: share.access,
    ...(share.kind === 'library' && { since: share.since, inPhotos: share.in_photos === 1 }),
    accepted: share.accepted_at === null ? null : new Date(share.accepted_at).toISOString(),
    added: added.all(share.id) as { photo: string; origin: string | null }[],
  }))
  const contacts = db
    .prepare(
      `SELECT p.address, p.name, p.server, p.instance, c.state FROM remote_contact c JOIN remote_person p ON p.id = c.person_id
       WHERE c.user_id = ? ORDER BY p.address`,
    )
    .all(library.owner_id) as RemoteFile['contacts']
  const abs = remoteFilePath(root, library.folder)
  if (!shares.length && !contacts.length) {
    rmSync(abs, { force: true })
    return
  }
  mkdirSync(toAbs(root, REMOTE_DIR), { recursive: true })
  const file: RemoteFile = { imagery: 'remote', version: 1, shares, contacts }
  const temp = `${abs}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify(file, null, 2)}\n`)
  renameSync(temp, abs)
}

function readRemoteFile(abs: string): RemoteFile | null {
  const text = (v: unknown): v is string => typeof v === 'string'
  const person = (p: unknown): p is RemotePersonEntry => {
    const r = p as Record<string, unknown> | null
    return typeof r === 'object' && r !== null && text(r.address) && text(r.name) && text(r.server) && /^https:\/\//.test(r.server) && text(r.instance)
  }
  const access = (a: unknown): a is PersonAccess => a === 'view' || a === 'add'
  try {
    const data = JSON.parse(readFileSync(abs, 'utf8')) as Partial<RemoteFile>
    if (data.imagery !== 'remote' || newer(data.version)) return null
    return {
      imagery: 'remote',
      version: 1,
      shares: (Array.isArray(data.shares) ? data.shares : [])
        .filter((s) => typeof s === 'object' && s !== null && person(s.owner) && text(s.grant) && text(s.name) && access(s.access))
        .map((s) => ({
          ...s,
          kind: s.kind === 'library' ? ('library' as const) : undefined,
          since: text(s.since) && /^\d{4}-\d{2}-\d{2}$/.test(s.since) ? s.since : null,
          inPhotos: s.inPhotos === true,
          accepted: text(s.accepted) ? s.accepted : null,
          added: (Array.isArray(s.added) ? s.added : []).filter((a) => typeof a === 'object' && a !== null && text(a.photo)).map((a) => ({ photo: a.photo, origin: text(a.origin) ? a.origin : null })),
        })),
      contacts: (Array.isArray(data.contacts) ? data.contacts : []).filter((c) => person(c) && (c.state === 'accepted' || c.state === 'blocked')),
    }
  } catch {
    return null
  }
}

/**
 * Reads the accounts' albums and libraries from other servers back from the folder, for a database rebuilt from it:
 * run after a scan, and again when an account is made. Only adds, and never while the account's file
 * is about to be written: a share the database lacks then is one just left. Each album is read again
 * from its server from the start.
 */
export function importRemoteFiles(db: Db, root: string, libraries: LibraryRow[]): void {
  let names: string[]
  try {
    names = readdirSync(toAbs(root, REMOTE_DIR)).filter((n) => n.toLowerCase().endsWith('.json'))
  } catch {
    return
  }
  const ownerOf = db.prepare('SELECT owner_id FROM library WHERE id = ?')
  for (const name of names) {
    const library = libraries.find((l) => sanitizeName(l.folder, 'library').toLowerCase() === name.slice(0, -'.json'.length).toLowerCase())
    const owner = library && (ownerOf.get(library.id) as { owner_id: string | null } | undefined)?.owner_id
    if (!library || !owner || db.prepare("SELECT 1 FROM job WHERE kind = 'remote' AND asset_id = ?").get(library.id)) continue
    const file = readRemoteFile(toAbs(root, joinRel(REMOTE_DIR, name)))
    if (!file) continue
    db.transaction(() => {
      const lib = [library.id]
      for (const c of file.contacts) {
        const personId = rememberPerson(db, { ...c, address: c.address.toLowerCase() })
        db.prepare('INSERT OR IGNORE INTO remote_contact (user_id, person_id, state) VALUES (?, ?, ?)').run(owner, personId, c.state)
      }
      const photo = db.prepare(
        "SELECT a.id FROM asset_file f JOIN asset a ON a.id = f.asset_id WHERE f.path = ? AND f.role = 'original' AND a.library_id = ?",
      )
      for (const share of file.shares) {
        const personId = rememberPerson(db, { ...share.owner, address: share.owner.address.toLowerCase() })
        if (db.prepare('SELECT 1 FROM remote_share WHERE owner_id = ? AND grant_id = ?').get(personId, share.grant)) continue
        const id = uuidv7()
        const now = Date.now()
        const accepted = share.accepted === null ? null : Date.parse(share.accepted) || now
        const kind: ShareKind = share.kind ?? 'album'
        db.prepare(
          `INSERT INTO remote_share (id, user_id, owner_id, grant_id, kind, name, access, since, in_photos, accepted_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(id, owner, personId, share.grant, kind, share.name, share.access, share.since ?? null, share.inPhotos ? 1 : 0, accepted, now, now)
        for (const [i, a] of share.added.entries()) {
          const asset = photo.get(a.photo, library.id) as { id: string } | undefined
          if (asset) db.prepare('INSERT OR IGNORE INTO remote_contribution (share_id, asset_id, origin_id, added_at) VALUES (?, ?, ?, ?)').run(id, asset.id, a.origin, now + i)
        }
        recordChangeFor(db, lib, id, 'upsert', entityOf({ kind, accepted_at: accepted }))
        if (accepted !== null) queueJob(db, 'pull', id)
      }
    })()
  }
}
