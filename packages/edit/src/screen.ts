import type { Pixels } from './color.ts'
import { type EditSpace, type PhotoColours, PRIMARIES } from './profile.ts'
import { decode, encode } from './tones.ts'

/**
 * What shows a photo's own numbers on a screen: no canvas holds more than Display P3, so a picture
 * drawn in a wider space, or on another curve, is brought into the canvas's for the eye, and
 * what Display P3 has no room for is cut off there. Nothing saved is made of it: an edit is kept
 * in the photo's own colours (`profile.ts`).
 */
export interface Screen {
  /** Each byte of red, of green and of blue as light. */
  light: Float32Array[]
  /** Light in the photo's red, green and blue as light in the screen's, a row for each of the screen's. */
  by: number[]
  /** Light as the screen's byte, 65535 steps to all of it. */
  byte: Uint8Array
}

function inverse(m: number[][]): number[][] {
  const [[a, b, c], [d, e, f], [g, h, i]] = m as [[number, number, number], [number, number, number], [number, number, number]]
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
  return [
    [(e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det],
    [(f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det],
    [(d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det],
  ]
}

/** How a photo in these colours is shown on a canvas in `space`. */
export function screenFor(colours: PhotoColours, space: EditSpace): Screen {
  // A colour is a column: X, Y and Z of each of red, green and blue.
  const columns = (primaries: number[][]) => [0, 1, 2].map((axis) => primaries.map((colour) => colour[axis]! / 65536))
  const own = columns(colours.primaries)
  const back = inverse(columns(PRIMARIES[space]))
  const by = back.flatMap((row) => [0, 1, 2].map((colour) => row[0]! * own[0]![colour]! + row[1]! * own[1]![colour]! + row[2]! * own[2]![colour]!))
  const srgb = new Float32Array(256)
  for (let i = 0; i < 256; i++) srgb[i] = decode(i / 255)
  const byte = new Uint8Array(65536)
  for (let i = 0; i < 65536; i++) byte[i] = (encode(i / 65535) * 255 + 0.5) | 0
  return { light: colours.tones ? colours.tones.light.map((own) => Float32Array.from(own)) : [srgb, srgb, srgb], by, byte }
}

/** Brings a picture's pixels from the photo's own colours into the screen's, in place. */
export function show(pixels: Pixels, channels: number, screen: Screen): void {
  const [red, green, blue] = screen.light as [Float32Array, Float32Array, Float32Array]
  const [rr, rg, rb, gr, gg, gb, br, bg, bb] = screen.by as [number, number, number, number, number, number, number, number, number]
  const { byte } = screen
  for (let at = 0; at < pixels.length; at += channels) {
    const r = red[pixels[at]!]!
    const g = green[pixels[at + 1]!]!
    const b = blue[pixels[at + 2]!]!
    const x = rr * r + rg * g + rb * b
    const y = gr * r + gg * g + gb * b
    const z = br * r + bg * g + bb * b
    pixels[at] = byte[x <= 0 ? 0 : x >= 1 ? 65535 : (x * 65535 + 0.5) | 0]!
    pixels[at + 1] = byte[y <= 0 ? 0 : y >= 1 ? 65535 : (y * 65535 + 0.5) | 0]!
    pixels[at + 2] = byte[z <= 0 ? 0 : z >= 1 ? 65535 : (z * 65535 + 0.5) | 0]!
  }
}
