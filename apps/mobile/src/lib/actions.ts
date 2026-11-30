import * as Clipboard from 'expo-clipboard'
import { File } from 'expo-file-system'
import * as Haptics from 'expo-haptics'
import { Album, Asset } from 'expo-media-library'
import * as Sharing from 'expo-sharing'
import { Alert } from 'react-native'
import { serverClient } from '@/core/account'
import { database } from '@/core/db'
import { assetStore, isRemote, remoteAssetId } from './library'

async function attempt(what: string, work: () => Promise<void>): Promise<boolean> {
  try {
    await work()
    return true
  } catch (err) {
    Alert.alert(`Couldn't ${what}`, err instanceof Error ? err.message : String(err))
    return false
  }
}

/** An op's id: unique enough that a retry is known for the same change. */
function opId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

/** On the phone, in the photo library; for a photo only on the server, on the server. */
export async function setFavorite(id: string, value: boolean): Promise<void> {
  assetStore.patch(id, { favorite: value })
  void Haptics.selectionAsync()
  const what = value ? 'favorite this photo' : 'unfavorite this photo'
  const ok = await attempt(what, async () => {
    if (!isRemote(id)) return new Asset(id).setFavorite(value)
    const server = serverClient()
    if (!server) throw new Error('Sign in to your server to change its photos.')
    const assetId = remoteAssetId(id)
    const [result] = (await server.applyOps([{ type: 'SetFavorite', opId: opId(), assetId, value }])).results
    if (result?.status === 'rejected') throw new Error(result.error ?? 'The server refused the change.')
    // The feed brings the server's word on it; until then the copy here says what was asked.
    database().runSync('UPDATE remote_asset SET favorite = ? WHERE id = ?', value ? 1 : 0, assetId)
  })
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
