import type { AssetV1, FeedEvent } from '@imagery/contracts'
import { AppState } from 'react-native'
import { loadAccount, onAccountChange, serverClient } from './account'
import { database, dims, getValue, setValue } from './db'
import type { ServerClient } from './server'
import { remoteChanged } from '@/lib/library'

/** How often the server's library is read again while the app is on screen. */
const SYNC_INTERVAL_MS = 60_000

let syncing: Promise<void> | null = null

/**
 * Reads the server's changes into the phone's copy, once at a time: whatever asks while a read is
 * under way waits for that one. Backup is not involved: a phone signed in with backup off still
 * shows what is on the server.
 */
export function syncServer(): Promise<void> {
  if (syncing) return syncing
  const server = serverClient()
  if (!server) return Promise.resolve()
  syncing = syncFeed(server)
    .catch(() => {})
    .finally(() => {
      syncing = null
    })
  return syncing
}

let installed = false

/** The server's library is read as the app starts and signs in, comes back to the front, and every
 *  minute while it is on screen; the server has no way to tell the phone yet. */
export function installServerSync(): void {
  if (installed) return
  installed = true
  void loadAccount().then(() => syncServer())
  onAccountChange(() => void syncServer())
  AppState.addEventListener('change', (state) => {
    if (state === 'active') void syncServer()
  })
  setInterval(() => {
    if (AppState.currentState === 'active') void syncServer()
  }, SYNC_INTERVAL_MS)
}

/**
 * Brings the phone's copy of the server's library up to date from the change feed. Each page is
 * saved with the cursor after it in one transaction, so an interrupted sync resumes where it was.
 */
export async function syncFeed(server: ServerClient): Promise<void> {
  const events = await server.feed(getValue('feed.cursor') ?? '0')
  let batch: FeedEvent[] = []
  for (const event of events) {
    if (event.type === 'ResetRequiredV1') {
      const db = database()
      db.withTransactionSync(() => {
        db.execSync('DELETE FROM remote_asset; DELETE FROM remote_checksum;')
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
    }
  }
}

function apply(events: FeedEvent[], cursor: string) {
  const db = database()
  db.withTransactionSync(() => {
    for (const event of events) {
      if (event.type === 'AssetV1') saveRemote(event.data)
      else if (event.type === 'AssetDeleteV1') {
        db.runSync('DELETE FROM remote_asset WHERE id = ?', event.data.id)
        db.runSync('DELETE FROM remote_checksum WHERE asset_id = ?', event.data.id)
      }
    }
    setValue('feed.cursor', cursor)
  })
  if (events.length > 0) remoteChanged()
}

/** An asset as the server has it, known by every checksum its original has had. */
export function saveRemote(asset: AssetV1): void {
  const db = database()
  const taken = takenAt(asset.takenLocal, asset.takenOffset)
  db.runSync(
    `INSERT OR REPLACE INTO remote_asset
       (id, checksum, kind, taken_local, taken_offset, taken_ms, shot_sec, dims, width, height, duration_ms, thumbhash,
        favorite, archived, deleted_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
  )
  db.runSync('DELETE FROM remote_checksum WHERE asset_id = ?', asset.id)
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
