import assert from 'node:assert/strict'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { api, type AssetV1, type Op, type Session, type TimelineBucket, type TimelineBuckets, type TimelinePart } from '@imagery/contracts'
import { type Harness, harness, makePhoto, makeVideo } from './helpers.ts'

let next = 0
const opId = () => `part-${Date.now()}-${next++}`

describe('the favorites and the videos, as lists of their own', () => {
  let h: Harness
  let bob: string
  let aliceId: string

  const as = async <T>(token: string, fn: () => Promise<T>): Promise<T> => {
    const before = h.token
    h.token = token
    try {
      return await fn()
    } finally {
      h.token = before
    }
  }
  const send = (...ops: Op[]) => h.json('POST', api.ops, { ops })
  const at = async (path: string) => [...(await h.assets()).values()].find((a) => a.path === path) as AssetV1
  /** Everything a part lists, month by month, with what its months say they hold. */
  const listed = async (part: TimelinePart) => {
    const { buckets } = await h.json<TimelineBuckets>('GET', api.partBuckets(part))
    const months: TimelineBucket[] = []
    for (const b of buckets) {
      const month = await h.json<TimelineBucket>('GET', api.partBucket(part, b.month))
      assert.equal(month.ids.length, b.count, `${b.month} holds what it was counted as`)
      months.push(month)
    }
    return { months: buckets.map((b) => b.month), ids: months.flatMap((m) => m.ids), kinds: months.flatMap((m) => m.kinds), favorites: months.flatMap((m) => m.favorites) }
  }

  before(async () => {
    h = await harness()
    aliceId = (await h.json<{ id: string }>('GET', api.me)).id
    await h.json('POST', api.users, { name: 'Bob', password: 'another horse' })
    const res = await h.server.app.request(api.login, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Bob', password: 'another horse' }),
    })
    bob = ((await res.json()) as Session).token
    await makePhoto(h.server, join(h.root, 'Alice', '2026', 'march.jpg'), { tags: { DateTimeOriginal: '2026:03:01 09:00:00' } })
    await makePhoto(h.server, join(h.root, 'Alice', '2026', 'april.jpg'), { tags: { DateTimeOriginal: '2026:04:02 09:00:00' }, color: { r: 9, g: 9, b: 200 } })
    await makePhoto(h.server, join(h.root, 'Alice', '2026', 'may.jpg'), { tags: { DateTimeOriginal: '2026:05:03 09:00:00' }, color: { r: 9, g: 200, b: 9 } })
    makeVideo(join(h.root, 'Alice', '2026', 'clip.mp4'))
    await makePhoto(h.server, join(h.root, 'Bob', '2026', 'his.jpg'), { tags: { DateTimeOriginal: '2026:04:10 09:00:00' }, color: { r: 240, g: 240, b: 10 } })
    makeVideo(join(h.root, 'Bob', '2026', 'walk.mp4'), 2)
    await h.settle()
  })
  after(() => h.close())

  it('lists nothing where nothing is a favorite', async () => {
    assert.deepEqual((await h.json<TimelineBuckets>('GET', api.partBuckets('favorites'))).buckets, [])
  })

  it('lists the favorites by their months, newest first', async () => {
    const [march, may] = [await at('Alice/2026/march.jpg'), await at('Alice/2026/may.jpg')]
    await send({ type: 'SetFavorite', opId: opId(), assetId: march.id, value: true }, { type: 'SetFavorite', opId: opId(), assetId: may.id, value: true })
    const favorites = await listed('favorites')
    assert.deepEqual(favorites.months, ['2026-05', '2026-03'])
    assert.deepEqual(favorites.ids, [may.id, march.id])
    assert.deepEqual(favorites.favorites, [true, true])
  })

  it('leaves out a favorite that is archived or in the trash, as the timeline does', async () => {
    const [march, may] = [await at('Alice/2026/march.jpg'), await at('Alice/2026/may.jpg')]
    await send({ type: 'SetArchived', opId: opId(), assetId: may.id, value: true })
    assert.deepEqual((await listed('favorites')).ids, [march.id])
    await send({ type: 'SetArchived', opId: opId(), assetId: may.id, value: false }, { type: 'SetTrashed', opId: opId(), assetId: march.id, value: true })
    assert.deepEqual((await listed('favorites')).ids, [may.id])
    await send({ type: 'SetTrashed', opId: opId(), assetId: march.id, value: false })
    assert.deepEqual((await listed('favorites')).ids, [may.id, march.id])
  })

  it('lists the videos and nothing else', async () => {
    const clip = await at('Alice/2026/clip.mp4')
    const videos = await listed('videos')
    assert.deepEqual(videos.ids, [clip.id])
    assert.deepEqual(videos.kinds, ['video'])
  })

  it("has a partner's videos among them once their photos are in Photos, and none of their favorites", async () => {
    const his = await as(bob, async () => ({ photo: await at('Bob/2026/his.jpg'), video: await at('Bob/2026/walk.mp4') }))
    await as(bob, () => send({ type: 'SetFavorite', opId: opId(), assetId: his.photo.id, value: true }))
    const bobId = (await as(bob, () => h.json<{ id: string }>('GET', api.me))).id
    await as(bob, () => h.json('PUT', api.partner(aliceId), { since: null }))
    const clip = await at('Alice/2026/clip.mp4')
    assert.deepEqual((await listed('videos')).ids, [clip.id], 'not while their library is only in its own view')

    await h.json('PUT', api.partnerView(bobId), { inPhotos: true })
    assert.deepEqual(new Set((await listed('videos')).ids), new Set([clip.id, his.video.id]))
    assert.equal((await listed('favorites')).ids.includes(his.photo.id), false, 'his heart is his')
    assert.deepEqual((await as(bob, () => listed('favorites'))).ids, [his.photo.id], 'and in his own list')
  })

  it('answers nothing for a part it has never heard of', async () => {
    assert.equal((await h.request('GET', '/api/timeline/screenshots/buckets')).status, 404)
  })
})
