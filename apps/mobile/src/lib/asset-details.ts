import { useEffect, useReducer, useState } from 'react'
import { type AssetDetails, ImageryMedia } from '../../modules/imagery-media'
import { isBackedUp } from '@/core/backup'
import { database } from '@/core/db'
import { isRemote, remoteAssetId, useTimelineGeneration } from './library'

// Read once per asset for the session: the title asks for the place, the info panel for the rest.
const details = new Map<string, Promise<AssetDetails | null>>()
const places = new Map<string, Promise<string | null>>()

function localId(id: string): string {
  return id.startsWith('ph://') ? id.slice(5) : id
}

function read(id: string, exif: boolean): Promise<AssetDetails | null> {
  const key = `${id}:${exif ? 'exif' : 'plain'}`
  let found = details.get(key)
  if (!found) {
    found = ImageryMedia?.assetDetails?.(localId(id), exif).catch(() => null) ?? Promise.resolve(null)
    details.set(key, found)
  }
  return found
}

/** Where a photo only on the server was taken, as its feed says; null for none or a photo on this iPhone. */
export function useServerPlace(id: string): { latitude: number; longitude: number } | null {
  const generation = useTimelineGeneration()
  const [place, setPlace] = useState<{ id: string; at: { latitude: number; longitude: number } | null } | null>(null)
  useEffect(() => {
    if (!isRemote(id)) return
    const row = database().getFirstSync<{ lat: number | null; lon: number | null }>(
      'SELECT lat, lon FROM remote_asset WHERE id = ?',
      remoteAssetId(id),
    )
    setPlace({ id, at: row?.lat != null && row.lon != null ? { latitude: row.lat, longitude: row.lon } : null })
  }, [id, generation])
  return place?.id === id ? place.at : null
}

/** The camera a photo only on the server was taken with, as its feed says; null for none or a photo on this iPhone. */
export function useServerCamera(id: string): string | null {
  const generation = useTimelineGeneration()
  const [camera, setCamera] = useState<{ id: string; name: string | null } | null>(null)
  useEffect(() => {
    if (!isRemote(id)) return
    const row = database().getFirstSync<{ camera: string | null }>('SELECT camera FROM remote_asset WHERE id = ?', remoteAssetId(id))
    setCamera({ id, name: row?.camera || null })
  }, [id, generation])
  return camera?.id === id ? camera.name : null
}

/** What PhotoKit knows about a photo on this iPhone; null for one only on the server. */
export function useAssetDetails(id: string, exif = false): AssetDetails | null {
  const [value, setValue] = useState<{ id: string; details: AssetDetails | null } | null>(null)
  useEffect(() => {
    if (isRemote(id)) return
    let live = true
    void read(id, exif).then((d) => live && setValue({ id, details: d }))
    return () => {
      live = false
    }
  }, [id, exif])
  return value?.id === id ? value.details : null
}

/** The town a photo was taken in, as Photos titles it, once its place has been looked up. */
export function usePlace(asset: { latitude?: number; longitude?: number } | null): string | null {
  const latitude = asset?.latitude
  const longitude = asset?.longitude
  const key = latitude !== undefined && longitude !== undefined ? `${latitude.toFixed(3)},${longitude.toFixed(3)}` : null
  const [value, setValue] = useState<{ key: string; place: string | null } | null>(null)
  useEffect(() => {
    if (key === null || latitude === undefined || longitude === undefined) return
    let found = places.get(key)
    if (!found) {
      found = (ImageryMedia?.placeName?.(latitude, longitude).catch(() => null) ?? Promise.resolve(null)).then((place) => {
        // Offline, or the lookup refused: asked again next time rather than never.
        if (place === null) places.delete(key)
        return place
      })
      places.set(key, found)
    }
    let live = true
    void found.then((place) => live && setValue({ key, place }))
    return () => {
      live = false
    }
  }, [key, latitude, longitude])
  return value && value.key === key ? value.place : null
}

export interface Storage {
  /** On this iPhone. */
  local: boolean
  /** Safely on the server: a server photo with the original's checksum, not in its trash. */
  backed: boolean
  /** On its way to the server. */
  backup: 'queued' | 'uploading' | 'failed' | null
}

/** Where a photo is kept, kept current as backups move and the server's library changes. */
export function useStorage(id: string): Storage {
  const generation = useTimelineGeneration()
  const [tick, bump] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    const subscription = ImageryMedia?.addListener?.('onBackupChange', () => bump())
    return () => subscription?.remove()
  }, [])
  const local = !isRemote(id)
  // Read on each render: the generation and the runner's notices are what make one.
  void generation
  void tick
  return {
    local,
    backed: !local || isBackedUp(id),
    backup: local ? (ImageryMedia?.backupState?.(id.replace(/^ph:\/\//, '')) ?? null) : null,
  }
}
