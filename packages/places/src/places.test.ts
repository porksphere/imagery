import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parsePlaces, placeLine, placeOf, placeTitle } from './index.ts'

// A city of two million with a district and a small suburb whose centre is nearer the test point,
// a village alone in the hills, and an island town across a strait from a bigger one.
const LIST = [
  ['48.8566', '2.3522', 'Paris', 'Île-de-France', 'France', '2100000', ''],
  ['48.8636', '2.2769', 'Passy', 'Île-de-France', 'France', '100000', 'X'],
  ['48.8397', '2.2399', 'Boulogne-Billancourt', 'Île-de-France', 'France', '120000', ''],
  ['46.0200', '7.7486', 'Zermatt', 'Valais', 'Switzerland', '6629', ''],
  ['36.4611', '25.3758', 'Oía', 'South Aegean', 'Greece', '1000', ''],
  ['35.3387', '25.1442', 'Heraklion', 'Crete', 'Greece', '140000', ''],
]
  .map((f) => f.join('\t'))
  .join('\n')

describe('naming a place from its coordinates', async () => {
  const index = await parsePlaces(LIST)

  it('names the city a point is in over a nearer suburb, and the district close by', () => {
    // By the Eiffel Tower: Boulogne's centre is nearer than Paris's, but Paris reaches here.
    assert.deepEqual(placeOf(index, 48.8584, 2.2945), { city: 'Paris', area: 'Passy', region: 'Île-de-France', country: 'France' })
  })

  it('names a village where there is one', () => {
    assert.equal(placeOf(index, 46.0207, 7.7491)?.city, 'Zermatt')
  })

  it('takes no region from a town across the sea', () => {
    assert.deepEqual(placeOf(index, 36.4618, 25.3753), { city: 'Oía', area: null, region: 'South Aegean', country: 'Greece' })
    // Halfway across the strait, nothing is near enough to be sure of.
    assert.equal(placeOf(index, 35.9, 25.3), null)
  })

  it('says each part of a place once', () => {
    assert.equal(placeLine({ city: 'Lisbon', area: null, region: 'Lisbon', country: 'Portugal' }), 'Lisbon, Portugal')
    assert.equal(placeTitle({ city: null, area: null, region: 'Valais', country: 'Switzerland' }), 'Valais')
  })
})
