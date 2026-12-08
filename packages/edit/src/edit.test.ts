import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import {
  carried,
  colorPlan,
  colorRows,
  coloursOf,
  cropIn,
  cropOf,
  cropRect,
  cutTurned,
  cutUpright,
  draw,
  editedSize,
  finish,
  fits,
  flipped,
  isNeutral,
  movedInside,
  NEUTRAL,
  type PhotoEdit,
  radians,
  readEdit,
  readKept,
  rendered,
  resized,
  rotated,
  screenFor,
  show,
  shrunkToFit,
  writeKept,
} from './index.ts'
import { fromBase64, sumOf, type Vectors, vectors } from './vectors.ts'

const edit = (over: Partial<PhotoEdit>): PhotoEdit => ({ ...NEUTRAL, ...over })

/** A picture whose every pixel says where it is: red across, green down. */
function ramp(width: number, height: number, channels = 3): Uint8Array {
  const pixels = new Uint8Array(width * height * channels)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * channels
      pixels[at] = x
      pixels[at + 1] = y
      pixels[at + 2] = 128
      if (channels === 4) pixels[at + 3] = 255
    }
  }
  return pixels
}

/** Every tone there is, as greys and as each colour alone. */
function tones(): Uint8Array {
  const pixels = new Uint8Array(256 * 4 * 3)
  for (let i = 0; i < 256; i++) {
    pixels.set([i, i, i], i * 3)
    pixels.set([i, 0, 0], (256 + i) * 3)
    pixels.set([0, i, 0], (512 + i) * 3)
    pixels.set([i, 255 - i, 40], (768 + i) * 3)
  }
  return pixels
}

describe('the recipe', () => {
  it('reads what it is given into its ranges', () => {
    const read = readEdit({ adjust: { exposure: 250, sharpness: -40, contrast: 0 }, crop: { x: 0.4, y: 0.6, width: 0.5, height: 0.5 }, straighten: 80, turns: -1, flip: true })
    assert.deepEqual(read.adjust, { exposure: 100 })
    assert.equal(read.straighten, 45)
    assert.equal(read.turns, 3)
    assert.equal(read.flip, true)
    assert.ok(isNeutral(readEdit(null)))
    assert.ok(isNeutral(readEdit({ crop: { width: 0, height: 1 } })))
  })

  it('is kept as an adjustments file and read back', () => {
    const kept = { edit: edit({ adjust: { warmth: -20, sharpness: 40 }, crop: { x: 0.5, y: 0.45, width: 0.8, height: 0.7 }, straighten: -3.5, turns: 1 }), over: true }
    const file = writeKept(kept, new Date('2026-12-06T10:00:00.123Z'))
    assert.match(file, /<date>2026-12-06T10:00:00Z<\/date>/)
    assert.deepEqual(readKept(file), kept)
  })

  it("doesn't take up an edit that sets something it doesn't draw", () => {
    const more = writeKept({ edit: edit({ adjust: { warmth: -20, auto: 100 } }), over: false }, new Date())
    assert.equal(readKept(more), null)
  })

  it("leaves another editor's adjustments alone", () => {
    const theirs = writeKept({ edit: NEUTRAL, over: false }, new Date()).replace('.edit.server', '.edit')
    assert.equal(readKept(theirs), null)
    assert.equal(readKept('bplist00\u0000\u0001'), null)
    assert.equal(readKept(''), null)
  })
})

describe('the crop', () => {
  const photo = { width: 400, height: 300 }

  it('is inside the photo when its corners are', () => {
    const whole = cropOf(NEUTRAL.crop, photo)
    assert.ok(fits(whole, photo, 0))
    assert.ok(!fits(whole, photo, radians(5)))
    const shrunk = shrunkToFit(whole, photo, radians(5))
    assert.ok(fits(shrunk, photo, radians(5)))
    assert.ok(Math.abs(shrunk.width / shrunk.height - 4 / 3) < 1e-9)
  })

  it('is moved back inside, and shrunk where it is too large to be', () => {
    const out = movedInside({ x: 390, y: 10, width: 100, height: 100 }, photo, 0)
    assert.deepEqual(out, { x: 350, y: 50, width: 100, height: 100 })
    const large = movedInside({ x: 200, y: 150, width: 800, height: 300 }, photo, 0)
    assert.ok(fits(large, photo, 0))
    assert.equal(large.width, 400)
  })

  it('keeps its part of the picture through a turn and a flip', () => {
    const corner = { x: 50, y: 30, width: 100, height: 60 }
    const turnedOnce = edit({ turns: 1 })
    // A quarter turn clockwise takes the top left to the top right.
    assert.deepEqual(carried(corner, NEUTRAL, turnedOnce, photo), { x: 270, y: 50, width: 60, height: 100 })
    assert.deepEqual(carried(corner, NEUTRAL, flipped(NEUTRAL), photo), { x: 350, y: 30, width: 100, height: 60 })
    let now = NEUTRAL
    let crop = corner
    for (let i = 0; i < 4; i++) {
      const next = rotated(now)
      crop = carried(crop, now, next, photo)
      now = next
    }
    assert.deepEqual(crop, corner)
    const there = carried(corner, NEUTRAL, flipped(turnedOnce), photo)
    assert.deepEqual(carried(there, flipped(turnedOnce), NEUTRAL, photo), corner)
  })

  it('says how large the edited photo is', () => {
    assert.deepEqual(editedSize(NEUTRAL, photo), photo)
    assert.deepEqual(editedSize(edit({ turns: 1 }), photo), { width: 300, height: 400 })
    assert.deepEqual(editedSize(edit({ crop: { x: 0.5, y: 0.5, width: 0.5, height: 0.25 } }), photo), { width: 200, height: 75 })
    // A crop sent outside the photo is brought inside it.
    const outside = cropIn(edit({ crop: { x: 0.9, y: 0.5, width: 0.5, height: 0.5 } }), photo)
    assert.ok(fits(outside, photo, 0))
  })

  it('cuts an upright crop out in place', () => {
    const pixels = ramp(40, 30)
    const rect = cropRect({ x: 20, y: 15, width: 10, height: 6 }, 40, 30)
    assert.deepEqual(rect, { left: 15, top: 12, width: 10, height: 6 })
    const cut = cutUpright(pixels, 40, 3, rect)
    assert.equal(cut.length, 10 * 6 * 3)
    assert.deepEqual([...cut.subarray(0, 3)], [15, 12, 128])
    assert.deepEqual([...cut.subarray(cut.length - 3)], [24, 17, 128])
  })

  it('cuts a turned crop out between the pixels', () => {
    const pixels = ramp(200, 200)
    // Not turned at all, it is the same pixels.
    const straight = new Uint8Array(20 * 10 * 3)
    finish(cutTurned(pixels, 200, 200, 3, { x: 100, y: 100, width: 20, height: 10 }, 0, straight, 20, 10))
    assert.deepEqual([...straight.subarray(0, 3)], [90, 95, 128])
    assert.deepEqual([...straight.subarray(straight.length - 3)], [109, 104, 128])
    // Turned clockwise by a right angle against the photo, the crop's top runs down the photo.
    const turned = new Uint8Array(20 * 10 * 3)
    finish(cutTurned(pixels, 200, 200, 3, { x: 100, y: 100, width: 20, height: 10 }, Math.PI / 2, turned, 20, 10))
    assert.deepEqual([...turned.subarray(0, 3)], [104, 90, 128])
    assert.deepEqual([...turned.subarray(19 * 3, 20 * 3)], [104, 109, 128])
    // By a few degrees, the middle is still the middle and every pixel is between its neighbours.
    const tilted = new Uint8Array(21 * 11 * 3)
    finish(cutTurned(pixels, 200, 200, 3, { x: 100.5, y: 100.5, width: 21, height: 11 }, radians(10), tilted, 21, 11))
    const middle = (5 * 21 + 10) * 3
    assert.deepEqual([...tilted.subarray(middle, middle + 3)], [100, 100, 128])
    assert.ok(tilted[0]! < tilted[20 * 3]! && tilted[1]! < tilted[10 * 21 * 3 + 1]!)
    // Past the edge the photo's last pixels are repeated.
    const edge = new Uint8Array(4 * 4 * 3)
    finish(cutTurned(pixels, 200, 200, 3, { x: 0, y: 0, width: 4, height: 4 }, 0, edge, 4, 4))
    assert.deepEqual([...edge.subarray(0, 3)], [0, 0, 128])
  })

  it('is sized by a handle, the side opposite holding still', () => {
    const from = { x: 200, y: 150, width: 100, height: 60 }
    // The right edge out by 40: the left stays at 150.
    assert.deepEqual(resized(from, 1, 0, 40, 0, 0, 10, photo, 0), { x: 220, y: 150, width: 140, height: 60 })
    // The top-left corner in by 20 and 10: the bottom-right stays at (250, 180).
    assert.deepEqual(resized(from, -1, -1, 20, 10, 0, 10, photo, 0), { x: 210, y: 155, width: 80, height: 50 })
    // Each side stops at the photo's edge on its own, and at the least a side may be.
    const stopped = resized(from, 1, 1, 900, 30, 0, 10, photo, 0)
    assert.deepEqual([stopped.x, stopped.y, stopped.width, stopped.height].map((n) => Math.round(n * 10) / 10), [275, 165, 250, 90])
    assert.deepEqual(resized(from, 1, 1, -900, -900, 0, 10, photo, 0), { x: 155, y: 125, width: 10, height: 10 })
  })

  it('keeps its shape as it is sized, and stays inside a tilted photo', () => {
    const from = { x: 200, y: 150, width: 120, height: 80 }
    // A corner takes the side dragged further; the corner opposite stays at (140, 110).
    const corner = resized(from, 1, 1, 30, 0, 1.5, 10, photo, 0)
    assert.deepEqual(corner, { x: 215, y: 160, width: 150, height: 100 })
    // An edge grows the other side about its middle.
    assert.deepEqual(resized(from, 0, 1, 0, 20, 1.5, 10, photo, 0), { x: 200, y: 160, width: 150, height: 100 })
    // Pulled far past the edge, it is as large as the shape goes there, still that shape.
    const far = resized(from, 1, 1, 900, 900, 1.5, 10, photo, 0)
    assert.ok(Math.abs(far.width / far.height - 1.5) < 1e-6 && Math.abs(far.x + far.width / 2 - 400) < 0.05)
    assert.deepEqual([far.x - far.width / 2, far.y - far.height / 2].map(Math.round), [140, 110])
    for (const degrees of [-30, -7, 12, 45]) {
      const angle = radians(degrees)
      const start = shrunkToFit({ x: 180, y: 140, width: 160, height: 90 }, photo, angle)
      for (const [hx, hy] of [[1, 1], [-1, 0], [0, -1], [-1, 1]] as const) {
        for (const aspect of [0, 16 / 9]) {
          const pulled = resized(start, hx, hy, hx * 500, hy * 500, aspect, 10, photo, angle)
          assert.ok(fits(pulled, photo, angle), `${degrees}° ${hx},${hy} ${aspect}`)
          assert.ok(pulled.width >= start.width - 1e-6 && pulled.height >= start.height - 1e-6)
        }
      }
    }
  })
})

describe('the colours', () => {
  it('leaves every tone as it was with nothing set', () => {
    const before = tones()
    const after = before.slice()
    colorRows(after, 256, 4, 3, colorPlan({}))
    assert.deepEqual(after, before)
    // And with an adjustment that is not about colour.
    const sharp = before.slice()
    finish(draw(sharp, 256, 4, 3, { exposure: 0 }, 1, 256))
    assert.deepEqual(sharp, before)
  })

  const greys = (adjust: Record<string, number>) => {
    const pixels = tones().slice(0, 256 * 3)
    colorRows(pixels, 256, 1, 3, colorPlan(adjust))
    return [...pixels].filter((_, i) => i % 3 === 0)
  }
  const rising = (values: number[]) => values.every((v, i) => i === 0 || v >= values[i - 1]!)

  it('keeps the tones in their order whatever is set', () => {
    for (const name of ['exposure', 'brilliance', 'highlights', 'shadows', 'contrast', 'brightness', 'blackPoint']) {
      for (const value of [-100, -50, 50, 100]) assert.ok(rising(greys({ [name]: value })), `${name} ${value}`)
    }
    assert.ok(rising(greys({ brilliance: 100, shadows: 100, highlights: -100, contrast: -100, brightness: 100 })))
  })

  it('moves the tones the way each name says', () => {
    assert.ok(greys({ exposure: 50 })[100]! > 100 && greys({ exposure: -50 })[100]! < 100)
    assert.ok(greys({ brightness: 50 })[128]! > 128)
    assert.deepEqual([greys({ brightness: 100 })[0], greys({ brightness: 100 })[255]], [0, 255])
    assert.ok(greys({ shadows: 80 })[40]! > 40 && Math.abs(greys({ shadows: 80 })[230]! - 230) <= 1)
    assert.ok(greys({ highlights: -80 })[200]! < 200 && Math.abs(greys({ highlights: -80 })[30]! - 30) <= 1)
    assert.equal(greys({ highlights: -100 })[255], 255)
    assert.ok(greys({ contrast: 60 })[200]! > 200 && greys({ contrast: 60 })[60]! < 60)
    assert.equal(greys({ blackPoint: 100 })[20], 0)
    assert.ok(greys({ blackPoint: -100 })[0]! > 20)
  })

  const colour = (rgb: [number, number, number], adjust: Record<string, number>) => {
    const pixel = Uint8Array.from(rgb)
    colorRows(pixel, 1, 1, 3, colorPlan(adjust))
    return [...pixel]
  }

  it('takes colour out and puts it in', () => {
    const [r, g, b] = colour([200, 80, 60], { saturation: -100 })
    assert.ok(r === g && g === b)
    const more = colour([160, 110, 100], { saturation: 60 })
    assert.ok(more[0]! - more[2]! > 60)
    // Vibrance does more for a dull colour than for a strong one.
    const dull = colour([140, 120, 115], { vibrance: 100 })
    const strong = colour([230, 40, 30], { vibrance: 100 })
    assert.ok((dull[0]! - dull[2]!) / 25 > (strong[0]! - strong[2]!) / 200)
    assert.deepEqual(colour([128, 128, 128], { vibrance: 100, saturation: 100 }), [128, 128, 128])
  })

  it('warms and cools without making a grey lighter', () => {
    const warm = colour([128, 128, 128], { warmth: 60 })
    assert.ok(warm[0]! > 128 && warm[2]! < 128)
    const cool = colour([128, 128, 128], { warmth: -60 })
    assert.ok(cool[0]! < 128 && cool[2]! > 128)
    const green = colour([128, 128, 128], { tint: -60 })
    assert.ok(green[1]! > green[0]!)
  })

  it('darkens the corners and leaves the middle', () => {
    const pixels = new Uint8Array(41 * 31 * 3).fill(180)
    colorRows(pixels, 41, 31, 3, colorPlan({ vignette: 100 }))
    assert.equal(pixels[(15 * 41 + 20) * 3], 180)
    assert.ok(pixels[0]! < 100)
    const light = new Uint8Array(41 * 31 * 3).fill(100)
    colorRows(light, 41, 31, 3, colorPlan({ vignette: -100 }))
    assert.ok(light[0]! > 150 && light[(15 * 41 + 20) * 3] === 100)
  })

  it('works a picture a few rows at a time as it does at once', () => {
    const adjust = { exposure: 20, vignette: 50, saturation: 30, shadows: 40 }
    const whole = ramp(64, 300, 4)
    colorRows(whole, 64, 300, 4, colorPlan(adjust))
    const stepped = ramp(64, 300, 4)
    finish(draw(stepped, 64, 300, 4, adjust, 1, 300))
    assert.deepEqual(stepped, whole)
    assert.equal(stepped[3], 255)
  })
})

describe('the detail', () => {
  /** A dark half beside a light one, with grain. */
  const edge = () => {
    const pixels = new Uint8Array(64 * 64 * 3)
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) pixels.fill((x < 32 ? 80 : 170) + ((x * 7 + y * 13) % 5) - 2, (y * 64 + x) * 3, (y * 64 + x) * 3 + 3)
    }
    return pixels
  }
  const at = (pixels: Uint8Array, x: number, y: number) => pixels[(y * 64 + x) * 3]!
  const spread = (pixels: Uint8Array, x0: number) => {
    let low = 255
    let high = 0
    for (let y = 8; y < 56; y++) {
      for (let x = x0; x < x0 + 16; x++) {
        low = Math.min(low, at(pixels, x, y))
        high = Math.max(high, at(pixels, x, y))
      }
    }
    return high - low
  }

  it('sharpens an edge', () => {
    const pixels = edge()
    finish(draw(pixels, 64, 64, 3, { sharpness: 100 }, 1, 3000))
    assert.ok(at(pixels, 31, 32) < 76 && at(pixels, 32, 32) > 174)
  })

  it('takes grain out and keeps the edge', () => {
    const pixels = edge()
    finish(draw(pixels, 64, 64, 3, { noiseReduction: 100 }, 1, 3000))
    assert.ok(spread(pixels, 8) < spread(edge(), 8))
    assert.ok(at(pixels, 34, 32) - at(pixels, 29, 32) > 80)
  })

  it('gives a flat picture nothing to do', () => {
    const flat = new Uint8Array(32 * 32 * 3).fill(120)
    finish(draw(flat, 32, 32, 3, { sharpness: 100, definition: 100, noiseReduction: 100 }, 1, 6000))
    assert.ok(flat.every((v) => v === 120))
  })
})

describe('the colours an edit is worked in', () => {
  const profiles = vectors().profiles
  const named = (which: (p: (typeof profiles)[number]) => boolean) => profiles.filter(which).map((p) => p.name)
  const colours = (name: string) => coloursOf(fromBase64(profiles.find((p) => p.name === name)!.bytes))!

  it("are a Display P3 photo's own as they are, whoever wrote its profile", () => {
    assert.deepEqual(
      named((p) => p.displayP3),
      [
        'Display P3 from a real file',
        "Display P3, Apple's numbers",
        'Display P3, its red a little off',
        'Display P3, its curve in the longer formula',
        'Display P3, its curve a table',
        'Display P3, its curve a short table',
      ],
    )
    assert.ok(profiles.every((p) => !p.displayP3 || (p.own && p.tones === undefined)))
  })

  it("are the photo's own on sRGB's curve, where its colours are another space's on that curve", () => {
    assert.deepEqual(
      named((p) => p.own && !p.displayP3 && p.tones === undefined),
      ['Display P3, its red too far off', 'sRGB, its red too far off', "Adobe RGB's colours on sRGB's curve"],
    )
  })

  it("are the photo's own on its own curves, where those are not sRGB's", () => {
    assert.deepEqual(
      named((p) => p.tones !== undefined),
      [
        'Adobe RGB',
        'ProPhoto',
        'Rec. 2020',
        "Adobe RGB's colours, each on a curve of its own",
        "Adobe RGB's colours on a curve that starts late",
        "Display P3's colours on a plain power of 2.2",
        "Display P3's colours on a table of that power",
        "Display P3's colours on a formula of that power",
        "Display P3's colours on a cinema's curve",
        "Display P3's colours on a straight line",
        "Display P3's colours on a longer formula that sRGB's is not",
        "Display P3's colours on the format's second formula",
        "Display P3's colours on the format's third formula",
      ],
    )
    assert.ok(profiles.every((p) => p.tones === undefined || (p.own && !p.displayP3)))
  })

  it("are sRGB for a photo with sRGB's colours on any curve, and for a profile that is cut short, broken or missing", () => {
    assert.deepEqual(
      named((p) => !p.own),
      [
        'sRGB',
        'sRGB from a real file',
        'sRGB, its curve a table',
        'sRGB, its red a little off',
        "sRGB's colours on a plain power of 2.2",
        "sRGB's colours on a straight line",
        "Display P3's colours on a formula the format does not have",
        "Display P3's colours on a formula cut short",
        "Display P3's colours on a plain power cut short",
        "Display P3's colours and no curve",
        'Display P3 without its blue',
        "Display P3's colours in a profile for print",
        'Display P3 cut short in a colour',
        'Display P3 cut short in its curve',
        'Display P3 with a colour kept past its end',
        'Display P3 with a curve where a colour should be',
        'Display P3 with a colour where a curve should be',
        'Display P3 with a table that says it is longer than it is',
        'Display P3 that says it holds more than it does',
        'no profile at all',
        'nothing',
      ],
    )
    assert.equal(coloursOf(null), null)
    assert.equal(coloursOf(new Uint8Array(0)), null)
  })

  it('reads a curve as the light each byte stands for', () => {
    const close = (light: Float64Array, wanted: (x: number) => number) => {
      for (let i = 0; i < 256; i++) assert.ok(Math.abs(light[i]! - wanted(i / 255)) < 1e-9, `byte ${i}: ${light[i]}, not ${wanted(i / 255)}`)
    }
    close(colours('Adobe RGB').tones!.light[0]!, (x) => x ** (563 / 256))
    close(colours('ProPhoto').tones!.light[2]!, (x) => x ** (461 / 256))
    close(colours('Rec. 2020').tones!.light[1]!, (x) => (x >= 5308 / 65536 ? ((59616 * x + 5920) / 65536) ** (145636 / 65536) : (14564 / 65536) * x))
    close(colours("Display P3's colours on a straight line").tones!.light[0]!, (x) => x)
    // A table is read between its entries, so one of a power is that power to within the table's steps.
    const table = colours("Display P3's colours on a table of that power").tones!.light[0]!
    for (let i = 0; i < 256; i++) assert.ok(Math.abs(table[i]! - (i / 255) ** 2.2) < 2e-5)
    const each = colours("Adobe RGB's colours, each on a curve of its own").tones!
    close(each.light[0]!, (x) => x ** (461 / 256))
    assert.notDeepEqual(each.light[1], each.light[0])
    assert.notDeepEqual(each.light[2], each.light[1])
    // Nothing until the formula starts, and never past all the light there is.
    const late = colours("Adobe RGB's colours on a curve that starts late").tones!.light[0]!
    assert.ok(late[0] === 0 && late[20] === 0 && late[30]! > 0 && late[255]! <= 1)
  })

  it("leaves every byte as it was with nothing set, on a photo's own curves", () => {
    const before = tones()
    for (const name of ['Adobe RGB', 'ProPhoto', 'Rec. 2020', "Display P3's colours on a plain power of 2.2", "Adobe RGB's colours, each on a curve of its own"]) {
      const after = before.slice()
      colorRows(after, 256, 4, 3, colorPlan({}, colours(name).tones))
      assert.deepEqual(after, before, name)
    }
    // Bytes that stand for the same light come back as the lowest of them: a curve that starts late has many for none.
    const late = Uint8Array.from([0, 0, 0, 12, 12, 12, 23, 23, 23, 40, 40, 40, 200, 200, 200])
    colorRows(late, 5, 1, 3, colorPlan({}, colours("Adobe RGB's colours on a curve that starts late").tones))
    assert.deepEqual([...late], [0, 0, 0, 0, 0, 0, 0, 0, 0, 40, 40, 40, 200, 200, 200])
  })

  it("does to a photo's light on its own curve what it does to the same light on sRGB's", () => {
    const adjust = { exposure: 30, shadows: 40, contrast: 20, saturation: 25, warmth: 15 }
    const srgbLight = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
    for (const name of ['Adobe RGB', 'ProPhoto', 'Rec. 2020']) {
      const own = colours(name).tones!
      const pixels = new Uint8Array(64 * 3 * 3)
      // The same light twice: as bytes on sRGB's curve, and as the nearest bytes on the photo's own.
      const onOwn = pixels.slice()
      for (let i = 0; i < 64 * 3; i++) {
        for (let c = 0; c < 3; c++) {
          const byte = 20 + ((i * (c + 3) * 7) % 216)
          pixels[i * 3 + c] = byte
          let nearest = 0
          for (let b = 1; b < 256; b++) if (Math.abs(own.light[c]![b]! - srgbLight(byte / 255)) < Math.abs(own.light[c]![nearest]! - srgbLight(byte / 255))) nearest = b
          onOwn[i * 3 + c] = nearest
        }
      }
      colorRows(pixels, 64, 3, 3, colorPlan(adjust))
      colorRows(onOwn, 64, 3, 3, colorPlan(adjust, own))
      // A byte on either curve is a step of light; the two pictures differ by no more than a few of them.
      const tone = (l: number) => (l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055) * 255
      for (let i = 0; i < pixels.length; i++) {
        assert.ok(Math.abs(tone(own.light[i % 3]![onOwn[i]!]!) - pixels[i]!) <= 4, `${name}, byte ${i}: ${tone(own.light[i % 3]![onOwn[i]!]!)}, not ${pixels[i]}`)
      }
    }
  })

  it("shows a photo's own colours as a screen's", () => {
    const adobe = colours('Adobe RGB')
    assert.equal(adobe.displayP3, false)
    // Adobe RGB's green is more vivid than either screen's: Display P3 holds nearly all of it, sRGB cuts its red off at nothing.
    const pixels = Uint8Array.from([110, 215, 100, 255, 128, 128, 128, 255, 0, 0, 0, 255, 255, 255, 255, 255])
    const p3 = pixels.slice()
    show(p3, 4, screenFor(adobe, 'display-p3'))
    assert.deepEqual([...p3], [79, 213, 106, 255, 129, 129, 129, 255, 0, 0, 0, 255, 255, 255, 255, 255])
    const srgb = pixels.slice()
    show(srgb, 4, screenFor(adobe, 'srgb'))
    assert.deepEqual([...srgb.subarray(0, 8)], [0, 216, 91, 255, 129, 129, 129, 255])
    // The same colours on sRGB's curve are only moved, not bent: a grey is the grey it was.
    const flat = Uint8Array.from([128, 128, 128])
    show(flat, 3, screenFor(colours("Adobe RGB's colours on sRGB's curve"), 'display-p3'))
    assert.deepEqual([...flat], [128, 128, 128])
  })
})

describe('the vectors', () => {
  const kept = JSON.parse(readFileSync(new URL('../vectors.json', import.meta.url), 'utf8')) as Vectors

  it('are what this package draws: `bun run --filter @imagery/edit vectors` after a change that is meant', () => {
    assert.deepEqual(kept, JSON.parse(JSON.stringify(vectors())))
  })

  it('come out the same with a fourth byte to a pixel, as a screen keeps them', () => {
    for (const made of kept.cases) {
      const from = kept.pictures[made.picture]!
      const rgb = fromBase64(from.pixels)
      const rgba = new Uint8Array(from.width * from.height * 4).fill(255)
      for (let i = 0; i < from.width * from.height; i++) rgba.set(rgb.subarray(i * 3, i * 3 + 3), i * 4)
      const on = made.profile ? coloursOf(fromBase64(kept.profiles.find((p) => p.name === made.profile)!.bytes))!.tones : null
      const drawn = finish(rendered(rgba, from.width, from.height, 4, made.edit, made.perPixel, made.longSide, on))
      assert.deepEqual([drawn.width, drawn.height], [made.width, made.height], made.name)
      if (made.pixels === undefined) {
        assert.equal(sumOf(drawn.pixels.subarray(0, made.width * made.height * 4), 4), made.sum, made.name)
        continue
      }
      const wanted = fromBase64(made.pixels)
      for (let i = 0; i < made.width * made.height; i++) {
        assert.deepEqual(Array.from(drawn.pixels.subarray(i * 4, i * 4 + 4)), [...wanted.subarray(i * 3, i * 3 + 3), 255], `${made.name}, pixel ${i}`)
      }
    }
  })
})
