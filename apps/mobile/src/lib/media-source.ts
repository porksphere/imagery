import type { ImageSource } from 'expo-image'
import type { VideoSource } from 'expo-video'
import { currentAccount } from '@/core/account'
import { isRemote, remoteAssetId } from './library'

function remote(id: string, kind: 'thumbnail' | 'preview' | 'original'): { uri: string; headers?: Record<string, string> } {
  const account = currentAccount()
  const query = id.includes('?') ? `?${id.split('?')[1]}` : ''
  return {
    uri: `${account?.url ?? ''}/api/assets/${remoteAssetId(id)}/${kind}${query}`,
    headers: account ? { Authorization: `Bearer ${account.token}` } : undefined,
  }
}

/** How many times each photo on the phone has been edited here since the app opened. */
const edits = new Map<string, number>()

/** A photo on the phone has a new picture under the id it had: it is asked for again wherever it
 *  is next drawn, where a picture already on screen would otherwise stay as it was. */
export function photoEdited(id: string): void {
  edits.set(id, (edits.get(id) ?? 0) + 1)
}

/** A grid id as a picture: the photo library's own, or the server's preview of a photo only there. */
export function imageSource(id: string): ImageSource {
  if (isRemote(id)) return { ...remote(id, 'preview'), cacheKey: `${id}:preview` }
  const edit = edits.get(id)
  return edit ? { uri: id, cacheKey: `${id}#${edit}` } : { uri: id }
}

/** A video only on the server, streamed from its original. Null for one on the phone. */
export function remoteVideoSource(id: string): VideoSource | null {
  return isRemote(id) ? remote(id, 'original') : null
}
