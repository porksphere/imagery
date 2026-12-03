import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import {
  api,
  type AssetV1,
  type FeedEvent,
  type Op,
  type PartnerList,
  type PartnerV1,
  type SavedAsset,
  type SearchResults,
  type Session,
  type TimelineBucket,
  type TimelineBuckets,
} from '@imagery/contracts'
import { type Harness, harness, makePhoto } from './helpers.ts'

let next = 0
const opId = () => `op-${Date.now()}-${next++}`

describe('a library shared with a partner on the same server', () => {
  let h: Harness
  let alice: string
  let aliceId: string
  let bob: string
  let bobId: string

  const signIn = async (name: string, password: string) => {
    const res = await h.server.app.request(api.login, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, password }),
    })
    return ((await res.json()) as Session).token
  }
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
  /** What a device that has followed the whole feed holds. */
  const state = async () => {
    const assets = new Map<string, AssetV1>()
    const partners = new Map<string, PartnerV1>()
    for (const e of (await h.feed()).events) {
      if (e.type === 'AssetV1') assets.set(e.data.id, e.data)
      if (e.type === 'AssetDeleteV1') assets.delete(e.data.id)
      if (e.type === 'PartnerV1') partners.set(e.data.id, e.data)
      if (e.type === 'PartnerDeleteV1') partners.delete(e.data.id)
    }
    return { assets, partners }
  }
  const since = async (cursor: string) => (await h.feed(cursor)).events.filter((e) => e.type !== 'CursorV1')
  const idOf = async (path: string) => [...(await state()).assets.values()].find((a) => a.path === path)!.id
  const file = (account: string) =>
    JSON.parse(readFileSync(join(h.root, '.imagery', 'partners', `${account}.json`), 'utf8')) as {
      sharedWith: { account: string; since: string | null }[]
      inPhotos: string[]
    }

  let old: string
  let a1: string
  let a2: string
  let b1: string

  before(async () => {
    h = await harness()
    alice = h.token
    aliceId = (await h.json<{ id: string }>('GET', api.me)).id
    await h.json('POST', api.users, { name: 'Bob', password: 'another horse' })
    bob = await signIn('Bob', 'another horse')
    bobId = (await as(bob, () => h.json<{ id: string }>('GET', api.me))).id
    await makePhoto(h.server, join(h.root, 'Alice', '2023', 'old.jpg'), { tags: { DateTimeOriginal: '2023:03:01 09:00:00' } })
    await makePhoto(h.server, join(h.root, 'Alice', '2026', 'a1.jpg'), { tags: { DateTimeOriginal: '2026:05:01 09:00:00' }, color: { r: 10, g: 200, b: 40 } })
    await makePhoto(h.server, join(h.root, 'Alice', '2026', 'a2.jpg'), { tags: { DateTimeOriginal: '2026:05:02 09:00:00' }, color: { r: 10, g: 20, b: 240 } })
    await makePhoto(h.server, join(h.root, 'Bob', '2026', 'b1.jpg'), { tags: { DateTimeOriginal: '2026:05:04 09:00:00' }, color: { r: 240, g: 240, b: 10 } })
    await h.settle()
    old = await idOf('Alice/2023/old.jpg')
    a1 = await idOf('Alice/2026/a1.jpg')
    a2 = await idOf('Alice/2026/a2.jpg')
    b1 = await as(bob, () => idOf('Bob/2026/b1.jpg'))
    await send({ type: 'SetFavorite', opId: opId(), assetId: a1, value: true })
  })
  after(() => h.close())

  it('refuses to share a library with its own account', async () => {
    assert.equal((await h.request('PUT', api.partner(aliceId), { since: null })).status, 400)
  })

  it('sends the library from its day on to the partner, in their library’s view and not their Photos', async () => {
    const mine = await h.json<PartnerV1>('PUT', api.partner(bobId), { since: '2024-01-01' })
    assert.deepEqual([mine.library, mine.person.name, mine.since, mine.inPhotos], ['yours', 'Bob', '2024-01-01', false])

    const { assets, partners } = await as(bob, state)
    assert.deepEqual(
      [...partners.values()].map((p) => [p.library, p.person.name, p.since, p.inPhotos]),
      [['theirs', 'Alice', '2024-01-01', false]],
    )
    const photo = assets.get(a1)!
    assert.equal(photo.partner, true)
    assert.equal(photo.shared, true)
    assert.equal(photo.albumOnly, true)
    assert.equal(photo.favorite, false)
    assert.equal(photo.path, 'a1.jpg')
    assert.ok(assets.has(a2))
    assert.equal(assets.has(old), false)
    assert.equal(assets.get(b1)?.partner, undefined)

    assert.deepEqual((await as(bob, () => h.json<TimelineBuckets>('GET', api.buckets))).buckets, [{ month: '2026-05', count: 1 }])
    assert.deepEqual((await as(bob, () => h.json<TimelineBuckets>('GET', api.partnerBuckets(aliceId)))).buckets, [{ month: '2026-05', count: 2 }])
    const month = await as(bob, () => h.json<TimelineBucket>('GET', api.partnerBucket(aliceId, '2026-05')))
    assert.deepEqual(month.ids, [a2, a1])
    assert.deepEqual(month.favorites, [false, false])
    assert.deepEqual(month.sharedBy, ['Alice', 'Alice'])
    assert.equal((await h.request('GET', api.partnerBuckets(bobId))).status, 404)

    const list = await as(bob, () => h.json<PartnerList>('GET', api.partners))
    assert.deepEqual(list.yours, [])
    assert.deepEqual(list.theirs.map((p) => [p.person.name, p.count, p.coverId]), [['Alice', 2, a2]])
    assert.deepEqual((await h.json<PartnerList>('GET', api.partners)).yours.map((p) => p.person.name), ['Bob'])
  })

  it('serves the shared photos to the partner, and nothing from before the day', async () => {
    assert.equal((await as(bob, () => h.request('GET', `/api/assets/${a1}/original`))).status, 200)
    assert.equal((await as(bob, () => h.request('GET', `/api/assets/${old}/original`))).status, 404)
  })

  it('keeps the archive and the trash from the partner', async () => {
    const { cursor } = await as(bob, () => h.feed())
    await send({ type: 'SetArchived', opId: opId(), assetId: a2, value: true })
    assert.deepEqual(await as(bob, () => since(cursor)), [{ type: 'AssetDeleteV1', data: { id: a2 } }])
    await send({ type: 'SetArchived', opId: opId(), assetId: a2, value: false })
    assert.equal((await as(bob, state)).assets.get(a2)?.partner, true)
    const again = (await as(bob, () => h.feed())).cursor
    await send({ type: 'SetTrashed', opId: opId(), assetId: a2, value: true })
    assert.deepEqual(await as(bob, () => since(again)), [{ type: 'AssetDeleteV1', data: { id: a2 } }])
  })

  it('puts the partner’s photos in Photos when they choose, still without the owner’s favorites', async () => {
    const view = await as(bob, () => h.json<PartnerV1>('PUT', api.partnerView(aliceId), { inPhotos: true }))
    assert.equal(view.inPhotos, true)
    assert.equal((await as(bob, state)).assets.get(a1)?.albumOnly, false)
    assert.deepEqual((await as(bob, () => h.json<TimelineBuckets>('GET', api.buckets))).buckets, [{ month: '2026-05', count: 2 }])
    const month = await as(bob, () => h.json<TimelineBucket>('GET', api.bucket('2026-05')))
    assert.deepEqual(month.ids, [b1, a1])
    assert.deepEqual(month.favorites, [false, false])
    assert.deepEqual(month.sharedBy, [null, 'Alice'])
    assert.equal((await h.json<TimelineBucket>('GET', api.bucket('2026-05'))).sharedBy, undefined)

    const found = await as(bob, () => h.json<SearchResults>('GET', `${api.search}?q=2026`))
    assert.deepEqual(found.assets.map((a) => [a.id, a.partner ?? false]), [[b1, false], [a1, true]])
    assert.deepEqual((await as(bob, () => h.json<SearchResults>('GET', `${api.search}?q=favorites`))).assets, [])
  })

  it('sends the earlier photos when the sharer drops the day', async () => {
    await h.json<PartnerV1>('PUT', api.partner(bobId), { since: null })
    const { assets, partners } = await as(bob, state)
    assert.equal(assets.get(old)?.partner, true)
    assert.equal([...partners.values()][0]!.since, null)
  })

  it('saves a partner’s photo into the partner’s own library', async () => {
    const saved = await as(bob, () => h.json<SavedAsset>('POST', api.saveAsset(a1)))
    assert.equal(saved.already, false)
    await h.server.jobs.drain()
    const copy = (await as(bob, state)).assets.get(saved.assetId)!
    assert.equal(copy.partner, undefined)
    assert.match(copy.path, /^Bob\//)
  })

  it('keeps the sharing in the folder, and gets it back when the database is lost', async () => {
    await h.server.jobs.drain()
    assert.deepEqual(file('Alice'), { imagery: 'partners', version: 1, sharedWith: [{ account: 'Bob', since: null }], inPhotos: [] })
    assert.deepEqual(file('Bob'), { imagery: 'partners', version: 1, sharedWith: [], inPhotos: ['Alice'] })

    await h.rebuild()
    alice = h.token
    aliceId = (await h.json<{ id: string }>('GET', api.me)).id
    // Bob isn't back yet; a rewrite of Alice's file keeps his place meanwhile.
    await h.json('POST', api.users, { name: 'Carol', password: 'third horse' })
    await h.server.library.settled()
    const carolId = (await signIn('Carol', 'third horse').then((t) => as(t, () => h.json<{ id: string }>('GET', api.me)))).id
    await h.json('PUT', api.partner(carolId), { since: '2026-01-01' })
    await h.server.jobs.drain()
    assert.deepEqual(file('Alice').sharedWith, [
      { account: 'Carol', since: '2026-01-01' },
      { account: 'Bob', since: null },
    ])

    await h.json('POST', api.users, { name: 'Bob', password: 'another horse' })
    await h.server.library.settled()
    await h.settle()
    bob = await signIn('Bob', 'another horse')
    bobId = (await as(bob, () => h.json<{ id: string }>('GET', api.me))).id
    const { assets, partners } = await as(bob, state)
    assert.deepEqual([...partners.values()].map((p) => [p.person.name, p.since, p.inPhotos]), [['Alice', null, true]])
    a1 = [...assets.values()].find((a) => a.partner && a.path === 'a1.jpg')!.id
    assert.equal(assets.get(a1)!.albumOnly, false)
  })

  it('stops, from either side', async () => {
    const { cursor } = await as(bob, () => h.feed())
    await as(bob, () => h.request('DELETE', api.partnerView(aliceId)))
    const events = await as(bob, () => since(cursor))
    assert.ok(events.some((e: FeedEvent) => e.type === 'PartnerDeleteV1'))
    assert.ok(events.some((e: FeedEvent) => e.type === 'AssetDeleteV1' && e.data.id === a1))
    assert.equal([...(await as(bob, state)).assets.values()].some((a) => a.partner), false)
    assert.deepEqual((await h.json<PartnerList>('GET', api.partners)).yours.map((p) => p.person.name), ['Carol'])

    const carol = (await h.json<PartnerList>('GET', api.partners)).yours[0]!.person.id
    assert.equal((await h.request('DELETE', api.partner(carol))).status, 204)
    await h.server.jobs.drain()
    assert.equal(existsSync(join(h.root, '.imagery', 'partners', 'Alice.json')), false)
    assert.equal(existsSync(join(h.root, '.imagery', 'partners', 'Bob.json')), false)
  })
})
