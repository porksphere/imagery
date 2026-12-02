import { useEffect, useState } from 'react'
import { useAccount } from '@/core/account'
import { database } from '@/core/db'
import { useTimelineGeneration } from './library'

export interface MapPoints {
  ids: string[]
  latitudes: number[]
  longitudes: number[]
}

const EMPTY: MapPoints = { ids: [], latitudes: [], longitudes: [] }

/** Every photo the Library shows that says where it was taken, newest first, read again as it changes. */
export function useMapPoints(): MapPoints {
  const generation = useTimelineGeneration()
  const signedIn = useAccount() !== null
  const [points, setPoints] = useState<MapPoints>(EMPTY)
  useEffect(() => {
    let live = true
    void database()
      .getAllAsync<{ id: string; lat: number; lon: number }>(
        `SELECT id, lat, lon FROM timeline_v1 WHERE archived = 0 AND album_only = 0 AND lat IS NOT NULL AND lon IS NOT NULL
         ${signedIn ? '' : 'AND remote = 0'} ORDER BY sort DESC, id DESC`,
      )
      .then((rows) => {
        if (!live) return
        setPoints({ ids: rows.map((r) => r.id), latitudes: rows.map((r) => r.lat), longitudes: rows.map((r) => r.lon) })
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [generation, signedIn])
  return points
}

/** A small area around one point, to open the photos taken right there. */
export function aroundPoint(latitude: number, longitude: number): { south: number; west: number; north: number; east: number } {
  const pad = 0.0005
  return { south: latitude - pad, west: longitude - pad, north: latitude + pad, east: longitude + pad }
}
