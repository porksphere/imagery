import type { Pixels } from './color.ts'
import { draw } from './draw.ts'
import { cropRect, cutTurned, cutUpright } from './frame.ts'
import { cropOf, movedInside, radians } from './geometry.ts'
import { round } from './maths.ts'
import type { PhotoEdit } from './recipe.ts'
import type { Tones } from './tones.ts'

export interface Picture {
  pixels: Pixels
  width: number
  height: number
}

/** The photo flipped left to right, then turned in quarter turns clockwise. One that is neither is handed back as it is. */
export function turnedPhoto(photo: Pixels, width: number, height: number, channels: number, turns: number, flip: boolean): Picture {
  if (turns === 0 && !flip) return { pixels: photo, width, height }
  const lies = turns % 2 === 1
  const w = lies ? height : width
  const h = lies ? width : height
  const out = new Uint8Array(w * h * channels)
  for (let y = 0, to = 0; y < h; y++) {
    for (let x = 0; x < w; x++, to += channels) {
      let sx = turns === 0 ? x : turns === 1 ? y : turns === 2 ? width - 1 - x : width - 1 - y
      const sy = turns === 0 ? y : turns === 1 ? height - 1 - x : turns === 2 ? height - 1 - y : x
      if (flip) sx = width - 1 - sx
      const from = (sy * width + sx) * channels
      for (let c = 0; c < channels; c++) out[to + c] = photo[from + c]!
    }
  }
  return { pixels: out, width: w, height: h }
}

/**
 * The photo as an edit leaves it, and the whole of what an edit means: the same edit of the same
 * pixels is the same picture wherever it is drawn (`vectors.json` holds each renderer to it, the
 * iPhone's among them). `photo` is the photo the way up it is seen, its colours sRGB's or the
 * photo's own (`profile.ts`), with `tones` its own curves where they are not sRGB's. It is worked
 * over: the picture handed back may be made of it.
 *
 * A smaller copy is drawn as the photo will look at that size: `perPixel` is how many of its
 * pixels one of the photo's is drawn on, and `longSide` the photo's own longer side.
 *
 * It gives way after every few rows, as `draw` does.
 */
export function* rendered(
  photo: Pixels,
  width: number,
  height: number,
  channels: number,
  edit: PhotoEdit,
  perPixel = 1,
  longSide = Math.max(width, height),
  tones: Tones | null = null,
): Generator<void, Picture> {
  const turned = turnedPhoto(photo, width, height, channels, edit.turns, edit.flip)
  const bounds = { width: turned.width, height: turned.height }
  const angle = radians(edit.straighten)
  const crop = movedInside(cropOf(edit.crop, bounds), bounds, angle)
  let picture: Picture
  if (angle === 0) {
    const rect = cropRect(crop, bounds.width, bounds.height)
    picture = { pixels: cutUpright(turned.pixels, bounds.width, channels, rect), width: rect.width, height: rect.height }
  } else {
    const w = Math.max(1, round(crop.width))
    const h = Math.max(1, round(crop.height))
    picture = { pixels: new Uint8Array(w * h * channels), width: w, height: h }
    yield* cutTurned(turned.pixels, bounds.width, bounds.height, channels, crop, angle, picture.pixels, w, h)
  }
  yield* draw(picture.pixels, picture.width, picture.height, channels, edit.adjust, perPixel, longSide, tones)
  return picture
}
