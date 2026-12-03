import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import {
  type AlbumDetail,
  type AlbumList,
  type AlbumV1,
  api,
  type ApplyOpsResponse,
  type AssetV1,
  type FeedEvent,
  type Op,
  type PersonList,
  type SavedAsset,
  type Session,
  type TimelineBuckets,
} from '@imagery/contracts'
import { type Harness, harness, makePhoto } from './helpers.ts'

let next = 0
const opId = () => `op-${Date.now()}-${next++}`
const TRIP = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4b01'

describe('albums shared between accounts on one server', () => {
  let h: Harness
  let alice: string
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
  const send = (...ops: Op[]) => h.json<ApplyOpsResponse>('POST', api.ops, { ops })
  /** What a device that has followed the whole feed holds. */
  const state = async () => {
    const assets = new Map<string, AssetV1>()
    const albums = new Map<string, AlbumV1>()
    for (const e of (await h.feed()).events) {
      if (e.type === 'AssetV1') assets.set(e.data.id, e.data)
      if (e.type === 'AssetDeleteV1') assets.delete(e.data.id)
      if (e.type === 'AlbumV1') albums.set(e.data.id, e.data)
      if (e.type === 'AlbumDeleteV1') albums.delete(e.data.id)
    }
    return { assets, albums }
  }
  const since = async (cursor: string) => (await h.feed(cursor)).events.filter((e) => e.type !== 'CursorV1')
  const idOf = async (path: string) => [...(await state()).assets.values()].find((a) => a.path === path)!.id
  const file = (name = 'Trip') =>
    JSON.parse(readFileSync(join(h.root, '.imagery', 'albums', 'Alice', `${name}.json`), 'utf8')) as {
      photos: string[]
      people?: { account: string; access: string }[]
    }

  let a1: string
  let a2: string
  let other: string
  let b1: string

  before(async () => {
    h = await harness()
    alice = h.token
    await h.json('POST', api.users, { name: 'Bob', password: 'another horse' })
    bob = await signIn('Bob', 'another horse')
    bobId = (await as(bob, () => h.json<{ id: string }>('GET', api.me))).id
    await makePhoto(h.server, join(h.root, 'Alice', '2026', 'a1.jpg'), { tags: { DateTimeOriginal: '2026:05:01 09:00:00' } })
    await makePhoto(h.server, join(h.root, 'Alice', '2026', 'a2.jpg'), { tags: { DateTimeOriginal: '2026:05:02 09:00:00' }, color: { r: 10, g: 200, b: 40 } })
    await makePhoto(h.server, join(h.root, 'Alice', '2026', 'other.jpg'), { tags: { DateTimeOriginal: '2026:05:03 09:00:00' }, color: { r: 10, g: 20, b: 240 } })
    await makePhoto(h.server, join(h.root, 'Bob', '2026', 'b1.jpg'), { tags: { DateTimeOriginal: '2026:05:04 09:00:00' }, color: { r: 240, g: 240, b: 10 } })
    await h.settle()
    a1 = await idOf('Alice/2026/a1.jpg')
    a2 = await idOf('Alice/2026/a2.jpg')
    other = await idOf('Alice/2026/other.jpg')
    b1 = await as(bob, () => idOf('Bob/2026/b1.jpg'))
    await send(
      { type: 'CreateAlbum', opId: opId(), albumId: TRIP, name: 'Trip' },
      { type: 'AddToAlbum', opId: opId(), albumId: TRIP, assetIds: [a1, a2] },
    )
  })
  after(() => h.close())

  it('lists the other accounts, and the asker, with an address once the server has a public one', async () => {
    const before = await h.json<PersonList>('GET', api.people)
    assert.deepEqual(before.people, [{ id: bobId, name: 'Bob', address: null }])
    assert.equal(before.you?.address, null)
    await h.json('PUT', api.serverSettings, { publicUrl: 'https://photos.example.com' })
    const after = await h.json<PersonList>('GET', api.people)
    assert.equal(after.people[0]!.address, 'bob@photos.example.com')
    assert.match(after.you?.address ?? '', /^[a-z0-9.-]+@photos\.example\.com$/)
    assert.notEqual(after.you?.id, bobId)
  })

  it('sends a shared album and its photos to the person, as someone else’s', async () => {
    const shared = await h.json<AlbumV1>('PUT', api.albumPerson(TRIP, bobId), { access: 'view' })
    assert.deepEqual(shared.sharedWith?.map((p) => [p.name, p.access]), [['Bob', 'view']])

    const { assets, albums } = await as(bob, state)
    const album = albums.get(TRIP)!
    assert.equal(album.owner?.name, 'Alice')
    assert.equal(album.access, 'view')
    assert.equal(album.sharedWith, undefined)
    assert.deepEqual(album.assetIds, [a1, a2])
    const photo = assets.get(a1)!
    assert.equal(photo.shared, true)
    assert.equal(photo.albumOnly, true)
    assert.equal(photo.path, 'a1.jpg')
    assert.equal(assets.has(other), false)
    assert.equal(assets.get(b1)?.shared, undefined)

    const list = await as(bob, () => h.json<AlbumList>('GET', api.albums))
    assert.deepEqual(list.albums, [])
    assert.deepEqual(list.shared?.map((a) => [a.name, a.owner, a.access, a.count]), [['Trip', 'Alice', 'view', 2]])
    assert.equal((await h.json<AlbumList>('GET', api.albums)).albums[0]!.people, 1)
    const detail = await as(bob, () => h.json<AlbumDetail>('GET', api.album(TRIP)))
    assert.deepEqual(detail.assets.map((a) => a.id).sort(), [a1, a2].sort())

    // In their albums, not in their Photos.
    const buckets = await as(bob, () => h.json<TimelineBuckets>('GET', api.buckets))
    assert.deepEqual(buckets.buckets, [{ month: '2026-05', count: 1 }])
  })

  it('serves the shared photos to them, and nothing else of the owner’s', async () => {
    assert.equal((await as(bob, () => h.request('GET', `/api/assets/${a1}/original`))).status, 200)
    assert.equal((await as(bob, () => h.request('GET', `/api/assets/${a1}/thumbnail`))).status, 200)
    assert.equal((await as(bob, () => h.request('GET', `/api/assets/${other}/original`))).status, 404)
  })

  it('keeps the owner’s own marks from them, and the photo while it is in the trash', async () => {
    const { cursor } = await as(bob, () => h.feed())
    await send({ type: 'SetFavorite', opId: opId(), assetId: a1, value: true })
    const changed = (await as(bob, () => since(cursor))).find((e): e is Extract<FeedEvent, { type: 'AssetV1' }> => e.type === 'AssetV1')!
    assert.equal(changed.data.id, a1)
    assert.equal(changed.data.favorite, false)

    await send({ type: 'SetTrashed', opId: opId(), assetId: a2, value: true })
    assert.equal((await as(bob, state)).assets.has(a2), false)
    assert.equal((await as(bob, () => h.request('GET', `/api/assets/${a2}/original`))).status, 404)
    await send({ type: 'SetTrashed', opId: opId(), assetId: a2, value: false })
    assert.equal((await as(bob, state)).assets.has(a2), true)
  })

  it('lets someone who may only look do nothing to the album', async () => {
    const result = await as(bob, () =>
      send(
        { type: 'AddToAlbum', opId: opId(), albumId: TRIP, assetIds: [b1] },
        { type: 'RenameAlbum', opId: opId(), albumId: TRIP, name: 'Mine' },
      ),
    )
    assert.deepEqual(result.results.map((r) => r.status), ['rejected', 'rejected'])
    assert.equal((await as(bob, () => send({ type: 'SetFavorite', opId: opId(), assetId: a1, value: true }))).results[0]!.status, 'rejected')
  })

  it('lets someone who may add put in their own photos and take out only those', async () => {
    await h.json<AlbumV1>('PUT', api.albumPerson(TRIP, bobId), { access: 'add' })
    const { cursor } = await h.feed()
    const added = await as(bob, () =>
      send(
        { type: 'AddToAlbum', opId: opId(), albumId: TRIP, assetIds: [b1] },
        { type: 'RemoveFromAlbum', opId: opId(), albumId: TRIP, assetIds: [a1] },
        { type: 'RenameAlbum', opId: opId(), albumId: TRIP, name: 'Mine' },
      ),
    )
    assert.deepEqual(added.results.map((r) => r.status), ['applied', 'rejected', 'rejected'])

    const events = await since(cursor)
    const theirs = events.find((e): e is Extract<FeedEvent, { type: 'AssetV1' }> => e.type === 'AssetV1' && e.data.id === b1)!
    assert.equal(theirs.data.shared, true)
    const { albums } = await state()
    assert.deepEqual(albums.get(TRIP)!.assetIds, [a1, a2, b1])
    assert.deepEqual(albums.get(TRIP)!.addedBy, { [b1]: 'Bob' })
    assert.equal((await h.request('GET', `/api/assets/${b1}/original`)).status, 200)

    await h.server.jobs.drain()
    assert.deepEqual(file().people, [{ account: 'Bob', access: 'add' }])
    assert.deepEqual(file().photos, ['Alice/2026/a1.jpg', 'Alice/2026/a2.jpg', 'Bob/2026/b1.jpg'])

    const out = await as(bob, () => send({ type: 'RemoveFromAlbum', opId: opId(), albumId: TRIP, assetIds: [b1] }))
    assert.equal(out.results[0]!.status, 'applied')
    assert.equal((await state()).assets.has(b1), false)
    assert.equal((await as(bob, state)).assets.has(b1), true)
    await as(bob, () => send({ type: 'AddToAlbum', opId: opId(), albumId: TRIP, assetIds: [b1] }))
  })

  it('saves a shared photo into their own library, once', async () => {
    const saved = await as(bob, () => h.json<SavedAsset>('POST', api.saveAsset(a1)))
    assert.equal(saved.already, false)
    assert.notEqual(saved.assetId, a1)
    await h.server.jobs.drain()
    const copy = (await as(bob, state)).assets.get(saved.assetId)!
    assert.equal(copy.path, 'Bob/2026/2026-05/a1.jpg')
    assert.equal(copy.shared, undefined)
    assert.equal(copy.takenLocal, '2026-05-01T09:00:00')
    assert.deepEqual(await as(bob, () => h.json<SavedAsset>('POST', api.saveAsset(a1))), { assetId: saved.assetId, already: true })
    assert.equal((await as(bob, () => h.request('POST', api.saveAsset(other)))).status, 404)
  })

  it('takes their photos out with them when they leave, and the album from them', async () => {
    assert.equal((await as(bob, () => h.request('DELETE', api.albumPerson(TRIP, bobId)))).status, 204)
    const theirs = await as(bob, state)
    assert.equal(theirs.albums.has(TRIP), false)
    assert.equal(theirs.assets.has(a1), false)
    assert.equal(theirs.assets.get(b1)?.path, 'Bob/2026/b1.jpg')
    const mine = await state()
    assert.equal(mine.assets.has(b1), false)
    assert.deepEqual(mine.albums.get(TRIP)!.assetIds, [a1, a2])
    assert.equal(mine.albums.get(TRIP)!.sharedWith, undefined)
    assert.equal((await as(bob, () => h.request('GET', api.album(TRIP)))).status, 404)
    assert.equal((await as(bob, () => h.request('DELETE', api.albumPerson(TRIP, bobId)))).status, 404)
  })

  it('sends the person the album’s end when its owner deletes it', async () => {
    await h.json<AlbumV1>('PUT', api.albumPerson(TRIP, bobId), { access: 'view' })
    assert.equal((await as(bob, state)).albums.has(TRIP), true)
    await send({ type: 'DeleteAlbum', opId: opId(), albumId: TRIP })
    const theirs = await as(bob, state)
    assert.equal(theirs.albums.has(TRIP), false)
    assert.equal(theirs.assets.has(a1), false)
  })

  it('shares again after the database is rebuilt from the folder, with an account made later', async () => {
    const ALBUM = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4b02'
    await send(
      { type: 'CreateAlbum', opId: opId(), albumId: ALBUM, name: 'Again' },
      { type: 'AddToAlbum', opId: opId(), albumId: ALBUM, assetIds: [a1] },
    )
    await h.json<AlbumV1>('PUT', api.albumPerson(ALBUM, bobId), { access: 'add' })
    await as(bob, () => send({ type: 'AddToAlbum', opId: opId(), albumId: ALBUM, assetIds: [b1] }))
    await h.server.jobs.drain()
    assert.deepEqual(file('Again').people, [{ account: 'Bob', access: 'add' }])

    await h.rebuild()
    alice = h.token
    assert.deepEqual((await state()).albums.get(ALBUM)!.assetIds.length, 1)
    // Bob isn't back yet, and the album file keeps him and his photo meanwhile.
    await send({ type: 'RenameAlbum', opId: opId(), albumId: ALBUM, name: 'Again' })
    await h.server.jobs.drain()
    assert.deepEqual(file('Again').people, [{ account: 'Bob', access: 'add' }])
    assert.deepEqual(file('Again').photos, ['Alice/2026/a1.jpg', 'Bob/2026/b1.jpg'])

    await h.json('POST', api.users, { name: 'Bob', password: 'another horse' })
    await h.server.library.settled()
    await h.settle()
    bob = await signIn('Bob', 'another horse')
    const album = (await state()).albums.get(ALBUM)!
    assert.deepEqual(album.sharedWith?.map((p) => [p.name, p.access]), [['Bob', 'add']])
    assert.deepEqual(Object.values(album.addedBy ?? {}), ['Bob'])
    const theirs = await as(bob, state)
    assert.equal(theirs.albums.get(ALBUM)?.access, 'add')
    assert.equal(theirs.albums.get(ALBUM)?.assetIds.length, 2)
  })
})
