import type { Pixels } from './color.ts'
import { round } from './maths.ts'

/** The adjustments that work on a pixel's neighbours: each 0 to 1. */
export interface Detail {
  noiseReduction: number
  definition: number
  sharpness: number
}

export function detailOf(adjust: Record<string, number>): Detail | null {
  const of = (name: string) => Math.max(0, (adjust[name] ?? 0) / 100)
  const detail = { noiseReduction: of('noiseReduction'), definition: of('definition'), sharpness: of('sharpness') }
  return detail.noiseReduction > 0 || detail.definition > 0 || detail.sharpness > 0 ? detail : null
}

const ROWS = 256

function* boxAcross(from: Uint8Array, to: Uint8Array, width: number, height: number, r: number): Generator<void> {
  const each = 1 / (2 * r + 1)
  const last = width - 1
  for (let y = 0; y < height; y++) {
    const row = y * width
    let sum = from[row]! * (r + 1)
    for (let i = 1; i <= r; i++) sum += from[row + (i < last ? i : last)]!
    for (let x = 0; x < width; x++) {
      to[row + x] = (sum * each + 0.5) | 0
      const next = x + r + 1
      const prev = x - r
      sum += from[row + (next < last ? next : last)]! - from[row + (prev > 0 ? prev : 0)]!
    }
    if (y % ROWS === ROWS - 1) yield
  }
}

function* boxDown(from: Uint8Array, to: Uint8Array, width: number, height: number, r: number): Generator<void> {
  const each = 1 / (2 * r + 1)
  const last = height - 1
  const sums = new Uint32Array(width)
  for (let x = 0; x < width; x++) sums[x] = from[x]! * (r + 1)
  for (let i = 1; i <= r; i++) {
    const row = (i < last ? i : last) * width
    for (let x = 0; x < width; x++) sums[x]! += from[row + x]!
  }
  for (let y = 0; y < height; y++) {
    const row = y * width
    const next = (y + r + 1 < last ? y + r + 1 : last) * width
    const prev = (y - r > 0 ? y - r : 0) * width
    for (let x = 0; x < width; x++) {
      const sum = sums[x]!
      to[row + x] = (sum * each + 0.5) | 0
      sums[x] = sum + from[next + x]! - from[prev + x]!
    }
    if (y % ROWS === ROWS - 1) yield
  }
}

/** A blur too small for a box: each pixel with a share of its neighbours either side. */
function* near(from: Uint8Array, to: Uint8Array, width: number, height: number, share: number, step: number): Generator<void> {
  const own = 1 - 2 * share
  const count = width * height
  const rows = step === 1
  for (let y = 0; y < height; y++) {
    const row = y * width
    for (let x = 0; x < width; x++) {
      const at = row + x
      let before = at - step
      let after = at + step
      if (rows ? x === 0 : before < 0) before = at
      if (rows ? x === width - 1 : after >= count) after = at
      to[at] = (from[at]! * own + (from[before]! + from[after]!) * share + 0.5) | 0
    }
    if (y % ROWS === ROWS - 1) yield
  }
}

/** The widths of three boxes that, one after another, blur as a bell of this spread does. */
function boxes(sigma: number): number[] {
  const ideal = Math.sqrt((12 * sigma * sigma) / 3 + 1)
  let lower = Math.floor(ideal)
  if (lower % 2 === 0) lower--
  const m = round((12 * sigma * sigma - 3 * lower * lower - 12 * lower - 9) / (-4 * lower - 4))
  return [0, 1, 2].map((i) => (i < m ? lower : lower + 2))
}

/** Blurs `plane` into `out`, with `spare` to work in; all three as large as the picture. */
function* blur(plane: Uint8Array, out: Uint8Array, spare: Uint8Array, width: number, height: number, sigma: number): Generator<void> {
  if (sigma < 0.9) {
    const share = Math.min(0.25, (sigma * sigma) / 2)
    yield* near(plane, spare, width, height, share, 1)
    yield* near(spare, out, width, height, share, width)
    return
  }
  let from = plane
  for (const size of boxes(sigma)) {
    const r = (size - 1) >> 1
    if (r < 1) continue
    yield* boxAcross(from, spare, width, height, r)
    yield* boxDown(spare, out, width, height, r)
    from = out
  }
  if (from === plane) out.set(plane)
}

function* lightOf(pixels: Pixels, plane: Uint8Array, width: number, height: number, channels: number): Generator<void> {
  for (let y = 0, at = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, at += channels, i++) {
      plane[i] = (pixels[at]! * 77 + pixels[at + 1]! * 150 + pixels[at + 2]! * 29 + 128) >> 8
    }
    if (y % ROWS === ROWS - 1) yield
  }
}

/**
 * Smooths and sharpens a picture in place, by how light each pixel is: its colour is left as it
 * was, which keeps fringes of colour off the edges. `perPixel` is how many of this picture's pixels
 * one of the whole photo's is drawn on, and `longSide` the whole photo's: the editor's small copy
 * is sharpened as finely as the photo will look at that size.
 *
 * It gives way after every few rows, so a server can do other things between them.
 */
export function* refine(pixels: Pixels, width: number, height: number, channels: number, detail: Detail, perPixel: number, longSide: number): Generator<void> {
  const count = width * height
  const light = new Uint8Array(count)
  const soft = new Uint8Array(count)
  const spare = new Uint8Array(count)
  const scale = (longSide / 3000) * perPixel

  const steps: { sigma: number; of: (light: number, soft: number) => number }[] = []
  if (detail.noiseReduction > 0) {
    // What differs from its surroundings by little is grain and goes; what differs by much is an edge and stays.
    const grain = detail.noiseReduction * 10
    steps.push({
      sigma: Math.max(0.7, 1.5 * perPixel),
      of: (l, s) => {
        const d = l - s
        const far = d < 0 ? -d : d
        return far >= grain ? l : s + (d * far * far) / (grain * grain)
      },
    })
  }
  if (detail.definition > 0) steps.push({ sigma: Math.max(2, 40 * scale), of: (l, s) => l + (l - s) * 0.45 * detail.definition })
  if (detail.sharpness > 0) steps.push({ sigma: Math.max(0.6, scale), of: (l, s) => l + (l - s) * 1.4 * detail.sharpness })

  for (const step of steps) {
    yield* lightOf(pixels, light, width, height, channels)
    yield* blur(light, soft, spare, width, height, step.sigma)
    for (let y = 0, at = 0, i = 0; y < height; y++) {
      for (let x = 0; x < width; x++, at += channels, i++) {
        const l = light[i]!
        const d = step.of(l, soft[i]!) - l
        if (d === 0) continue
        const r = pixels[at]! + d
        const g = pixels[at + 1]! + d
        const b = pixels[at + 2]! + d
        pixels[at] = r <= 0 ? 0 : r >= 255 ? 255 : (r + 0.5) | 0
        pixels[at + 1] = g <= 0 ? 0 : g >= 255 ? 255 : (g + 0.5) | 0
        pixels[at + 2] = b <= 0 ? 0 : b >= 255 ? 255 : (b + 0.5) | 0
      }
      if (y % ROWS === ROWS - 1) yield
    }
  }
}
