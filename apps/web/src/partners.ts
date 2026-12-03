import type { PartnerList } from '@imagery/contracts'
import { useSyncExternalStore } from 'react'
import { leavePartner, partners as fetchPartners, setPartnerView, sharePartner, unsharePartner } from './api.ts'
import { libraryChanged } from './library.ts'

let list: PartnerList | null = null
const listeners = new Set<() => void>()

/** Who the account shares its library with, and whose libraries are shared with it; null until first read. */
export function usePartners(): PartnerList | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => list,
  )
}

let reading: Promise<void> | null = null

export function refreshPartners(): Promise<void> {
  reading ??= fetchPartners()
    .then((next) => {
      list = next
      listeners.forEach((listener) => listener())
    })
    .finally(() => {
      reading = null
    })
  return reading
}

export async function shareLibrary(userId: string, since: string | null): Promise<void> {
  await sharePartner(userId, since)
  await refreshPartners()
}

export async function stopSharingLibrary(userId: string): Promise<void> {
  await unsharePartner(userId)
  await refreshPartners()
}

/** Puts a partner's photos in Photos or takes them out; Photos reads its months again either way. */
export async function showInPhotos(userId: string, inPhotos: boolean): Promise<void> {
  await setPartnerView(userId, inPhotos)
  libraryChanged()
  await refreshPartners()
}

export async function stopSeeing(userId: string): Promise<void> {
  await leavePartner(userId)
  libraryChanged()
  await refreshPartners()
}
