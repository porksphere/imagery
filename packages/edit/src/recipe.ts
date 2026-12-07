/** A crop's centre and size, as fractions of the photo once it is flipped and turned. */
export interface CropFrame {
  x: number
  y: number
  width: number
  height: number
}

/**
 * An edit of a photo: what its editor's controls are set to. It is kept beside the photo, so a
 * name here keeps its meaning for good, and a new adjustment is a new name. The iPhone's editor
 * holds the same names (apps/mobile/src/core/edit.ts, PhotoEdit.swift) and draws them as this
 * package does (EditMath.swift), but keeps its edit in the photo library: the one taken up again
 * here is one the server drew.
 */
export interface PhotoEdit {
  /** Each adjustment by name, -100 to 100 (0 to 100 for one that only goes one way); absent at 0. */
  adjust: Record<string, number>
  crop: CropFrame
  /** Degrees the crop is turned against the photo, clockwise as seen, -45 to 45. */
  straighten: number
  /** Quarter turns clockwise, after the flip. */
  turns: number
  flip: boolean
}

export const NEUTRAL: PhotoEdit = {
  adjust: {},
  crop: { x: 0.5, y: 0.5, width: 1, height: 1 },
  straighten: 0,
  turns: 0,
  flip: false,
}

export interface Adjustment {
  name: string
  title: string
  /** The least it goes to: -100, or 0 for one that only adds. */
  min: -100 | 0
}

/**
 * Photos' adjustments, in its order, without its Auto: Apple's is only Apple's to draw, and one of
 * Imagery's own was not worth having. Edits were saved with an `auto` before any release, so that
 * name is spent: an Auto to come takes another.
 */
export const ADJUSTMENTS: Adjustment[] = [
  { name: 'exposure', title: 'Exposure', min: -100 },
  { name: 'brilliance', title: 'Brilliance', min: -100 },
  { name: 'highlights', title: 'Highlights', min: -100 },
  { name: 'shadows', title: 'Shadows', min: -100 },
  { name: 'contrast', title: 'Contrast', min: -100 },
  { name: 'brightness', title: 'Brightness', min: -100 },
  { name: 'blackPoint', title: 'Black Point', min: -100 },
  { name: 'saturation', title: 'Saturation', min: -100 },
  { name: 'vibrance', title: 'Vibrance', min: -100 },
  { name: 'warmth', title: 'Warmth', min: -100 },
  { name: 'tint', title: 'Tint', min: -100 },
  { name: 'sharpness', title: 'Sharpness', min: 0 },
  { name: 'definition', title: 'Definition', min: 0 },
  { name: 'noiseReduction', title: 'Noise Reduction', min: 0 },
  { name: 'vignette', title: 'Vignette', min: -100 },
]

export const STRAIGHTEN_MAX = 45

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function number(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/** An edit from wherever one was kept or sent: every part in its range, and what is missing left as it was taken. */
export function readEdit(value: unknown): PhotoEdit {
  const from = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>
  const adjust: Record<string, number> = {}
  if (typeof from.adjust === 'object' && from.adjust !== null) {
    for (const [name, amount] of Object.entries(from.adjust)) {
      const least = ADJUSTMENTS.find((a) => a.name === name)?.min ?? -100
      const n = clamp(number(amount, 0), least, 100)
      if (n !== 0) adjust[name] = n
    }
  }
  const frame = (typeof from.crop === 'object' && from.crop !== null ? from.crop : {}) as Record<string, unknown>
  const width = number(frame.width, 1)
  const height = number(frame.height, 1)
  const whole = !(width > 0 && height > 0)
  return {
    adjust,
    crop: whole ? NEUTRAL.crop : { x: number(frame.x, 0.5), y: number(frame.y, 0.5), width, height },
    straighten: clamp(number(from.straighten, 0), -STRAIGHTEN_MAX, STRAIGHTEN_MAX),
    turns: ((Math.trunc(number(from.turns, 0)) % 4) + 4) % 4,
    flip: from.flip === true,
  }
}

/** Whether everything an edit sets is something this package draws. One that sets more was made by a build that drew more, and is not this one's to draw again. */
export function drawsAll(edit: PhotoEdit): boolean {
  return Object.keys(edit.adjust).every((name) => ADJUSTMENTS.some((a) => a.name === name))
}

const near = (a: number, b: number, within: number) => Math.abs(a - b) <= within

/** Whether two edits make the same picture. A crop is worked through the photo's pixels, so it is compared to within a hair. */
export function sameEdit(a: PhotoEdit, b: PhotoEdit): boolean {
  const names = new Set([...Object.keys(a.adjust), ...Object.keys(b.adjust)])
  for (const name of names) {
    if ((a.adjust[name] ?? 0) !== (b.adjust[name] ?? 0)) return false
  }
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

/** The photo as it is framed, without its adjustments: what Reset leaves in Adjust, and what holding the photo shows. */
export function withoutColor(edit: PhotoEdit): PhotoEdit {
  return { ...edit, adjust: {} }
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

/** A quarter turn the way Photos' button goes: anticlockwise. The crop is carried along by `carried`. */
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

/** The crop's shape as it is seen, width over height. */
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

/** Width over height a crop is held to; 0 for any. Original is the photo's own shape as it is turned now, stood up or laid down like the rest. */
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

/** A value beside its slider: +25, −25, 0. */
export function signed(value: number): string {
  const rounded = Math.round(value)
  return rounded > 0 ? `+${rounded}` : rounded < 0 ? `−${-rounded}` : '0'
}
