/**
 * Names where a photo was taken, offline, the same way on the server, the phones and the web: from
 * one published list of every populated place of 500 people or more (GeoNames, CC BY 4.0), built
 * by apps/server/scripts/build-places.ts and fetched from Imagery's own release, never per photo.
 *
 * The list's lines: latitude, longitude, name, region, country, population, and `X` for a district
 * of a city (Shibuya, Montmartre) or nothing for a town, tab-separated.
 */

export interface Place {
  /** The town or city the photo was taken in, or null where none is close enough to say. */
  city: string | null
  /** The part of a city, where the list knows one close by ("Shibuya" in Tokyo). */
  area: string | null
  region: string | null
  country: string
}

export interface PlaceIndex {
  readonly count: number
  readonly lat: Float64Array
  readonly lon: Float64Array
  readonly population: Float64Array
  readonly district: Uint8Array
  readonly name: string[]
  readonly region: Uint32Array
  readonly country: Uint32Array
  readonly regions: string[]
  readonly countries: string[]
  /** Each degree square's places, by (lat + 90) * 360 + (lon + 180). */
  readonly cells: Map<number, number[]>
}

const cellOf = (lat: number, lon: number) => (Math.floor(lat) + 90) * 360 + (((Math.floor(lon) + 180) % 360) + 360) % 360

/**
 * Reads the list a slice of lines at a time, handing the thread back between slices, so a phone
 * reading 237,000 places stays responsive while it does.
 */
export async function parsePlaces(text: string, pause: () => Promise<void> = () => Promise.resolve()): Promise<PlaceIndex> {
  const lines = text.split('\n')
  const n = lines.length
  const lat = new Float64Array(n)
  const lon = new Float64Array(n)
  const population = new Float64Array(n)
  const district = new Uint8Array(n)
  const region = new Uint32Array(n)
  const country = new Uint32Array(n)
  const name: string[] = []
  const regions: string[] = []
  const countries: string[] = []
  const regionIds = new Map<string, number>()
  const countryIds = new Map<string, number>()
  const cells = new Map<number, number[]>()
  const intern = (table: string[], ids: Map<string, number>, value: string) => {
    let id = ids.get(value)
    if (id === undefined) {
      id = table.length
      table.push(value)
      ids.set(value, id)
    }
    return id
  }
  let count = 0
  for (let i = 0; i < n; i++) {
    if (i % 20000 === 19999) await pause()
    const f = lines[i]!.split('\t')
    if (f.length < 5 || !f[2] || !f[4]) continue
    const y = Number(f[0])
    const x = Number(f[1])
    if (!Number.isFinite(y) || !Number.isFinite(x)) continue
    lat[count] = y
    lon[count] = x
    population[count] = Number(f[5]) || 0
    district[count] = f[6] === 'X' ? 1 : 0
    name.push(f[2])
    region[count] = intern(regions, regionIds, f[3] ?? '')
    country[count] = intern(countries, countryIds, f[4])
    const key = cellOf(y, x)
    const list = cells.get(key)
    if (list) list.push(count)
    else cells.set(key, [count])
    count++
  }
  return { count, lat, lon, population, district, name, region, country, regions, countries, cells }
}

function km(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const rad = Math.PI / 180
  const dLat = (bLat - aLat) * rad
  const dLon = (bLon - aLon) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(dLon / 2) ** 2
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** How far a place reaches from its centre, roughly, from how many live there: a village half a
 *  kilometre, a city of two million nearly thirty. */
const reach = (population: number) => 0.6 * Math.sqrt(Math.max(population, 500) / 1000)

/** A place's centre this many of its own reaches away still counts as the town you're in. */
const WITHIN_REACH = 4
/** Past every town's reach, the nearest one still names a photo this close (a park's visitor centre). */
const NEAREST_KM = 15
/** A district this close names the part of the city. */
const AREA_KM = 3
/** A region and a country are taken from a place no farther than this; past it, they aren't guessed. */
const REGION_KM = 50

/**
 * The place a point is in, as Photos would name it: the town whose reach it falls in, weighing the
 * distance to each centre against the town's size, so a point in Los Angeles is Los Angeles and not
 * the suburb whose centre happens to be nearer; the district of the city close by; and the region
 * and country of a place near enough to be sure of them. Null at sea and in the empty quarters.
 */
export function placeOf(index: PlaceIndex, lat: number, lon: number): Place | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
  // REGION_KM is under half a degree of latitude; a degree of longitude narrows toward the poles.
  const lonCells = Math.min(180, Math.ceil(1 / Math.max(0.05, Math.cos((lat * Math.PI) / 180))))
  let town = -1
  let townScore = Infinity
  let nearest = -1
  let nearestKm = Infinity
  let area = -1
  let areaScore = Infinity
  for (let dy = -1; dy <= 1; dy++) {
    const y = Math.floor(lat) + dy
    if (y < -90 || y > 89) continue
    for (let dx = -lonCells; dx <= lonCells; dx++) {
      for (const i of index.cells.get(cellOf(y, Math.floor(lon) + dx)) ?? []) {
        const d = km(lat, lon, index.lat[i]!, index.lon[i]!)
        if (d > REGION_KM) continue
        if (index.district[i]) {
          // Weighed as towns are, so a point by the crossing is Shibuya and not the block it stands in.
          const score = d / reach(index.population[i]!)
          if (d <= AREA_KM && score < areaScore) {
            areaScore = score
            area = i
          }
          continue
        }
        if (d < nearestKm) {
          nearestKm = d
          nearest = i
        }
        const score = d / reach(index.population[i]!)
        if (score < townScore) {
          townScore = score
          town = i
        }
      }
    }
  }
  const named = townScore <= WITHIN_REACH ? town : nearestKm <= NEAREST_KM ? nearest : -1
  const source = named !== -1 ? named : nearest !== -1 ? nearest : area
  if (source === -1) return null
  return {
    city: named === -1 ? null : index.name[named]!,
    area: area !== -1 && named !== -1 ? index.name[area]! : null,
    region: index.regions[index.region[source]!] || null,
    country: index.countries[index.country[source]!]!,
  }
}

/** "Shibuya, Tokyo, Japan": the place's parts, each once (Lisbon is in the region of Lisbon). */
export function placeLine(place: Place): string {
  const parts = [place.area, place.city, place.region, place.country].filter((p): p is string => Boolean(p))
  return parts.filter((p, i) => parts.indexOf(p) === i).join(', ')
}

/** The place's name as a title: its town, or else its region, or else its country. */
export function placeTitle(place: Place): string {
  return place.city ?? place.region ?? place.country
}

/** What a published list is: its version, the file holding it, and how many places it has. */
export interface PlacesManifest {
  version: string
  file: string
  count: number
  bytes: number
}
