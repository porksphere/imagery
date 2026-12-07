/**
 * Which colours an edit is worked in: sRGB, or Display P3 for a photo with more colour than sRGB
 * holds. The arithmetic is on bytes, and it does to Display P3's what it does to sRGB's: the two
 * share a curve and differ only in how vivid their red, green and blue are.
 *
 * A photo's colour profile says which. One with sRGB's colours, or with no profile, is edited in
 * sRGB. One in Display P3, which is what a phone takes, is edited on its own numbers and saved
 * with its own profile. Any other (Adobe RGB, ProPhoto, a screen's own) is brought into Display P3
 * by whatever reads the photo, each platform's colour management knowing every curve and table a
 * profile can hold, and keeps all of its colour that Display P3 has room for.
 *
 * Every renderer has to choose alike, so the choice is this one reading of the profile, written
 * again in `EditMath.swift` and held by the same vectors.
 */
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

/** What a profile says of its colours: its red, green and blue, and whether all three are on sRGB's curve. */
interface Said {
  colours: number[][]
  curved: boolean
}

/**
 * Reads a profile that gives its colours the plain way, as three colours and a curve for each,
 * whoever wrote it and in whichever version of the format. Nothing for one that doesn't, or that
 * is cut short or broken: what is made of such a photo is its reader's to say, as it was.
 */
function said(profile: Uint8Array): Said | null {
  const count = profile.length
  const number = (i: number) => profile[i]! * 16777216 + ((profile[i + 1]! << 16) | (profile[i + 2]! << 8) | profile[i + 3]!)
  const signed = (i: number) => (profile[i]! >= 128 ? number(i) - 4294967296 : number(i))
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
    }
    found |= 1 << which
  }
  return found === 63 ? { colours, curved } : null
}

const alike = (colours: number[][], wanted: number[][]) => colours.every((colour, i) => colour.every((value, c) => Math.abs(value - wanted[i]![c]!) <= NEAR))

/**
 * Whether an ICC colour profile is Display P3's, by its three colours and its curve: a photo in it
 * is edited on its own numbers. Display P3's colours on another curve (a cinema's, an HDR photo's)
 * are not: their numbers mean something else.
 */
export function isDisplayP3(profile: Uint8Array): boolean {
  const is = said(profile)
  return is !== null && is.curved && alike(is.colours, DISPLAY_P3)
}

/**
 * The colours a photo with this profile has its edit worked in: Display P3 for one whose red, green
 * and blue are not sRGB's. On which curve is nothing to this: sRGB holds all of sRGB's colours
 * whatever curve they came on.
 */
export function spaceOf(profile: Uint8Array | null | undefined): EditSpace {
  const is = profile ? said(profile) : null
  return is === null || alike(is.colours, SRGB) ? 'srgb' : 'display-p3'
}
