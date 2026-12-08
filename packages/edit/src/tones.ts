import { pow } from './maths.ts'

/** sRGB's curve, which the arithmetic is written on: a byte's share of white as light, and light as that. */
export const decode = (v: number) => (v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4))
export const encode = (l: number) => (l <= 0.0031308 ? l * 12.92 : 1.055 * pow(l, 1 / 2.4) - 0.055)

/** How many steps one of sRGB's 255 tones is told apart in on its way back to a byte: a steeper curve has several of its darkest bytes within one. */
export const FINE = 64

/**
 * A photo's own curves, where they are not sRGB's (`profile.ts`). For red, green and blue: the
 * light each byte stands for, from 0 to 1, and the byte that stands for each of sRGB's tones.
 * The arithmetic takes a photo's bytes for light by the first and writes them back by the second,
 * and is sRGB's own in between.
 */
export interface Tones {
  light: Float64Array[]
  byte: Uint8Array[]
}

/** The curves' way back: for each tone, the byte whose light is nearest, the lower of two as near. */
export function tonesFrom(light: Float64Array[]): Tones {
  const count = 255 * FINE + 1
  const wanted = new Float64Array(count)
  for (let j = 0; j < count; j++) wanted[j] = decode(j / (count - 1))
  const made = new Map<Float64Array, Uint8Array>()
  const byte = light.map((own) => {
    let out = made.get(own)
    if (out) return out
    out = new Uint8Array(count)
    let i = 0
    for (let j = 0; j < count; j++) {
      const l = wanted[j]!
      while (i < 255 && own[i + 1]! - l < l - own[i]!) i++
      out[j] = i
    }
    made.set(own, out)
    return out
  })
  return { light, byte }
}
