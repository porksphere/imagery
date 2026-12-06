import type { AlbumV1, AssetV1, FeedEvent, InviteV1, PartnerV1 } from '@imagery/contracts'
import { AppState } from 'react-native'
import { refreshAbout, serverAbout } from './about'
import { currentAccount, loadAccount, onAccountChange, serverClient } from './account'
import { APP_NAME } from './app-version'
import { database, dims, getValue, setValue } from './db'
import { apart, type ServerClient, ServerError } from './server'
import { remoteChanged } from '@/lib/library'
import { fold } from '@/lib/fold'
import { trace } from '@/lib/trace'

/** How long the server holds a read of the feed while nothing changes (it allows up to 30). */
const FEED_WAIT_S = 25
/** A waited read that came back at once with nothing is a server that doesn't wait: look less often. */
const IMPATIENT_PAUSE_MS = 15_000
const RETRY_MIN_MS = 2_000
const RETRY_MAX_MS = 60_000

let polling = false

/**
 * Ends what the loop is waiting on, a read the server is holding or the pause before the next, so
 * that it comes round at once. Signed out, or in as someone else, the wait was for another
 * account's news, and up to a minute of it stood between a sign-in and its library.
 */
let wake: (() => void) | null = null

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const over = () => {
      clearTimeout(timer)
      wake = null
      resolve()
    }
    const timer = setTimeout(over, ms)
    wake = over
  })
}

/**
 * While the app is on screen and signed in, one read of the feed is always waiting on the server,
 * which answers it the moment anything changes: a photo added on the computer shows on the phone in
 * a second or so, the way a push would bring it. Off screen, iOS stops it, and it starts again when
 * the app comes back.
 */
async function poll() {
  if (polling) return
  polling = true
  let retry = 0
  // Asked as the app comes to the front, and again after anything went wrong: it may have been updated.
  let asked = false
  try {
    while (AppState.currentState === 'active') {
      const server = serverClient()
      if (!server) break
      const started = Date.now()
      const read = new AbortController()
      wake = () => read.abort()
      try {
        if (!asked) await refreshAbout(server, read.signal)
        asked = true
        const changed = await syncFeed(server, FEED_WAIT_S, read.signal)
        wake = null
        if (read.signal.aborted) continue
        retry = 0
        const quick = Date.now() - started < 1000
        if (changed || quick) trace(`feed ${changed ? 'changed' : 'empty'} after ${Date.now() - started}ms`)
        if (!changed && quick) await pause(IMPATIENT_PAUSE_MS)
      } catch (error) {
        wake = null
        asked = false
        if (read.signal.aborted) {
          retry = 0
          continue
        }
        retry = Math.min(RETRY_MAX_MS, retry ? retry * 2 : RETRY_MIN_MS)
        trace(`feed failed after ${Date.now() - started}ms, again in ${retry}ms: ${error instanceof Error ? error.message : String(error)}`)
        await pause(retry)
      }
    }
  } finally {
    polling = false
    wake = null
  }
}

let installed = false

/** Keeps the phone's copy of the server's library current: a waiting read while the app is open,
 *  from launch, sign-in and each return to the front. */
export function installServerSync(): void {
  if (installed) return
  installed = true
  void loadAccount().then(() => poll())
  onAccountChange(() => {
    wake?.()
    void poll()
  })
  AppState.addEventListener('change', (state) => {
    if (state === 'active') void poll()
  })
}

/**
 * Brings the phone's copy of the server's library up to date from the change feed. Each page is
 * saved with the cursor after it in one transaction, so an interrupted sync resumes where it was.
 */
export async function syncFeed(server: ServerClient, wait = 0, signal?: AbortSignal): Promise<boolean> {
  const why = apart(serverAbout())
  if (why) throw new ServerError(why, 426)
  readAgainAfterUpdate()
  const { events, unread } = await server.feed(getValue('feed.cursor') ?? '0', wait, signal)
  // An answer that set out for an account since signed out of is another library's, with another
  // library's cursor: saved, it showed that one's photos here and read this one's from the wrong place.
  if (currentAccount()?.token !== server.token) return false
  if (unread) setValue(UNREAD, APP_NAME)
  let batch: FeedEvent[] = []
  let changed = false
  for (const event of events) {
    if (event.type === 'ResetRequiredV1') {
      const db = database()
      db.withTransactionSync(() => {
        db.execSync('DELETE FROM remote_asset; DELETE FROM remote_checksum; DELETE FROM album; DELETE FROM album_asset; DELETE FROM partner; DELETE FROM invite;')
        setValue('feed.cursor', '0')
      })
      remoteChanged()
      return syncFeed(server)
    }
    if (event.type === 'CursorV1') {
      apply(batch, event.cursor)
      batch = []
    } else {
      batch.push(event)
      changed = true
    }
  }
  return changed
}

/** The build that read past something a newer server sent, while the server's copy here lacks it. */
const UNREAD = 'feed.unread'

/**
 * What one build couldn't read, the next one may: the first read by another build starts from the
 * beginning. Nothing is cleared first, since every event it reads again replaces what is here, and
 * emptied the photos on this iPhone would read as not backed up until it had all come back.
 */
function readAgainAfterUpdate() {
  const by = getValue(UNREAD)
  if (by === null || by === APP_NAME) return
  database().withTransactionSync(() => {
    setValue('feed.cursor', '0')
    setValue(UNREAD, null)
  })
}

function apply(events: FeedEvent[], cursor: string) {
  const started = Date.now()
  const db = database()
  db.withTransactionSync(() => {
    for (const event of events) {
      if (event.type === 'AssetV1') saveRemote(event.data)
      else if (event.type === 'AssetDeleteV1') {
        db.runSync('DELETE FROM remote_asset WHERE id = ?', event.data.id)
        db.runSync('DELETE FROM remote_checksum WHERE asset_id = ?', event.data.id)
      } else if (event.type === 'AlbumV1') saveAlbum(event.data)
      else if (event.type === 'AlbumDeleteV1') {
        db.runSync('DELETE FROM album WHERE id = ?', event.data.id)
        db.runSync('DELETE FROM album_asset WHERE album_id = ?', event.data.id)
        db.runSync('DELETE FROM album_pending WHERE album_id = ?', event.data.id)
      } else if (event.type === 'PartnerV1') savePartner(event.data)
      else if (event.type === 'PartnerDeleteV1') db.runSync('DELETE FROM partner WHERE id = ?', event.data.id)
      else if (event.type === 'InviteV1') saveInvite(event.data)
      else if (event.type === 'InviteDeleteV1') db.runSync('DELETE FROM invite WHERE id = ?', event.data.id)
    }
    // Only forward: a read that set out earlier can come back after one that set out later.
    setValue('feed.cursor', String(Math.max(Number(getValue('feed.cursor') ?? '0'), Number(cursor))))
  })
  if (events.length > 0) {
    trace(`feed applied ${events.length} in ${Date.now() - started}ms`)
    remoteChanged()
    for (const listener of appliedListeners) listener()
  }
}

const appliedListeners = new Set<() => void>()

/** Calls `listener` after each page of the feed is saved: the photos it brought may be ones that
 *  were waiting for their place on the server. */
export function onFeedApplied(listener: () => void): () => void {
  appliedListeners.add(listener)
  return () => appliedListeners.delete(listener)
}

/** A library shared whole, this account's with someone or someone's with this account. */
export function savePartner(partner: PartnerV1): void {
  database().runSync(
    'INSERT OR REPLACE INTO partner (id, library, library_id, person, since, in_photos, pending) VALUES (?, ?, ?, ?, ?, ?, ?)',
    partner.id,
    partner.library,
    partner.libraryId,
    JSON.stringify(partner.person),
    partner.since,
    partner.inPhotos ? 1 : 0,
    partner.pending ? 1 : 0,
  )
}

/** An album or a whole library someone on another server wants to share, until it is answered. */
export function saveInvite(invite: InviteV1): void {
  database().runSync(
    'INSERT OR REPLACE INTO invite (id, name, owner, access, created_at, server, kind) VALUES (?, ?, ?, ?, ?, ?, ?)',
    invite.id,
    invite.name,
    JSON.stringify(invite.owner),
    invite.access,
    invite.createdAt,
    invite.server ?? null,
    invite.kind ?? null,
  )
}

/** An album as the server has it: its name, and its photos in the order they were added. */
export function saveAlbum(album: AlbumV1): void {
  const db = database()
  db.runSync(
    'INSERT OR REPLACE INTO album (id, name, cover_id, created_at, updated_at, owner, access, people, refused) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    album.id,
    album.name,
    album.coverId,
    album.createdAt,
    album.updatedAt,
    album.owner ? JSON.stringify(album.owner) : null,
    album.access ?? null,
    album.sharedWith?.length ? JSON.stringify(album.sharedWith) : null,
    album.refused ? JSON.stringify(album.refused) : null,
  )
  db.runSync('DELETE FROM album_asset WHERE album_id = ?', album.id)
  album.assetIds.forEach((assetId, position) => {
    db.runSync(
      'INSERT OR IGNORE INTO album_asset (album_id, asset_id, position, added_by) VALUES (?, ?, ?, ?)',
      album.id,
      assetId,
      position,
      album.addedBy?.[assetId] ?? null,
    )
  })
}

/** An asset as the server has it, known by every checksum its original has had. */
export function saveRemote(asset: AssetV1): void {
  const db = database()
  const taken = takenAt(asset.takenLocal, asset.takenOffset)
  db.runSync(
    `INSERT OR REPLACE INTO remote_asset
       (id, checksum, kind, taken_local, taken_offset, taken_ms, shot_sec, dims, width, height, duration_ms, thumbhash,
        favorite, archived, deleted_at, updated_at, lat, lon, place_city, place_area, place_region, place_country, camera, search_text,
        album_only, shared, library_id, partner, edited, description)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    asset.id,
    asset.checksum,
    asset.kind,
    asset.takenLocal,
    asset.takenOffset,
    taken,
    taken === null ? null : Math.round(taken / 1000),
    dims(asset.width, asset.height),
    asset.width,
    asset.height,
    asset.durationMs,
    asset.thumbhash,
    asset.favorite ? 1 : 0,
    asset.archived ? 1 : 0,
    asset.deletedAt,
    asset.updatedAt,
    asset.latitude ?? null,
    asset.longitude ?? null,
    asset.place?.city ?? null,
    asset.place?.area ?? null,
    asset.place?.region ?? null,
    asset.place?.country ?? null,
    asset.camera ?? null,
    fold(
      [asset.path.split('/').pop(), asset.description, asset.camera, asset.place?.area, asset.place?.city, asset.place?.region, asset.place?.country]
        .filter(Boolean)
        .join(' '),
    ),
    asset.albumOnly ? 1 : 0,
    asset.shared ? 1 : 0,
    asset.libraryId,
    asset.partner ? 1 : 0,
    asset.edited ? 1 : 0,
    asset.description,
  )
  db.runSync('DELETE FROM remote_checksum WHERE asset_id = ?', asset.id)
  // Someone else's photo is no backup of this iPhone's, whatever its original.
  if (asset.shared) return
  for (const checksum of new Set([asset.checksum, ...asset.checksums])) {
    db.runSync('INSERT OR REPLACE INTO remote_checksum (checksum, asset_id) VALUES (?, ?)', checksum, asset.id)
  }
}

/** When a photo was taken, from its wall-clock time and offset; with no offset, the phone's own. */
function takenAt(local: string, offset: number | null): number | null {
  const wall = Date.parse(`${local}Z`)
  if (Number.isNaN(wall)) return null
  return offset === null ? wall + new Date(wall).getTimezoneOffset() * 60_000 : wall - offset * 60_000
}
