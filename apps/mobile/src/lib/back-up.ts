import * as Haptics from 'expo-haptics'
import { Alert } from 'react-native'
import { requestBackup } from '@/core/backup'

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
