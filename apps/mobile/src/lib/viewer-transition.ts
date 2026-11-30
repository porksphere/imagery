import { type ComponentRef, useSyncExternalStore } from 'react'
import type { View } from 'react-native'

export type TileView = ComponentRef<typeof View>

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/**
 * The grid's tiles by asset id, so the viewer can find where a photo lives in the grid when it
 * opens and when it closes: the photo flies out of its tile and back into the current photo's.
 */
const tiles = new Map<string, TileView>()

export function registerTile(id: string, view: TileView): () => void {
  tiles.set(id, view)
  return () => {
    if (tiles.get(id) === view) tiles.delete(id)
  }
}

/** The tile's rect in the window, or null where the grid has no tile for it on screen. */
export function measureTile(id: string): Promise<Rect | null> {
  const view = tiles.get(id)
  if (!view) return Promise.resolve(null)
  return new Promise((resolve) => {
    view.measureInWindow((x, y, width, height) => resolve(width > 0 ? { x, y, width, height } : null))
  })
}

// Measured as the finger goes down, so the rect is known by the time the viewer mounts.
let origin: { id: string; rect: Promise<Rect | null> } | null = null

export function noteOrigin(id: string): void {
  origin = { id, rect: measureTile(id) }
}

export function takeOrigin(id: string): Promise<Rect | null> {
  const noted = origin?.id === id ? origin.rect : measureTile(id)
  origin = null
  return noted
}

/** The tile whose photo is out of it, in the viewer: hidden, so the grid never shows it twice. */
let hidden: string | null = null
const listeners = new Set<() => void>()

export function hideTile(id: string | null): void {
  if (hidden === id) return
  hidden = id
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useTileHidden(id: string): boolean {
  return useSyncExternalStore(subscribe, () => hidden === id)
}
