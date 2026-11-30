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

/** A grid id as a picture: the photo library's own, or the server's preview of a photo only there. */
export function imageSource(id: string): ImageSource {
  return isRemote(id) ? { ...remote(id, 'preview'), cacheKey: `${id}:preview` } : { uri: id }
}

/** A video only on the server, streamed from its original. Null for one on the phone. */
export function remoteVideoSource(id: string): VideoSource | null {
  return isRemote(id) ? remote(id, 'original') : null
}
