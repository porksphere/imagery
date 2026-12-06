import { type AutoLevels, autoLevels, NO_AUTO } from './color.ts'
import { finish } from './draw.ts'
import { cos, exp, ln, pow, sin } from './maths.ts'
import { NEUTRAL, type PhotoEdit } from './recipe.ts'
import { rendered } from './render.ts'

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
  /** Each picture's pixels as base64, three bytes to a pixel. */
  pictures: Record<string, { width: number; height: number; pixels: string }>
  /** What Auto makes of each picture. */
  levels: ({ picture: string } & AutoLevels)[]
  cases: {
    name: string
    picture: string
    edit: PhotoEdit
    levels: AutoLevels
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

const edit = (over: Partial<PhotoEdit>): PhotoEdit => ({ ...NEUTRAL, ...over })

export function vectors(): Vectors {
  const pictures = {
    tones: { width: 64, height: 8, pixels: tones() },
    scene: { width: 32, height: 24, pixels: scene() },
    grain: { width: 32, height: 32, pixels: grainy() },
    wide: { width: 288, height: 80, pixels: wide() },
  }
  const levels = Object.entries(pictures).map(([name, p]) => ({ picture: name, ...autoLevels(p.pixels, p.width, p.height, 3) }))
  const tonesLevels = autoLevels(pictures.tones.pixels, 64, 8, 3)

  const cases: Vectors['cases'] = []
  const add = (name: string, of: keyof typeof pictures, what: Partial<PhotoEdit>, more: { levels?: AutoLevels; perPixel?: number; longSide?: number } = {}) => {
    const from = pictures[of]
    const perPixel = more.perPixel ?? 1
    const longSide = more.longSide ?? Math.max(from.width, from.height)
    const made = finish(rendered(from.pixels.slice(), from.width, from.height, 3, edit(what), more.levels ?? NO_AUTO, perPixel, longSide))
    const kept = of === 'wide' ? { sum: sumOf(made.pixels, 3) } : { pixels: base64(Uint8Array.from(made.pixels)) }
    cases.push({ name, picture: of, edit: edit(what), levels: more.levels ?? NO_AUTO, perPixel, longSide, width: made.width, height: made.height, ...kept })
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
  add('auto, all of it', 'tones', { adjust: { auto: 100 } }, { levels: { low: 0.06, high: 0.9, gamma: 0.85 } })
  add('auto, part of it, by what the picture holds', 'tones', { adjust: { auto: 55 } }, { levels: tonesLevels })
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
    adjust: { auto: 60, exposure: 20, brilliance: 30, highlights: -40, shadows: 35, contrast: 15, brightness: -10, blackPoint: 12, saturation: 20, vibrance: 30, warmth: 18, tint: -8, sharpness: 50, definition: 30, noiseReduction: 25, vignette: 45 },
    flip: true,
    turns: 1,
    straighten: 4.5,
    crop: { x: 0.5, y: 0.5, width: 0.75, height: 0.7 },
  }, { levels: { low: 0.0314, high: 0.9608, gamma: 0.9137 }, longSide: 4032 })
  add('everything the other way', 'scene', {
    adjust: { exposure: -35, brilliance: -45, highlights: 60, shadows: -50, contrast: -30, brightness: 25, blackPoint: -40, saturation: -35, vibrance: -60, warmth: -30, tint: 22, sharpness: 100, vignette: -70 },
    turns: 2,
  }, { perPixel: 0.5, longSide: 64 })

  const everything = { exposure: 15, brilliance: 25, highlights: -30, shadows: 40, contrast: 20, brightness: -8, blackPoint: 10, saturation: 15, vibrance: 25, warmth: 12, tint: -6, vignette: 50 }
  const detail = { noiseReduction: 35, definition: 45, sharpness: 60 }
  add('a wide picture, coloured', 'wide', { adjust: { ...everything, auto: 70 } }, { levels: { low: 0.04, high: 0.93, gamma: 0.88 } })
  add('a wide picture, all the detail', 'wide', { adjust: detail }, { longSide: 3000 })
  add('a wide picture, the detail of a small copy', 'wide', { adjust: detail }, { perPixel: 0.5, longSide: 4032 })
  add('a wide picture, stood up and tilted', 'wide', { adjust: { ...everything, ...detail }, turns: 1, straighten: 6, crop: { x: 0.5, y: 0.5, width: 0.8, height: 0.85 } }, { longSide: 2000 })
  add('a wide picture, flipped, turned over and cropped', 'wide', { adjust: { ...everything, ...detail }, flip: true, turns: 2, crop: { x: 0.45, y: 0.55, width: 0.95, height: 0.9 } }, { perPixel: 2 })
  add('a wide picture, turned the other way', 'wide', { adjust: detail, turns: 3, straighten: -3.5 }, { longSide: 1200 })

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
    pictures: Object.fromEntries(Object.entries(pictures).map(([name, p]) => [name, { width: p.width, height: p.height, pixels: base64(p.pixels) }])),
    levels,
    cases,
  }
}
