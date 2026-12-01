import type { AlbumSummary, Op } from '@imagery/contracts'
import { useSyncExternalStore } from 'react'
import { albums as fetchAlbums, change, newId } from './api.ts'

interface State {
  albums: AlbumSummary[] | null
  /** Bumped by every change, so a page showing an album reads it again. */
  version: number
}

let state: State = { albums: null, version: 0 }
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

export function useAlbumsVersion(): number {
  return useSyncExternalStore(subscribe, () => state.version)
}

let reading: Promise<void> | null = null

export function refreshAlbums(): Promise<void> {
  reading ??= fetchAlbums()
    .then(({ albums }) => set({ albums }))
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
export const setAlbumCover = (albumId: string, assetId: string | null) => apply([{ type: 'SetAlbumCover', opId: newId(), albumId, assetId }])
