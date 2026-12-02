import type { Op } from '@imagery/contracts'
import { useSyncExternalStore } from 'react'
import { change, newId } from './api.ts'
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

async function apply(what: string, ops: Op[], done: string): Promise<boolean> {
  try {
    for (let i = 0; i < ops.length; i += 500) await change(ops.slice(i, i + 500))
    libraryChanged()
    toast(done)
    return true
  } catch (err) {
    toast(`Couldn't ${what}: ${err instanceof Error ? err.message : String(err)}`)
    return false
  }
}

/** Out of Photos and into the Archive, still in its albums, as Google Photos archives; or back. */
export const setArchived = (ids: string[], value: boolean) =>
  apply(
    value ? 'archive' : 'unarchive',
    ids.map((assetId) => ({ type: 'SetArchived', opId: newId(), assetId, value })),
    value ? `Archived ${photos(ids.length)}` : `Unarchived ${photos(ids.length)}`,
  )

/** Into the trash for 30 days, or back out of it. */
export const setTrashed = (ids: string[], value: boolean) =>
  apply(
    value ? 'delete' : 'restore',
    ids.map((assetId) => ({ type: 'SetTrashed', opId: newId(), assetId, value })),
    value ? `Moved ${photos(ids.length)} to the trash` : `Restored ${photos(ids.length)}`,
  )

/** Gone for good, before their 30 days are up. */
export const deleteForever = (ids: string[]) =>
  apply(
    'delete for good',
    ids.map((assetId) => ({ type: 'DeleteForever', opId: newId(), assetId })),
    `Deleted ${photos(ids.length)} for good`,
  )
