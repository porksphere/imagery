import { addListener, Album, AssetField, MediaSubtype, MediaType, Query } from 'expo-media-library'
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { database, getValue } from '@/core/db'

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
  | { kind: 'album'; id: string }
  /** The server's trash: photos deleted there in the last 30 days. */
  | { kind: 'trash' }

export function scopeKey(scope: Scope): string {
  return scope.kind === 'album' ? `album:${scope.id}` : scope.kind
}

export function scopeFromKey(key: string): Scope {
  if (key.startsWith('album:')) return { kind: 'album', id: key.slice(6) }
  if (key === 'favorites' || key === 'videos' || key === 'screenshots' || key === 'trash') return { kind: key }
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

interface RemoteRow {
  id: string
  kind: string
  taken_local: string
  taken_offset: number | null
  width: number | null
  height: number | null
  duration_ms: number | null
  favorite: number
  updated_at: number
}

/** When a photo was taken, from its wall-clock time and offset; with no offset, the phone's own. */
function takenAt(local: string, offset: number | null): number | null {
  const wall = Date.parse(`${local}Z`)
  if (Number.isNaN(wall)) return null
  return offset === null ? wall + new Date(wall).getTimezoneOffset() * 60_000 : wall - offset * 60_000
}

/** A photo by when it was taken, to the second, and its shape, whichever way round. */
function sameShot(created: number, width: number, height: number): string {
  return `${Math.round(created / 1000)}:${Math.min(width, height)}x${Math.max(width, height)}`
}

/**
 * What the server holds that this phone doesn't, for the scopes that span the library: matched on
 * the original's checksum, and, for photos not hashed yet, on when they were taken and their shape,
 * so the phone's own photo is never shown twice. Nothing while signed out.
 */
function remoteOnly(scope: Scope, device: GridAsset[]): GridAsset[] {
  if (scope.kind !== 'library' && scope.kind !== 'favorites' && scope.kind !== 'videos' && scope.kind !== 'trash') return []
  if (!getValue('server.user')) return []
  let rows: RemoteRow[]
  try {
    rows = database().getAllSync<RemoteRow>(
      scope.kind === 'trash'
        ? `SELECT r.id, r.kind, r.taken_local, r.taken_offset, r.width, r.height, r.duration_ms, r.favorite, r.updated_at
           FROM remote_asset r WHERE r.deleted_at IS NOT NULL`
        : `SELECT r.id, r.kind, r.taken_local, r.taken_offset, r.width, r.height, r.duration_ms, r.favorite, r.updated_at
           FROM remote_asset r
           WHERE r.deleted_at IS NULL AND r.archived = 0
             ${scope.kind === 'favorites' ? 'AND r.favorite = 1' : ''}
             ${scope.kind === 'videos' ? "AND r.kind = 'video'" : ''}
             AND NOT EXISTS (SELECT 1 FROM remote_checksum c JOIN local_asset l ON l.checksum = c.checksum WHERE c.asset_id = r.id)`,
    )
  } catch {
    return []
  }
  const shots = new Set<string>()
  for (const asset of device) {
    if (asset.created === null) continue
    for (const nudge of [-1000, 0, 1000]) shots.add(sameShot(asset.created + nudge, asset.width, asset.height))
  }
  const remote: GridAsset[] = []
  for (const row of rows) {
    const created = takenAt(row.taken_local, row.taken_offset)
    const width = row.width ?? 1
    const height = row.height ?? 1
    if (created !== null && shots.has(sameShot(created, width, height))) continue
    remote.push({
      id: `imagery://${row.id}?v=${row.updated_at}`,
      width,
      height,
      video: row.kind === 'video',
      live: row.kind === 'live',
      screenshot: false,
      duration: row.duration_ms,
      created,
      favorite: row.favorite === 1,
    })
  }
  return remote
}

/** The phone's photos and the server's that aren't on it, oldest first. */
function merged(scope: Scope, device: GridAsset[]): GridAsset[] {
  const remote = remoteOnly(scope, device)
  if (remote.length === 0) return device
  return [...device, ...remote].sort((a, b) => (a.created ?? 0) - (b.created ?? 0))
}

function query(scope: Scope): Query {
  const q = new Query().orderBy({ key: AssetField.CREATION_TIME, ascending: true })
  switch (scope.kind) {
    case 'favorites':
      return q.eq(AssetField.IS_FAVORITE, true)
    case 'videos':
      return q.eq(AssetField.MEDIA_TYPE, MediaType.VIDEO)
    case 'screenshots':
      return q.contains(AssetField.MEDIA_SUBTYPES, MediaSubtype.SCREENSHOT)
    case 'album':
      return q.album(new Album(scope.id))
    default:
      return q
  }
}

interface Entry {
  assets: GridAsset[]
  done: boolean
  generation: number
}

const EMPTY: Entry = { assets: [], done: false, generation: 0 }

/**
 * Each scope's assets, oldest first as Photos lists them, loaded a page at a time so the grid fills
 * in at once and the viewer finds the same list already there when it opens.
 */
class AssetStore {
  readonly #entries = new Map<string, Entry>()
  /** Each scope's own photos, before the server's are merged in. */
  readonly #device = new Map<string, GridAsset[]>()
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
    this.#set(key, { assets: current?.assets ?? [], done: false, generation })
    void this.#fetch(key, generation)
  }

  async #fetch(key: string, generation: number): Promise<void> {
    const assets: GridAsset[] = []
    // The server's trash holds nothing of the phone's.
    if (key === 'trash') {
      this.#device.set(key, [])
      this.#set(key, { assets: merged(scopeFromKey(key), []), done: true, generation })
      return
    }
    for (let offset = 0; ; offset += PAGE) {
      const page = await query(scopeFromKey(key)).limit(PAGE).offset(offset).exeForMetadata()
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
      this.#device.set(key, [...assets])
      this.#set(key, { assets: merged(scopeFromKey(key), assets), done, generation })
      if (done) return
    }
  }

  /** The library changed outside the app, or by something done in it: every list is read again. */
  invalidate(): void {
    this.#generation++
    for (const key of this.#entries.keys()) this.load(key)
  }

  /** The server's copy changed, or which photos the phone has hashed: each list is merged again. */
  remerge(): void {
    for (const [key, entry] of this.#entries) {
      const device = this.#device.get(key)
      if (device) this.#set(key, { ...entry, assets: merged(scopeFromKey(key), device) })
    }
  }

  find(id: string): GridAsset | undefined {
    for (const entry of this.#entries.values()) {
      const hit = entry.assets.find((a) => a.id === id)
      if (hit) return hit
    }
    return undefined
  }

  /** Shows a change at once, before the library's own notice arrives. */
  patch(id: string, change: Partial<GridAsset> | null): void {
    for (const [key, entry] of this.#entries) {
      const index = entry.assets.findIndex((a) => a.id === id)
      if (index === -1) continue
      const assets = [...entry.assets]
      if (change === null) assets.splice(index, 1)
      else assets[index] = { ...assets[index]!, ...change }
      this.#set(key, { ...entry, assets })
      const device = this.#device.get(key)
      const at = device?.findIndex((a) => a.id === id) ?? -1
      if (device && at !== -1) {
        const next = [...device]
        if (change === null) next.splice(at, 1)
        else next[at] = { ...next[at]!, ...change }
        this.#device.set(key, next)
      }
    }
  }
}

export const assetStore = new AssetStore()

let listening = false
function listen() {
  if (listening) return
  listening = true
  addListener(() => assetStore.invalidate())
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

/** The server's copy of the library changed, or the phone hashed more of its own photos. */
export function remoteChanged(): void {
  assetStore.remerge()
}

export function findAsset(id: string): GridAsset | undefined {
  return assetStore.find(id)
}
