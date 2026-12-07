/**
 * Which colours an edit is worked in. The arithmetic is on a photo's numbers as they are, and it
 * does to Display P3's what it does to sRGB's: the two share a curve and differ only in how vivid
 * their red, green and blue are. So a photo in Display P3, which is what a phone takes, is edited
 * on its own numbers and saved with its own profile, and nothing of its colour is lost; any other
 * is brought to sRGB first.
 *
 * Every renderer has to choose alike, so the choice is this one test of the photo's colour
 * profile, written again in `EditMath.swift` and held by the same vectors.
 */
export type EditSpace = 'srgb' | 'display-p3'

/** Display P3's red, green and blue as Apple's profile gives them: X, Y and Z under a D50 white, in 65536ths. */
const COLOURS = [
  [33759, 15807, -69],
  [19135, 45367, 2745],
  [10296, 4363, 51385],
]
/** A hundredth: the profiles phones write differ among themselves by a tenth of that, and sRGB's red is eight away. */
const NEAR = 655

/** sRGB's curve as a profile's formula: its power, then the four numbers of the straight piece it starts with, in 65536ths. */
const CURVE = [157286, 62119, 3417, 5072, 2651]
/** And as a profile's table: what it makes of a quarter, a half and three quarters, in 65535ths. */
const TABLE = [3334, 14027, 34243]
/** Two thousandths: a plain power of 2.2, the nearest curve a profile is likely to hold instead, is nearly twice that away. */
const CLOSE = 131

/**
 * Whether an ICC colour profile is Display P3's, by its three colours and its curve: whoever wrote
 * it, in whichever version of the format. Display P3's colours on another curve (a cinema's, an
 * HDR photo's) are not: their numbers mean something else.
 */
export function isDisplayP3(profile: Uint8Array): boolean {
  const count = profile.length
  const number = (i: number) => profile[i]! * 16777216 + ((profile[i + 1]! << 16) | (profile[i + 2]! << 8) | profile[i + 3]!)
  const signed = (i: number) => (profile[i]! >= 128 ? number(i) - 4294967296 : number(i))
  const says = (i: number, text: string) => i + 4 <= count && [0, 1, 2, 3].every((n) => profile[i + n] === text.charCodeAt(n))
  const near = (i: number, wanted: number, by: number) => Math.abs(signed(i) - wanted) <= by

  const colour = (from: number, wanted: number[]) =>
    from + 20 <= count && says(from, 'XYZ ') && wanted.every((value, c) => near(from + 8 + c * 4, value, NEAR))

  const curve = (from: number) => {
    if (from + 12 > count) return false
    if (says(from, 'para')) {
      // The formula with a straight piece, and the same with two more numbers that sRGB leaves at nothing.
      const kind = profile[from + 8]! * 256 + profile[from + 9]!
      if ((kind !== 3 && kind !== 4) || from + (kind === 3 ? 32 : 40) > count) return false
      return CURVE.every((value, n) => near(from + 12 + n * 4, value, CLOSE)) && (kind === 3 || (near(from + 32, 0, CLOSE) && near(from + 36, 0, CLOSE)))
    }
    if (!says(from, 'curv')) return false
    const steps = number(from + 8) - 1
    if (steps < 1 || from + 14 + steps * 2 > count) return false
    const entry = (n: number) => profile[from + 12 + n * 2]! * 256 + profile[from + 13 + n * 2]!
    return TABLE.every((value, n) => {
      const quarters = (n + 1) * steps
      const at = Math.floor(quarters / 4)
      const past = quarters % 4
      return Math.abs(entry(at) * (4 - past) + (past > 0 ? entry(at + 1) * past : 0) - value * 4) <= CLOSE * 4
    })
  }

  if (count < 132 || !says(36, 'acsp') || !says(16, 'RGB ')) return false
  const names = ['rXYZ', 'gXYZ', 'bXYZ', 'rTRC', 'gTRC', 'bTRC']
  const tags = number(128)
  let found = 0
  for (let t = 0; t < tags; t++) {
    const entry = 132 + t * 12
    if (entry + 12 > count) return false
    const which = names.findIndex((name) => says(entry, name))
    if (which < 0) continue
    const from = number(entry + 4)
    if (which < 3 ? !colour(from, COLOURS[which]!) : !curve(from)) return false
    found |= 1 << which
  }
  return found === 63
}

export function spaceOf(profile: Uint8Array | null | undefined): EditSpace {
  return profile && isDisplayP3(profile) ? 'display-p3' : 'srgb'
}
