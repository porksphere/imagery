import type { Op } from '@imagery/contracts'
import * as Haptics from 'expo-haptics'
import { useMemo } from 'react'
import { Alert } from 'react-native'
import { serverClient } from '@/core/account'
import { requestBackup } from '@/core/backup'
import { database } from '@/core/db'
import { onFeedApplied } from '@/core/sync'
import { ImageryMedia } from '../../modules/imagery-media'
import { isRemote, remoteAssetId, timelineChanged, useTimelineGeneration } from './library'

export interface ServerAlbum {
  id: string
  name: string
  updatedAt: number
}

/** The account's albums, the most recently changed first, from the phone's copy of the server's. */
export function useServerAlbums(): ServerAlbum[] {
  const generation = useTimelineGeneration()
  return useMemo(() => {
    void generation
    return database().getAllSync<ServerAlbum>('SELECT id, name, updated_at AS updatedAt FROM album ORDER BY updated_at DESC')
  }, [generation])
}

function opId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

/** An album's id is the phone's to choose (the server takes it as given), time-ordered like the server's own. */
function albumId(): string {
  const hex = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join('')
  const time = Date.now().toString(16).padStart(12, '0')
  const variant = (8 + Math.floor(Math.random() * 4)).toString(16)
  return `${time.slice(0, 8)}-${time.slice(8)}-7${hex(3)}-${variant}${hex(3)}-${hex(12)}`
}

async function send(what: string, ops: Op[]): Promise<boolean> {
  const server = serverClient()
  if (!server) {
    Alert.alert(`Couldn't ${what}`, 'Sign in to your server to keep albums.')
    return false
  }
  try {
    for (let i = 0; i < ops.length; i += 500) {
      const { results } = await server.applyOps(ops.slice(i, i + 500))
      const refused = results.find((r) => r.status === 'rejected')
      if (refused) throw new Error(refused.error ?? 'The server refused the change.')
    }
    return true
  } catch (error) {
    Alert.alert(`Couldn't ${what}`, error instanceof Error ? error.message : String(error))
    return false
  }
}

/**
 * Which of these photos the server knows, by its own ids, and which are only on this iPhone. A
 * photo here that is backed up is the server's photo with the same original.
 */
export function resolve(ids: string[]): { server: string[]; local: string[] } {
  const db = database()
  const server: string[] = []
  const local: string[] = []
  for (const id of ids) {
    if (isRemote(id)) {
      server.push(remoteAssetId(id))
      continue
    }
    const localId = id.replace(/^ph:\/\//, '')
    const hit = db.getFirstSync<{ asset_id: string }>(
      `SELECT c.asset_id FROM local_asset l JOIN remote_checksum c ON c.checksum = l.checksum
       JOIN remote_asset r ON r.id = c.asset_id AND r.deleted_at IS NULL WHERE l.id = ?`,
      localId,
    )
    if (hit) server.push(hit.asset_id)
    else local.push(localId)
  }
  return { server: [...new Set(server)], local }
}

function addLocally(album: string, server: string[], local: string[]) {
  const db = database()
  db.withTransactionSync(() => {
    const top = db.getFirstSync<{ n: number | null }>('SELECT max(position) AS n FROM album_asset WHERE album_id = ?', album)?.n ?? -1
    server.forEach((assetId, i) => {
      db.runSync('INSERT OR IGNORE INTO album_asset (album_id, asset_id, position) VALUES (?, ?, ?)', album, assetId, top + 1 + i)
    })
    for (const localId of local) {
      db.runSync('INSERT OR IGNORE INTO album_pending (album_id, local_id, added_at) VALUES (?, ?, ?)', album, localId, Date.now())
    }
    db.runSync('UPDATE album SET updated_at = ? WHERE id = ?', Date.now(), album)
  })
}

/**
 * Adds photos to an album. Those the server has go in at once; those only on this iPhone are
 * backed up first, show in the album meanwhile, and join it on the server once they land, as
 * Google Photos does with a photo it hasn't backed up yet.
 */
export async function addToServerAlbum(album: string, ids: string[]): Promise<boolean> {
  const { server, local } = resolve(ids)
  addLocally(album, server, local)
  timelineChanged()
  void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
  if (local.length > 0) requestBackup(local.map((id) => `ph://${id}`))
  if (server.length === 0) return true
  const ops: Op[] = []
  for (let i = 0; i < server.length; i += 500) ops.push({ type: 'AddToAlbum', opId: opId(), albumId: album, assetIds: server.slice(i, i + 500) })
  return send('add to the album', ops)
}

/** Makes an album, with these photos in it if any. Resolves with its id, or null if the server refused. */
export async function createServerAlbum(name: string, ids: string[] = []): Promise<string | null> {
  const id = albumId()
  const now = Date.now()
  database().runSync('INSERT INTO album (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)', id, name.trim(), now, now)
  timelineChanged()
  if (!(await send('make the album', [{ type: 'CreateAlbum', opId: opId(), albumId: id, name: name.trim() }]))) {
    database().runSync('DELETE FROM album WHERE id = ?', id)
    timelineChanged()
    return null
  }
  if (ids.length > 0) await addToServerAlbum(id, ids)
  return id
}

/** Asks for a name, as Photos' New Album does, then makes the album with these photos in it. */
export function promptNewAlbum(ids: string[] = [], made?: (id: string, name: string) => void): void {
  Alert.prompt(
    'New Album',
    'Enter a name for this album.',
    [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Save',
        isPreferred: true,
        onPress: (name?: string) => {
          if (!name?.trim()) return
          void createServerAlbum(name, ids).then((id) => id && made?.(id, name.trim()))
        },
      },
    ],
    'plain-text',
  )
}

/** Takes photos out of an album; the photos stay in the library. */
export async function removeFromServerAlbum(album: string, ids: string[]): Promise<boolean> {
  const db = database()
  const pending = ids.filter((id) => !isRemote(id)).map((id) => id.replace(/^ph:\/\//, ''))
  for (const localId of pending) db.runSync('DELETE FROM album_pending WHERE album_id = ? AND local_id = ?', album, localId)
  const { server } = resolve(ids)
  db.withTransactionSync(() => {
    for (const assetId of server) db.runSync('DELETE FROM album_asset WHERE album_id = ? AND asset_id = ?', album, assetId)
  })
  timelineChanged()
  if (server.length === 0) return true
  const ops: Op[] = []
  for (let i = 0; i < server.length; i += 500) ops.push({ type: 'RemoveFromAlbum', opId: opId(), albumId: album, assetIds: server.slice(i, i + 500) })
  return send('remove from the album', ops)
}

export function promptRenameAlbum(album: string, current: string, renamed?: (name: string) => void): void {
  Alert.prompt(
    'Rename Album',
    undefined,
    [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Save',
        isPreferred: true,
        onPress: (name?: string) => {
          const next = name?.trim()
          if (!next || next === current) return
          database().runSync('UPDATE album SET name = ?, updated_at = ? WHERE id = ?', next, Date.now(), album)
          timelineChanged()
          renamed?.(next)
          void send('rename the album', [{ type: 'RenameAlbum', opId: opId(), albumId: album, name: next }])
        },
      },
    ],
    'plain-text',
    current,
  )
}

/** Deletes an album after asking, as Photos does; its photos stay in the library. */
export function confirmDeleteAlbum(album: string, name: string, deleted?: () => void): void {
  Alert.alert(`Delete "${name}"?`, 'The photos in it stay in your library.', [
    { text: 'Cancel', style: 'cancel' },
    {
      text: 'Delete Album',
      style: 'destructive',
      onPress: () => {
        const db = database()
        db.withTransactionSync(() => {
          db.runSync('DELETE FROM album WHERE id = ?', album)
          db.runSync('DELETE FROM album_asset WHERE album_id = ?', album)
          db.runSync('DELETE FROM album_pending WHERE album_id = ?', album)
        })
        timelineChanged()
        deleted?.()
        void send('delete the album', [{ type: 'DeleteAlbum', opId: opId(), albumId: album }])
      },
    },
  ])
}

let flushing = false

/** Photos added to an album before they were on the server, now that they are, go into it there. */
async function flushPending(): Promise<void> {
  if (flushing || !serverClient()) return
  if (!database().getFirstSync('SELECT 1 FROM album_pending LIMIT 1')) return
  flushing = true
  try {
    const rows = database().getAllSync<{ album_id: string; local_id: string; asset_id: string }>(
      `SELECT p.album_id, p.local_id, c.asset_id FROM album_pending p
       JOIN album a ON a.id = p.album_id
       JOIN local_asset l ON l.id = p.local_id
       JOIN remote_checksum c ON c.checksum = l.checksum
       JOIN remote_asset r ON r.id = c.asset_id AND r.deleted_at IS NULL`,
    )
    const byAlbum = new Map<string, typeof rows>()
    for (const row of rows) byAlbum.set(row.album_id, [...(byAlbum.get(row.album_id) ?? []), row])
    for (const [album, landed] of byAlbum) {
      const assetIds = [...new Set(landed.map((r) => r.asset_id))]
      const server = serverClient()
      if (!server) return
      try {
        const { results } = await server.applyOps([{ type: 'AddToAlbum', opId: opId(), albumId: album, assetIds }])
        if (results[0]?.status === 'rejected') continue
      } catch {
        // Tried again with the next page of the feed.
        continue
      }
      const db = database()
      db.withTransactionSync(() => {
        for (const row of landed) db.runSync('DELETE FROM album_pending WHERE album_id = ? AND local_id = ?', album, row.local_id)
      })
    }
  } finally {
    flushing = false
  }
}

let installed = false

/** Keeps photos added to albums before their backup on their way into them. */
export function installServerAlbums(): void {
  if (installed) return
  installed = true
  onFeedApplied(() => void flushPending())
  // A photo the server already had comes back from its backup as done, with no feed change.
  ImageryMedia?.addListener?.('onBackupChange', () => void flushPending())
  void flushPending()
}
