/**
 * The functions an edit is drawn with that a processor doesn't work out by itself. A language's own
 * may differ in their last digit from one engine and one machine to the next, and an edit has to
 * come out the same, byte for byte, wherever it is drawn (the iPhone's EditMath.swift is this
 * package again). These are sums and products in a set order, which every one of them rounds alike.
 */

const LN2 = 0.6931471805599453
const HALF_PI = 1.5707963267948966

/** Half up, as a pixel is rounded: the language's own differs between them for a half below zero. */
export function round(x: number): number {
  return Math.floor(x + 0.5)
}

/** The natural logarithm of a number above 0. */
export function ln(x: number): number {
  if (!(x > 0) || x === Infinity) return NaN
  let m = x
  let e = 0
  while (m >= 1.4142135623730951) {
    m /= 2
    e++
  }
  while (m < 0.7071067811865476) {
    m *= 2
    e--
  }
  const s = (m - 1) / (m + 1)
  const s2 = s * s
  let sum = 0
  for (let k = 27; k >= 1; k -= 2) sum = sum * s2 + 1 / k
  return e * LN2 + 2 * s * sum
}

export function exp(x: number): number {
  if (!(x > -700 && x < 700)) return x >= 700 ? Infinity : x <= -700 ? 0 : NaN
  const k = Math.floor(x / LN2 + 0.5)
  const r = x - k * LN2
  let sum = 1
  for (let i = 16; i >= 1; i--) sum = 1 + (sum * r) / i
  for (let i = 0; i < k; i++) sum *= 2
  for (let i = 0; i > k; i--) sum /= 2
  return sum
}

/** A number above 0 raised to a power; 0 for one that is not. */
export function pow(base: number, power: number): number {
  return base > 0 ? exp(power * ln(base)) : 0
}

function sinCos(angle: number): [number, number] {
  const k = Math.floor(angle / HALF_PI + 0.5)
  const r = angle - k * HALF_PI
  const r2 = r * r
  let s = 1
  for (let i = 19; i >= 3; i -= 2) s = 1 - (s * r2) / (i * (i - 1))
  s *= r
  let c = 1
  for (let i = 18; i >= 2; i -= 2) c = 1 - (c * r2) / (i * (i - 1))
  const quarter = k - 4 * Math.floor(k / 4)
  return quarter === 0 ? [s, c] : quarter === 1 ? [c, -s] : quarter === 2 ? [-s, -c] : [-c, s]
}

export function sin(angle: number): number {
  return sinCos(angle)[0]
}

export function cos(angle: number): number {
  return sinCos(angle)[1]
}
