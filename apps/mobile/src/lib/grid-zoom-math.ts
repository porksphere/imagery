// The pinch's arithmetic, kept pure so it runs on the UI thread (each function is a worklet) and in
// tests. Densities go from the sparsest (index 0, the largest tiles) to the densest.

/** Past the first and last densities the grid gives, at most by this much, and springs back. */
export const RUBBER = 0.25
const CROSSFADE_FROM = 0.2
const CROSSFADE_TO = 0.8

export interface Point {
  x: number
  y: number
}

export interface LevelGeometry {
  columns: number
  tile: number
  pitch: number
  rows: number
}

/** Where a pinch stands, in densities: 1.4 is 40% of the way from density 1 to density 2. */
export function positionOf(size: number, tiles: number[]): number {
  'worklet'
  const last = tiles.length - 1
  if (size >= tiles[0]!) return 0
  if (size <= tiles[last]!) return last
  for (let i = 0; i < last; i++) {
    const a = tiles[i]!
    const b = tiles[i + 1]!
    if (size <= a && size >= b) return i + Math.log(a / size) / Math.log(a / b)
  }
  return 0
}

/** How much of a density shows: the two the pinch is between crossfade over its middle. */
export function weightOf(level: number, size: number, tiles: number[]): number {
  'worklet'
  const position = positionOf(size, tiles)
  const i = Math.min(Math.floor(position), tiles.length - 1)
  const fade = Math.min(1, Math.max(0, (position - i - CROSSFADE_FROM) / (CROSSFADE_TO - CROSSFADE_FROM)))
  if (level === i) return 1 - fade
  if (level === i + 1) return fade
  return 0
}

/** The apparent tile size a pinch asks for, given past the ends a little and then held. */
export function rubber(size: number, tiles: number[]): number {
  'worklet'
  const largest = tiles[0]!
  const smallest = tiles[tiles.length - 1]!
  if (size > largest) {
    const over = size / largest - 1
    return largest * (1 + (RUBBER * over) / (1 + over))
  }
  if (size < smallest) {
    const under = smallest / size - 1
    return smallest / (1 + (RUBBER * under) / (1 + under))
  }
  return size
}

/**
 * The transform that draws a layer at scale `k` with its point `q` under the fingers at `f`. A view
 * scales about its centre `c`, so the translation carries the centre's share: the transform is
 * `[translate(t), scale(k)]` and takes a point p to `c + t + k(p - c)`, which is `f + k(p - q)`.
 */
export function layerTransform(k: number, f: Point, q: Point, c: Point): { tx: number; ty: number; scale: number } {
  'worklet'
  return { tx: f.x - c.x - k * (q.x - c.x), ty: f.y - c.y - k * (q.y - c.y), scale: k }
}

export interface ZoomPlan {
  base: number
  /** Per density: the scroll offset its layer is drawn at, the point that sits under the fingers
   *  (in the grid's coordinates), and the rows it draws. */
  offsets: number[]
  anchors: Point[]
  rows: [number, number][]
}

/**
 * Lays each density out around the photo under the fingers: the same photo, at the same spot on
 * it, under the same point, each density scrolled as far as its content allows toward that.
 */
export function planZoom(input: {
  levels: LevelGeometry[]
  base: number
  count: number
  focal: Point
  offset: number
  height: number
  insetTop: number
  insetBottom: number
  footer: number
}): ZoomPlan {
  const { levels, base, count, focal, offset, height, insetTop, insetBottom, footer } = input
  const g = levels[base]!
  const contentY = focal.y + offset
  const row = Math.min(g.rows - 1, Math.max(0, Math.floor(contentY / g.pitch)))
  const column = Math.min(g.columns - 1, Math.max(0, Math.floor(focal.x / g.pitch)))
  const index = Math.min(count - 1, row * g.columns + column)
  const u = Math.min(1, Math.max(0, (focal.x - column * g.pitch) / g.tile))
  const v = Math.min(1, Math.max(0, (contentY - row * g.pitch) / g.tile))
  const offsets: number[] = []
  const anchors: Point[] = []
  const rows: [number, number][] = []
  levels.forEach((level, j) => {
    const ax = (index % level.columns) * level.pitch + u * level.tile
    const ay = Math.floor(index / level.columns) * level.pitch + v * level.tile
    const top = -insetTop
    const bottom = Math.max(top, level.rows * level.pitch + footer + insetBottom - height)
    // The density the pinch starts on is drawn exactly where the list is, its point the fingers'.
    const at = j === base ? offset : Math.min(bottom, Math.max(top, ay - focal.y))
    const anchor = j === base ? { x: focal.x, y: focal.y } : { x: ax, y: ay - at }
    offsets.push(at)
    anchors.push(anchor)
    // Drawn far enough to fill the screen at the smallest this density is shown, scaled about the
    // fingers, with room for them to wander a fifth of the screen.
    const smallest = j < levels.length - 1 ? levels[j + 1]!.tile / level.tile : 1 / (1 + RUBBER)
    const slack = height * 0.2
    const first = anchor.y + at - (focal.y + slack) / smallest
    const last = anchor.y + at + (height - focal.y + slack) / smallest
    rows.push([
      Math.max(0, Math.floor(first / level.pitch)),
      Math.min(level.rows - 1, Math.ceil(last / level.pitch)),
    ])
  })
  return { base, offsets, anchors, rows }
}
