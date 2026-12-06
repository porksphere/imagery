import type { Op } from '@imagery/contracts'
import { useSyncExternalStore } from 'react'
import { applyOps, newId, saveAsset } from './api.ts'
import { toast } from './toast.tsx'

let version = 0
const listeners = new Set<() => void>()

/** Bumped by every change made here to which photos are where, so each page reads its list again. */
export function useLibraryVersion(): number {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => version,
  )
}

/** Tells each page that photos came or went, so it reads its list again. */
export function libraryChanged(): void {
  version++
  listeners.forEach((listener) => listener())
}

const photos = (n: number) => (n === 1 ? '1 photo' : `${n.toLocaleString()} photos`)

/**
 * Sends the ops and says how it went. Some can be refused while the rest are taken (a photo in the
 * trash whose file was deleted outside Imagery has nothing to put back), so it counts.
 */
async function apply(what: string, ops: Op[], done: (n: number) => string): Promise<boolean> {
  let applied = 0
  let refused: string | undefined
  try {
    for (let i = 0; i < ops.length; i += 500) {
      const { results } = await applyOps(ops.slice(i, i + 500))
      applied += results.filter((r) => r.status !== 'rejected').length
      refused ??= results.find((r) => r.status === 'rejected')?.error
    }
  } catch (err) {
    refused = err instanceof Error ? err.message : String(err)
  }
  if (applied > 0) libraryChanged()
  const left = ops.length - applied
  if (left === 0) toast(done(applied))
  else if (applied === 0) toast(`Couldn't ${what}: ${refused ?? 'the server refused the change'}`)
  else toast(`${done(applied)}. ${photos(left)} left as ${left === 1 ? 'it was' : 'they were'}: ${refused ?? 'the server refused the change'}`)
  return applied > 0
}

/** Out of Photos and into the Archive, still in its albums, as Google Photos archives; or back. */
export const setArchived = (ids: string[], value: boolean) =>
  apply(
    value ? 'archive' : 'unarchive',
    ids.map((assetId) => ({ type: 'SetArchived', opId: newId(), assetId, value })),
    (n) => (value ? `Archived ${photos(n)}` : `Unarchived ${photos(n)}`),
  )

/** The heart on each, or off each. */
export const setFavorites = (ids: string[], value: boolean) =>
  apply(
    value ? 'favorite' : 'unfavorite',
    ids.map((assetId) => ({ type: 'SetFavorite', opId: newId(), assetId, value })),
    (n) => (value ? `Added ${photos(n)} to your favorites` : `Took ${photos(n)} out of your favorites`),
  )

/** Into the trash for 30 days, or back out of it. */
export const setTrashed = (ids: string[], value: boolean) =>
  apply(
    value ? 'delete' : 'restore',
    ids.map((assetId) => ({ type: 'SetTrashed', opId: newId(), assetId, value })),
    (n) => (value ? `Moved ${photos(n)} to the trash` : `Restored ${photos(n)}`),
  )

/** Copies someone else's photos, from an album or a partner's library, into the account's own. */
export async function saveToLibrary(ids: string[]): Promise<void> {
  try {
    const saved = await Promise.all(ids.map((id) => saveAsset(id)))
    const fresh = saved.filter((s) => !s.already).length
    if (fresh > 0) libraryChanged()
    toast(fresh === 0 ? 'Already in your library' : fresh === 1 ? 'Saved to your library' : `Saved ${fresh.toLocaleString()} to your library`)
  } catch (err) {
    toast(`Couldn't save: ${err instanceof Error ? err.message : String(err)}`)
  }
}

/** Gone for good, before their 30 days are up. */
export const deleteForever = (ids: string[]) =>
  apply(
    'delete for good',
    ids.map((assetId) => ({ type: 'DeleteForever', opId: newId(), assetId })),
    (n) => `Deleted ${photos(n)} for good`,
  )
