import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { type Place, type PlaceIndex, type PlacesManifest, parsePlaces, placeOf } from '@imagery/places'
import { type Db, getState, recordChange, setState } from './db.ts'

/** Where Imagery publishes its list of places each month (.github/workflows/places.yml). */
export const PLACES_URL = 'https://github.com/porksphere/imagery/releases/download/places'

const WEEK = 7 * 24 * 60 * 60_000

/**
 * The list of places the server names photos by: its own cached copy of the list Imagery
 * publishes, or the one built into the image until it has one, checked for a newer version once a
 * week. Nothing about a photo is ever sent anywhere: the server only downloads the published file.
 */
export class Places {
  readonly #dir: string
  readonly #url: string | null
  readonly #fallback: string | null
  #index: PlaceIndex | null = null
  #version: string | null = null
  #timer: NodeJS.Timeout | null = null
  #checking: Promise<boolean> | null = null
  #checkedAt: number | null = null
  #error: string | null = null

  constructor(dataDir: string, url: string | null, fallback: string | null) {
    this.#dir = join(dataDir, 'places')
    this.#url = url
    this.#fallback = fallback
  }

  get version(): string | null {
    return this.#version
  }

  /** Which list photos are named by, when the release was last asked for a newer one, and why that failed if it did. */
  status(): { version: string | null; checkedAt: number | null; error: string | null } {
    return { version: this.#version, checkedAt: this.#checkedAt, error: this.#error }
  }

  placeOf(lat: number, lon: number): Place | null {
    return this.#index ? placeOf(this.#index, lat, lon) : null
  }

  /** Loads the copy on hand, then looks for a newer one, calling `changed` whenever the list it names by changes. */
  async start(changed: () => void): Promise<void> {
    if (await this.#loadCached()) changed()
    if (!this.#url) return
    void this.check().then((newer) => newer && changed())
    this.#timer = setInterval(() => void this.check().then((newer) => newer && changed()), WEEK)
    this.#timer.unref()
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer)
    this.#timer = null
  }

  async #loadCached(): Promise<boolean> {
    const manifest = join(this.#dir, 'places.json')
    const cached = join(this.#dir, 'places.tsv.gz')
    if (existsSync(manifest) && existsSync(cached)) {
      try {
        const { version } = JSON.parse(readFileSync(manifest, 'utf8')) as PlacesManifest
        this.#index = await parsePlaces(gunzipSync(readFileSync(cached)).toString('utf8'))
        this.#version = version
        return true
      } catch {
        // A copy that won't read is fetched again.
      }
    }
    if (this.#fallback && existsSync(this.#fallback)) {
      this.#index = await parsePlaces(gunzipSync(readFileSync(this.#fallback)).toString('utf8'))
      this.#version = 'built-in'
      return true
    }
    return false
  }

  /** Downloads the published list if it is newer than the one on hand. Resolves whether it was. */
  check(): Promise<boolean> {
    this.#checking ??= this.#check()
      .then((newer) => {
        this.#error = null
        return newer
      })
      .catch((err: unknown) => {
        this.#error = err instanceof Error ? err.message : String(err)
        return false
      })
      .finally(() => {
        this.#checkedAt = Date.now()
        this.#checking = null
      })
    return this.#checking
  }

  async #check(): Promise<boolean> {
    if (!this.#url) return false
    const manifestRes = await fetch(`${this.#url}/places.json`)
    if (!manifestRes.ok) throw new Error(`the list's release answered ${manifestRes.status}`)
    const manifest = (await manifestRes.json()) as PlacesManifest
    if (!manifest.version || !manifest.file || manifest.version === this.#version) return false
    const fileRes = await fetch(`${this.#url}/${manifest.file}`)
    if (!fileRes.ok) throw new Error(`the list's file answered ${fileRes.status}`)
    const gz = Buffer.from(await fileRes.arrayBuffer())
    const index = await parsePlaces(gunzipSync(gz).toString('utf8'), () => new Promise((resolve) => setImmediate(resolve)))
    // A file cut short, or not the one the manifest describes, is never put in place.
    if (index.count !== manifest.count) throw new Error(`the list had ${index.count} places, not the ${manifest.count} its manifest says`)
    mkdirSync(this.#dir, { recursive: true })
    writeFileSync(join(this.#dir, 'places.tsv.gz.tmp'), gz)
    renameSync(join(this.#dir, 'places.tsv.gz.tmp'), join(this.#dir, 'places.tsv.gz'))
    writeFileSync(join(this.#dir, 'places.json'), JSON.stringify(manifest))
    this.#index = index
    this.#version = manifest.version
    return true
  }
}

interface Located {
  rowid: number
  id: string
  library_id: string
  lat: number
  lon: number
  place_city: string | null
  place_area: string | null
  place_region: string | null
  place_country: string | null
}

/**
 * Names every photo again by a list of places it wasn't named by, a few hundred at a time, and
 * tells devices of each whose name changed. Only the coordinates already in the database are read,
 * so a new month's list renames a whole library in seconds. A photo's version is left alone: its
 * name is not its picture, and phones keep their thumbnails.
 */
export async function renamePlaces(db: Db, places: Places): Promise<number> {
  const version = places.version
  if (!version || getState(db, 'places_version') === version) return 0
  const page = db.prepare(
    `SELECT rowid, id, library_id, lat, lon, place_city, place_area, place_region, place_country FROM asset
     WHERE rowid > ? AND lat IS NOT NULL AND lon IS NOT NULL ORDER BY rowid LIMIT 500`,
  )
  const write = db.prepare('UPDATE asset SET place_city = ?, place_area = ?, place_region = ?, place_country = ? WHERE id = ?')
  let after = 0
  let changed = 0
  for (;;) {
    const rows = page.all(after) as Located[]
    if (rows.length === 0) break
    db.transaction(() => {
      for (const row of rows) {
        const place = places.placeOf(row.lat, row.lon)
        const next = [place?.city ?? null, place?.area ?? null, place?.region ?? null, place?.country ?? '']
        if (next.every((value, i) => value === [row.place_city, row.place_area, row.place_region, row.place_country][i])) continue
        write.run(...next, row.id)
        recordChange(db, row.library_id, row.id, 'upsert')
        changed++
      }
    })()
    after = rows[rows.length - 1]!.rowid
    await new Promise((resolve) => setImmediate(resolve))
  }
  setState(db, 'places_version', version)
  return changed
}
