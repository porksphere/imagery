import assert from 'node:assert/strict'
import { renameSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { api, type AssetV1, type SearchResults, type SearchSuggestions } from '@imagery/contracts'
import { type Harness, harness, makePhoto, makeVideo } from './helpers.ts'

describe('searching photos by what they say about themselves', () => {
  let h: Harness
  const at = async (path: string) => [...(await h.assets()).values()].find((a) => a.path === path) as AssetV1
  const find = async (q: string) => {
    const results = await h.json<SearchResults>('GET', `${api.search}?q=${encodeURIComponent(q)}`)
    return results.assets.map((a) => a.path).sort()
  }
  const suggest = (q: string) => h.json<SearchSuggestions>('GET', `${api.searchSuggestions}?q=${encodeURIComponent(q)}`)

  before(async () => {
    h = await harness()
    await makePhoto(h.server, join(h.root, 'Alice', 'lisbon.jpg'), {
      tags: { DateTimeOriginal: '2024:06:10 10:00:00', Make: 'Apple', Model: 'iPhone 15 Pro', GPSLatitude: 38.7139, GPSLongitude: -9.1394 },
    })
    await makePhoto(h.server, join(h.root, 'Alice', 'tokyo.jpg'), {
      tags: { DateTimeOriginal: '2025:01:05 10:00:00', Make: 'Canon', Model: 'Canon EOS R6', GPSLatitude: 35.6595, GPSLongitude: 139.7005 },
      color: { r: 9, g: 99, b: 9 },
    })
    await makePhoto(h.server, join(h.root, 'Alice', 'IMG_4321.jpg'), { tags: { DateTimeOriginal: '2023:03:14 10:00:00' }, color: { r: 9, g: 9, b: 99 } })
    makeVideo(join(h.root, 'Alice', 'clip.mp4'))
    await h.settle()
  })
  after(() => h.close())

  it('names each photo’s place offline and keeps its camera', async () => {
    const lisbon = await at('Alice/lisbon.jpg')
    assert.deepEqual(lisbon.place, { city: 'Lisbon', area: 'São Mamede', region: 'Lisbon', country: 'Portugal' })
    assert.equal(lisbon.camera, 'Apple iPhone 15 Pro')
    // In Shibuya, which is a part of Tokyo: the city is the one it is in, the district its area.
    const tokyo = await at('Alice/tokyo.jpg')
    assert.equal(tokyo.place?.city, 'Tokyo')
    assert.equal(tokyo.place?.area, 'Shibuya')
    assert.equal(tokyo.camera, 'Canon EOS R6')
    assert.equal((await at('Alice/IMG_4321.jpg')).place, null)
  })

  it('finds photos by place, camera, year, month, kind and file name, every word counting', async () => {
    assert.deepEqual(await find('lisbon'), ['Alice/lisbon.jpg'])
    assert.deepEqual(await find('Portugal 2024'), ['Alice/lisbon.jpg'])
    assert.deepEqual(await find('portugal 2023'), [])
    assert.deepEqual(await find('tokyo canon'), ['Alice/tokyo.jpg'])
    assert.deepEqual(await find('shibuya'), ['Alice/tokyo.jpg'])
    assert.deepEqual(await find('sao mamede'), ['Alice/lisbon.jpg'], 'accents aside')
    assert.deepEqual(await find('iphone'), ['Alice/lisbon.jpg'])
    assert.deepEqual(await find('img_4321'), ['Alice/IMG_4321.jpg'])
    assert.deepEqual(await find('march'), ['Alice/IMG_4321.jpg'])
    assert.deepEqual(await find('videos'), ['Alice/clip.mp4'])
    assert.deepEqual(await find('lis'), ['Alice/lisbon.jpg'], 'a word as it is typed')
    assert.deepEqual(await find('iphone 15'), ['Alice/lisbon.jpg'], 'a word too short for the index')
  })

  it('finds a photo by what it says now: a description written, a file renamed', async () => {
    const tokyo = await at('Alice/tokyo.jpg')
    await h.json('POST', api.ops, { ops: [{ type: 'SetDescription', opId: `s-${Date.now()}-d`, assetId: tokyo.id, value: 'Cherry blossoms at Yoyogi' }] })
    assert.deepEqual(await find('yoyogi'), ['Alice/tokyo.jpg'])
    renameSync(join(h.root, 'Alice', 'IMG_4321.jpg'), join(h.root, 'Alice', 'harbour.jpg'))
    await h.settle()
    assert.deepEqual(await find('harbour'), ['Alice/harbour.jpg'])
    assert.deepEqual(await find('img_4321'), [])
  })

  it('offers what the words typed so far could mean, each with how many photos it holds', async () => {
    const untyped = await suggest('')
    assert.equal(untyped.photos, 0)
    assert.deepEqual(untyped.places.find((p) => p.title === 'Lisbon'), { title: 'Lisbon', subtitle: 'Portugal', q: 'Lisbon', count: 1 }, 'a town in a region of its own name says it once')
    for (const place of ['Portugal', 'Tokyo', 'Japan']) assert.ok(untyped.places.some((p) => p.title === place && p.count === 1), place)
    assert.deepEqual([untyped.dates, untyped.cameras, untyped.albums], [[], [], []], 'only places before anything is typed')

    const lis = await suggest('lis')
    assert.equal(lis.photos, 1)
    assert.deepEqual(
      lis.places.map((p) => p.title),
      ['Lisbon'],
    )
    assert.deepEqual((await suggest('port')).places, [
      { title: 'Lisbon', subtitle: 'Portugal', q: 'Lisbon', count: 1 },
      { title: 'Portugal', q: 'Portugal', count: 1 },
    ])
    assert.deepEqual((await suggest('canon')).cameras, [{ title: 'Canon EOS R6', q: 'Canon EOS R6', count: 1 }])
    const january = await suggest('jan 2025')
    assert.deepEqual(january.dates, [{ title: 'January 2025', q: 'january 2025', count: 1 }])
    assert.equal(january.photos, 1)
    assert.deepEqual((await suggest('2019')).dates, [], 'a year with no photos is not offered')
  })

  it('finds albums by name, and leaves archived photos out', async () => {
    const lisbon = await at('Alice/lisbon.jpg')
    await h.json('POST', api.ops, {
      ops: [
        { type: 'CreateAlbum', opId: `s-${Date.now()}-1`, albumId: '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f7777', name: 'Lisbon trip' },
        { type: 'SetArchived', opId: `s-${Date.now()}-2`, assetId: lisbon.id, value: true },
      ],
    })
    const results = await h.json<SearchResults>('GET', `${api.search}?q=lisbon`)
    assert.deepEqual(
      results.albums.map((a) => a.name),
      ['Lisbon trip'],
    )
    assert.equal(results.total, 0)
    const offered = await suggest('lisbon')
    assert.deepEqual(
      offered.albums.map((a) => a.name),
      ['Lisbon trip'],
    )
    assert.deepEqual([offered.places, offered.photos], [[], 0], 'what is offered follows the library as it changes')
  })
})
