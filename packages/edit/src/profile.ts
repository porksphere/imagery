import { pow } from './maths.ts'
import { type Tones, tonesFrom } from './tones.ts'

/**
 * Whose colours an edit is worked in. The arithmetic is on bytes, and it does to any red, green
 * and blue what it does to sRGB's: a wider space differs in how vivid its three colours are, and
 * in the curve its bytes are on.
 *
 * A photo's colour profile says whose. One that gives its colours the plain way, as three colours
 * and a curve for each, and whose colours are not sRGB's (Display P3 from a phone, Adobe RGB,
 * ProPhoto, a screen's own) is edited on its own numbers and saved with its own profile. Nothing
 * of its colour is brought anywhere, so none is lost, and no platform's colour management has a
 * hand in what is saved: only a screen is given a copy in what it can show (`screen.ts`, and on a
 * phone the system's doing). Where the profile's curves are not sRGB's, the arithmetic takes each
 * byte for the light its own curve says, and writes it back on that curve (`tones.ts`).
 *
 * A photo with sRGB's colours, with no profile, or with one that can't be read this way is edited
 * in sRGB, brought there by whatever reads the photo, as it always was.
 *
 * Every renderer has to choose alike and read a curve alike, so both are this one reading of the
 * profile, written again in `EditMath.swift` and held by the same vectors.
 */

/** The colours a screen is given a picture in: the two a browser's canvas holds. */
export type EditSpace = 'srgb' | 'display-p3'

/** A space's red, green and blue as a profile gives them: X, Y and Z under a D50 white, in 65536ths. */
const DISPLAY_P3 = [
  [33759, 15807, -69],
  [19135, 45367, 2745],
  [10296, 4363, 51385],
]
const SRGB = [
  [28578, 14581, 912],
  [25241, 46981, 6362],
  [9376, 3972, 46799],
]
export const PRIMARIES: Record<EditSpace, number[][]> = { srgb: SRGB, 'display-p3': DISPLAY_P3 }
/** A hundredth: the profiles written for one space differ among themselves by a tenth of that, and sRGB's red is eight from Display P3's. */
const NEAR = 655

/** sRGB's curve as a profile's formula: its power, then the four numbers of the straight piece it starts with, in 65536ths. */
const CURVE = [157286, 62119, 3417, 5072, 2651]
/** And as a profile's table: what it makes of a quarter, a half and three quarters, in 65535ths. */
const TABLE = [3334, 14027, 34243]
/** Two thousandths: a plain power of 2.2, the nearest curve a profile is likely to hold instead, is nearly twice that away. */
const CLOSE = 131
/** How many numbers each of the format's five formulas for a curve takes. */
const FORMULA = [1, 3, 4, 5, 7]

const numberAt = (profile: Uint8Array, i: number) => profile[i]! * 16777216 + ((profile[i + 1]! << 16) | (profile[i + 2]! << 8) | profile[i + 3]!)
const signedAt = (profile: Uint8Array, i: number) => (profile[i]! >= 128 ? numberAt(profile, i) - 4294967296 : numberAt(profile, i))

/** What a profile says of its colours: its red, green and blue, where the curve of each is kept, and whether all three are sRGB's curve. */
interface Said {
  colours: number[][]
  curves: number[]
  curved: boolean
}

/**
 * Reads a profile that gives its colours the plain way, as three colours and a curve for each,
 * whoever wrote it and in whichever version of the format. Nothing for one that doesn't, or that
 * is cut short or broken: what is made of such a photo is its reader's to say, as it was.
 */
function said(profile: Uint8Array): Said | null {
  const count = profile.length
  const number = (i: number) => numberAt(profile, i)
  const signed = (i: number) => signedAt(profile, i)
  const says = (i: number, text: string) => i + 4 <= count && [0, 1, 2, 3].every((n) => profile[i + n] === text.charCodeAt(n))
  const near = (i: number, wanted: number) => Math.abs(signed(i) - wanted) <= CLOSE

  /** Whether a curve is sRGB's; nothing for one that can't be read. */
  const curve = (from: number): boolean | null => {
    if (from + 12 > count) return null
    if (says(from, 'para')) {
      const kind = profile[from + 8]! * 256 + profile[from + 9]!
      if (kind > 4 || from + 12 + FORMULA[kind]! * 4 > count) return null
      // The formula with a straight piece, and the same with two more numbers that sRGB leaves at nothing.
      if (kind < 3) return false
      return CURVE.every((value, n) => near(from + 12 + n * 4, value)) && (kind === 3 || (near(from + 32, 0) && near(from + 36, 0)))
    }
    if (!says(from, 'curv')) return null
    const steps = number(from + 8) - 1
    if (from + 14 + steps * 2 > count) return null
    // No table is a straight line, and a table of one a plain power.
    if (steps < 1) return false
    const entry = (n: number) => profile[from + 12 + n * 2]! * 256 + profile[from + 13 + n * 2]!
    return TABLE.every((value, n) => {
      const quarters = (n + 1) * steps
      const at = Math.floor(quarters / 4)
      const past = quarters % 4
      return Math.abs(entry(at) * (4 - past) + (past > 0 ? entry(at + 1) * past : 0) - value * 4) <= CLOSE * 4
    })
  }

  if (count < 132 || !says(36, 'acsp') || !says(16, 'RGB ')) return null
  const names = ['rXYZ', 'gXYZ', 'bXYZ', 'rTRC', 'gTRC', 'bTRC']
  const colours: number[][] = [[], [], []]
  const curves = [0, 0, 0]
  const tags = number(128)
  let curved = true
  let found = 0
  for (let t = 0; t < tags; t++) {
    const entry = 132 + t * 12
    if (entry + 12 > count) return null
    const which = names.findIndex((name) => says(entry, name))
    if (which < 0) continue
    const from = number(entry + 4)
    if (which < 3) {
      if (from + 20 > count || !says(from, 'XYZ ')) return null
      colours[which] = [signed(from + 8), signed(from + 12), signed(from + 16)]
    } else {
      const is = curve(from)
      if (is === null) return null
      curved &&= is
      curves[which - 3] = from
    }
    found |= 1 << which
  }
  return found === 63 ? { colours, curves, curved } : null
}

const alike = (colours: number[][], wanted: number[][]) => colours.every((colour, i) => colour.every((value, c) => Math.abs(value - wanted[i]![c]!) <= NEAR))

/**
 * The light each of a colour's 256 bytes stands for, from 0 to 1, on the curve a profile keeps at
 * `from`, which `said` has found whole. A formula is the format's own, its numbers in 65536ths; a
 * table is read between its entries; a table of one is a plain power, and of none a straight line.
 */
function lightOn(profile: Uint8Array, from: number): Float64Array {
  const light = new Float64Array(256)
  const formula = profile[from] === 0x70
  const kind = profile[from + 8]! * 256 + profile[from + 9]!
  const given = (n: number) => signedAt(profile, from + 12 + n * 4) / 65536
  const entries = formula ? 0 : numberAt(profile, from + 8)
  const entry = (n: number) => profile[from + 12 + n * 2]! * 256 + profile[from + 13 + n * 2]!
  for (let i = 0; i < 256; i++) {
    const x = i / 255
    let y: number
    if (formula) {
      const power = given(0)
      if (kind === 0) y = pow(x, power)
      else {
        const s = given(1) * x + given(2)
        if (kind === 1) y = s >= 0 ? pow(s, power) : 0
        else if (kind === 2) y = (s >= 0 ? pow(s, power) : 0) + given(3)
        else if (x >= given(4)) y = kind === 4 ? pow(s, power) + given(5) : pow(s, power)
        else y = kind === 4 ? given(3) * x + given(6) : given(3) * x
      }
    } else if (entries === 0) y = x
    else if (entries === 1) y = pow(x, entry(0) / 256)
    else {
      const at = (i * (entries - 1)) / 255
      const before = Math.min(entries - 2, Math.floor(at))
      y = (entry(before) + (entry(before + 1) - entry(before)) * (at - before)) / 65535
    }
    light[i] = !(y > 0) ? 0 : y >= 1 ? 1 : y
  }
  return light
}

/** A photo's own colours, as an edit of it keeps them. */
export interface PhotoColours {
  /** Its red, green and blue: X, Y and Z under a D50 white, in 65536ths. */
  primaries: number[][]
  /** Display P3's on sRGB's curve, which is what a phone takes: a screen is handed its numbers as they are. */
  displayP3: boolean
  /** Its curves, where they are not sRGB's. */
  tones: Tones | null
}

/**
 * What a photo with this profile has its edit worked in: its own colours, or nothing for one that
 * is edited in sRGB. sRGB's colours are sRGB's on whichever curve they came: sRGB holds all of them.
 */
export function coloursOf(profile: Uint8Array | null | undefined): PhotoColours | null {
  const is = profile ? said(profile) : null
  if (!profile || is === null || alike(is.colours, SRGB)) return null
  const read = new Map<number, Float64Array>()
  const light = (from: number) => read.get(from) ?? read.set(from, lightOn(profile, from)).get(from)!
  return { primaries: is.colours, displayP3: is.curved && alike(is.colours, DISPLAY_P3), tones: is.curved ? null : tonesFrom(is.curves.map(light)) }
}
