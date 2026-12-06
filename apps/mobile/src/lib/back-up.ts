import * as Haptics from 'expo-haptics'
import { Alert } from 'react-native'
import { currentAccount } from '@/core/account'
import { backupCountsChanged, isBackedUp, requestBackup } from '@/core/backup'
import { database } from '@/core/db'
import { syncDevice } from '@/core/device'
import { deleteFromDevice } from './actions'
import { isRemote, remoteAssetId, timelineChanged } from './library'
import { ImageryMedia } from '../../modules/imagery-media'

/** Backs up the photos chosen, whatever backup's switch says, and says so where they're all up. */
export function backUp(ids: string[]): void {
  if (requestBackup(ids) > 0) {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
    return
  }
  Alert.alert(
    'Already on Your Server',
    ids.length === 1 ? 'This is already backed up.' : 'These are already backed up, or only on your server.',
  )
}

/**
 * Takes the photos chosen off this iPhone where they are safely on the server, as Google Photos'
 * "Delete from device" does: they stay on the server, and in the grid from there. iOS asks first,
 * and keeps them in Recently Deleted. Any not backed up yet stays, and says so.
 */
export async function removeFromIPhone(ids: string[]): Promise<boolean> {
  const local = ids.filter((id) => !isRemote(id))
  const safe = local.filter(isBackedUp)
  if (safe.length === 0) {
    Alert.alert(
      'Not on Your Server Yet',
      local.length === 1
        ? 'Back it up first; then it can leave this iPhone and stay on your server.'
        : 'Back them up first; then they can leave this iPhone and stay on your server.',
    )
    return false
  }
  if (!(await deleteFromDevice(safe))) return false
  backupCountsChanged()
  timelineChanged()
  const left = local.length - safe.length
  if (left > 0) {
    Alert.alert('Some Stayed on This iPhone', `${left} ${left === 1 ? 'isn’t' : 'aren’t'} backed up yet, so ${left === 1 ? 'it stayed' : 'they stayed'}.`)
  }
  return true
}

/** Whether a photo only on the server is shown as an edit of its original. */
export function isEditedOnServer(id: string): boolean {
  return isRemote(id) && database().getFirstSync('SELECT 1 FROM remote_asset WHERE id = ? AND edited = 1', remoteAssetId(id)) !== null
}

/**
 * Saves the photos chosen that are only on the server back into this iPhone's photo library, as
 * the server holds them, a Live Photo with its video. They show once, as the phone's: the timeline
 * knows them for the server's by when they were taken and their shape, and later by checksum.
 * An edited photo comes as it is shown, or with `original` as it was before its edit.
 */
export async function downloadToIPhone(ids: string[], original = false): Promise<boolean> {
  const account = currentAccount()
  const remote = ids.filter(isRemote)
  if (!account || remote.length === 0 || !ImageryMedia?.saveToLibrary) return false
  let saved = 0
  const originals: { localId: string; checksum: string }[] = []
  for (const id of remote) {
    const assetId = remoteAssetId(id)
    const row = database().getFirstSync<{ kind: string; taken_ms: number | null; edited: number; checksum: string }>(
      'SELECT kind, taken_ms, edited, checksum FROM remote_asset WHERE id = ?',
      assetId,
    )
    const unedited = original && row?.edited === 1
    // A Live Photo's video is its original's: beside the edit it is no pair, so the edit comes as a still.
    const live = row?.kind === 'live' && (unedited || row.edited !== 1)
    const base = `${account.url}/api/assets/${encodeURIComponent(assetId)}`
    try {
      const localId = await ImageryMedia.saveToLibrary(
        `${base}/original${unedited ? '?unedited' : ''}`,
        live ? `${base}/paired-video` : null,
        account.token,
        row?.taken_ms ?? 0,
        row?.kind === 'video',
      )
      if (unedited && localId && row) originals.push({ localId, checksum: row.checksum })
      saved++
    } catch (error) {
      Alert.alert('Couldn’t Download', error instanceof Error ? error.message : String(error))
      break
    }
  }
  if (saved === 0) return false
  void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
  const changed = await syncDevice()
  // An original isn't the shape the server shows its photo in, an edit having cropped it, so the
  // timeline can't know it by that: it is told the checksum, which is the server's original's.
  for (const { localId, checksum } of originals) {
    database().runSync('UPDATE local_asset SET checksum = ? WHERE id = ? AND checksum IS NULL', checksum, localId)
  }
  if (changed || originals.length > 0) timelineChanged()
  return true
}
