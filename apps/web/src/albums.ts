import type { AlbumSummary, InviteV1, Op } from '@imagery/contracts'
import { useSyncExternalStore } from 'react'
import { acceptInvite as accept, albums as fetchAlbums, change, declineInvite as decline, joinLink, newId, unsharePerson } from './api.ts'
import { refreshPartners } from './partners.ts'

interface State {
  albums: AlbumSummary[] | null
  /** The albums other accounts share with this one, here or on other servers. */
  shared: AlbumSummary[] | null
  /** Albums people on other servers want to share, waiting for an answer. */
  invites: InviteV1[] | null
  /** Bumped by every change, so a page showing an album reads it again. */
  version: number
}

let state: State = { albums: null, shared: null, invites: null, version: 0 }
const listeners = new Set<() => void>()

function set(next: Partial<State>) {
  state = { ...state, ...next }
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The account's albums, the most recently changed first; null until first read. */
export function useAlbums(): AlbumSummary[] | null {
  return useSyncExternalStore(subscribe, () => state.albums)
}

export function useSharedAlbums(): AlbumSummary[] | null {
  return useSyncExternalStore(subscribe, () => state.shared)
}

export function useInvites(): InviteV1[] | null {
  return useSyncExternalStore(subscribe, () => state.invites)
}

export function useAlbumsVersion(): number {
  return useSyncExternalStore(subscribe, () => state.version)
}

let reading: Promise<void> | null = null

export function refreshAlbums(): Promise<void> {
  reading ??= fetchAlbums()
    .then(({ albums, shared, invites }) => set({ albums, shared: shared ?? [], invites: invites ?? [] }))
    .finally(() => {
      reading = null
    })
  return reading
}

async function apply(ops: Op[]): Promise<void> {
  for (let i = 0; i < ops.length; i += 500) await change(ops.slice(i, i + 500))
  set({ version: state.version + 1 })
  await refreshAlbums()
}

function inBatches(type: 'AddToAlbum' | 'RemoveFromAlbum', albumId: string, assetIds: string[]): Op[] {
  const ops: Op[] = []
  for (let i = 0; i < assetIds.length; i += 500) ops.push({ type, opId: newId(), albumId, assetIds: assetIds.slice(i, i + 500) })
  return ops
}

/** Makes an album, with these photos in it if any, and resolves with its id. */
export async function createAlbum(name: string, assetIds: string[] = []): Promise<string> {
  const albumId = newId()
  await apply([{ type: 'CreateAlbum', opId: newId(), albumId, name }, ...inBatches('AddToAlbum', albumId, assetIds)])
  return albumId
}

export const renameAlbum = (albumId: string, name: string) => apply([{ type: 'RenameAlbum', opId: newId(), albumId, name }])
export const deleteAlbum = (albumId: string) => apply([{ type: 'DeleteAlbum', opId: newId(), albumId }])
export const addToAlbum = (albumId: string, assetIds: string[]) => apply(inBatches('AddToAlbum', albumId, assetIds))
export const removeFromAlbum = (albumId: string, assetIds: string[]) => apply(inBatches('RemoveFromAlbum', albumId, assetIds))
/** Leaves an album someone shared, or takes someone out of one of the account's own. */
export async function removePerson(albumId: string, userId: string): Promise<void> {
  await unsharePerson(albumId, userId)
  set({ version: state.version + 1 })
  await refreshAlbums()
}

export const setAlbumCover = (albumId: string, assetId: string | null) => apply([{ type: 'SetAlbumCover', opId: newId(), albumId, assetId }])

/**
 * Accepts an album or a whole library from someone on another server, which is then shared with you
 * like any other; answers the page it is on.
 */
export async function acceptInvite(id: string): Promise<string> {
  const accepted = await accept(id)
  set({ invites: state.invites?.filter((i) => i.id !== id) ?? null })
  if ('library' in accepted) {
    await refreshPartners()
    return `/partners/${accepted.person.id}`
  }
  await refreshAlbums()
  return `/albums/${accepted.id}`
}

/** Joins the album of a link someone sent, on this server or another; it is then shared with you like any other. */
export async function joinAlbum(link: string, password?: string): Promise<string> {
  const album = await joinLink(link, password)
  await refreshAlbums()
  return album.id
}

/** Declines an album or a library from someone on another server, with `block` anything more from them, and with `blockServer` from their server. */
export async function declineInvite(id: string, block: boolean, blockServer = false): Promise<void> {
  await decline(id, block, blockServer)
  set({ invites: state.invites?.filter((i) => i.id !== id) ?? null })
  await refreshAlbums()
}
