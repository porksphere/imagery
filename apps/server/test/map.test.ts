import assert from 'node:assert/strict'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { api, type AssetV1, type MapPoints } from '@imagery/contracts'
import { type Harness, harness, makePhoto } from './helpers.ts'

describe('where photos were taken', () => {
  let h: Harness
  const at = async (path: string) => [...(await h.assets()).values()].find((a) => a.path === path) as AssetV1

  before(async () => {
    h = await harness()
    await makePhoto(h.server, join(h.root, 'Alice', '2026', 'lisbon.jpg'), {
      // Signed, as exiftool writes them: it sets each hemisphere tag from the sign.
      tags: { DateTimeOriginal: '2026:05:01 10:00:00', GPSLatitude: 38.7139, GPSLongitude: -9.1394 },
    })
    await makePhoto(h.server, join(h.root, 'Alice', '2026', 'nowhere.jpg'), {
      tags: { DateTimeOriginal: '2026:05:02 10:00:00' },
      color: { r: 9, g: 99, b: 9 },
    })
    await h.settle()
  })
  after(() => h.close())

  it('sends a photo’s place with it, west and south as negative degrees', async () => {
    const lisbon = await at('Alice/2026/lisbon.jpg')
    assert.ok(Math.abs(lisbon.latitude! - 38.7139) < 1e-3, String(lisbon.latitude))
    assert.ok(Math.abs(lisbon.longitude! + 9.1394) < 1e-3, String(lisbon.longitude))
    assert.equal((await at('Alice/2026/nowhere.jpg')).latitude, null)
  })

  it('puts on the map only the photos that say where they were taken, and not archived ones', async () => {
    const lisbon = await at('Alice/2026/lisbon.jpg')
    const points = await h.json<MapPoints>('GET', api.map)
    assert.deepEqual(points.ids, [lisbon.id])
    assert.equal(points.versions[0], lisbon.checksum.slice(0, 12))
    await h.json('POST', api.ops, { ops: [{ type: 'SetArchived', opId: `map-${Date.now()}`, assetId: lisbon.id, value: true }] })
    assert.deepEqual((await h.json<MapPoints>('GET', api.map)).ids, [])
  })
})
