import * as Haptics from 'expo-haptics'
import { Alert } from 'react-native'
import { serverClient } from '@/core/account'
import { requestBackup } from '@/core/backup'
import { database } from '@/core/db'
import { onFeedApplied } from '@/core/sync'
import { ImageryMedia } from '../../modules/imagery-media'
import { isRemote, timelineChanged } from './library'
import { resolve } from './server-albums'

function opId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

async function send(assetIds: string[], value: boolean): Promise<void> {
  const server = serverClient()
  if (!server) throw new Error('Sign in to your server to archive photos.')
  for (let i = 0; i < assetIds.length; i += 500) {
    const batch = assetIds.slice(i, i + 500)
    const { results } = await server.applyOps(batch.map((assetId) => ({ type: 'SetArchived', opId: opId(), assetId, value })))
    const refused = results.find((r) => r.status === 'rejected')
    if (refused) throw new Error(refused.error ?? 'The server refused the change.')
  }
}

/**
 * Archives photos, or brings them back, as Google Photos does: out of the Library and into the
 * Archive, still in their albums. It is the server's to keep, so a photo only on this iPhone is
 * backed up and archived once it lands, and leaves the Library meanwhile.
 */
export async function setArchived(ids: string[], value: boolean): Promise<boolean> {
  const { server, local } = resolve(ids)
  const phone = ids.filter((id) => !isRemote(id)).map((id) => id.replace(/^ph:\/\//, ''))
  const db = database()
  const mark = (on: boolean) =>
    db.withTransactionSync(() => {
      for (const assetId of server) db.runSync('UPDATE remote_asset SET archived = ? WHERE id = ?', on ? 1 : 0, assetId)
      if (on) for (const localId of local) db.runSync('INSERT OR IGNORE INTO archive_pending (local_id, added_at) VALUES (?, ?)', localId, Date.now())
      else for (const localId of phone) db.runSync('DELETE FROM archive_pending WHERE local_id = ?', localId)
    })
  mark(value)
  timelineChanged()
  void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
  if (value && local.length > 0) requestBackup(local.map((id) => `ph://${id}`))
  if (server.length === 0) return true
  try {
    await send(server, value)
    return true
  } catch (error) {
    mark(!value)
    timelineChanged()
    Alert.alert(value ? 'Couldn’t archive' : 'Couldn’t unarchive', error instanceof Error ? error.message : String(error))
    return false
  }
}

let flushing = false

/** Photos archived before their backup landed, now that it has, are archived on the server. */
async function flushPending(): Promise<void> {
  if (flushing || !serverClient()) return
  const db = database()
  if (!db.getFirstSync('SELECT 1 FROM archive_pending LIMIT 1')) return
  flushing = true
  try {
    const landed = db.getAllSync<{ local_id: string; asset_id: string }>(
      `SELECT p.local_id, c.asset_id FROM archive_pending p
       JOIN local_asset l ON l.id = p.local_id
       JOIN remote_checksum c ON c.checksum = l.checksum
       JOIN remote_asset r ON r.id = c.asset_id AND r.deleted_at IS NULL`,
    )
    if (landed.length === 0) return
    await send([...new Set(landed.map((row) => row.asset_id))], true)
    db.withTransactionSync(() => {
      for (const row of landed) {
        db.runSync('UPDATE remote_asset SET archived = 1 WHERE id = ?', row.asset_id)
        db.runSync('DELETE FROM archive_pending WHERE local_id = ?', row.local_id)
      }
    })
  } catch {
    // Tried again with the next page of the feed or the next word from the backup.
  } finally {
    flushing = false
  }
}

let installed = false

export function installArchive(): void {
  if (installed) return
  installed = true
  onFeedApplied(() => void flushPending())
  ImageryMedia?.addListener?.('onBackupChange', () => void flushPending())
  void flushPending()
}
