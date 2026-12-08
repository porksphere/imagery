import { finish } from './draw.ts'
import { cos, exp, ln, pow, sin } from './maths.ts'
import { coloursOf } from './profile.ts'
import { NEUTRAL, type PhotoEdit } from './recipe.ts'
import { rendered } from './render.ts'
import type { Tones } from './tones.ts'

/**
 * What every renderer of an edit is held to (`vectors.json`): small pictures, edits of them, and
 * the picture each edit makes, byte for byte. This package makes the file and is tested against
 * it; the iPhone's renderer is run against the same file (apps/mobile/modules/imagery-media).
 */
export interface Vectors {
  about: string
  /**
   * A function of `maths.ts`, what it was given and its answer, each as the sixteen hex digits of a
   * double: not every reader of JSON makes the nearest double of a long decimal.
   */
  maths: { of: string; at: string[]; bits: string }[]
  /**
   * Colour profiles as base64, and for a photo in each: whether its edit is worked in its `own`
   * colours and not in sRGB, whether those are Display P3's as a screen takes them, and where its
   * curves are not sRGB's, the `sumOfTones` of what they were read as.
   */
  profiles: { name: string; bytes: string; own: boolean; displayP3: boolean; tones?: string }[]
  /** Each picture's pixels as base64, three bytes to a pixel. */
  pictures: Record<string, { width: number; height: number; pixels: string }>
  cases: {
    name: string
    picture: string
    /** The profile, by its name above, whose curves the picture's bytes are on; sRGB's without one. */
    profile?: string
    edit: PhotoEdit
    perPixel: number
    longSide: number
    width: number
    height: number
    /** The picture made, as base64; or for a large one, `sum` of it. */
    pixels?: string
    sum?: string
  }[]
}

function base64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

export function fromBase64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0))
}

/** A picture's three colours summed up in eight hex digits (FNV-1a), for one too large to keep whole. */
export function sumOf(pixels: ArrayLike<number>, channels: number): string {
  let sum = 0x811c9dc5
  for (let at = 0; at < pixels.length; at += channels) {
    for (let c = 0; c < 3; c++) sum = Math.imul(sum ^ pixels[at + c]!, 0x01000193) >>> 0
  }
  return sum.toString(16).padStart(8, '0')
}

/** A photo's curves summed up the same way: for each colour, the light of every byte as the eight bytes of a double, then the byte of every tone. */
export function sumOfTones(tones: Tones): string {
  let sum = 0x811c9dc5
  const eight = new DataView(new ArrayBuffer(8))
  for (let c = 0; c < 3; c++) {
    for (const light of tones.light[c]!) {
      eight.setFloat64(0, light)
      for (let n = 0; n < 8; n++) sum = Math.imul(sum ^ eight.getUint8(n), 0x01000193) >>> 0
    }
    for (const byte of tones.byte[c]!) sum = Math.imul(sum ^ byte, 0x01000193) >>> 0
  }
  return sum.toString(16).padStart(8, '0')
}

function bits(value: number): string {
  const bytes = new Uint8Array(new Float64Array([value]).buffer)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0'))
    .reverse()
    .join('')
}

function noise(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state >>> 24
  }
}

const byte = (v: number) => (v <= 0 ? 0 : v >= 255 ? 255 : v | 0)

function picture(width: number, height: number, of: (x: number, y: number) => [number, number, number]): Uint8Array {
  const pixels = new Uint8Array(width * height * 3)
  for (let y = 0, at = 0; y < height; y++) {
    for (let x = 0; x < width; x++, at += 3) {
      const [r, g, b] = of(x, y)
      pixels[at] = byte(r)
      pixels[at + 1] = byte(g)
      pixels[at + 2] = byte(b)
    }
  }
  return pixels
}

/** Every tone as a grey and as colours, a row each, and a row of speckle. */
function tones(): Uint8Array {
  const speckle = noise(7)
  return picture(64, 8, (x, y) => {
    const v = ((x * 255) / 63 + 0.5) | 0
    if (y === 0) return [v, v, v]
    if (y === 1) return [v, 0, 0]
    if (y === 2) return [0, v, 0]
    if (y === 3) return [0, 0, v]
    if (y === 4) return [v, 255 - v, 40]
    if (y === 5) return [255 - v, 128, v]
    if (y === 6) return [128 + (v >> 1), 128, 255 - (v >> 1)]
    return [speckle(), speckle(), speckle()]
  })
}

/** A sky over ground with a bright block in it: something in every corner and no two alike. */
function scene(): Uint8Array {
  const grain = noise(11)
  return picture(32, 24, (x, y) => {
    const n = (grain() & 7) - 3
    if (x >= 20 && x < 27 && y >= 5 && y < 12) return [240 + n, 60 + n, 30 + n]
    if (y < 13) return [60 + x * 3 + n, 110 + y * 6 + n, 200 + y * 4 + n]
    return [50 + x * 5 + n, 140 - y * 3 + n, 40 + ((x * y) >> 2) + n]
  })
}

/** Two flat greys meeting at an edge, a thin line, and grain over all of it. */
function grainy(): Uint8Array {
  const grain = noise(23)
  return picture(32, 32, (x, y) => {
    const n = (grain() & 15) - 8
    const v = y === 20 ? 230 : x < 16 ? 90 : 170
    return [v + n, v + n + ((grain() & 3) - 1), v + n]
  })
}

/**
 * Squares, a slope and grain, more than 64 rows and 256 columns of them: a renderer that shares a
 * picture out among threads cuts one this size into pieces, across and down, and lying or standing.
 */
function wide(): Uint8Array {
  const grain = noise(41)
  return picture(288, 80, (x, y) => {
    const n = (grain() & 15) - 8
    const square = (x >> 4) % 2 === (y >> 4) % 2 ? 46 : 0
    return [50 + ((x * 150) / 287) + square + n, 200 - y * 2 - square + n, 90 + ((x + y) & 63) + n]
  })
}

/** Display P3 as libvips writes it (Compact ICC Profiles' sP3C, which is CC0): a profile from a real file. */
const SP3C =
  'AAAB4GxjbXMEIAAAbW50clJHQiBYWVogB+IAAwAUAAkADgAdYWNzcE1TRlQAAAAAc2F3c2N0cmwAAAAAAAAAAAAAAAAAAPbWAAEAAAAA0y1oYW5kguKocouKP/clPrmS7iTWrgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAK' +
  'ZGVzYwAAAPwAAAAkY3BydAAAASAAAAAid3RwdAAAAUQAAAAUY2hhZAAAAVgAAAAsclhZWgAAAYQAAAAUZ1hZWgAAAZgAAAAUYlhZWgAAAawAAAAUclRSQwAAAcAAAAAgZ1RSQwAAAcAAAAAgYlRSQwAAAcAAAAAgbWx1YwAAAAAAAAABAAAA' +
  'DGVuVVMAAAAIAAAAHABzAFAAMwBDbWx1YwAAAAAAAAABAAAADGVuVVMAAAAGAAAAHABDAEMAMAAAWFlaIAAAAAAAAPbWAAEAAAAA0y1zZjMyAAAAAAABDEIAAAXe///zJQAAB5MAAP2Q///7of///k4AAAOaAADAFFhZWiAAAAAAAACD3wAA' +
  'Pb8AAAAAWFlaIAAAAAAAAEq/AACxNwAACrVYWVogAAAAAAAAKDgAABEKAADIeHBhcmEAAAAAAAMAAAACZmkAAPKnAAANWQAAE9AAAApb'
/** And sRGB as it writes that (sRGB-v4, from the same): what a picture this server made says of itself. */
const SRGB_V4 =
  'AAAB4GxjbXMEIAAAbW50clJHQiBYWVogB+IAAwAUAAkADgAdYWNzcE1TRlQAAAAAc2F3c2N0cmwAAAAAAAAAAAAAAAAAAPbWAAEAAAAA0y1oYW5keem/Vlo+AbaDI4VVRvdPqgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAK' +
  'ZGVzYwAAAPwAAAAkY3BydAAAASAAAAAid3RwdAAAAUQAAAAUY2hhZAAAAVgAAAAsclhZWgAAAYQAAAAUZ1hZWgAAAZgAAAAUYlhZWgAAAawAAAAUclRSQwAAAcAAAAAgZ1RSQwAAAcAAAAAgYlRSQwAAAcAAAAAgbWx1YwAAAAAAAAABAAAA' +
  'DGVuVVMAAAAIAAAAHABzAFIARwBCbWx1YwAAAAAAAAABAAAADGVuVVMAAAAGAAAAHABDAEMAMAAAWFlaIAAAAAAAAPbWAAEAAAAA0y1zZjMyAAAAAAABDD8AAAXd///zJgAAB5AAAP2S///7of///aIAAAPcAADAcVhZWiAAAAAAAABvoAAA' +
  'OPIAAAOPWFlaIAAAAAAAAGKWAAC3iQAAGNpYWVogAAAAAAAAJKAAAA+FAAC2xHBhcmEAAAAAAAMAAAACZmkAAPKnAAANWQAAE9AAAApb'

type Colours = Record<string, [number, number, number]>
const APPLE_P3: Colours = { rXYZ: [33759, 15807, -69], gXYZ: [19135, 45367, 2745], bXYZ: [10296, 4363, 51385] }
const SRGB: Colours = { rXYZ: [28578, 14581, 912], gXYZ: [25241, 46981, 6362], bXYZ: [9376, 3972, 46799] }
const ADOBE_RGB: Colours = { rXYZ: [39960, 20389, 1276], gXYZ: [13453, 41004, 3989], bXYZ: [9777, 4143, 48796] }
const PROPHOTO: Colours = { rXYZ: [52279, 18874, 0], gXYZ: [8860, 46655, 0], bXYZ: [2051, 7, 54060] }
const REC_2020: Colours = { rXYZ: [44132, 18285, -125], gXYZ: [10853, 44257, 1966], bXYZ: [8198, 2988, 52219] }

const four = (text: string) => Array.from(text, (c) => c.charCodeAt(0))
const number = (n: number) => [24, 16, 8, 0].map((by) => (n >>> by) & 255)

/** A curve as a formula: which of the format's formulas, and its numbers in 65536ths. */
const formula = (kind: number, numbers: number[]) => Uint8Array.from([...four('para'), 0, 0, 0, 0, 0, kind, 0, 0, ...numbers.flatMap(number)])
/** A curve as a table of what it makes of each step from nothing to all, in 65535ths; or, of one entry, a plain power in 256ths. */
const table = (entries: number[]) => Uint8Array.from([...four('curv'), 0, 0, 0, 0, ...number(entries.length), ...entries.flatMap((e) => [e >> 8, e & 255])])
const tableOf = (steps: number, curve: (x: number) => number) => table(Array.from({ length: steps + 1 }, (_, i) => Math.floor(curve(i / steps) * 65535 + 0.5)))

const SRGB_CURVE = [157286, 62119, 3417, 5072, 2651]
/** Television's curve, which Rec. 2020 is on: a power of 1/0.45 after a straight piece, as sRGB's is, with other numbers. */
const TV_CURVE = [145636, 59616, 5920, 14564, 5308]
const srgbCurve = (x: number) => (x <= 0.04045 ? x / 12.92 : pow((x + 0.055) / 1.055, 2.4))

/** The least of a colour profile that says what its red, green and blue are, and the curve all three are on, or one for each. */
function profile(space: string, colours: Colours, curve: Uint8Array | Uint8Array[] | null = formula(3, SRGB_CURVE)): Uint8Array {
  const curves = curve === null ? [] : Array.isArray(curve) ? curve : [curve]
  const names = [...Object.keys(colours), ...(curves.length ? ['rTRC', 'gTRC', 'bTRC'] : [])]
  const held = 132 + names.length * 12
  const curveAt = held + Object.keys(colours).length * 20
  const starts = curves.map((_, n) => curveAt + curves.slice(0, n).reduce((sum, before) => sum + before.length, 0))
  const bytes = new Uint8Array(curveAt + curves.reduce((sum, each) => sum + each.length, 0))
  bytes.set(number(bytes.length), 0)
  bytes.set(four(space), 16)
  bytes.set(four('acsp'), 36)
  bytes.set(number(names.length), 128)
  names.forEach((name, i) => {
    const entry = 132 + i * 12
    const colour = colours[name]
    const which = Math.min(curves.length - 1, i - Object.keys(colours).length)
    const from = colour ? held + i * 20 : starts[which]!
    bytes.set([...four(name), ...number(from), ...number(colour ? 20 : curves[which]!.length)], entry)
    if (colour) bytes.set([...four('XYZ '), 0, 0, 0, 0, ...colour.flatMap(number)], from)
  })
  curves.forEach((each, n) => bytes.set(each, starts[n]!))
  return bytes
}

function profiles(): [string, Uint8Array][] {
  const p3 = (curve?: Uint8Array | null) => profile('RGB ', APPLE_P3, curve)
  const { bXYZ: _, ...blueless } = APPLE_P3
  const whereIs = (tag: number) => 132 + tag * 12 + 4
  const astray = p3()
  astray.set([0, 0, 255, 255], whereIs(1))
  const curveForColour = p3()
  curveForColour.set(curveForColour.slice(whereIs(3), whereIs(3) + 4), whereIs(0))
  const colourForCurve = p3()
  colourForCurve.set(colourForCurve.slice(whereIs(0), whereIs(0) + 4), whereIs(3))
  const longer = table([0, 65535])
  longer.fill(255, 8, 12)
  const speckle = noise(3)
  return [
    ['Display P3 from a real file', fromBase64(SP3C)],
    ["Display P3, Apple's numbers", p3()],
    ['Display P3, its red a little off', profile('RGB ', { ...APPLE_P3, rXYZ: [33759 + 600, 15807, -69] })],
    ['Display P3, its red too far off', profile('RGB ', { ...APPLE_P3, rXYZ: [33759 + 700, 15807, -69] })],
    ['Display P3, its curve in the longer formula', p3(formula(4, [...SRGB_CURVE, 0, 0]))],
    ['Display P3, its curve a table', p3(tableOf(1023, srgbCurve))],
    ['Display P3, its curve a short table', p3(tableOf(25, srgbCurve))],
    ['sRGB', profile('RGB ', SRGB)],
    ['sRGB from a real file', fromBase64(SRGB_V4)],
    ['sRGB, its curve a table', profile('RGB ', SRGB, tableOf(1023, srgbCurve))],
    ['sRGB, its red a little off', profile('RGB ', { ...SRGB, rXYZ: [28578 + 600, 14581, 912] })],
    ['sRGB, its red too far off', profile('RGB ', { ...SRGB, rXYZ: [28578 + 700, 14581, 912] })],
    ["sRGB's colours on a plain power of 2.2", profile('RGB ', SRGB, table([563]))],
    ["sRGB's colours on a straight line", profile('RGB ', SRGB, table([]))],
    ["Adobe RGB's colours on sRGB's curve", profile('RGB ', ADOBE_RGB)],
    ['Adobe RGB', profile('RGB ', ADOBE_RGB, table([563]))],
    ['ProPhoto', profile('RGB ', PROPHOTO, table([461]))],
    ['Rec. 2020', profile('RGB ', REC_2020, formula(3, TV_CURVE))],
    ["Adobe RGB's colours, each on a curve of its own", profile('RGB ', ADOBE_RGB, [table([461]), formula(4, [...TV_CURVE, 300, 200]), tableOf(32, (x) => pow(x, 2.2))])],
    ["Adobe RGB's colours on a curve that starts late", profile('RGB ', ADOBE_RGB, formula(1, [144179, 72000, -6464]))],
    ["Display P3's colours on a plain power of 2.2", p3(table([563]))],
    ["Display P3's colours on a table of that power", p3(tableOf(1023, (x) => pow(x, 2.2)))],
    ["Display P3's colours on a formula of that power", p3(formula(3, [144179, ...SRGB_CURVE.slice(1)]))],
    ["Display P3's colours on a cinema's curve", p3(formula(0, [170394]))],
    ["Display P3's colours on a straight line", p3(table([]))],
    ["Display P3's colours on a longer formula that sRGB's is not", p3(formula(4, [...SRGB_CURVE, 0, 700]))],
    ["Display P3's colours on the format's second formula", p3(formula(1, SRGB_CURVE.slice(0, 3)))],
    ["Display P3's colours on the format's third formula", p3(formula(2, SRGB_CURVE.slice(0, 4)))],
    ["Display P3's colours on a formula the format does not have", p3(formula(5, [...SRGB_CURVE, 0, 0]))],
    ["Display P3's colours on a formula cut short", p3(formula(2, SRGB_CURVE.slice(0, 4))).slice(0, -3)],
    ["Display P3's colours on a plain power cut short", p3(table([563])).slice(0, -1)],
    ["Display P3's colours and no curve", p3(null)],
    ['Display P3 without its blue', profile('RGB ', blueless)],
    ["Display P3's colours in a profile for print", profile('CMYK', APPLE_P3)],
    ['Display P3 cut short in a colour', p3().slice(0, 132 + 72 + 30)],
    ['Display P3 cut short in its curve', p3(formula(4, [...SRGB_CURVE, 0, 0])).slice(0, -6)],
    ['Display P3 with a colour kept past its end', astray],
    ['Display P3 with a curve where a colour should be', curveForColour],
    ['Display P3 with a colour where a curve should be', colourForCurve],
    ['Display P3 with a table that says it is longer than it is', p3(longer)],
    ['Display P3 that says it holds more than it does', p3().fill(255, 128, 132)],
    ['no profile at all', Uint8Array.from({ length: 300 }, speckle)],
    ['nothing', new Uint8Array(0)],
  ]
}

const edit = (over: Partial<PhotoEdit>): PhotoEdit => ({ ...NEUTRAL, ...over })

export function vectors(): Vectors {
  const pictures = {
    tones: { width: 64, height: 8, pixels: tones() },
    scene: { width: 32, height: 24, pixels: scene() },
    grain: { width: 32, height: 32, pixels: grainy() },
    wide: { width: 288, height: 80, pixels: wide() },
  }

  const cases: Vectors['cases'] = []
  const held = profiles()
  const add = (name: string, of: keyof typeof pictures, what: Partial<PhotoEdit>, more: { perPixel?: number; longSide?: number; profile?: string } = {}) => {
    const from = pictures[of]
    const perPixel = more.perPixel ?? 1
    const longSide = more.longSide ?? Math.max(from.width, from.height)
    const tones = more.profile ? coloursOf(held.find(([named]) => named === more.profile)![1])!.tones : null
    const made = finish(rendered(from.pixels.slice(), from.width, from.height, 3, edit(what), perPixel, longSide, tones))
    const kept = of === 'wide' ? { sum: sumOf(made.pixels, 3) } : { pixels: base64(Uint8Array.from(made.pixels)) }
    cases.push({ name, picture: of, ...(more.profile ? { profile: more.profile } : {}), edit: edit(what), perPixel, longSide, width: made.width, height: made.height, ...kept })
  }

  add('nothing set', 'tones', {})
  const colours: [string, number, number][] = [
    ['exposure', 70, -100],
    ['brilliance', 100, -60],
    ['highlights', 80, -100],
    ['shadows', 100, -70],
    ['contrast', 100, -100],
    ['brightness', 60, -100],
    ['blackPoint', 100, -50],
    ['saturation', 100, -100],
    ['vibrance', 100, -100],
    ['warmth', 100, -65],
    ['tint', 35, -100],
  ]
  for (const [name, up, down] of colours) {
    add(`${name} up`, 'tones', { adjust: { [name]: up } })
    add(`${name} down`, 'tones', { adjust: { [name]: down } })
  }
  add('vignette darker', 'scene', { adjust: { vignette: 100 } })
  add('vignette lighter', 'scene', { adjust: { vignette: -100 } })
  add('vignette, a little, on a crop', 'scene', { adjust: { vignette: 40 }, crop: { x: 0.45, y: 0.5, width: 0.6, height: 0.7 } })

  add('sharpness, fine', 'grain', { adjust: { sharpness: 100 } })
  add('sharpness, on a large photo', 'grain', { adjust: { sharpness: 60 } }, { longSide: 6000 })
  add('definition', 'grain', { adjust: { definition: 100 } })
  add('definition, wide', 'grain', { adjust: { definition: 70 } }, { longSide: 600 })
  add('noise reduction', 'grain', { adjust: { noiseReduction: 100 } })
  add('noise reduction, on a small copy', 'grain', { adjust: { noiseReduction: 50 } }, { perPixel: 0.4, longSide: 80 })
  add('noise reduction, on a large photo', 'grain', { adjust: { noiseReduction: 80 } }, { perPixel: 3 })
  add('all the detail', 'grain', { adjust: { noiseReduction: 40, definition: 50, sharpness: 70 } }, { longSide: 1500 })

  add('flipped', 'scene', { flip: true })
  add('a quarter turn', 'scene', { turns: 1 })
  add('a half turn', 'scene', { turns: 2 })
  add('three quarter turns', 'scene', { turns: 3 })
  add('flipped and turned', 'scene', { flip: true, turns: 1 })
  add('cropped', 'scene', { crop: { x: 0.4, y: 0.55, width: 0.5, height: 0.6 } })
  add('cropped past the edge', 'scene', { crop: { x: 0.9, y: 0.1, width: 0.5, height: 0.4 } })
  add('straightened', 'scene', { straighten: 7, crop: { x: 0.5, y: 0.5, width: 0.7, height: 0.6 } })
  add('straightened the other way, the crop left to be fitted', 'scene', { straighten: -20 })
  add('straightened as far as it goes', 'scene', { straighten: 45, crop: { x: 0.5, y: 0.5, width: 0.4, height: 0.4 } })
  add('cropped, straightened, flipped and turned', 'scene', { flip: true, turns: 3, straighten: -11.5, crop: { x: 0.55, y: 0.45, width: 0.5, height: 0.5 } })

  add('everything at once', 'scene', {
    adjust: { exposure: 20, brilliance: 30, highlights: -40, shadows: 35, contrast: 15, brightness: -10, blackPoint: 12, saturation: 20, vibrance: 30, warmth: 18, tint: -8, sharpness: 50, definition: 30, noiseReduction: 25, vignette: 45 },
    flip: true,
    turns: 1,
    straighten: 4.5,
    crop: { x: 0.5, y: 0.5, width: 0.75, height: 0.7 },
  }, { longSide: 4032 })
  add('everything the other way', 'scene', {
    adjust: { exposure: -35, brilliance: -45, highlights: 60, shadows: -50, contrast: -30, brightness: 25, blackPoint: -40, saturation: -35, vibrance: -60, warmth: -30, tint: 22, sharpness: 100, vignette: -70 },
    turns: 2,
  }, { perPixel: 0.5, longSide: 64 })

  const everything = { exposure: 15, brilliance: 25, highlights: -30, shadows: 40, contrast: 20, brightness: -8, blackPoint: 10, saturation: 15, vibrance: 25, warmth: 12, tint: -6, vignette: 50 }
  const detail = { noiseReduction: 35, definition: 45, sharpness: 60 }
  add('a wide picture, coloured', 'wide', { adjust: everything })
  add('a wide picture, all the detail', 'wide', { adjust: detail }, { longSide: 3000 })
  add('a wide picture, the detail of a small copy', 'wide', { adjust: detail }, { perPixel: 0.5, longSide: 4032 })
  add('a wide picture, stood up and tilted', 'wide', { adjust: { ...everything, ...detail }, turns: 1, straighten: 6, crop: { x: 0.5, y: 0.5, width: 0.8, height: 0.85 } }, { longSide: 2000 })
  add('a wide picture, flipped, turned over and cropped', 'wide', { adjust: { ...everything, ...detail }, flip: true, turns: 2, crop: { x: 0.45, y: 0.55, width: 0.95, height: 0.9 } }, { perPixel: 2 })
  add('a wide picture, turned the other way', 'wide', { adjust: detail, turns: 3, straighten: -3.5 }, { longSide: 1200 })

  // The same arithmetic on bytes that are on other curves than sRGB's: the photo's own, read from its profile.
  const lighter = { exposure: 40, shadows: 50, highlights: -30, brightness: 20, contrast: 25 }
  for (const on of ['Adobe RGB', 'ProPhoto', 'Rec. 2020', "Display P3's colours on a straight line", "Display P3's colours on a table of that power"]) {
    add(`${on}: lighter`, 'tones', { adjust: lighter }, { profile: on })
    add(`${on}: coloured`, 'tones', { adjust: everything }, { profile: on })
  }
  add('Adobe RGB: saturation down', 'tones', { adjust: { saturation: -100 } }, { profile: 'Adobe RGB' })
  add('Adobe RGB: one small change', 'tones', { adjust: { vibrance: 1 } }, { profile: 'Adobe RGB' })
  add('ProPhoto: everything at once', 'scene', { adjust: { ...everything, ...detail }, flip: true, turns: 1, straighten: 4.5, crop: { x: 0.5, y: 0.5, width: 0.75, height: 0.7 } }, { longSide: 4032, profile: 'ProPhoto' })
  add('ProPhoto: only the detail, which leaves its bytes where they are', 'grain', { adjust: detail }, { profile: 'ProPhoto' })
  add('a curve for each colour: coloured', 'tones', { adjust: everything }, { profile: "Adobe RGB's colours, each on a curve of its own" })
  add('a curve for each colour: a wide picture', 'wide', { adjust: { ...everything, ...detail } }, { longSide: 3000, profile: "Adobe RGB's colours, each on a curve of its own" })
  add('a curve that starts late: lighter', 'tones', { adjust: lighter }, { profile: "Adobe RGB's colours on a curve that starts late" })
  add('a curve that starts late: darker', 'tones', { adjust: { exposure: -60, blackPoint: 40 } }, { profile: "Adobe RGB's colours on a curve that starts late" })

  const maths: Vectors['maths'] = []
  const said = (of: string, fn: (...at: number[]) => number, ...at: number[]) => maths.push({ of, at: at.map(bits), bits: bits(fn(...at)) })
  for (const x of [1e-6, 0.0031308, 0.04045, 0.18, 0.5, 0.7071067811865476, 1, 1.4142135623730951, 2, 3.999, 255]) said('ln', ln, x)
  for (const x of [-20, -1.5, -0.3465, 0, 0.3466, 1, 2.5, 20]) said('exp', exp, x)
  for (const [b, p] of [[0.5, 2.4], [0.2140411, 1 / 2.4], [2, 1.5], [2, -1.5], [0.37, 0.7], [0.99, 1.4], [0, 0.85], [4, 0.5]] as const) said('pow', pow, b, p)
  for (const a of [0, 0.01, 0.1221730476396031, -0.3490658503988659, 0.7853981633974483, -0.7853981633974483, 1.5707963267948966, 3, -4]) {
    said('sin', sin, a)
    said('cos', cos, a)
  }

  return {
    about: 'What an edit draws, for every renderer to reproduce byte for byte. Made by packages/edit (bun run --filter @imagery/edit vectors); not to be changed by hand.',
    maths,
    profiles: held.map(([name, bytes]) => {
      const colours = coloursOf(bytes)
      return { name, bytes: base64(bytes), own: colours !== null, displayP3: colours?.displayP3 ?? false, ...(colours?.tones ? { tones: sumOfTones(colours.tones) } : {}) }
    }),
    pictures: Object.fromEntries(Object.entries(pictures).map(([name, p]) => [name, { width: p.width, height: p.height, pixels: base64(p.pixels) }])),
    cases,
  }
}
