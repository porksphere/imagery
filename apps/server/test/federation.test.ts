import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import {
  type AlbumDetail,
  type AlbumList,
  type AlbumV1,
  api,
  type AssetV1,
  federation,
  type FeedEvent,
  type InviteV1,
  type Op,
  type Session,
  type TimelineBuckets,
} from '@imagery/contracts'
import type { Server } from '../src/server.ts'
import { type Harness, harness, makePhoto } from './helpers.ts'

let next = 0
const opId = () => `op-${Date.now()}-${next++}`
const ALBUM = '01900000-0000-7000-8000-00000000f001'
const SECOND = '01900000-0000-7000-8000-00000000f002'

/** Two servers in one process, each reaching the other by its public address. */
describe('an album shared with someone on another server', () => {
  const servers = new Map<string, () => Server>()
  const fetch = async (url: string, init: RequestInit) => {
    const target = servers.get(new URL(url).host)
    if (!target) throw new TypeError('fetch failed')
    return target().app.request(url, init)
  }
  let a: Harness
  let b: Harness
  let bob: string
  let carol: string
  let p1: string
  let p2: string
  let p3: string

  const signIn = async (h: Harness, name: string, password: string) => {
    const res = await h.server.app.request(api.login, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, password }),
    })
    return ((await res.json()) as Session).token
  }
  const as = async <T>(h: Harness, token: string, fn: () => Promise<T>): Promise<T> => {
    const before = h.token
    h.token = token
    try {
      return await fn()
    } finally {
      h.token = before
    }
  }
  const send = (h: Harness, ...ops: Op[]) => h.json('POST', api.ops, { ops })
  /** Runs both servers' jobs, and the jobs those ask of the other, until neither has anything due. */
  const settle = async () => {
    const due = (h: Harness) => h.server.db.prepare("SELECT 1 FROM job WHERE state = 'queued' AND run_after <= ?").get(Date.now())
    for (let round = 0; round < 20; round++) {
      await a.server.jobs.drain()
      await b.server.jobs.drain()
      if (!due(a) && !due(b)) return
    }
    throw new Error('the servers never settled')
  }
  /** What Bob's devices hold, having followed his feed from the start. */
  const bobs = async () => {
    const assets = new Map<string, AssetV1>()
    const albums = new Map<string, AlbumV1>()
    const invites = new Map<string, InviteV1>()
    for (const e of (await as(b, bob, () => b.feed())).events) {
      if (e.type === 'AssetV1') assets.set(e.data.id, e.data)
      if (e.type === 'AssetDeleteV1') assets.delete(e.data.id)
      if (e.type === 'AlbumV1') albums.set(e.data.id, e.data)
      if (e.type === 'AlbumDeleteV1') albums.delete(e.data.id)
      if (e.type === 'InviteV1') invites.set(e.data.id, e.data)
      if (e.type === 'InviteDeleteV1') invites.delete(e.data.id)
    }
    return { assets, albums, invites }
  }
  const aliceAlbum = async (id = ALBUM) => (await a.json<AlbumDetail>('GET', api.album(id))).album
  const shareWith = (address: string, access: 'view' | 'add' = 'view', album = ALBUM) =>
    a.json<AlbumV1>('POST', api.albumPeople(album), { address, access })

  before(async () => {
    a = await harness({ fetch })
    b = await harness({ fetch })
    servers.set('a.test', () => a.server)
    servers.set('b.test', () => b.server)
    await a.json('PUT', api.serverSettings, { publicUrl: 'https://a.test' })
    await b.json('PUT', api.serverSettings, { publicUrl: 'https://b.test' })
    await b.json('POST', api.users, { name: 'Bob', password: 'another horse' })
    bob = await signIn(b, 'Bob', 'another horse')
    await a.json('POST', api.users, { name: 'Carol', password: 'third horse' })
    carol = await signIn(a, 'Carol', 'third horse')
    for (const [name, color] of [['p1', 30], ['p2', 120], ['p3', 220]] as const) {
      await makePhoto(a.server, join(a.root, 'Alice', '2026', `${name}.jpg`), {
        tags: { DateTimeOriginal: `2026:05:0${name.at(1)} 09:00:00` },
        color: { r: color, g: 90, b: 40 },
      })
    }
    await a.settle()
    const ids = new Map([...(await a.assets()).values()].map((x) => [x.path.split('/').pop()!, x.id]))
    ;[p1, p2, p3] = [ids.get('p1.jpg')!, ids.get('p2.jpg')!, ids.get('p3.jpg')!]
    await send(a, { type: 'CreateAlbum', opId: opId(), albumId: ALBUM, name: 'Lisbon' }, { type: 'AddToAlbum', opId: opId(), albumId: ALBUM, assetIds: [p1, p2] })
  })
  after(async () => {
    await a?.close()
    await b?.close()
  })

  it('answers for the server and its accounts at the domain', async () => {
    const known = (await (await a.server.app.request(`${federation.wellKnown}?user=carol`)).json()) as { server: string; user: { address: string } }
    assert.equal(known.server, 'https://a.test')
    assert.equal(known.user.address, 'carol@a.test')
    assert.equal((await a.server.app.request(`${federation.wellKnown}?user=nobody`)).status, 404)
  })

  it('refuses a request no server signed, and an address no server answers for', async () => {
    const res = await b.server.app.request(`https://b.test${federation.invites}`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } })
    assert.equal(res.status, 401)
    assert.equal((await a.request('POST', api.albumPeople(ALBUM), { address: 'zed@b.test', access: 'view' })).status, 404)
    assert.equal((await a.request('POST', api.albumPeople(ALBUM), { address: 'zed@nowhere.test', access: 'view' })).status, 404)
  })

  it('sends an invitation, which waits for an answer', async () => {
    const shared = await shareWith('bob@b.test')
    assert.deepEqual(shared.sharedWith, [{ id: shared.sharedWith![0]!.id, name: 'Bob', address: 'bob@b.test', access: 'view', pending: true }])
    await settle()
    const list = await as(b, bob, () => b.json<AlbumList>('GET', api.albums))
    assert.deepEqual(
      list.invites?.map((i) => [i.name, i.owner.name, i.owner.address, i.access]),
      [['Lisbon', 'Alice', 'alice@a.test', 'view']],
    )
    const { invites, albums } = await bobs()
    assert.equal(invites.size, 1)
    assert.equal(albums.size, 0)
  })

  it('brings the album and its photos to the account’s devices once accepted, out of their Photos', async () => {
    const invite = (await as(b, bob, () => b.json<AlbumList>('GET', api.albums))).invites![0]!
    await as(b, bob, () => b.json('POST', `${api.invite(invite.id)}/accept`))
    await settle()
    const { albums, assets, invites } = await bobs()
    assert.equal(invites.size, 0)
    const album = albums.get(invite.id)!
    assert.equal(album.name, 'Lisbon')
    assert.deepEqual([album.owner?.name, album.owner?.address, album.access], ['Alice', 'alice@a.test', 'view'])
    assert.equal(album.assetIds.length, 2)
    const photos = album.assetIds.map((id) => assets.get(id)!)
    assert.deepEqual(photos.map((p) => [p.path, p.shared, p.albumOnly, p.favorite]), [
      ['p1.jpg', true, true, false],
      ['p2.jpg', true, true, false],
    ])
    assert.ok(!photos.some((p) => [p1, p2].includes(p.id)), 'photos from afar take ids of this server’s own')
    assert.deepEqual((await as(b, bob, () => b.json<TimelineBuckets>('GET', api.buckets))).buckets, [])
    const list = await as(b, bob, () => b.json<AlbumList>('GET', api.albums))
    assert.deepEqual(list.shared?.map((s) => [s.name, s.owner, s.count]), [['Lisbon', 'Alice', 2]])
    const detail = await as(b, bob, () => b.json<AlbumDetail>('GET', api.album(invite.id)))
    assert.deepEqual(detail.assets.map((x) => x.path), ['p2.jpg', 'p1.jpg'])
    assert.equal((await aliceAlbum()).sharedWith?.[0]?.pending, undefined)
  })

  it('serves the photos from afar through the account’s own server', async () => {
    const { albums } = await bobs()
    const id = [...albums.values()][0]!.assetIds[0]!
    const thumb = await as(b, bob, () => b.request('GET', api.thumbnail(id)))
    assert.equal(thumb.status, 200)
    assert.equal(thumb.headers.get('content-type'), 'image/webp')
    assert.ok((await thumb.arrayBuffer()).byteLength > 0)
    const file = readFileSync(join(a.root, 'Alice', '2026', 'p1.jpg'))
    const original = await as(b, bob, () => b.request('GET', api.original(id)))
    assert.deepEqual(new Uint8Array(await original.arrayBuffer()), new Uint8Array(file))
    const part = await b.server.app.request(api.original(id), { headers: { authorization: `Bearer ${bob}`, range: 'bytes=0-9' } })
    assert.equal(part.status, 206)
    assert.equal((await part.arrayBuffer()).byteLength, 10)
    assert.equal((await b.request('GET', api.thumbnail(id))).status, 404)
  })

  it('follows the album as its owner changes it', async () => {
    await send(a, { type: 'AddToAlbum', opId: opId(), albumId: ALBUM, assetIds: [p3] })
    await settle()
    let { albums, assets } = await bobs()
    let album = [...albums.values()][0]!
    assert.deepEqual(album.assetIds.map((id) => assets.get(id)?.path), ['p1.jpg', 'p2.jpg', 'p3.jpg'])

    await send(a, { type: 'SetTrashed', opId: opId(), assetId: p1, value: true })
    await a.json('PUT', api.albumPerson(ALBUM, (await aliceAlbum()).sharedWith![0]!.id), { access: 'add' })
    await settle()
    ;({ albums, assets } = await bobs())
    album = [...albums.values()][0]!
    assert.deepEqual(album.assetIds.map((id) => assets.get(id)?.path), ['p2.jpg', 'p3.jpg'])
    assert.equal(album.access, 'add')
    assert.equal(assets.size, 2)
  })

  it('refuses another server’s grant to the server that asks', async () => {
    const grant = (b.server.db.prepare('SELECT grant_id FROM remote_share').get() as { grant_id: string }).grant_id
    const unsigned = await a.server.app.request(`https://a.test${federation.feed(grant)}`)
    assert.equal(unsigned.status, 401)
    const asA = await a.server.federation.request(`https://a.test${federation.feed(grant)}`, 'GET')
    assert.equal(asA.status, 404)
  })

  it('takes the album away when the account leaves, and tells its owner', async () => {
    const { albums } = await bobs()
    const id = [...albums.keys()][0]!
    const me = (await as(b, bob, () => b.json<{ id: string }>('GET', api.me))).id
    assert.equal((await as(b, bob, () => b.request('DELETE', api.albumPerson(id, me)))).status, 204)
    await settle()
    const left = await bobs()
    assert.equal(left.albums.size, 0)
    assert.equal(left.assets.size, 0)
    assert.equal((await aliceAlbum()).sharedWith, undefined)
  })

  it('accepts later albums from someone accepted before, until the owner takes them away', async () => {
    await shareWith('bob@b.test')
    await settle()
    let { albums, invites } = await bobs()
    assert.equal(invites.size, 0)
    assert.equal(albums.size, 1)
    assert.equal([...albums.values()][0]!.assetIds.length, 2)

    await a.request('DELETE', api.albumPerson(ALBUM, (await aliceAlbum()).sharedWith![0]!.id))
    await settle()
    ;({ albums } = await bobs())
    assert.equal(albums.size, 0)
  })

  it('takes an album away when its owner deletes it', async () => {
    await shareWith('bob@b.test')
    await settle()
    assert.equal((await bobs()).albums.size, 1)
    await send(a, { type: 'DeleteAlbum', opId: opId(), albumId: ALBUM })
    await settle()
    const gone = await bobs()
    assert.equal(gone.albums.size, 0)
    assert.equal(gone.assets.size, 0)
  })

  it('never shows anything more from someone the account blocked', async () => {
    await as(a, carol, () => send(a, { type: 'CreateAlbum', opId: opId(), albumId: SECOND, name: 'Carol’s' }))
    await as(a, carol, () => a.json('POST', api.albumPeople(SECOND), { address: 'bob@b.test', access: 'view' }))
    await settle()
    const invite = (await as(b, bob, () => b.json<AlbumList>('GET', api.albums))).invites![0]!
    assert.equal(invite.owner.name, 'Carol')
    await as(b, bob, () => b.request('POST', `${api.invite(invite.id)}/decline`, { block: true }))
    await settle()
    assert.equal((await as(a, carol, () => a.json<AlbumDetail>('GET', api.album(SECOND)))).album.sharedWith, undefined)

    await as(a, carol, () => a.json('POST', api.albumPeople(SECOND), { address: 'bob@b.test', access: 'view' }))
    await settle()
    assert.deepEqual((await as(b, bob, () => b.json<AlbumList>('GET', api.albums))).invites, [])
    const events: FeedEvent[] = (await as(b, bob, () => b.feed())).events
    assert.equal(events.filter((e) => e.type === 'InviteV1').length, 0)
  })
})
