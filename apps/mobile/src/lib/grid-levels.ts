import { PixelRatio } from 'react-native'
import { useSyncExternalStore } from 'react'

/**
 * The grid's densities, which a pinch moves between. Photos on a phone-width window goes 3, 5, 9
 * and 17 across (counted off a recording); wider windows start wider.
 */
export function levelsFor(width: number): readonly number[] {
  if (width >= 1000) return [7, 13, 21, 31]
  if (width >= 700) return [5, 9, 17, 25]
  return [3, 5, 9, 17]
}

const px = (n: number) => PixelRatio.roundToNearestPixel(n / PixelRatio.get())

/** Gaps and corners narrow as tiles shrink: five device pixels and seven of rounding up to five
 *  across, three and four at nine, and the densest grid tile to tile, square. */
export function gapFor(columns: number): number {
  if (columns <= 7) return px(5)
  if (columns <= 13) return px(3)
  return 0
}

export function radiusFor(columns: number): number {
  if (columns <= 7) return px(7)
  if (columns <= 13) return px(4)
  return 0
}

export interface Geometry {
  columns: number
  gap: number
  tile: number
  pitch: number
  rows: number
}

export function geometry(width: number, columns: number, count: number): Geometry {
  const gap = gapFor(columns)
  const tile = (width - gap * (columns - 1)) / columns
  return { columns, gap, tile, pitch: tile + gap, rows: Math.ceil(count / columns) }
}

// The level is the reader's, kept across grids for the session, as Photos keeps it.
let level = 0
const listeners = new Set<() => void>()

export function useGridLevel(): [number, (next: number) => void] {
  const current = useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => level,
  )
  return [current, setGridLevel]
}

function setGridLevel(next: number) {
  if (next === level) return
  level = next
  for (const listener of listeners) listener()
}
