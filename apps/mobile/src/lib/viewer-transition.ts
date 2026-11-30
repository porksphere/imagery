import { useSyncExternalStore } from 'react'

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

type Locate = (id: string) => Promise<Rect | null>

/**
 * Where the photo the viewer shows lives in the grid that opened it: the photo flies out of its
 * tile and back into the current photo's, which the grid scrolls into view for it.
 */
let opener: Locate | null = null
let origin: { id: string; rect: Rect | null } | null = null

export function noteOrigin(id: string, rect: Rect | null, locate: Locate): void {
  opener = locate
  origin = { id, rect }
}

/** The tile's rect in the window, or null where the grid has no tile for it. */
export function measureTile(id: string): Promise<Rect | null> {
  return opener ? opener(id).catch(() => null) : Promise.resolve(null)
}

export function takeOrigin(id: string): Promise<Rect | null> {
  const noted = origin?.id === id ? Promise.resolve(origin.rect) : measureTile(id)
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

export function useHiddenTile(): string | null {
  return useSyncExternalStore(subscribe, () => hidden)
}
