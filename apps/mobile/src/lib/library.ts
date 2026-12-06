import { addListener, Album, AssetField, MediaSubtype, MediaType, Query } from 'expo-media-library'
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { AppState } from 'react-native'
import { database, getValue } from '@/core/db'
import { syncDevice } from '@/core/device'
import { searchConditions } from './search-terms'
import { trace } from './trace'

export interface GridAsset {
  /** `ph://<localIdentifier>`, which expo-image loads straight from the photo library, or
   *  `imagery://<asset id>?v=<version>` for a photo only on the server. */
  id: string
  width: number
  height: number
  video: boolean
  live: boolean
  screenshot: boolean
  /** Milliseconds. */
  duration: number | null
  /** Milliseconds since the epoch. */
  created: number | null
  favorite: boolean
}

export type Scope =
  | { kind: 'library' }
  | { kind: 'favorites' }
  | { kind: 'videos' }
  | { kind: 'screenshots' }
  /** One of the iPhone's own albums, read from PhotoKit. */
  | { kind: 'album'; id: string }
  /** One of Imagery's albums, kept on the server. */
  | { kind: 'serverAlbum'; id: string }
  /** The server's trash: photos deleted there in the last 30 days. */
  | { kind: 'trash' }
  /** Photos archived: out of the Library, still in their albums. */
  | { kind: 'archive' }
  /** Photos taken within an area of the map, in degrees. */
  | { kind: 'area'; south: number; west: number; north: number; east: number }
  /** Photos matching the words of a search. */
  | { kind: 'search'; q: string }
  /** A library someone on the server shares with this account, by the server's library id. */
  | { kind: 'partner'; id: string }

export function scopeKey(scope: Scope): string {
  if (scope.kind === 'album') return `album:${scope.id}`
  if (scope.kind === 'serverAlbum') return `server-album:${scope.id}`
  if (scope.kind === 'partner') return `partner:${scope.id}`
  // Encoded: the words are anyone's, and a key is split on '~'.
  if (scope.kind === 'search') return `search:${encodeURIComponent(scope.q)}`
  if (scope.kind === 'area') return `area:${[scope.south, scope.west, scope.north, scope.east].map((n) => n.toFixed(5)).join(',')}`
  return scope.kind
}

export function scopeFromKey(key: string): Scope {
  if (key.startsWith('album:')) return { kind: 'album', id: key.slice(6) }
  if (key.startsWith('server-album:')) return { kind: 'serverAlbum', id: key.slice(13) }
  if (key.startsWith('partner:')) return { kind: 'partner', id: key.slice(8) }
  if (key.startsWith('search:')) return { kind: 'search', q: decodeURIComponent(key.slice(7)) }
  if (key.startsWith('area:')) {
    const [south = 0, west = 0, north = 0, east = 0] = key.slice(5).split(',').map(Number)
    return { kind: 'area', south, west, north, east }
  }
  if (key === 'favorites' || key === 'videos' || key === 'screenshots' || key === 'trash' || key === 'archive') return { kind: key }
  return { kind: 'library' }
}

/** What a grid's filter menu narrows it to, over whatever scope it shows. */
export type Filter = 'all' | 'favorites' | 'photos' | 'videos' | 'screenshots'

export const FILTERS: readonly { value: Filter; title: string }[] = [
  { value: 'all', title: 'All Items' },
  { value: 'favorites', title: 'Favorites' },
  { value: 'photos', title: 'Photos' },
  { value: 'videos', title: 'Videos' },
  { value: 'screenshots', title: 'Screenshots' },
]

function matches(asset: GridAsset, filter: Filter): boolean {
  switch (filter) {
    case 'favorites':
      return asset.favorite
    case 'photos':
      return !asset.video
    case 'videos':
      return asset.video
    case 'screenshots':
      return asset.screenshot
    default:
      return true
  }
}

/** A grid's list, scope and filter, as the viewer it opens is told it. */
export function listKey(scope: Scope, filter: Filter): string {
  return filter === 'all' ? scopeKey(scope) : `${scopeKey(scope)}~${filter}`
}

export function listFromKey(key: string): { scope: Scope; filter: Filter } {
  const [scope = '', filter] = key.split('~')
  return { scope: scopeFromKey(scope), filter: FILTERS.some((f) => f.value === filter) ? (filter as Filter) : 'all' }
}

const PAGE = 1000

export function isRemote(id: string): boolean {
  return id.startsWith('imagery://')
}

/** The server's asset id in an `imagery://` id. */
export function remoteAssetId(id: string): string {
  return id.slice('imagery://'.length).split('?')[0]!
}

/** The columns every timeline query returns, in this order; the native grid reads the first five. */
const COLUMNS = 'id, favorite, video, duration_ms, thumbhash, width, height, live, screenshot, sort, backed, archived'

function filterClause(filter: Filter): string {
  switch (filter) {
    case 'favorites':
      return 'AND favorite = 1'
    case 'photos':
      return 'AND video = 0'
    case 'videos':
      return 'AND video = 1'
    case 'screenshots':
      return 'AND screenshot = 1'
    default:
      return ''
  }
}

/**
 * The SQL a scope's photos are read with, by the native grid and by the lists here alike, against
 * the timeline view (`timeline_v1`): the phone's photos, and the server's that aren't on it while
 * signed in. Null for an album, which is the photo library's and read from PhotoKit.
 */
export function timelineQuery(scope: Scope, filter: Filter = 'all'): string | null {
  if (scope.kind === 'album') return null
  if (scope.kind === 'serverAlbum') {
    // Run by the grid as written, with nothing bound: an album id is the server's, and only these.
    const album = `'${scope.id.replace(/[^0-9A-Za-z-]/g, '')}'`
    // Its photos as the timeline shows them: the copy on this iPhone where there is one (by
    // checksum, or the shot and shape the timeline itself pairs them by), the server's elsewhere and
    // for someone else's, and those added here that are still going up.
    const members = `
      SELECT 'imagery://' || r.id || '?v=' || r.updated_at FROM album_asset m JOIN remote_asset r ON r.id = m.asset_id WHERE m.album_id = ${album}
      UNION ALL SELECT 'ph://' || l.id FROM album_asset m JOIN remote_checksum c ON c.asset_id = m.asset_id
        JOIN local_asset l ON l.checksum = c.checksum WHERE m.album_id = ${album}
      UNION ALL SELECT 'ph://' || l.id FROM album_asset m JOIN remote_asset r ON r.id = m.asset_id AND r.shared = 0
        JOIN local_asset l ON l.shot_sec BETWEEN r.shot_sec - 1 AND r.shot_sec + 1 AND l.dims = r.dims WHERE m.album_id = ${album}
      UNION ALL SELECT 'ph://' || local_id FROM album_pending WHERE album_id = ${album}`
    // An album keeps its archived photos.
    return `SELECT ${COLUMNS} FROM timeline_v1 WHERE id IN (${members}) ${filterClause(filter)} ORDER BY sort, id`
  }
  if (scope.kind === 'partner') {
    const library = `'${scope.id.replace(/[^0-9A-Za-z-]/g, '')}'`
    return `SELECT ${COLUMNS} FROM timeline_v1 WHERE id IN (
              SELECT 'imagery://' || id || '?v=' || updated_at FROM remote_asset WHERE library_id = ${library} AND partner = 1)
            ${filterClause(filter)} ORDER BY sort, id`
  }
  if (scope.kind === 'trash') {
    // In the order they were deleted, the latest last, where the grid opens; `sort` is still when
    // each was taken, which the viewer's title shows.
    return `SELECT 'imagery://' || id || '?v=' || updated_at AS id, favorite, kind = 'video' AS video, duration_ms, thumbhash,
              width, height, kind = 'live' AS live, 0 AS screenshot, taken_ms AS sort, 1 AS backed, archived, deleted_at
            FROM remote_asset WHERE deleted_at IS NOT NULL ${filterClause(filter)} ORDER BY deleted_at, sort, id`
  }
  // The archive is its own place; everywhere else but an album leaves archived photos out, and
  // photos others added to a shared album (album_only) are in their album alone.
  const area =
    scope.kind === 'search'
      ? `AND ${['1 = 1', ...searchConditions(scope.q)].join(' AND ')}`
      : scope.kind === 'area'
      ? `AND lat BETWEEN ${Number(scope.south)} AND ${Number(scope.north)} AND lon BETWEEN ${Number(scope.west)} AND ${Number(scope.east)}`
      : ''
  const scoped =
    scope.kind === 'archive'
      ? 'AND archived = 1 AND album_only = 0'
      : `AND archived = 0 AND album_only = 0 ${area} ${
          scope.kind === 'favorites' ? 'AND favorite = 1' : scope.kind === 'videos' ? 'AND video = 1' : scope.kind === 'screenshots' ? 'AND screenshot = 1' : ''
        }`
  const signedIn = getValue('server.user') !== null
  return `SELECT ${COLUMNS} FROM timeline_v1 WHERE 1 = 1 ${signedIn ? '' : 'AND remote = 0'} ${scoped} ${filterClause(filter)}
          ORDER BY sort, id`
}

interface TimelineRow {
  id: string
  favorite: number
  video: number
  duration_ms: number | null
  width: number | null
  height: number | null
  live: number
  screenshot: number
  sort: number | null
}

function fromRow(row: TimelineRow): GridAsset {
  return {
    id: row.id,
    width: row.width ?? 1,
    height: row.height ?? 1,
    video: row.video === 1,
    live: row.live === 1,
    screenshot: row.screenshot === 1,
    duration: row.duration_ms,
    created: row.sort,
    favorite: row.favorite === 1,
  }
}

/** An album's photos, from PhotoKit, oldest first. */
function albumQuery(id: string): Query {
  return new Query().orderBy({ key: AssetField.CREATION_TIME, ascending: true }).album(new Album(id))
}

interface Entry {
  assets: GridAsset[]
  done: boolean
  generation: number
}

const EMPTY: Entry = { assets: [], done: false, generation: 0 }

/**
 * Each scope's photos, oldest first as Photos lists them, so the viewer finds the same list the
 * grid shows. The timeline's scopes are read from the database, which is brought up to date from
 * PhotoKit's change history and the server's feed rather than read again whole; an album is read
 * from PhotoKit a page at a time.
 */
class AssetStore {
  readonly #entries = new Map<string, Entry>()
  readonly #listeners = new Set<() => void>()
  #generation = 0

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  get(key: string): Entry {
    return this.#entries.get(key) ?? EMPTY
  }

  #set(key: string, entry: Entry) {
    this.#entries.set(key, entry)
    for (const l of this.#listeners) l()
  }

  load(key: string): void {
    const current = this.#entries.get(key)
    if (current && current.generation === this.#generation) return
    const generation = this.#generation
    this.#set(key, { assets: current?.assets ?? [], done: current?.done ?? false, generation })
    void this.#fetch(key, generation)
  }

  async #fetch(key: string, generation: number): Promise<void> {
    const scope = scopeFromKey(key)
    const sql = timelineQuery(scope)
    if (sql) {
      let rows: TimelineRow[] = []
      const started = Date.now()
      try {
        rows = await database().getAllAsync<TimelineRow>(sql)
      } catch {
        // Read again at the next change.
      }
      trace(`list ${scope.kind} ${rows.length} rows ${Date.now() - started}ms`)
      if (generation === this.#generation) this.#set(key, { assets: rows.map(fromRow), done: true, generation })
      return
    }
    if (scope.kind !== 'album') return
    const assets: GridAsset[] = []
    for (let offset = 0; ; offset += PAGE) {
      const page = await albumQuery(scope.id).limit(PAGE).offset(offset).exeForMetadata()
      if (generation !== this.#generation) return
      for (const m of page) {
        assets.push({
          id: m.id,
          width: m.width ?? 1,
          height: m.height ?? 1,
          video: m.mediaType === MediaType.VIDEO,
          live: m.mediaSubtypes?.includes(MediaSubtype.LIVE_PHOTO) ?? false,
          screenshot: m.mediaSubtypes?.includes(MediaSubtype.SCREENSHOT) ?? false,
          duration: m.duration,
          created: m.creationTime,
          favorite: m.isFavorite,
        })
      }
      const done = page.length < PAGE
      this.#set(key, { assets: [...assets], done, generation })
      if (done) return
    }
  }

  /** Something changed: every list is read again, keeping what it shows until then. */
  invalidate(): void {
    this.#generation++
    for (const key of this.#entries.keys()) this.load(key)
  }

  find(id: string): GridAsset | undefined {
    for (const entry of this.#entries.values()) {
      const hit = entry.assets.find((a) => a.id === id)
      if (hit) return hit
    }
    return undefined
  }

  /** Shows a change at once, before the database or the library's notice catches up. */
  patch(id: string, change: Partial<GridAsset> | null): void {
    for (const [key, entry] of this.#entries) {
      const index = entry.assets.findIndex((a) => a.id === id)
      if (index === -1) continue
      const assets = [...entry.assets]
      if (change === null) assets.splice(index, 1)
      else assets[index] = { ...assets[index]!, ...change }
      this.#set(key, { ...entry, assets })
    }
  }
}

export const assetStore = new AssetStore()

/** Counts each change to the timeline, so the native grid knows to read it again. */
let generation = 0
const generationListeners = new Set<() => void>()

export function useTimelineGeneration(): number {
  return useSyncExternalStore(
    (listener) => {
      generationListeners.add(listener)
      return () => generationListeners.delete(listener)
    },
    () => generation,
  )
}

/** The timeline's tables changed: the server's copy, the phone's, or which photos the phone has hashed. */
export function timelineChanged(): void {
  generation++
  for (const listener of generationListeners) listener()
  assetStore.invalidate()
}

/** Feed answers in a run (a backup landing photo by photo, the server processing them) each read
 *  the whole timeline again, in JavaScript and in the grid: they are taken together, at most one
 *  read in this long. */
const REMOTE_SPACING_MS = 1500
let remoteTimer: ReturnType<typeof setTimeout> | undefined
let lastRemote = 0

/** The server's copy of the library changed, or the phone hashed more of its own photos. */
export function remoteChanged(): void {
  if (remoteTimer !== undefined) return
  remoteTimer = setTimeout(
    () => {
      remoteTimer = undefined
      lastRemote = Date.now()
      timelineChanged()
    },
    Math.max(0, lastRemote + REMOTE_SPACING_MS - Date.now()),
  )
}

let listening = false
function listen() {
  if (listening) return
  listening = true
  const refresh = () => {
    void syncDevice().then((changed) => {
      if (changed) timelineChanged()
      // An album is PhotoKit's own; any change may be to one.
      else assetStore.invalidate()
    })
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  addListener(() => {
    clearTimeout(timer)
    timer = setTimeout(refresh, 500)
  })
  AppState.addEventListener('change', (state) => {
    if (state === 'active') refresh()
  })
  refresh()
}

export function useAssets(scope: Scope, filter: Filter = 'all'): Entry {
  const key = scopeKey(scope)
  useEffect(() => {
    listen()
    assetStore.load(key)
  }, [key])
  const entry = useSyncExternalStore(assetStore.subscribe, () => assetStore.get(key))
  return useMemo(
    () => (filter === 'all' ? entry : { ...entry, assets: entry.assets.filter((a) => matches(a, filter)) }),
    [entry, filter],
  )
}

export function findAsset(id: string): GridAsset | undefined {
  return assetStore.find(id)
}
