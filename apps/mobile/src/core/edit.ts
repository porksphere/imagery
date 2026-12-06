import type { SFSymbol } from 'sf-symbols-typescript'

/** A crop's centre and size, as fractions of the photo once it is flipped and turned. */
export interface CropFrame {
  x: number
  y: number
  width: number
  height: number
}

/**
 * An edit of a photo, as the editor's screen holds it and the canvas draws it. It is saved with
 * the photo in the photo library, so a name here keeps its meaning for good: a new adjustment or
 * filter is a new name (modules/imagery-media/ios/PhotoEdit.swift reads the same names).
 */
export interface PhotoEdit {
  /** Each adjustment by name, -100 to 100 (0 to 100 for one that only goes one way); absent at 0. */
  adjust: Record<string, number>
  filter?: string
  /** How much of the filter shows, 0 to 100. */
  filterAmount: number
  crop: CropFrame
  /** Degrees the crop is turned against the photo, clockwise as seen, -45 to 45. */
  straighten: number
  /** Quarter turns clockwise, after the flip. */
  turns: number
  flip: boolean
}

export const NEUTRAL: PhotoEdit = {
  adjust: {},
  filterAmount: 100,
  crop: { x: 0.5, y: 0.5, width: 1, height: 1 },
  straighten: 0,
  turns: 0,
  flip: false,
}

export interface Adjustment {
  name: string
  title: string
  symbol: SFSymbol
  /** The least it goes to: -100, or 0 for one that only adds. */
  min: -100 | 0
  /** What a tap on its dial sets it to from nothing, for one that is switched on rather than dialled. */
  on?: number
}

/** Photos' adjustments, in its order. */
export const ADJUSTMENTS: Adjustment[] = [
  { name: 'auto', title: 'Auto', symbol: 'wand.and.stars', min: 0, on: 100 },
  { name: 'exposure', title: 'Exposure', symbol: 'plusminus', min: -100 },
  { name: 'brilliance', title: 'Brilliance', symbol: 'circle.lefthalf.striped.horizontal', min: -100 },
  { name: 'highlights', title: 'Highlights', symbol: 'circle.tophalf.filled', min: -100 },
  { name: 'shadows', title: 'Shadows', symbol: 'circle.bottomhalf.filled', min: -100 },
  { name: 'contrast', title: 'Contrast', symbol: 'circle.lefthalf.filled', min: -100 },
  { name: 'brightness', title: 'Brightness', symbol: 'sun.max', min: -100 },
  { name: 'blackPoint', title: 'Black Point', symbol: 'circle.inset.filled', min: -100 },
  { name: 'saturation', title: 'Saturation', symbol: 'drop.halffull', min: -100 },
  { name: 'vibrance', title: 'Vibrance', symbol: 'swatchpalette', min: -100 },
  { name: 'warmth', title: 'Warmth', symbol: 'thermometer.medium', min: -100 },
  { name: 'tint', title: 'Tint', symbol: 'drop', min: -100 },
  { name: 'sharpness', title: 'Sharpness', symbol: 'triangle', min: 0 },
  { name: 'definition', title: 'Definition', symbol: 'triangle.lefthalf.filled', min: 0 },
  { name: 'noiseReduction', title: 'Noise Reduction', symbol: 'circle.dotted', min: 0 },
  { name: 'vignette', title: 'Vignette', symbol: 'smallcircle.filled.circle', min: -100 },
]

/** Photos' filters, in its order; the first is none. */
export const FILTERS: { name: string | null; title: string }[] = [
  { name: null, title: 'Original' },
  { name: 'vivid', title: 'Vivid' },
  { name: 'vividWarm', title: 'Vivid Warm' },
  { name: 'vividCool', title: 'Vivid Cool' },
  { name: 'dramatic', title: 'Dramatic' },
  { name: 'dramaticWarm', title: 'Dramatic Warm' },
  { name: 'dramaticCool', title: 'Dramatic Cool' },
  { name: 'mono', title: 'Mono' },
  { name: 'silvertone', title: 'Silvertone' },
  { name: 'noir', title: 'Noir' },
]

export const STRAIGHTEN_MAX = 45

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function number(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/** An edit as the canvas hands one over: what the photo was last saved with. */
export function readEdit(value: unknown): PhotoEdit {
  const from = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>
  const adjust: Record<string, number> = {}
  if (typeof from.adjust === 'object' && from.adjust !== null) {
    for (const [name, amount] of Object.entries(from.adjust)) {
      const n = clamp(number(amount, 0), -100, 100)
      if (n !== 0) adjust[name] = n
    }
  }
  const frame = (typeof from.crop === 'object' && from.crop !== null ? from.crop : {}) as Record<string, unknown>
  const width = number(frame.width, 1)
  const height = number(frame.height, 1)
  const whole = !(width > 0 && height > 0)
  return {
    adjust,
    filter: typeof from.filter === 'string' && FILTERS.some((f) => f.name === from.filter) ? from.filter : undefined,
    filterAmount: clamp(number(from.filterAmount, 100), 0, 100),
    crop: whole ? NEUTRAL.crop : { x: number(frame.x, 0.5), y: number(frame.y, 0.5), width, height },
    straighten: clamp(number(from.straighten, 0), -STRAIGHTEN_MAX, STRAIGHTEN_MAX),
    turns: ((Math.trunc(number(from.turns, 0)) % 4) + 4) % 4,
    flip: from.flip === true,
  }
}

const near = (a: number, b: number, within: number) => Math.abs(a - b) <= within

/** Whether two edits make the same picture. A crop comes back from the canvas through the photo's
 *  pixels, so it is compared to within a hair. */
export function sameEdit(a: PhotoEdit, b: PhotoEdit): boolean {
  const names = new Set([...Object.keys(a.adjust), ...Object.keys(b.adjust)])
  for (const name of names) {
    if ((a.adjust[name] ?? 0) !== (b.adjust[name] ?? 0)) return false
  }
  if ((a.filter ?? null) !== (b.filter ?? null)) return false
  if (a.filter && a.filterAmount !== b.filterAmount) return false
  return (
    a.turns === b.turns &&
    a.flip === b.flip &&
    near(a.straighten, b.straighten, 0.001) &&
    near(a.crop.x, b.crop.x, 0.0005) &&
    near(a.crop.y, b.crop.y, 0.0005) &&
    near(a.crop.width, b.crop.width, 0.0005) &&
    near(a.crop.height, b.crop.height, 0.0005)
  )
}

/** Nothing to save: the photo as it was taken. */
export function isNeutral(edit: PhotoEdit): boolean {
  return sameEdit(edit, NEUTRAL)
}

export function withAdjust(edit: PhotoEdit, name: string, value: number): PhotoEdit {
  const adjust = { ...edit.adjust }
  if (value === 0) delete adjust[name]
  else adjust[name] = value
  return { ...edit, adjust }
}

/** The colour of an edit alone, on the photo as it is framed: what Reset takes away in Adjust and
 *  Filters, and what holding the photo shows it without. */
export function withoutColor(edit: PhotoEdit): PhotoEdit {
  return { ...edit, adjust: {}, filter: undefined, filterAmount: NEUTRAL.filterAmount }
}

export function withoutCrop(edit: PhotoEdit): PhotoEdit {
  return { ...edit, crop: NEUTRAL.crop, straighten: 0, turns: 0, flip: false }
}

export function hasColor(edit: PhotoEdit): boolean {
  return !sameEdit(edit, withoutColor(edit))
}

export function hasCrop(edit: PhotoEdit): boolean {
  return !sameEdit(edit, withoutCrop(edit))
}

/** A quarter turn the way Photos' button goes: anticlockwise. The canvas carries the crop along. */
export function rotated(edit: PhotoEdit): PhotoEdit {
  return { ...edit, turns: (edit.turns + 3) % 4 }
}

/**
 * Mirrored left to right as it is seen. The flip is kept as one of the photo before its turns, and
 * a mirror after a turn is the turn the other way after a mirror; what was tilted one way is tilted
 * the other.
 */
export function flipped(edit: PhotoEdit): PhotoEdit {
  return { ...edit, flip: !edit.flip, turns: (4 - edit.turns) % 4, straighten: edit.straighten === 0 ? 0 : -edit.straighten }
}

export interface Size {
  width: number
  height: number
}

/** The photo's size as it is seen once turned. */
export function turnedSize(photo: Size, turns: number): Size {
  return turns % 2 === 1 ? { width: photo.height, height: photo.width } : photo
}

/** The crop's shape on screen, width over height. */
export function cropAspect(edit: PhotoEdit, photo: Size): number {
  const turned = turnedSize(photo, edit.turns)
  const height = edit.crop.height * turned.height
  return height > 0 ? (edit.crop.width * turned.width) / height : 1
}

export type ShapeName = 'free' | 'original' | 'square' | '16:9' | '5:4' | '7:5' | '4:3' | '5:3' | '3:2'

/** The shape a crop is held to: one of Photos' list, lying or standing. */
export interface Shape {
  name: ShapeName
  upright: boolean
}

export const FREE: Shape = { name: 'free', upright: false }

/** Photos' shapes in its order, each as its long side over its short one. */
export const SHAPES: { name: ShapeName; long: number; short: number }[] = [
  { name: 'original', long: 0, short: 0 },
  { name: 'free', long: 0, short: 0 },
  { name: 'square', long: 1, short: 1 },
  { name: '16:9', long: 16, short: 9 },
  { name: '5:4', long: 5, short: 4 },
  { name: '7:5', long: 7, short: 5 },
  { name: '4:3', long: 4, short: 3 },
  { name: '5:3', long: 5, short: 3 },
  { name: '3:2', long: 3, short: 2 },
]

export function shapeTitle(name: ShapeName, upright: boolean): string {
  if (name === 'free') return 'Freeform'
  if (name === 'original') return 'Original'
  if (name === 'square') return 'Square'
  const shape = SHAPES.find((s) => s.name === name)!
  return upright ? `${shape.short}:${shape.long}` : `${shape.long}:${shape.short}`
}

/** Whether lying and standing are two shapes: not for a square, nor where there is no shape. */
export function shapeStands(name: ShapeName): boolean {
  return name !== 'free' && name !== 'square'
}

/** Width over height the canvas holds the crop to; 0 for any. Original is the photo's own shape as
 *  it is turned now, stood up or laid down like the rest. */
export function shapeAspect(shape: Shape, photo: Size, turns: number): number {
  if (shape.name === 'free') return 0
  let long: number
  let short: number
  if (shape.name === 'original') {
    const turned = turnedSize(photo, turns)
    long = Math.max(turned.width, turned.height)
    short = Math.min(turned.width, turned.height)
  } else {
    const entry = SHAPES.find((s) => s.name === shape.name)!
    long = entry.long
    short = entry.short
  }
  if (!(long > 0 && short > 0)) return 0
  return shape.upright ? short / long : long / short
}

/** A value on its dial: +25, −25, 0. */
export function signed(value: number): string {
  const rounded = Math.round(value)
  return rounded > 0 ? `+${rounded}` : rounded < 0 ? `−${-rounded}` : '0'
}
