import * as Clipboard from 'expo-clipboard'
import { File } from 'expo-file-system'
import * as Haptics from 'expo-haptics'
import { Album, Asset } from 'expo-media-library'
import * as Sharing from 'expo-sharing'
import { Alert } from 'react-native'
import { assetStore } from './library'

async function attempt(what: string, work: () => Promise<void>): Promise<boolean> {
  try {
    await work()
    return true
  } catch (err) {
    Alert.alert(`Couldn't ${what}`, err instanceof Error ? err.message : String(err))
    return false
  }
}

export async function setFavorite(id: string, value: boolean): Promise<void> {
  assetStore.patch(id, { favorite: value })
  void Haptics.selectionAsync()
  const ok = await attempt(value ? 'favorite this photo' : 'unfavorite this photo', () => new Asset(id).setFavorite(value))
  if (!ok) assetStore.patch(id, { favorite: !value })
}

/** iOS asks before anything is deleted, so this resolves false when the person says no. */
export async function deleteAssets(ids: string[]): Promise<boolean> {
  try {
    await Asset.delete(ids.map((id) => new Asset(id)))
  } catch {
    return false
  }
  for (const id of ids) assetStore.patch(id, null)
  return true
}

export async function shareAsset(id: string): Promise<void> {
  await attempt('share this photo', async () => {
    await Sharing.shareAsync(await new Asset(id).getUri())
  })
}

export async function duplicateAsset(id: string): Promise<void> {
  await attempt('duplicate this photo', async () => {
    await Asset.create(await new Asset(id).getUri())
  })
}

export async function copyAsset(id: string): Promise<void> {
  await attempt('copy this photo', async () => {
    const file = new File(await new Asset(id).getUri())
    await Clipboard.setImageAsync(await file.base64())
  })
}

export async function addToAlbum(id: string, albumId: string): Promise<void> {
  await attempt('add this photo to the album', () => new Album(albumId).add(new Asset(id)))
}
