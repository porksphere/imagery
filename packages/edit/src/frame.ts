import type { Pixels } from './color.ts'
import type { Crop } from './geometry.ts'
import { cos as cosOf, round, sin as sinOf } from './maths.ts'

const ROWS = 64

/**
 * Cuts a crop out of the turned photo into `out`, upright: the crop's rectangle is turned by
 * `angle` against the photo, so every pixel of it falls between the photo's own and is worked out
 * from the sixteen around it. Past the photo's edge its last pixels are repeated, or a crop
 * against the edge would take a hairline of nothing with it.
 *
 * It gives way after every few rows, so a server can do other things between them.
 */
export function* cutTurned(photo: Pixels, width: number, height: number, channels: number, crop: Crop, angle: number, out: Pixels, outWidth: number, outHeight: number): Generator<void> {
  const cos = cosOf(angle)
  const sin = sinOf(angle)
  const wx = new Float64Array(4)
  const wy = new Float64Array(4)
  const cols = new Int32Array(4)
  const rows = new Int32Array(4)
  const lastX = width - 1
  const lastY = height - 1
  for (let j = 0, at = 0; j < outHeight; j++) {
    const v = j + 0.5 - outHeight / 2
    for (let i = 0; i < outWidth; i++, at += channels) {
      const u = i + 0.5 - outWidth / 2
      const sx = crop.x + u * cos - v * sin - 0.5
      const sy = crop.y + u * sin + v * cos - 0.5
      const x0 = Math.floor(sx)
      const y0 = Math.floor(sy)
      weights(sx - x0, wx)
      weights(sy - y0, wy)
      for (let k = 0; k < 4; k++) {
        const x = x0 - 1 + k
        const y = y0 - 1 + k
        cols[k] = (x < 0 ? 0 : x > lastX ? lastX : x) * channels
        rows[k] = (y < 0 ? 0 : y > lastY ? lastY : y) * width * channels
      }
      for (let c = 0; c < 3; c++) {
        let sum = 0
        for (let k = 0; k < 4; k++) {
          const row = rows[k]! + c
          sum += wy[k]! * (wx[0]! * photo[row + cols[0]!]! + wx[1]! * photo[row + cols[1]!]! + wx[2]! * photo[row + cols[2]!]! + wx[3]! * photo[row + cols[3]!]!)
        }
        out[at + c] = sum <= 0 ? 0 : sum >= 255 ? 255 : (sum + 0.5) | 0
      }
      if (channels === 4) out[at + 3] = 255
    }
    if (j % ROWS === ROWS - 1) yield
  }
}

/** How much of each of the four pixels around a place between them it is made of (Catmull-Rom). */
function weights(t: number, into: Float64Array): void {
  into[0] = (((-t + 2) * t - 1) * t) / 2
  into[1] = ((3 * t - 5) * t * t + 2) / 2
  into[2] = (((-3 * t + 4) * t + 1) * t) / 2
  into[3] = ((t - 1) * t * t) / 2
}

/** Where an upright crop's pixels are in the turned photo: whole pixels, inside it. */
export function cropRect(crop: Crop, width: number, height: number): { left: number; top: number; width: number; height: number } {
  const w = Math.min(width, Math.max(1, round(crop.width)))
  const h = Math.min(height, Math.max(1, round(crop.height)))
  const left = Math.min(width - w, Math.max(0, round(crop.x - w / 2)))
  const top = Math.min(height - h, Math.max(0, round(crop.y - h / 2)))
  return { left, top, width: w, height: h }
}

/** Cuts an upright crop out of the turned photo, within the photo's own pixels: rows only move towards the start, so nothing is read after it is written over. */
export function cutUpright(photo: Pixels, width: number, channels: number, rect: { left: number; top: number; width: number; height: number }): Pixels {
  const span = rect.width * channels
  for (let y = 0; y < rect.height; y++) {
    const from = ((rect.top + y) * width + rect.left) * channels
    photo.copyWithin(y * span, from, from + span)
  }
  return photo.subarray(0, rect.height * span)
}
