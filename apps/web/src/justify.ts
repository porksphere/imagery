export interface Tile {
  index: number
  x: number
  y: number
  width: number
  height: number
}

export interface Layout {
  tiles: Tile[]
  height: number
}

/**
 * Rows of photos at their own shapes, each row scaled to fill the width exactly, as Google Photos
 * lays out its web grid. The last row keeps the target height rather than stretch a few photos.
 */
export function justify(shapes: number[], width: number, targetHeight: number, gap: number): Layout {
  // A panorama or a sliver would take a row to itself, or vanish into one.
  const ratios = shapes.map((r) => Math.min(Math.max(r, 0.25), 4))
  const tiles: Tile[] = []
  let y = 0
  let row: number[] = []
  let sum = 0

  const place = (height: number) => {
    let x = 0
    for (const i of row) {
      const w = ratios[i]! * height
      tiles.push({ index: i, x, y, width: w, height })
      x += w + gap
    }
    y += height + gap
    row = []
    sum = 0
  }

  for (let i = 0; i < ratios.length; i++) {
    row.push(i)
    sum += ratios[i]!
    const gaps = gap * (row.length - 1)
    if (sum * targetHeight + gaps >= width) place((width - gaps) / sum)
  }
  if (row.length) place(Math.min(targetHeight, (width - gap * (row.length - 1)) / sum))
  return { tiles, height: Math.max(0, y - gap) }
}

/** A month's height before its photos are known, from how many there are. */
export function estimateHeight(count: number, width: number, targetHeight: number, gap: number): number {
  const perRow = Math.max(1, Math.round(width / (targetHeight * 1.4)))
  const rows = Math.ceil(count / perRow)
  return rows * targetHeight + (rows - 1) * gap
}
