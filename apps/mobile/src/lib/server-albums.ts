import type { AlbumMember, AlbumV1, Op, Person, PersonAccess } from '@imagery/contracts'
import * as Haptics from 'expo-haptics'
import { useMemo } from 'react'
import { Alert } from 'react-native'
import { currentAccount, serverClient } from '@/core/account'
import { requestBackup } from '@/core/backup'
import { database } from '@/core/db'
import { onFeedApplied, saveAlbum } from '@/core/sync'
import { ImageryMedia } from '../../modules/imagery-media'
import { isRemote, remoteAssetId, timelineChanged, useTimelineGeneration } from './library'

export interface ServerAlbum {
  id: string
  name: string
  updatedAt: number
  /** The server's photo chosen for its card; null where none was, and the newest stands there. */
  coverId: string | null
  /** Whose it is, on an album someone shared with this account; null on its own. */
  owner: Person | null
  /** What this account may do in an album shared with it; null on its own. */
  access: PersonAccess | null
  /** Who its own album is shared with. */
  people: AlbumMember[]
  /** On an album from another server: photos the account added that the server refused. */
  refused: NonNullable<AlbumV1['refused']> | null
}

/** What this account may do in an album: everything in its own, else what its owner allowed. */
export type AlbumRole = 'owner' | PersonAccess

export const roleOf = (album: ServerAlbum): AlbumRole => album.access ?? 'owner'

/** An album's name where it is listed beside the account's own: someone else's says whose it is. */
export const albumLabel = (album: ServerAlbum): string => (album.owner ? `${album.name} (${album.owner.name})` : album.name)

interface AlbumRow {
  id: string
  name: string
  updatedAt: number
  coverId: string | null
  owner: string | null
  access: PersonAccess | null
  people: string | null
  refused: string | null
}

const ALBUM_COLUMNS = 'id, name, updated_at AS updatedAt, cover_id AS coverId, owner, access, people, refused'

function albumOf(row: AlbumRow): ServerAlbum {
  return {
    ...row,
    owner: row.owner ? (JSON.parse(row.owner) as Person) : null,
    people: row.people ? (JSON.parse(row.people) as AlbumMember[]) : [],
    refused: row.refused ? (JSON.parse(row.refused) as ServerAlbum['refused']) : null,
  }
}

function readAlbums(where: string): ServerAlbum[] {
  return database().getAllSync<AlbumRow>(`SELECT ${ALBUM_COLUMNS} FROM album WHERE ${where} ORDER BY updated_at DESC`).map(albumOf)
}

/** The account's own albums, the most recently changed first, from the phone's copy of the server's. */
export function useServerAlbums(): ServerAlbum[] {
  const generation = useTimelineGeneration()
  return useMemo(() => {
    void generation
    return readAlbums('access IS NULL')
  }, [generation])
}

/** The albums other accounts on the server share with this one. */
export function useSharedAlbums(): ServerAlbum[] {
  const generation = useTimelineGeneration()
  return useMemo(() => {
    void generation
    return readAlbums('access IS NOT NULL')
  }, [generation])
}

/** The albums photos can be added to: the account's own, and those shared with it to add to. */
export function useAlbumsToAddTo(): ServerAlbum[] {
  const generation = useTimelineGeneration()
  return useMemo(() => {
    void generation
    return readAlbums("access IS NULL OR access = 'add'")
  }, [generation])
}

export function serverAlbum(id: string): ServerAlbum | null {
  const row = database().getFirstSync<AlbumRow>(`SELECT ${ALBUM_COLUMNS} FROM album WHERE id = ?`, id)
  return row ? albumOf(row) : null
}

export function useServerAlbum(id: string | null): ServerAlbum | null {
  const generation = useTimelineGeneration()
  return useMemo(() => {
    void generation
    return id ? serverAlbum(id) : null
  }, [id, generation])
}

/** The photo chosen for an album's card, as the grid knows it: this iPhone's copy where it has one, else the server's. */
export function chosenCover(album: ServerAlbum): string | undefined {
  if (!album.coverId) return undefined
  const db = database()
  const here = db.getFirstSync<{ id: string }>(
    'SELECT l.id FROM remote_checksum c JOIN local_asset l ON l.checksum = c.checksum WHERE c.asset_id = ? LIMIT 1',
    album.coverId,
  )
  if (here) return `ph://${here.id}`
  const there = db.getFirstSync<{ updated_at: number }>('SELECT updated_at FROM remote_asset WHERE id = ? AND deleted_at IS NULL', album.coverId)
  return there ? `imagery://${album.coverId}?v=${there.updated_at}` : undefined
}

/** Which of these grid ids are someone else's photos, seen through a shared album or a partner's library. */
export function othersPhotos(ids: string[]): Set<string> {
  const remote = ids.filter(isRemote)
  const theirs = new Set<string>()
  const db = database()
  for (let i = 0; i < remote.length; i += 500) {
    const chunk = remote.slice(i, i + 500)
    const rows = db.getAllSync<{ id: string }>(
      `SELECT id FROM remote_asset WHERE shared = 1 AND id IN (${chunk.map(() => '?').join(', ')})`,
      ...chunk.map(remoteAssetId),
    )
    const shared = new Set(rows.map((r) => r.id))
    for (const id of chunk) if (shared.has(remoteAssetId(id))) theirs.add(id)
  }
  return theirs
}

/**
 * Someone else's photo as the account sees it: who added it to an album, whose library it is from
 * where a partner shares theirs, and whether a copy is in the account's own library.
 */
export function othersPhoto(id: string): { addedBy: string | null; partner: string | null; saved: boolean } | null {
  if (!isRemote(id)) return null
  const row = database().getFirstSync<{ added_by: string | null; partner: string | null; saved: number }>(
    `SELECT (SELECT coalesce(m.added_by, json_extract(a.owner, '$.name')) FROM album_asset m JOIN album a ON a.id = m.album_id
             WHERE m.asset_id = r.id LIMIT 1) AS added_by,
            CASE WHEN r.partner = 1 THEN (SELECT json_extract(p.person, '$.name') FROM partner p
                                          WHERE p.library_id = r.library_id AND p.library = 'theirs') END AS partner,
            EXISTS (SELECT 1 FROM remote_asset o WHERE o.checksum = r.checksum AND o.shared = 0 AND o.deleted_at IS NULL) AS saved
     FROM remote_asset r WHERE r.id = ? AND r.shared = 1`,
    remoteAssetId(id),
  )
  return row ? { addedBy: row.added_by, partner: row.partner, saved: row.saved === 1 } : null
}

/**
 * Copies photos seen through a shared album into the account's own library, filed by their dates;
 * the copies come back through the feed as the account's own photos.
 */
export async function saveToLibrary(ids: string[]): Promise<boolean> {
  const server = serverClient()
  if (!server) return false
  const theirs = [...othersPhotos(ids)].map(remoteAssetId)
  let failed: unknown = null
  for (const assetId of theirs) {
    try {
      await server.saveAsset(assetId)
    } catch (error) {
      failed ??= error
    }
  }
  if (failed) {
    Alert.alert(
      theirs.length === 1 ? "Couldn't Save the Photo" : "Couldn't Save Them All",
      failed instanceof Error ? failed.message : String(failed),
    )
    return false
  }
  void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
  return true
}

/** Shares an album with someone on the server, or changes what they may do in it. */
export async function sharePerson(albumId: string, person: Person, access: PersonAccess): Promise<boolean> {
  const server = serverClient()
  if (!server) return false
  try {
    saveAlbum(await server.sharePerson(albumId, person.id, access))
    timelineChanged()
    return true
  } catch (error) {
    Alert.alert(`Couldn't Share with ${person.name}`, error instanceof Error ? error.message : String(error))
    return false
  }
}

/**
 * Shares an album with someone by their address, here or on another server, and says when they are
 * invited: someone elsewhere sees the album once they accept it.
 */
export async function shareAddress(albumId: string, address: string, access: PersonAccess): Promise<boolean> {
  const server = serverClient()
  if (!server) return false
  const typed = address.trim().toLowerCase()
  try {
    const album = await server.shareAddress(albumId, typed, access)
    saveAlbum(album)
    timelineChanged()
    const added = album.sharedWith?.find((m) => m.address === typed)
    if (added?.pending) Alert.alert(`Invited ${added.name}`, `“${album.name}” shows for ${added.name} once they accept it.`)
    return true
  } catch (error) {
    Alert.alert(`Couldn't Share with ${typed}`, error instanceof Error ? error.message : String(error))
    return false
  }
}

/** Stops sharing an album with someone, after asking: the photos they added leave it with them. */
export function confirmUnsharePerson(album: ServerAlbum, person: AlbumMember): void {
  Alert.alert(
    person.pending ? `Withdraw the Invitation to ${person.name}?` : `Stop Sharing with ${person.name}?`,
    person.access === 'add' && !person.pending ? `The photos ${person.name} added leave the album. They stay in ${person.name}'s library.` : undefined,
    [
      { text: 'Cancel', style: 'cancel' },
      {
        text: person.pending ? 'Withdraw' : 'Stop Sharing',
        style: 'destructive',
        onPress: async () => {
          const server = serverClient()
          if (!server) return
          try {
            await server.unsharePerson(album.id, person.id)
          } catch (error) {
            Alert.alert("Couldn't Stop Sharing", error instanceof Error ? error.message : String(error))
            return
          }
          const people = album.people.filter((p) => p.id !== person.id)
          database().runSync('UPDATE album SET people = ? WHERE id = ?', people.length ? JSON.stringify(people) : null, album.id)
          timelineChanged()
        },
      },
    ],
  )
}

/** Leaves an album shared with this account, after asking: what it added leaves the album with it. */
/** How many of the photos the account added an album's server refused, as its note says it. */
export const refusedTitle = (count: number): string => (count === 1 ? 'A Photo Wasn’t Added' : `${count.toLocaleString()} Photos Weren’t Added`)

/** Says why an album's server refused the account's photos, with Dismiss to stop saying so. */
export function explainRefused(album: ServerAlbum): void {
  const refused = album.refused
  if (!refused) return
  Alert.alert(refusedTitle(refused.count), `${refused.reason}. ${refused.count === 1 ? 'It’s' : 'They’re'} still in your library.`, [
    { text: 'OK', style: 'cancel' },
    {
      text: 'Dismiss',
      onPress: async () => {
        const server = serverClient()
        if (!server) return
        try {
          await server.dismissRefused(album.id)
        } catch (error) {
          Alert.alert('Couldn’t Dismiss It', error instanceof Error ? error.message : String(error))
          return
        }
        database().runSync('UPDATE album SET refused = NULL WHERE id = ?', album.id)
        timelineChanged()
      },
    },
  ])
}

export function confirmLeaveAlbum(album: ServerAlbum, left?: () => void): void {
  Alert.alert(
    `Leave "${album.name}"?`,
    album.access === 'add' ? 'The photos you added leave it too. They stay in your library.' : `You can see it again if ${album.owner?.name ?? 'its owner'} shares it with you again.`,
    [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Leave Album',
        style: 'destructive',
        onPress: async () => {
          const server = serverClient()
          const me = currentAccount()?.user.id
          if (!server || !me) return
          try {
            await server.unsharePerson(album.id, me)
          } catch (error) {
            Alert.alert("Couldn't Leave the Album", error instanceof Error ? error.message : String(error))
            return
          }
          const db = database()
          db.withTransactionSync(() => {
            db.runSync('DELETE FROM album WHERE id = ?', album.id)
            db.runSync('DELETE FROM album_asset WHERE album_id = ?', album.id)
            db.runSync('DELETE FROM album_pending WHERE album_id = ?', album.id)
          })
          timelineChanged()
          left?.()
        },
      },
    ],
  )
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
  // Only the account's own photos go into an album; someone else's are saved to its library first.
  const theirs = othersPhotos(ids)
  if (theirs.size === ids.length && ids.length > 0) {
    Alert.alert('Save to Your Library First', 'Only your own photos can be added to an album. Save these to your library, then add the copies.')
    return false
  }
  const { server, local } = resolve(ids.filter((id) => !theirs.has(id)))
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

/**
 * Makes a photo the picture on its album's card, as Photos' Make Key Photo does. The server keeps
 * the choice by its own photo, so one added here that is still going up waits for that.
 */
export async function setAlbumCover(album: string, id: string): Promise<boolean> {
  const db = database()
  const assetId =
    resolve([id]).server[0] ??
    // Before this iPhone has hashed a photo, the timeline knows its server copy by the shot and shape.
    db.getFirstSync<{ asset_id: string }>(
      `SELECT m.asset_id FROM album_asset m JOIN remote_asset r ON r.id = m.asset_id AND r.shared = 0
       JOIN local_asset l ON l.shot_sec BETWEEN r.shot_sec - 1 AND r.shot_sec + 1 AND l.dims = r.dims
       WHERE m.album_id = ? AND l.id = ?`,
      album,
      id.replace(/^ph:\/\//, ''),
    )?.asset_id
  if (!assetId) {
    Alert.alert('Still Backing Up', 'This photo can be the album’s key photo once it is on your server.')
    return false
  }
  const before = db.getFirstSync<{ cover_id: string | null }>('SELECT cover_id FROM album WHERE id = ?', album)?.cover_id ?? null
  db.runSync('UPDATE album SET cover_id = ?, updated_at = ? WHERE id = ?', assetId, Date.now(), album)
  timelineChanged()
  void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
  if (await send('change the key photo', [{ type: 'SetAlbumCover', opId: opId(), albumId: album, assetId }])) return true
  db.runSync('UPDATE album SET cover_id = ? WHERE id = ?', before, album)
  timelineChanged()
  return false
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
