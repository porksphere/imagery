import { mkdirSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  type AlbumSummary,
  type AlbumV1,
  type AssetV1,
  type FederatedInvite,
  federation,
  FeedEvent,
  type InviteV1,
  type Person,
  type PersonAccess,
  type User,
} from '@imagery/contracts'
import { HttpError } from '../auth.ts'
import { type Db, recordChangeFor } from '../db.ts'
import { uuidv7 } from '../ids.ts'
import type { JobKind } from '../jobs.ts'
import type { Viewer } from '../people.ts'
import type { Federation, Verified } from './federation.ts'
import { ownAddress, rememberPerson } from './home.ts'
import { sendLater } from './outbox.ts'

/**
 * An album on another server shared with an account here (docs/SHARING.md → Between servers): the
 * invitation, the answer, and the album read from its server's feed, which this server's own feed
 * hands on to the account's devices with ids of its own.
 */

interface ShareRow {
  id: string
  user_id: string
  owner_id: string
  grant_id: string
  name: string
  access: PersonAccess
  album: string | null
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

/** The account's own share, by its id here: an invitation, or once accepted, an album. */
function ownShare(db: Db, viewer: Viewer, id: string, accepted: boolean): ShareRow {
  const share = loadShare(db, id)
  if (!share || share.user_id !== viewer.userId || (share.accepted_at !== null) !== accepted) {
    throw new HttpError(404, accepted ? 'no such album' : 'no such invitation')
  }
  return share
}

/** Whether an id here is an album on another server shared with the account. */
export const isRemoteShare = (db: Db, viewer: Viewer, id: string) => {
  const share = loadShare(db, id)
  return share?.user_id === viewer.userId && share.accepted_at !== null
}

/**
 * Another server's account shares an album with one here. The invitation must come from the server
 * the sender's own domain names. Someone the account accepted before is accepted again at once;
 * someone it blocked is never heard.
 */
export async function receiveInvite(fed: Federation, db: Db, signer: Verified, invite: FederatedInvite): Promise<void> {
  const account = fed.localAccount(invite.to)
  if (!account) throw new HttpError(404, 'there is no such account here')
  const from = await fed.discover(invite.from.address)
  if (from.server !== signer.server || from.instance !== signer.instance) throw new HttpError(403, `${invite.from.address} is not on the server that sent this`)
  db.transaction(() => {
    const personId = rememberPerson(db, from)
    const contact = db.prepare('SELECT state FROM remote_contact WHERE user_id = ? AND person_id = ?').get(account.id, personId) as
      | { state: 'accepted' | 'blocked' }
      | undefined
    if (contact?.state === 'blocked') return
    const now = Date.now()
    const existing = db.prepare('SELECT id FROM remote_share WHERE owner_id = ? AND grant_id = ?').get(personId, invite.grant) as { id: string } | undefined
    const id = existing?.id ?? uuidv7()
    if (existing) db.prepare('UPDATE remote_share SET name = ?, access = ?, updated_at = ? WHERE id = ?').run(invite.album.name, invite.access, now, id)
    else {
      db.prepare(
        'INSERT INTO remote_share (id, user_id, owner_id, grant_id, name, access, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(id, account.id, personId, invite.grant, invite.album.name, invite.access, now, now)
    }
    const share = loadShare(db, id)!
    if (contact?.state === 'accepted' && share.accepted_at === null) accept(db, share, account)
    else recordChangeFor(db, [libraryOf(db, account.id)], id, 'upsert', share.accepted_at === null ? 'invite' : 'remote_share')
  })()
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
  recordChangeFor(db, lib, share.id, 'upsert', 'remote_share')
}

/** The account accepts an invitation: its album arrives once its server has heard, and that person's later albums arrive accepted. */
export function acceptInvite(db: Db, user: User, viewer: Viewer, id: string): AlbumV1 {
  return db.transaction(() => {
    accept(db, ownShare(db, viewer, id, false), user)
    return remoteAlbumFor(db, viewer, id)!
  })()
}

/** The account declines an invitation, and with `block`, anything more from that person. */
export function declineInvite(db: Db, viewer: Viewer, id: string, block: boolean): void {
  db.transaction(() => {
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
  })()
}

/** Takes a share and everything read for it away from the account's devices. */
function drop(db: Db, share: ShareRow): void {
  const lib = [libraryOf(db, share.user_id)]
  for (const { id } of db.prepare('SELECT id FROM remote_asset WHERE share_id = ?').all(share.id) as { id: string }[]) {
    recordChangeFor(db, lib, id, 'delete', 'remote_asset')
  }
  db.prepare('DELETE FROM remote_share WHERE id = ?').run(share.id)
  recordChangeFor(db, lib, share.id, 'delete', share.accepted_at === null ? 'invite' : 'remote_share')
}

const cacheDir = (dataDir: string, shareId: string) => join(dataDir, 'remote', shareId)

/** The account leaves an album shared from another server; its server is told. */
export function leaveShare(db: Db, dataDir: string, viewer: Viewer, id: string): void {
  db.transaction(() => {
    const share = ownShare(db, viewer, id, true)
    drop(db, share)
    sendLater(db, share.server, 'DELETE', federation.grant(share.grant_id))
  })()
  rmSync(cacheDir(dataDir, id), { recursive: true, force: true })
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
  for (const share of shares) rmSync(cacheDir(dataDir, share.id), { recursive: true, force: true })
}

/** Albums changed on the server that sent the ping: each accepted one is read again. */
export function receivePing(db: Db, signer: Verified, grants: string[], enqueue: (kind: JobKind, id: string) => void): void {
  for (const share of sharesOf(db, signer, grants)) if (share.accepted_at !== null) enqueue('pull', share.id)
}

/** Shares whose albums are read on a timer as well as on pings, since a ping may never arrive. */
export const acceptedShares = (db: Db) => (db.prepare('SELECT id FROM remote_share WHERE accepted_at IS NOT NULL').all() as { id: string }[]).map((r) => r.id)

/** A photo from another server, as this server keeps it: the owner's own marks gone, only its file name. */
function sanitize(asset: AssetV1): AssetV1 {
  const { partner: _, ...rest } = asset
  return { ...rest, favorite: false, archived: false, rating: null, albumOnly: true, shared: true, path: asset.path.split('/').pop() ?? '' }
}

/** Applies what the album's server sent; true when it asked to be read again from the start. */
function apply(db: Db, shareId: string, events: FeedEvent[]): { again: boolean; stale: string[]; gone: boolean } {
  return db.transaction(() => {
    const share = loadShare(db, shareId)
    if (!share?.accepted_at) return { again: false, stale: [], gone: true }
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
      if (event.type === 'AlbumDeleteV1') {
        drop(db, share)
        return { again: false, stale, gone: true }
      }
      if (event.type === 'AlbumV1') {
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
    if (changed) recordChangeFor(db, lib, shareId, 'upsert', 'remote_share')
    return { again: false, stale, gone: false }
  })()
}

/**
 * The 'pull' job: reads a share's album from its server, from the cursor, exactly as a phone reads
 * its own feed. A server that no longer knows the grant took the album away.
 */
export async function pull(fed: Federation, db: Db, dataDir: string, shareId: string): Promise<void> {
  for (let round = 0; round < 3; round++) {
    const share = loadShare(db, shareId)
    if (!share?.accepted_at) return
    const res = await fed.request(`${share.server}${federation.feed(share.grant_id)}?cursor=${encodeURIComponent(share.cursor)}`, 'GET')
    if (res.status === 404 || res.status === 410) {
      await res.body?.cancel()
      db.transaction(() => {
        const fresh = loadShare(db, shareId)
        if (fresh) drop(db, fresh)
      })()
      rmSync(cacheDir(dataDir, shareId), { recursive: true, force: true })
      return
    }
    if (!res.ok) throw new Error(`${share.server} answered ${res.status}`)
    const events = (await capped(res, FEED_MAX_BYTES))
      .split('\n')
      .filter(Boolean)
      .map((line) => FeedEvent.parse(JSON.parse(line)))
    const done = apply(db, shareId, events)
    if (done.gone) rmSync(cacheDir(dataDir, shareId), { recursive: true, force: true })
    else for (const id of done.stale) forget(dataDir, shareId, id)
    if (!done.again) return
  }
}

/** More than any album's feed: a server sending more is not to be read to the end. */
const FEED_MAX_BYTES = 256 * 1024 * 1024

async function capped(res: Response, max: number): Promise<string> {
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
      throw new Error('the album’s server sent more than any album holds')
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
  const row = db
    .prepare(
      `SELECT a.id AS asset_id, a.origin_id, a.data, s.*, p.address, p.name AS owner_name, p.server, p.instance
       FROM remote_asset a JOIN remote_share s ON s.id = a.share_id JOIN remote_person p ON p.id = s.owner_id
       WHERE a.id = ? AND s.user_id = ? AND s.accepted_at IS NOT NULL`,
    )
    .get(id, viewer.userId) as (RemoteAssetRow & ShareRow & { asset_id: string }) | undefined
  return row
}

const assetOf = (row: { id: string; share_id: string; data: string }): AssetV1 => ({ ...(JSON.parse(row.data) as AssetV1), id: row.id, libraryId: row.share_id })

/** A photo from an album on another server, as the account's devices are shown it. */
export function remoteAssetFor(db: Db, viewer: Viewer, id: string): AssetV1 | null {
  const row = remoteAssetRow(db, viewer, id)
  return row ? assetOf({ id: row.asset_id, share_id: row.id, data: row.data }) : null
}

function photosOf(db: Db, shareId: string): AssetV1[] {
  return (db.prepare('SELECT id, share_id, data FROM remote_asset WHERE share_id = ?').all(shareId) as RemoteAssetRow[]).map(assetOf)
}

function albumOf(db: Db, share: ShareRow): AlbumV1 {
  const origin = share.album ? (JSON.parse(share.album) as AlbumV1) : null
  const ids = new Map(
    (db.prepare('SELECT id, origin_id FROM remote_asset WHERE share_id = ?').all(share.id) as { id: string; origin_id: string }[]).map((r) => [r.origin_id, r.id]),
  )
  const addedBy = Object.entries(origin?.addedBy ?? {}).flatMap(([originId, who]) => (ids.has(originId) ? [[ids.get(originId)!, who] as const] : []))
  return {
    id: share.id,
    libraryId: share.id,
    name: share.name,
    assetIds: (origin?.assetIds ?? []).flatMap((id) => (ids.has(id) ? [ids.get(id)!] : [])),
    coverId: (origin?.coverId && ids.get(origin.coverId)) || null,
    createdAt: share.created_at,
    updatedAt: share.updated_at,
    owner: ownerOf(share),
    access: share.access,
    ...(addedBy.length && { addedBy: Object.fromEntries(addedBy) }),
  }
}

/** An accepted album from another server, as the account's devices are shown it. */
export function remoteAlbumFor(db: Db, viewer: Viewer, id: string): AlbumV1 | null {
  const share = loadShare(db, id)
  return share?.user_id === viewer.userId && share.accepted_at !== null ? albumOf(db, share) : null
}

/** An invitation as the account's devices are shown it. */
export function inviteFor(db: Db, viewer: Viewer, id: string): InviteV1 | null {
  const share = loadShare(db, id)
  if (share?.user_id !== viewer.userId || share.accepted_at !== null) return null
  return { id: share.id, name: share.name, owner: ownerOf(share), access: share.access, createdAt: share.created_at }
}

const newestFirst = (a: AssetV1, b: AssetV1) => (a.takenLocal === b.takenLocal ? b.id.localeCompare(a.id) : b.takenLocal.localeCompare(a.takenLocal))

/** An accepted album from another server and its photos, newest first. */
export function remoteAlbumDetail(db: Db, viewer: Viewer, id: string): { album: AlbumV1; assets: AssetV1[] } | null {
  const album = remoteAlbumFor(db, viewer, id)
  if (!album) return null
  const listed = new Set(album.assetIds)
  return { album, assets: photosOf(db, id).filter((a) => listed.has(a.id)).sort(newestFirst) }
}

/** The account's albums from other servers, and the invitations waiting for an answer. */
export function remoteShares(db: Db, viewer: Viewer): { shared: AlbumSummary[]; invites: InviteV1[] } {
  const rows = db.prepare(`${SHARE} WHERE s.user_id = ? ORDER BY s.updated_at DESC`).all(viewer.userId) as ShareRow[]
  const shared: AlbumSummary[] = []
  const invites: InviteV1[] = []
  for (const share of rows) {
    if (share.accepted_at === null) {
      invites.push({ id: share.id, name: share.name, owner: ownerOf(share), access: share.access, createdAt: share.created_at })
      continue
    }
    const album = albumOf(db, share)
    const listed = new Set(album.assetIds)
    const newest = photosOf(db, share.id).filter((a) => listed.has(a.id)).sort(newestFirst)[0]
    shared.push({
      id: share.id,
      name: share.name,
      count: listed.size,
      coverId: album.coverId ?? newest?.id ?? null,
      updatedAt: share.updated_at,
      owner: share.owner_name,
      access: share.access,
    })
  }
  return { shared, invites }
}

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
    const file = join(cacheDir(dataDir, row.id), `${row.asset_id}.${kind}.webp`)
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
