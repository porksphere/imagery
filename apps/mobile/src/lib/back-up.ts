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

/**
 * Saves the photos chosen that are only on the server back into this iPhone's photo library, as
 * the server holds them, a Live Photo with its video. They show once, as the phone's: the timeline
 * knows them for the server's by when they were taken and their shape, and later by checksum.
 */
export async function downloadToIPhone(ids: string[]): Promise<boolean> {
  const account = currentAccount()
  const remote = ids.filter(isRemote)
  if (!account || remote.length === 0 || !ImageryMedia?.saveToLibrary) return false
  let saved = 0
  for (const id of remote) {
    const assetId = remoteAssetId(id)
    const row = database().getFirstSync<{ kind: string; taken_ms: number | null }>(
      'SELECT kind, taken_ms FROM remote_asset WHERE id = ?',
      assetId,
    )
    const base = `${account.url}/api/assets/${encodeURIComponent(assetId)}`
    try {
      await ImageryMedia.saveToLibrary(
        `${base}/original`,
        row?.kind === 'live' ? `${base}/paired-video` : null,
        account.token,
        row?.taken_ms ?? 0,
        row?.kind === 'video',
      )
      saved++
    } catch (error) {
      Alert.alert('Couldn’t Download', error instanceof Error ? error.message : String(error))
      break
    }
  }
  if (saved === 0) return false
  void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
  if (await syncDevice()) timelineChanged()
  return true
}
