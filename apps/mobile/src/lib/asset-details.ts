import type { Place } from '@imagery/places'
import { useEffect, useMemo, useReducer, useState } from 'react'
import { type AssetDetails, ImageryMedia } from '../../modules/imagery-media'
import { isBackedUp } from '@/core/backup'
import { isEditedOnServer } from './back-up'
import { database } from '@/core/db'
import { isRemote, remoteAssetId, useTimelineGeneration } from './library'
import { othersPhoto } from './server-albums'
import { placeFor, usePlacesVersion } from './places'

// Read once per asset for the session: the title asks for the coordinates, the info panel for the rest.
const details = new Map<string, Promise<AssetDetails | null>>()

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

export interface Caption {
  /** The server's photo the caption is kept on. */
  assetId: string
  text: string
  /** The account's own photo, not in the server's trash: only that one's caption is its to change. */
  editable: boolean
}

/**
 * A photo's caption, as the server keeps it: its own for a photo only there, its copy's for one on
 * this iPhone that is backed up. Null for a photo the server doesn't have, which has none to keep.
 */
export function useCaption(id: string): Caption | null {
  const generation = useTimelineGeneration()
  return useMemo(() => {
    void generation
    const columns = 'r.id, r.description, r.shared, r.partner, r.deleted_at'
    const row = isRemote(id)
      ? database().getFirstSync<CaptionRow>(`SELECT ${columns} FROM remote_asset r WHERE r.id = ?`, remoteAssetId(id))
      : database().getFirstSync<CaptionRow>(
          `SELECT ${columns} FROM local_asset l JOIN remote_checksum c ON c.checksum = l.checksum
           JOIN remote_asset r ON r.id = c.asset_id AND r.deleted_at IS NULL AND r.shared = 0 AND r.partner = 0
           WHERE l.id = ?`,
          localId(id),
        )
    return row ? { assetId: row.id, text: row.description ?? '', editable: row.shared === 0 && row.partner === 0 && row.deleted_at === null } : null
  }, [id, generation])
}

interface CaptionRow {
  id: string
  description: string | null
  shared: number
  partner: number
  deleted_at: number | null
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

/**
 * Where a photo was taken, in words, named offline from Imagery's published list of places, never
 * by sending its coordinates anywhere: the server's name for a photo it has, which the phone's list
 * matches, and otherwise the phone's own, from the coordinates given.
 */
export function usePhotoPlace(id: string, at: { latitude: number; longitude: number } | null): Place | null {
  const version = usePlacesVersion()
  const generation = useTimelineGeneration()
  const latitude = at?.latitude
  const longitude = at?.longitude
  return useMemo(() => {
    void version
    void generation
    if (isRemote(id)) {
      const row = database().getFirstSync<{ place_city: string | null; place_area: string | null; place_region: string | null; place_country: string | null }>(
        'SELECT place_city, place_area, place_region, place_country FROM remote_asset WHERE id = ?',
        remoteAssetId(id),
      )
      if (row?.place_country) return { city: row.place_city, area: row.place_area, region: row.place_region, country: row.place_country }
    }
    return latitude !== undefined && longitude !== undefined ? placeFor(latitude, longitude) : null
  }, [id, latitude, longitude, version, generation])
}

export interface Storage {
  /** On this iPhone. */
  local: boolean
  /** Safely on the server: a server photo with the original's checksum, not in its trash. */
  backed: boolean
  /** On its way to the server. */
  backup: 'queued' | 'uploading' | 'failed' | null
  /** Only on the server, and shown there as an edit of its original. */
  edited: boolean
  /** Someone else's photo, seen through a shared album or a partner's library: who added it or
   *  whose library it is, and whether a copy is the account's. */
  theirs: { addedBy: string | null; partner: string | null; saved: boolean } | null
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
    edited: isEditedOnServer(id),
    theirs: othersPhoto(id),
  }
}
