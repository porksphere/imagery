import { ln, pow, round } from './maths.ts'

/** A picture's pixels, a byte for each of `channels` colours of each pixel, a row after another. */
export type Pixels = Uint8Array | Uint8ClampedArray

/**
 * What Auto does to a photo, worked out from the picture itself: the darkest and lightest tones it
 * holds, which are spread to black and white, and how far its middle is moved.
 */
export interface AutoLevels {
  low: number
  high: number
  gamma: number
}

export const NO_AUTO: AutoLevels = { low: 0, high: 1, gamma: 1 }

/** The tables index light by its root, which keeps the dark tones as finely told apart as the light ones; they reach four times white. */
const TOP = 2
const LIT = 1024
const TONE = 4096
const EDGE = 1024

const decode = (v: number) => (v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4))
const encode = (l: number) => (l <= 0.0031308 ? l * 12.92 : 1.055 * pow(l, 1 / 2.4) - 0.055)
/** Where table `i` of `size` is on the scale of light: its root is what is evenly spaced. */
const lightAt = (i: number, size: number) => {
  const root = (i / (size - 1)) * TOP
  return root * root
}

/** Everything the adjustments do to a pixel's colour, worked out once for a picture. */
export interface ColorPlan {
  /** A stored byte as light, with Auto and the exposure in it. */
  light: Float32Array
  /** How much lighter or darker a pixel as light as this gets, for the shadows and highlights; null for none. */
  lit: Float32Array | null
  gains: [number, number, number]
  /** Light as a tone of 0 to 255: the curve, the black point and the contrast. */
  tone: Float32Array
  saturation: number
  vibrance: number
  vignette: number
  /** The vignette's fall towards the edges of the picture last coloured, kept between its rows. */
  frame?: { width: number; height: number; across: Float32Array; down: Float32Array; fall: Float32Array }
}

const amount = (adjust: Record<string, number>, name: string) => (adjust[name] ?? 0) / 100
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

/** A smooth curve through points evenly spaced from 0 to 1 that never turns back on itself. */
function curveThrough(ys: number[]): (v: number) => number {
  const n = ys.length
  const h = 1 / (n - 1)
  const d: number[] = []
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1]! - ys[i]!) / h)
  const m: number[] = [d[0]!]
  for (let i = 1; i < n - 1; i++) m.push(d[i - 1]! * d[i]! <= 0 ? 0 : (d[i - 1]! + d[i]!) / 2)
  m.push(d[n - 2]!)
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = 0
      m[i + 1] = 0
      continue
    }
    const a = m[i]! / d[i]!
    const b = m[i + 1]! / d[i]!
    const s = a * a + b * b
    if (s > 9) {
      const t = 3 / Math.sqrt(s)
      m[i] = t * a * d[i]!
      m[i + 1] = t * b * d[i]!
    }
  }
  return (v) => {
    if (v <= 0) return ys[0]! + v * m[0]!
    if (v >= 1) return ys[n - 1]! + (v - 1) * m[n - 1]!
    const i = Math.min(n - 2, Math.floor(v / h))
    const t = (v - i * h) / h
    const t2 = t * t
    const t3 = t2 * t
    return (2 * t3 - 3 * t2 + 1) * ys[i]! + (t3 - 2 * t2 + t) * h * m[i]! + (-2 * t3 + 3 * t2) * ys[i + 1]! + (t3 - t2) * h * m[i + 1]!
  }
}

/** Whether any adjustment changes a pixel's colour by itself; the rest sharpen and smooth (detail.ts). */
export function colors(adjust: Record<string, number>): boolean {
  return ['auto', 'exposure', 'brilliance', 'highlights', 'shadows', 'contrast', 'brightness', 'blackPoint', 'saturation', 'vibrance', 'warmth', 'tint', 'vignette'].some(
    (name) => (adjust[name] ?? 0) !== 0,
  )
}

/**
 * The adjustments as tables. Each is on the scale Photos' dial of the name has, in the order
 * Photos applies them: Auto and exposure on the light as it was recorded, shadows and highlights by
 * how light a pixel is, the white balance, then brightness, black point, contrast and saturation on
 * the tones as the eye sees them.
 */
export function colorPlan(adjust: Record<string, number>, auto: AutoLevels = NO_AUTO): ColorPlan {
  const autoAmount = Math.max(0, amount(adjust, 'auto'))
  const exposure = pow(2, amount(adjust, 'exposure') * 1.5)
  const span = Math.max(0.05, auto.high - auto.low)
  const light = new Float32Array(256)
  for (let i = 0; i < 256; i++) {
    let v = i / 255
    if (autoAmount > 0) v += autoAmount * (pow(clamp((v - auto.low) / span, 0, 1), auto.gamma) - v)
    light[i] = decode(v) * exposure
  }

  // Brilliance opens the shadows and holds the highlights back, with a little contrast.
  const brilliance = amount(adjust, 'brilliance')
  const highlights = amount(adjust, 'highlights')
  const shadows = clamp(amount(adjust, 'shadows') * 0.8 + brilliance * 0.5, -1, 1)
  const held = clamp(-Math.min(highlights, 0) * 0.7 + Math.max(brilliance, 0) * 0.3, 0, 0.7)
  let lit: Float32Array | null = null
  if (shadows !== 0 || held !== 0) {
    lit = new Float32Array(LIT)
    const lift = shadows * (shadows > 0 ? 0.7 : 0.6)
    for (let i = 0; i < LIT; i++) {
      const y = lightAt(i, LIT)
      if (y <= 0 || y >= 1) {
        lit[i] = 1
        continue
      }
      // Black stays black and white white: the dark tones are lifted in proportion, and the light ones drawn down short of white.
      let p = encode(y)
      const q = 1 - p
      p *= 1 + lift * (q * q * q)
      p -= held * 1.55 * p * p * p * (1 - p)
      lit[i] = decode(p) / y
    }
  }

  // Warmer and cooler, towards magenta and green, as gains that leave a grey as light as it was.
  const warmth = amount(adjust, 'warmth')
  const tint = amount(adjust, 'tint')
  let red = (1 + 0.22 * warmth) * (1 + 0.08 * tint)
  let green = (1 + 0.02 * warmth) * (1 - 0.16 * tint)
  let blue = (1 - 0.26 * warmth) * (1 + 0.08 * tint)
  const grey = 0.2126 * red + 0.7152 * green + 0.0722 * blue
  red /= grey
  green /= grey
  blue /= grey

  // Brightness moves the middle of the tones and leaves black and white where they are; highlights raised lift the lighter ones alone.
  const brightness = amount(adjust, 'brightness')
  const raised = Math.max(highlights, 0)
  const curve = curveThrough([0, 0.25 + 0.09 * brightness, 0.5 + 0.13 * brightness + 0.03 * raised, 0.75 + 0.09 * brightness + 0.11 * raised, 1])
  // Deeper, what was this dark becomes black; lighter, black is raised to it.
  const blackPoint = amount(adjust, 'blackPoint')
  const edge = Math.abs(blackPoint) * 0.14
  const gain = blackPoint > 0 ? 1 / (1 - edge) : 1 - edge
  const bias = blackPoint > 0 ? -edge / (1 - edge) : edge
  const contrast = 1 + 0.35 * amount(adjust, 'contrast') + 0.06 * brilliance
  const tone = new Float32Array(TONE)
  for (let i = 0; i < TONE; i++) {
    const v = curve(encode(lightAt(i, TONE))) * gain + bias
    tone[i] = ((v - 0.5) * contrast + 0.5) * 255
  }

  return {
    light,
    lit,
    gains: [red, green, blue],
    tone,
    saturation: 1 + amount(adjust, 'saturation'),
    vibrance: amount(adjust, 'vibrance'),
    vignette: amount(adjust, 'vignette'),
  }
}

/** How far towards the corners each place across and down a picture is, squared and halved: the two added are 0 at the middle and 1 in a corner. */
function towardsEdge(length: number): Float32Array {
  const out = new Float32Array(length)
  for (let i = 0; i < length; i++) {
    const d = (i + 0.5 - length / 2) / (length / 2)
    out[i] = (d * d) / 2
  }
  return out
}

/** How much of the vignette a place has, by how far out it is (squared): none in the middle third, all of it in the corners. */
function vignetteBy(): Float32Array {
  const out = new Float32Array(EDGE)
  for (let i = 0; i < EDGE; i++) {
    const t = clamp((Math.sqrt(i / (EDGE - 1)) - 0.35) / 0.65, 0, 1)
    out[i] = t * t * (3 - 2 * t)
  }
  return out
}

/**
 * Colours the rows of a picture from `from` up to `to`, in place. The vignette follows the frame,
 * so the picture is the photo as it is cropped.
 */
export function colorRows(pixels: Pixels, width: number, height: number, channels: number, plan: ColorPlan, from = 0, to = height): void {
  const { light, lit, tone } = plan
  const [red, green, blue] = plan.gains
  const perLit = (LIT - 1) / TOP
  const perTone = (TONE - 1) / TOP
  const lastTone = TONE - 1
  const lastLit = LIT - 1
  const { saturation, vibrance, vignette } = plan
  const chroma = saturation !== 1 || vibrance !== 0
  if (vignette !== 0 && (plan.frame?.width !== width || plan.frame.height !== height)) {
    plan.frame = { width, height, across: towardsEdge(width), down: towardsEdge(height), fall: vignetteBy() }
  }
  const across = vignette !== 0 ? plan.frame!.across : null
  const down = vignette !== 0 ? plan.frame!.down : null
  const fall = vignette !== 0 ? plan.frame!.fall : null
  const darken = vignette > 0 ? 0.6 * vignette : 0
  const lighten = vignette < 0 ? -0.5 * vignette : 0

  for (let y = from; y < to; y++) {
    const out = down ? down[y]! : 0
    let at = y * width * channels
    for (let x = 0; x < width; x++, at += channels) {
      let r = light[pixels[at]!]!
      let g = light[pixels[at + 1]!]!
      let b = light[pixels[at + 2]!]!
      if (lit) {
        const i = (Math.sqrt(0.2126 * r + 0.7152 * g + 0.0722 * b) * perLit + 0.5) | 0
        const by = lit[i > lastLit ? lastLit : i]!
        r *= by
        g *= by
        b *= by
      }
      let i = (Math.sqrt(r * red) * perTone + 0.5) | 0
      r = tone[i > lastTone ? lastTone : i]!
      i = (Math.sqrt(g * green) * perTone + 0.5) | 0
      g = tone[i > lastTone ? lastTone : i]!
      i = (Math.sqrt(b * blue) * perTone + 0.5) | 0
      b = tone[i > lastTone ? lastTone : i]!
      if (chroma) {
        const grey = 0.2126 * r + 0.7152 * g + 0.0722 * b
        let most = r > g ? r : g
        if (b > most) most = b
        let least = r < g ? r : g
        if (b < least) least = b
        // Vibrance does the most for the colours that have the least.
        const k = saturation * (1 + vibrance * (most > 0 ? 1 - (most - least) / most : 0))
        r = grey + (r - grey) * k
        g = grey + (g - grey) * k
        b = grey + (b - grey) * k
      }
      if (fall) {
        const t = fall[((across![x]! + out) * (EDGE - 1) + 0.5) | 0]!
        if (darken > 0) {
          const by = 1 - darken * t
          r *= by
          g *= by
          b *= by
        } else {
          const by = lighten * t
          r += (255 - r) * by
          g += (255 - g) * by
          b += (255 - b) * by
        }
      }
      pixels[at] = r <= 0 ? 0 : r >= 255 ? 255 : (r + 0.5) | 0
      pixels[at + 1] = g <= 0 ? 0 : g >= 255 ? 255 : (g + 0.5) | 0
      pixels[at + 2] = b <= 0 ? 0 : b >= 255 ? 255 : (b + 0.5) | 0
    }
  }
}

/**
 * What Auto would do to a picture, from a small copy of it: the answer doesn't depend on the size,
 * and the picture the editor shows and the photo that is saved must get the same.
 */
export function autoLevels(pixels: Pixels, width: number, height: number, channels: number): AutoLevels {
  const counts = new Uint32Array(256)
  const total = width * height
  for (let i = 0, at = 0; i < total; i++, at += channels) {
    counts[(pixels[at]! * 54 + pixels[at + 1]! * 183 + pixels[at + 2]! * 19 + 128) >> 8]!++
  }
  const at = (share: number) => {
    let seen = 0
    for (let i = 0; i < 256; i++) {
      seen += counts[i]!
      if (seen >= total * share) return i / 255
    }
    return 1
  }
  if (total === 0) return NO_AUTO
  // A picture with no black or no white in it is not stretched until it has: night stays night.
  const low = Math.min(at(0.005), 0.2)
  const high = Math.max(at(0.995), 0.75)
  const middle = clamp((at(0.5) - low) / (high - low), 0, 1)
  // The middle of the tones is taken half way to where a well lit picture has it.
  const gamma = middle > 0.02 && middle < 0.98 ? clamp(ln((middle + 0.46) / 2) / ln(middle), 0.7, 1.4) : 1
  const kept = (n: number) => round(n * 10000) / 10000
  return { low: kept(low), high: kept(high), gamma: kept(gamma) }
}
