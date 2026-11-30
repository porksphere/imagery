import type { AssetV1, FeedEvent } from '@imagery/contracts'
import { database, getValue, setValue } from './db'
import type { ServerClient } from './server'
import { remoteChanged } from '@/lib/library'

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
  db.runSync(
    `INSERT OR REPLACE INTO remote_asset
       (id, checksum, kind, taken_local, taken_offset, width, height, duration_ms, thumbhash, favorite, archived, deleted_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    asset.id,
    asset.checksum,
    asset.kind,
    asset.takenLocal,
    asset.takenOffset,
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
