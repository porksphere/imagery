import { addListener, Album, AssetField, MediaSubtype, MediaType, Query } from 'expo-media-library'
import { useEffect, useMemo, useSyncExternalStore } from 'react'

export interface GridAsset {
  /** `ph://<localIdentifier>`, which expo-image loads straight from the photo library. */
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

export function scopeKey(scope: Scope): string {
  return scope.kind === 'album' ? `album:${scope.id}` : scope.kind
}

export function scopeFromKey(key: string): Scope {
  if (key.startsWith('album:')) return { kind: 'album', id: key.slice(6) }
  if (key === 'favorites' || key === 'videos' || key === 'screenshots') return { kind: key }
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
      this.#set(key, { assets: [...assets], done, generation })
      if (done) return
    }
  }

  /** The library changed outside the app, or by something done in it: every list is read again. */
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

  /** Shows a change at once, before the library's own notice arrives. */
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

export function findAsset(id: string): GridAsset | undefined {
  return assetStore.find(id)
}
