import * as Clipboard from 'expo-clipboard'
import { Directory, File, Paths } from 'expo-file-system'
import * as Haptics from 'expo-haptics'
import { Album, Asset } from 'expo-media-library'
import * as Sharing from 'expo-sharing'
import { Alert } from 'react-native'
import { currentAccount, serverClient } from '@/core/account'
import { database } from '@/core/db'
import { assetStore, isRemote, remoteAssetId, timelineChanged } from './library'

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

/**
 * Takes the edit off a photo on the server, which goes back to its original for everyone it is
 * shared with. Asked first: the edit is then in the server's trash folder, with no screen to bring
 * it back from. A photo on this iPhone is reverted in Photos, and the server follows.
 */
export function revertToOriginal(id: string): void {
  if (!isRemote(id)) return
  Alert.alert('Revert to Original?', 'The photo goes back to how it was taken. Your server keeps the edit in its trash for 30 days.', [
    { text: 'Cancel', style: 'cancel' },
    {
      text: 'Revert',
      style: 'destructive',
      onPress: () =>
        void attempt('revert this photo', async () => {
          const server = serverClient()
          if (!server) throw new Error('Sign in to your server to change its photos.')
          const [result] = (await server.applyOps([{ type: 'RevertToOriginal', opId: opId(), assetId: remoteAssetId(id) }])).results
          if (result?.status === 'rejected') throw new Error(result.error ?? 'The server refused the change.')
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
        }),
    },
  ])
}

/** On the phone, in the photo library; for a photo only on the server, on the server. */
export async function setFavorite(id: string, value: boolean): Promise<void> {
  assetStore.patch(id, { favorite: value })
  void Haptics.selectionAsync()
  const what = value ? 'favorite this photo' : 'unfavorite this photo'
  const ok = await attempt(what, async () => {
    if (!isRemote(id)) {
      await new Asset(id).setFavorite(value)
      // PhotoKit's change history brings it too; written now, the grid shows it at once.
      database().runSync('UPDATE local_asset SET favorite = ? WHERE id = ?', value ? 1 : 0, id.replace(/^ph:\/\//, ''))
      timelineChanged()
      return
    }
    const server = serverClient()
    if (!server) throw new Error('Sign in to your server to change its photos.')
    const assetId = remoteAssetId(id)
    const [result] = (await server.applyOps([{ type: 'SetFavorite', opId: opId(), assetId, value }])).results
    if (result?.status === 'rejected') throw new Error(result.error ?? 'The server refused the change.')
    // The feed brings the server's word on it; until then the copy here says what was asked.
    database().runSync('UPDATE remote_asset SET favorite = ? WHERE id = ?', value ? 1 : 0, assetId)
    timelineChanged()
  })
  if (!ok) assetStore.patch(id, { favorite: !value })
}

/**
 * Favorite, or not, for the photos picked: each in the photo library where it is on this iPhone,
 * and the rest on the server in one go. The lists are read again whatever came of it, so they show
 * what was kept and not what was asked.
 */
export async function setFavorites(ids: string[], value: boolean): Promise<void> {
  void Haptics.selectionAsync()
  for (const id of ids) assetStore.patch(id, { favorite: value })
  const local = ids.filter((id) => !isRemote(id))
  const remote = ids.filter(isRemote).map(remoteAssetId)
  const db = database()
  await attempt(value ? 'favorite these photos' : 'unfavorite these photos', async () => {
    for (const id of local) {
      await new Asset(id).setFavorite(value)
      db.runSync('UPDATE local_asset SET favorite = ? WHERE id = ?', value ? 1 : 0, id.replace(/^ph:\/\//, ''))
    }
    if (remote.length === 0) return
    const server = serverClient()
    if (!server) throw new Error('Sign in to your server to change its photos.')
    for (let i = 0; i < remote.length; i += 500) {
      const batch = remote.slice(i, i + 500)
      const { results } = await server.applyOps(batch.map((assetId) => ({ type: 'SetFavorite', opId: opId(), assetId, value })))
      db.withTransactionSync(() => {
        batch.forEach((assetId, n) => {
          if (results[n]?.status !== 'rejected') db.runSync('UPDATE remote_asset SET favorite = ? WHERE id = ?', value ? 1 : 0, assetId)
        })
      })
      const refused = results.find((r) => r.status === 'rejected')
      if (refused) throw new Error(refused.error ?? 'The server refused the change.')
    }
  })
  timelineChanged()
}

/**
 * A photo's caption, which the server keeps as its description and search reads; none takes it
 * away. `was` is what the phone's copy of the server's photo said, put back if the server refuses.
 */
export async function setCaption(assetId: string, value: string, was: string): Promise<void> {
  const next = value.trim()
  if (next === was.trim()) return
  const db = database()
  db.runSync('UPDATE remote_asset SET description = ? WHERE id = ?', next || null, assetId)
  timelineChanged()
  const ok = await attempt('save the caption', async () => {
    const server = serverClient()
    if (!server) throw new Error('Sign in to your server to change its photos.')
    const [result] = (await server.applyOps([{ type: 'SetDescription', opId: opId(), assetId, value: next || null }])).results
    if (result?.status === 'rejected') throw new Error(result.error ?? 'The server refused the change.')
  })
  if (ok) return
  db.runSync('UPDATE remote_asset SET description = ? WHERE id = ?', was || null, assetId)
  timelineChanged()
}

/** Removes photos from this iPhone only. iOS asks first, so this resolves false when the person says no. */
export async function deleteFromDevice(ids: string[]): Promise<boolean> {
  try {
    await Asset.delete(ids.map((id) => new Asset(id)))
  } catch {
    return false
  }
  for (const id of ids) assetStore.patch(id, null)
  const db = database()
  db.withTransactionSync(() => {
    for (const id of ids) db.runSync('DELETE FROM local_asset WHERE id = ?', id.replace(/^ph:\/\//, ''))
  })
  timelineChanged()
  return true
}

/** The server's copies of photos on this iPhone, by the originals' checksums, not already deleted there. */
function serverCopies(ids: string[]): string[] {
  if (ids.length === 0) return []
  const local = ids.map((id) => id.replace(/^ph:\/\//, ''))
  return database()
    .getAllSync<{ id: string }>(
      `SELECT DISTINCT r.id FROM local_asset l
       JOIN remote_checksum c ON c.checksum = l.checksum
       JOIN remote_asset r ON r.id = c.asset_id
       WHERE r.deleted_at IS NULL AND l.id IN (${local.map(() => '?').join(', ')})`,
      ...local,
    )
    .map((row) => row.id)
}

type Choice = 'everywhere' | 'phone' | null

function ask(title: string, message: string, buttons: { text: string; choice: Choice; destructive?: boolean }[]): Promise<Choice> {
  return new Promise((resolve) => {
    Alert.alert(
      title,
      message,
      [
        ...buttons.map((b) => ({ text: b.text, style: b.destructive ? ('destructive' as const) : ('default' as const), onPress: () => resolve(b.choice) })),
        { text: 'Cancel', style: 'cancel' as const, onPress: () => resolve(null) },
      ],
      { cancelable: true, onDismiss: () => resolve(null) },
    )
  })
}

/** Moves photos into the server's trash, where they stay 30 days. */
async function trashOnServer(assetIds: string[]): Promise<void> {
  const server = serverClient()
  if (!server) throw new Error('Sign in to your server to delete its photos.')
  for (let i = 0; i < assetIds.length; i += 500) {
    const batch = assetIds.slice(i, i + 500)
    const { results } = await server.applyOps(batch.map((assetId) => ({ type: 'SetTrashed', opId: opId(), assetId, value: true })))
    const refused = results.find((r) => r.status === 'rejected')
    if (refused) throw new Error(refused.error ?? 'The server refused to delete a photo.')
    const now = Date.now()
    const db = database()
    db.withTransactionSync(() => {
      for (const assetId of batch) db.runSync('UPDATE remote_asset SET deleted_at = ? WHERE id = ?', now, assetId)
    })
  }
  timelineChanged()
}

function confirmPermanent(count: number, button: string): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      count === 1 ? 'Delete this photo permanently?' : `Delete ${count.toLocaleString()} photos permanently?`,
      'They will be gone from your server for good. This can’t be undone.',
      [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        { text: button, style: 'destructive', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    )
  })
}

/** Deletes photos in the server's trash for good, after asking. Resolves whether they went. */
export async function deleteForever(ids: string[], button = 'Delete'): Promise<boolean> {
  const assetIds = ids.filter(isRemote).map(remoteAssetId)
  if (assetIds.length === 0 || !(await confirmPermanent(assetIds.length, button))) return false
  for (const id of ids) assetStore.patch(id, null)
  return attempt('delete these photos', async () => {
    const server = serverClient()
    if (!server) throw new Error('Sign in to your server to delete its photos.')
    for (let i = 0; i < assetIds.length; i += 500) {
      const batch = assetIds.slice(i, i + 500)
      const { results } = await server.applyOps(batch.map((assetId) => ({ type: 'DeleteForever', opId: opId(), assetId })))
      const refused = results.find((r) => r.status === 'rejected')
      if (refused) throw new Error(refused.error ?? 'The server refused to delete a photo.')
      const db = database()
      db.withTransactionSync(() => {
        for (const assetId of batch) {
          db.runSync('DELETE FROM remote_asset WHERE id = ?', assetId)
          db.runSync('DELETE FROM remote_checksum WHERE asset_id = ?', assetId)
        }
      })
    }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
    timelineChanged()
  })
}

/** Everything in the server's trash, for Delete All and Recover All. */
export function trashedIds(): string[] {
  return database()
    .getAllSync<{ id: string; updated_at: number }>('SELECT id, updated_at FROM remote_asset WHERE deleted_at IS NOT NULL')
    .map((row) => `imagery://${row.id}?v=${row.updated_at}`)
}

/** Puts photos deleted on the server back in its library. */
export async function recoverAssets(ids: string[]): Promise<boolean> {
  const assetIds = ids.filter(isRemote).map(remoteAssetId)
  if (assetIds.length === 0) return false
  for (const id of ids) assetStore.patch(id, null)
  return attempt('recover these photos', async () => {
    const server = serverClient()
    if (!server) throw new Error('Sign in to your server to recover its photos.')
    for (let i = 0; i < assetIds.length; i += 500) {
      const batch = assetIds.slice(i, i + 500)
      const { results } = await server.applyOps(batch.map((assetId) => ({ type: 'SetTrashed', opId: opId(), assetId, value: false })))
      const refused = results.find((r) => r.status === 'rejected')
      if (refused) throw new Error(refused.error ?? 'The server refused to recover a photo.')
      const db = database()
      db.withTransactionSync(() => {
        for (const assetId of batch) db.runSync('UPDATE remote_asset SET deleted_at = NULL WHERE id = ?', assetId)
      })
    }
    timelineChanged()
  })
}

/**
 * Deletes photos as Photos does, everywhere: those on this iPhone through iOS's own prompt, and the
 * server's copies, or photos only on the server, into the server's trash for 30 days. Where a photo
 * on the phone is also on the server, the person chooses whether the server's copy goes too.
 * Resolves false when they say no.
 */
export async function deleteAssets(ids: string[]): Promise<boolean> {
  const onPhone = ids.filter((id) => !isRemote(id))
  const onServer = ids.filter(isRemote).map(remoteAssetId)
  const copies = serverCopies(onPhone)
  const many = ids.length > 1
  let choice: Choice = 'everywhere'
  if (onPhone.length > 0 && copies.length > 0) {
    choice = await ask(
      many ? `Delete ${ids.length} Items?` : 'Delete Photo?',
      `${many ? 'They are' : 'It is'} also on your server, where a deleted photo stays in the trash for 30 days.`,
      [
        { text: 'Delete from iPhone and Server', choice: 'everywhere', destructive: true },
        { text: 'Delete from iPhone Only', choice: 'phone' },
      ],
    )
  } else if (onPhone.length === 0 && onServer.length > 0) {
    choice = await ask(
      many ? `Delete ${ids.length} Items?` : 'Delete Photo?',
      `${many ? 'They stay' : 'It stays'} in your server's trash for 30 days.`,
      [{ text: 'Delete from Server', choice: 'everywhere', destructive: true }],
    )
  }
  if (!choice) return false
  const toTrash = choice === 'everywhere' ? [...onServer, ...copies] : []
  // Marked deleted before the phone's copies go, so the server's never shows in their place.
  markTrashed(toTrash, Date.now())
  if (onPhone.length > 0 && !(await deleteFromDevice(onPhone))) {
    markTrashed(toTrash, null)
    return false
  }
  if (toTrash.length === 0) return true
  for (const id of ids.filter(isRemote)) assetStore.patch(id, null)
  const ok = await attempt('delete from your server', () => trashOnServer(toTrash))
  if (!ok) {
    markTrashed(toTrash, null)
    timelineChanged()
  }
  return ok
}

function markTrashed(assetIds: string[], at: number | null) {
  if (assetIds.length === 0) return
  const db = database()
  db.withTransactionSync(() => {
    for (const assetId of assetIds) db.runSync('UPDATE remote_asset SET deleted_at = ? WHERE id = ?', at, assetId)
  })
}

/**
 * Hands a photo to the share sheet. One only on the server is fetched first, as the server shows
 * it (its edit, where it has one; a Live Photo as its still), into a folder of its own so that it
 * goes under its file's name. The folder is emptied by the next share, not as the sheet closes:
 * what was chosen in the sheet may still be reading the file.
 */
export async function shareAsset(id: string): Promise<void> {
  await attempt('share this photo', async () => {
    if (!isRemote(id)) return Sharing.shareAsync(await new Asset(id).getUri())
    const account = currentAccount()
    if (!account) throw new Error('Sign in to your server to share its photos.')
    const folder = new Directory(Paths.cache, 'share')
    if (folder.exists) folder.delete()
    folder.create()
    const file = await File.downloadFileAsync(`${account.url}/api/assets/${encodeURIComponent(remoteAssetId(id))}/original`, folder, {
      headers: { authorization: `Bearer ${account.token}` },
    })
    await Sharing.shareAsync(file.uri)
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
