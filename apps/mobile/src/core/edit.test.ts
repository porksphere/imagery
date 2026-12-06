import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  ADJUSTMENTS,
  cropAspect,
  FILTERS,
  flipped,
  hasColor,
  hasCrop,
  isNeutral,
  NEUTRAL,
  type PhotoEdit,
  readEdit,
  rotated,
  sameEdit,
  shapeAspect,
  shapeTitle,
  signed,
  withAdjust,
  withoutColor,
  withoutCrop,
} from './edit.ts'

/** Where a point of the photo lands once flipped and turned, the photo a unit square about the
 *  origin: the model the canvas draws by. */
function seen(edit: PhotoEdit, [x, y]: [number, number]): [number, number] {
  let point: [number, number] = edit.flip ? [-x, y] : [x, y]
  // A quarter turn clockwise on screen, where y runs down.
  for (let i = 0; i < edit.turns; i++) point = [-point[1], point[0]]
  return [point[0] + 0, point[1] + 0]
}

const CORNER: [number, number] = [0.5, -0.25]

describe('an edit of a photo', () => {
  it('names each adjustment and filter once', () => {
    assert.equal(new Set(ADJUSTMENTS.map((a) => a.name)).size, ADJUSTMENTS.length)
    assert.equal(new Set(FILTERS.map((f) => f.name)).size, FILTERS.length)
    assert.equal(FILTERS[0]!.name, null)
  })

  it('is neutral until something is set, and again once it is taken back', () => {
    assert.ok(isNeutral(NEUTRAL))
    const lit = withAdjust(NEUTRAL, 'exposure', 30)
    assert.ok(!isNeutral(lit))
    assert.ok(isNeutral(withAdjust(lit, 'exposure', 0)))
    assert.deepEqual(withAdjust(lit, 'exposure', 0).adjust, {})
  })

  it("doesn't count a filter's amount with no filter, or a hair's difference in the crop", () => {
    assert.ok(sameEdit(NEUTRAL, { ...NEUTRAL, filterAmount: 40 }))
    assert.ok(!sameEdit({ ...NEUTRAL, filter: 'mono' }, { ...NEUTRAL, filter: 'mono', filterAmount: 40 }))
    assert.ok(sameEdit(NEUTRAL, { ...NEUTRAL, crop: { x: 0.50001, y: 0.5, width: 0.99999, height: 1 } }))
    assert.ok(!sameEdit(NEUTRAL, { ...NEUTRAL, crop: { x: 0.5, y: 0.5, width: 0.9, height: 1 } }))
  })

  it('turns anticlockwise, and comes round in four', () => {
    const once = rotated(NEUTRAL)
    assert.equal(once.turns, 3)
    assert.deepEqual(seen(once, [1, 0]), [0, -1], 'the right edge goes to the top')
    assert.ok(isNeutral(rotated(rotated(rotated(once)))))
  })

  it('flips what is seen, however the photo is turned', () => {
    for (let turns = 0; turns < 4; turns++) {
      for (const flip of [false, true]) {
        const edit = { ...NEUTRAL, turns, flip, straighten: 10 }
        const before = seen(edit, CORNER)
        const mirrored = flipped(edit)
        assert.deepEqual(seen(mirrored, CORNER), [-before[0] + 0, before[1]], `turns ${turns}, flip ${flip}`)
        assert.equal(mirrored.straighten, -10)
        assert.ok(sameEdit(flipped(mirrored), edit))
      }
    }
    assert.ok(Object.is(flipped(NEUTRAL).straighten, 0))
  })

  it('splits into its colour and its framing', () => {
    const edit: PhotoEdit = { ...NEUTRAL, adjust: { contrast: 20 }, filter: 'noir', straighten: 5, turns: 1 }
    assert.ok(hasColor(edit) && hasCrop(edit))
    assert.ok(!hasColor(withoutColor(edit)) && hasCrop(withoutColor(edit)))
    assert.ok(hasColor(withoutCrop(edit)) && !hasCrop(withoutCrop(edit)))
    assert.ok(isNeutral(withoutCrop(withoutColor(edit))))
  })

  it('reads what the photo was saved with, and holds it to what it can draw', () => {
    const edit = readEdit({
      v: 1,
      adjust: { exposure: 250, contrast: 0, warmth: -12 },
      filter: 'vividWarm',
      filterAmount: 60,
      crop: { x: 0.4, y: 0.6, width: 0.5, height: 0.25 },
      straighten: -90,
      turns: -1,
      flip: true,
      over: false,
    })
    assert.deepEqual(edit, {
      adjust: { exposure: 100, warmth: -12 },
      filter: 'vividWarm',
      filterAmount: 60,
      crop: { x: 0.4, y: 0.6, width: 0.5, height: 0.25 },
      straighten: -45,
      turns: 3,
      flip: true,
    })
    assert.ok(isNeutral(readEdit(undefined)))
    assert.ok(isNeutral(readEdit({ crop: { x: 0.2, y: 0.2, width: 0, height: 1 }, filter: 'one from a later build' })))
  })

  it('holds a crop to a shape, lying or standing, and Original to the photo as it is turned', () => {
    const photo = { width: 4000, height: 3000 }
    assert.equal(shapeAspect({ name: 'free', upright: false }, photo, 0), 0)
    assert.equal(shapeAspect({ name: 'square', upright: true }, photo, 0), 1)
    assert.equal(shapeAspect({ name: '16:9', upright: false }, photo, 0), 16 / 9)
    assert.equal(shapeAspect({ name: '16:9', upright: true }, photo, 0), 9 / 16)
    assert.equal(shapeAspect({ name: 'original', upright: false }, photo, 0), 4 / 3)
    assert.equal(shapeAspect({ name: 'original', upright: true }, photo, 1), 3 / 4)
    assert.equal(shapeTitle('16:9', false), '16:9')
    assert.equal(shapeTitle('16:9', true), '9:16')
    assert.equal(shapeTitle('free', true), 'Freeform')
  })

  it("knows the crop's shape on screen", () => {
    const photo = { width: 4000, height: 3000 }
    assert.equal(cropAspect(NEUTRAL, photo), 4 / 3)
    assert.equal(cropAspect({ ...NEUTRAL, turns: 1 }, photo), 3 / 4)
    assert.equal(cropAspect({ ...NEUTRAL, crop: { x: 0.5, y: 0.5, width: 0.5, height: 1 } }, photo), 2 / 3)
  })

  it('writes a value as its dial shows it', () => {
    assert.equal(signed(25.4), '+25')
    assert.equal(signed(-7), '−7')
    assert.equal(signed(0.2), '0')
  })
})
