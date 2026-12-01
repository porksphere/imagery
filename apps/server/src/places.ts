import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'

/** Where a photo was taken, in words: the nearest town, its region, and its country. */
export interface Place {
  city: string | null
  region: string | null
  country: string
}

interface Town {
  lat: number
  lon: number
  city: string
  region: string
  country: string
}

/** A town this close names the place; past it, up to the farther distance, only its region and country do. */
const NEAR_KM = 25
const FAR_KM = 150

const FILE = join(import.meta.dirname, '..', 'data', 'places.tsv.gz')

let grid: Map<string, Town[]> | null = null

const cell = (lat: number, lon: number) => `${Math.floor(lat)},${Math.floor(lon)}`

/** GeoNames' towns of 15,000 people or more (scripts/build-places.ts), read once, by degree square. */
function towns(): Map<string, Town[]> {
  if (grid) return grid
  grid = new Map()
  let text = ''
  try {
    text = gunzipSync(readFileSync(FILE)).toString('utf8')
  } catch {
    // No place file: photos keep their coordinates and go without a name.
  }
  for (const line of text.split('\n')) {
    const [lat, lon, city, region, country] = line.split('\t')
    if (!lat || !lon || !city || !country) continue
    const town = { lat: Number(lat), lon: Number(lon), city, region: region ?? '', country }
    const key = cell(town.lat, town.lon)
    const list = grid.get(key)
    if (list) list.push(town)
    else grid.set(key, [town])
  }
  return grid
}

function km(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const rad = Math.PI / 180
  const dLat = (bLat - aLat) * rad
  const dLon = (bLon - aLon) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(dLon / 2) ** 2
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)))
}

/**
 * The place a photo was taken, named offline from its coordinates, as Photos names one: the nearest
 * town when there is one close by, and otherwise only the region and country of the nearest within
 * reach. Null out at sea or in the wilderness, and without the place file.
 */
export function placeOf(lat: number, lon: number): Place | null {
  const all = towns()
  let best: Town | null = null
  let bestKm = Infinity
  // FAR_KM is under two degrees of latitude anywhere; longitude's degrees narrow toward the poles.
  const reach = 2
  const lonReach = Math.min(180, Math.ceil(reach / Math.max(0.05, Math.cos((lat * Math.PI) / 180))))
  for (let dy = -reach; dy <= reach; dy++) {
    for (let dx = -lonReach; dx <= lonReach; dx++) {
      const x = ((((Math.floor(lon) + dx + 180) % 360) + 360) % 360) - 180
      for (const town of all.get(`${Math.floor(lat) + dy},${x}`) ?? []) {
        const d = km(lat, lon, town.lat, town.lon)
        if (d < bestKm) {
          bestKm = d
          best = town
        }
      }
    }
  }
  if (!best || bestKm > FAR_KM) return null
  return { city: bestKm <= NEAR_KM ? best.city : null, region: best.region || null, country: best.country }
}
