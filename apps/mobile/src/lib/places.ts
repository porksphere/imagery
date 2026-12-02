import { type Place, type PlaceIndex, type PlacesManifest, parsePlaces, placeOf } from '@imagery/places'
import { Directory, File, Paths } from 'expo-file-system'
import { gunzipSync, strFromU8 } from 'fflate'
import { useSyncExternalStore } from 'react'
import { getValue, setValue } from '@/core/db'

/** Where Imagery publishes its list of places each month, the same file the server names photos by. */
const PLACES_URL = 'https://github.com/porksphere/imagery/releases/download/places'
const WEEK = 7 * 24 * 60 * 60_000
const CHECKED = 'places.checked'

let index: PlaceIndex | null = null
let version: string | null = null
let checking = false
let error: string | null = null
const listeners = new Set<() => void>()

export interface PlacesStatus {
  version: string | null
  /** When the release was last asked for a newer list. */
  checkedAt: number | null
  checking: boolean
  error: string | null
}

let status: PlacesStatus = { version: null, checkedAt: null, checking: false, error: null }

function announce() {
  status = { version, checkedAt: Number(getValue(CHECKED) ?? 0) || null, checking, error }
  for (const listener of listeners) listener()
}

/** Which list the phone names places by, and how its last look for a newer one went. */
export function usePlacesStatus(): PlacesStatus {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => status,
  )
}

/** Looks for a newer list now, as the weekly look does. Resolves whether one was downloaded. */
export async function checkPlacesNow(): Promise<boolean> {
  if (checking) return false
  const before = version
  checking = true
  error = null
  announce()
  try {
    await check()
  } catch (err) {
    error = err instanceof Error ? err.message : String(err)
  } finally {
    checking = false
    announce()
  }
  return version !== before
}

/** The version of the list photos are named by, or null until one is on hand: re-renders a name when it changes. */
export function usePlacesVersion(): string | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => version,
  )
}

export function placesVersion(): string | null {
  return version
}

/** Calls `listener` whenever the list photos are named by changes. */
export function onPlacesChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Where a point is, by the list on hand: on this phone, with nothing sent anywhere. Null until a list is. */
export function placeFor(latitude: number, longitude: number): Place | null {
  return index ? placeOf(index, latitude, longitude) : null
}

const dir = () => new Directory(Paths.document, 'places')

/** Hands the JS thread back between slices of the list, so the app stays responsive reading it. */
const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

async function read(file: File): Promise<PlaceIndex> {
  const gz = new Uint8Array(await file.arrayBuffer())
  return parsePlaces(strFromU8(gunzipSync(gz)), pause)
}

async function loadKept(): Promise<void> {
  try {
    const manifest = new File(dir(), 'places.json')
    const data = new File(dir(), 'places.tsv.gz')
    if (!manifest.exists || !data.exists) return
    const kept = JSON.parse(await manifest.text()) as PlacesManifest
    index = await read(data)
    version = kept.version
    announce()
  } catch {
    // A copy that won't read is downloaded again.
  }
}

/**
 * Downloads the published list when it is newer than the one kept, as any device does, with or
 * without a server: a public file, the same for everyone, so nothing about the photos goes with it.
 */
async function check(): Promise<void> {
  const res = await fetch(`${PLACES_URL}/places.json`)
  if (!res.ok) throw new Error(`The list's release answered ${res.status}.`)
  const manifest = (await res.json()) as PlacesManifest
  setValue(CHECKED, String(Date.now()))
  if (!manifest.version || !manifest.file || manifest.version === version) return
  const folder = dir()
  if (!folder.exists) folder.create({ intermediates: true, idempotent: true })
  const download = new File(folder, 'download.tsv.gz')
  if (download.exists) download.delete()
  await File.downloadFileAsync(`${PLACES_URL}/${manifest.file}`, download)
  const next = await read(download)
  // A file cut short, or not the one the manifest describes, is never put in place.
  if (next.count !== manifest.count) {
    download.delete()
    throw new Error('The downloaded list was incomplete.')
  }
  const data = new File(folder, 'places.tsv.gz')
  if (data.exists) data.delete()
  download.move(data)
  const kept = new File(folder, 'places.json')
  if (kept.exists) kept.delete()
  kept.create()
  kept.write(JSON.stringify(manifest))
  index = next
  version = manifest.version
  announce()
}

let installed = false

/**
 * Names places on the phone from the list it keeps, and looks for a newer one once a week. The
 * first launch downloads it; until then (and offline from the start) photos simply go unnamed.
 */
export function installPlaces(): void {
  if (installed) return
  installed = true
  // After launch has settled: reading 237,000 places is a second or two of slices.
  setTimeout(() => {
    void loadKept().then(() => {
      const last = Number(getValue(CHECKED) ?? 0)
      if (!index || Date.now() - last > WEEK) void checkPlacesNow()
    })
  }, 1500)
}
