import { cos, round, sin } from './maths.ts'
import { type CropFrame, type PhotoEdit, type Size, turnedSize } from './recipe.ts'

/**
 * A crop in the turned photo's own pixels: a rectangle about its centre, turned by the edit's
 * angle against the photo. It is inside the photo when the upright box around the turned rectangle
 * is, which is when all four of its corners are.
 */
export interface Crop {
  x: number
  y: number
  width: number
  height: number
}

export const radians = (degrees: number) => (degrees * Math.PI) / 180

export function cropOf(frame: CropFrame, bounds: Size): Crop {
  return { x: frame.x * bounds.width, y: frame.y * bounds.height, width: frame.width * bounds.width, height: frame.height * bounds.height }
}

export function frameOf(crop: Crop, bounds: Size): CropFrame {
  return { x: crop.x / bounds.width, y: crop.y / bounds.height, width: crop.width / bounds.width, height: crop.height / bounds.height }
}

/** Half the width and height of the upright box around the turned rectangle. */
function halfBox(crop: Crop, angle: number): Size {
  const c = Math.abs(cos(angle))
  const s = Math.abs(sin(angle))
  return { width: (crop.width * c + crop.height * s) / 2, height: (crop.width * s + crop.height * c) / 2 }
}

export function fits(crop: Crop, bounds: Size, angle: number): boolean {
  const half = halfBox(crop, angle)
  const slack = 0.01
  return crop.x - half.width >= -slack && crop.x + half.width <= bounds.width + slack && crop.y - half.height >= -slack && crop.y + half.height <= bounds.height + slack
}

/** How many times larger the crop could be, about its centre, and still be inside the photo; under 1 when it has to shrink to be. */
export function room(crop: Crop, bounds: Size, angle: number): number {
  const half = halfBox(crop, angle)
  if (!(half.width > 0 && half.height > 0)) return 1
  const across = Math.min(crop.x, bounds.width - crop.x) / half.width
  const down = Math.min(crop.y, bounds.height - crop.y) / half.height
  return Math.max(0, Math.min(across, down))
}

export function scaled(crop: Crop, by: number): Crop {
  return { ...crop, width: crop.width * by, height: crop.height * by }
}

/** The crop shrunk about its centre until it is inside the photo. */
export function shrunkToFit(crop: Crop, bounds: Size, angle: number): Crop {
  const most = room(crop, bounds, angle)
  return most < 1 ? scaled(crop, most) : crop
}

/** How many times larger the crop could be and still be inside the photo, wherever in it there is the most room. */
export function growth(crop: Crop, bounds: Size, angle: number): number {
  const half = halfBox(crop, angle)
  if (!(half.width > 0 && half.height > 0)) return 1
  return Math.min(bounds.width / (half.width * 2), bounds.height / (half.height * 2))
}

/** The crop moved back inside the photo, as it is; one too large to be is shrunk first. */
export function movedInside(crop: Crop, bounds: Size, angle: number): Crop {
  const most = growth(crop, bounds, angle)
  const sized = most < 1 ? scaled(crop, most) : crop
  const half = halfBox(sized, angle)
  return {
    ...sized,
    x: Math.min(Math.max(sized.x, half.width), bounds.width - half.width),
    y: Math.min(Math.max(sized.y, half.height), bounds.height - half.height),
  }
}

/** The largest rectangle of a shape (width over height) inside this one, about the same centre. */
export function conformed(crop: Crop, aspect: number): Crop {
  if (!(aspect > 0 && crop.height > 0)) return crop
  return crop.width / crop.height > aspect ? { ...crop, width: crop.height * aspect } : { ...crop, height: crop.width / aspect }
}

/**
 * The same part of the picture after the photo is flipped and turned another way: through the
 * photo's own coordinates, so it holds however the two changed.
 */
export function carried(crop: Crop, from: PhotoEdit, to: PhotoEdit, photo: Size): Crop {
  let { x, y } = crop
  let bounds = turnedSize(photo, from.turns)
  for (let i = 0; i < from.turns; i++) {
    ;[x, y] = [y, bounds.width - x]
    bounds = { width: bounds.height, height: bounds.width }
  }
  if (from.flip) x = bounds.width - x
  if (to.flip) x = bounds.width - x
  for (let i = 0; i < to.turns; i++) {
    ;[x, y] = [bounds.height - y, x]
    bounds = { width: bounds.height, height: bounds.width }
  }
  const swaps = (to.turns - from.turns) % 2 !== 0
  return { x, y, width: swaps ? crop.height : crop.width, height: swaps ? crop.width : crop.height }
}

/** A point turned clockwise as it is seen, where y runs down. */
export function turn(x: number, y: number, angle: number): [number, number] {
  return [x * cos(angle) - y * sin(angle), x * sin(angle) + y * cos(angle)]
}

function mixed(from: Crop, to: Crop, by: number): Crop {
  const mix = (a: number, b: number) => a + (b - a) * by
  return { x: mix(from.x, to.x), y: mix(from.y, to.y), width: mix(from.width, to.width), height: mix(from.height, to.height) }
}

/** As far from one crop toward another as stays inside the photo. What keeps a crop inside is linear in its centre and size, so the way there is all inside or stops once. */
function reach(from: Crop, to: Crop, bounds: Size, angle: number): Crop {
  if (fits(to, bounds, angle)) return to
  let low = 0
  let high = 1
  for (let i = 0; i < 24; i++) {
    const mid = (low + high) / 2
    if (fits(mixed(from, to, mid), bounds, angle)) low = mid
    else high = mid
  }
  return mixed(from, to, low)
}

/**
 * A crop with one of its handles dragged: `hx` and `hy` say which (-1, 0 or 1 along each of the
 * crop's own sides, a corner having both), `dx` and `dy` how far, in the photo's pixels along
 * those sides. The corner or edge opposite holds still, and the crop stops at the photo's edge
 * and at `least` a side. Held to a shape (`aspect`, 0 for none), a corner takes whichever of its
 * two sides was dragged further and an edge grows the other side evenly about its middle.
 */
export function resized(from: Crop, hx: number, hy: number, dx: number, dy: number, aspect: number, least: number, bounds: Size, angle: number): Crop {
  const sized = (base: Crop, width: number, height: number): Crop => {
    const [x, y] = turn((hx * (width - base.width)) / 2, (hy * (height - base.height)) / 2, angle)
    return { x: base.x + x, y: base.y + y, width, height }
  }
  if (aspect > 0) {
    const across = from.width + hx * dx
    const down = (from.height + hy * dy) * aspect
    const wanted = hx !== 0 && hy !== 0 ? Math.max(across, down) : hx !== 0 ? across : down
    const width = Math.max(wanted, Math.min(from.width, Math.max(least, least * aspect)))
    return reach(from, sized(from, width, width / aspect), bounds, angle)
  }
  const wide = hx === 0 ? from : reach(from, sized(from, Math.max(from.width + hx * dx, Math.min(from.width, least)), from.height), bounds, angle)
  if (hy === 0) return wide
  return reach(wide, sized(wide, wide.width, Math.max(from.height + hy * dy, Math.min(from.height, least))), bounds, angle)
}

/** An edit's crop in the pixels of the photo it is to be cut from, moved inside it where what was sent was not. */
export function cropIn(edit: PhotoEdit, photo: Size): Crop {
  const bounds = turnedSize(photo, edit.turns)
  return movedInside(cropOf(edit.crop, bounds), bounds, radians(edit.straighten))
}

/** How large the photo is once an edit has cropped it. */
export function editedSize(edit: PhotoEdit, photo: Size): Size {
  const crop = cropIn(edit, photo)
  return { width: Math.max(1, round(crop.width)), height: Math.max(1, round(crop.height)) }
}
