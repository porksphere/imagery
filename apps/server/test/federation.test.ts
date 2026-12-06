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
  federation,
  type FederationSettings,
  type FeedEvent,
  type InviteV1,
  type JoinPreview,
  type KeySet,
  type MapPoints,
  type Op,
  type PartnerList,
  type PartnerV1,
  type SavedAsset,
  type Session,
  type SearchResults,
  type ShareLink,
  type TimelineBucket,
  type TimelineBuckets,
  type WellKnown,
} from '@imagery/contracts'
import { REMOTE_CONTRIBUTION_LIMITS } from '../src/federation/home.ts'
import { acceptedShares, importRemoteFiles, unsentContributions } from '../src/federation/member.ts'
import { importPartnersFiles } from '../src/partners.ts'
import { sendLater } from '../src/federation/outbox.ts'
import { BUILD, VERSION } from '../src/version.ts'
import type { Server } from '../src/server.ts'
import { type Harness, harness, makePhoto, outside } from './helpers.ts'

let next = 0
const opId = () => `op-${Date.now()}-${next++}`
const ALBUM = '01900000-0000-7000-8000-00000000f001'
const SECOND = '01900000-0000-7000-8000-00000000f002'
const THIRD = '01900000-0000-7000-8000-00000000f003'
const BOBS = '01900000-0000-7000-8000-00000000f004'
const ERINS = '01900000-0000-7000-8000-00000000f005'
const PORTO = '01900000-0000-7000-8000-00000000f006'

/** Two servers in one process, each reaching the other by its public address. */
describe('an album shared with someone on another server', () => {
  const servers = new Map<string, () => Server>()
  /** What answers instead of a server while a test puts something in front of it. */
  let inFront: ((url: URL) => Response | 'unreachable' | undefined) | null = null
  /** What a server's own answer is turned into on its way back, while a test has it say more. */
  let rewrite: ((url: URL, res: Response) => Promise<Response>) | null = null
  const fetch = async (url: string, init: RequestInit) => {
    const instead = inFront?.(new URL(url))
    if (instead === 'unreachable') throw new TypeError('fetch failed')
    if (instead) return instead
    const target = servers.get(new URL(url).host)
    if (!target) throw new TypeError('fetch failed')
    const res = await target().app.request(url, init)
    return rewrite ? rewrite(new URL(url), res) : res
  }
  let a: Harness
  let b: Harness
  let bob: string
  let carol: string
  let p1: string
  let p2: string
  let p3: string
  let mine: AssetV1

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
  const send = (h: Harness, ...ops: Op[]) => h.json<ApplyOpsResponse>('POST', api.ops, { ops })
  const statuses = async (h: Harness, token: string, ...ops: Op[]) => (await as(h, token, () => send(h, ...ops))).results.map((r) => r.status)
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
      // Albums from others: Bob's own are his server's business.
      if (e.type === 'AlbumV1' && e.data.owner) albums.set(e.data.id, e.data)
      if (e.type === 'AlbumDeleteV1') albums.delete(e.data.id)
      if (e.type === 'InviteV1') invites.set(e.data.id, e.data)
      if (e.type === 'InviteDeleteV1') invites.delete(e.data.id)
    }
    return { assets, albums, invites }
  }
  const aliceAlbum = async (id = ALBUM) => (await a.json<AlbumDetail>('GET', api.album(id))).album
  const shareWith = (address: string, access: 'view' | 'add' = 'view', album = ALBUM) =>
    a.json<AlbumV1>('POST', api.albumPeople(album), { address, access })
  const outbox = (h: Harness, to?: string) =>
    (h.server.db.prepare('SELECT count(*) AS n FROM outbox WHERE ? IS NULL OR server = ?').get(to ?? null, to ?? null) as { n: number }).n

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

  it('answers for the server and its accounts at the domain, and publishes its keys as a key set', async () => {
    const answer = await a.server.app.request(`${federation.wellKnown}?user=carol`)
    const known = (await answer.json()) as WellKnown
    assert.equal(known.server, 'https://a.test')
    assert.equal(known.user?.address, 'carol@a.test')
    assert.equal(known.jwksUri, `https://a.test${federation.keys}`)
    assert.deepEqual([known.federation, known.version, known.abilities], [1, VERSION, []])
    const nobody = await a.server.app.request(`${federation.wellKnown}?user=nobody`)
    assert.equal(nobody.status, 404)
    // A link's page asks from any address: where someone's server is, or that there is no such account.
    assert.deepEqual([answer.headers.get('access-control-allow-origin'), nobody.headers.get('access-control-allow-origin')], ['*', '*'])
    const { keys } = (await (await a.server.app.request(federation.keys)).json()) as KeySet
    assert.equal(keys.length, 1)
    assert.match(keys[0]!.kid, /^https:\/\/a\.test#/)
    assert.deepEqual([keys[0]!.kty, keys[0]!.crv, keys[0]!.alg], ['OKP', 'Ed25519', 'Ed25519'])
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

  it('reads past what a newer server sends that it doesn’t know, and reads the album again once it is another build', async () => {
    const share = () => b.server.db.prepare('SELECT id, grant_id, cursor, unread FROM remote_share').get() as { id: string; grant_id: string; cursor: string; unread: string | null }
    const { id, grant_id: grant } = share()
    const before = await bobs()
    const known = [...(await a.assets()).values()].find((x) => x.id === p2)!
    // A kind of event added since, and a photo of a kind added since, ahead of the album as it is.
    const future = [{ type: 'MemoryV1', data: { id: 'm1', photos: [p2] } }, { type: 'AssetV1', data: { ...known, id: 'from-the-future', kind: 'burst' } }]
    const asked: string[] = []
    rewrite = async (url, res) => {
      if (url.pathname !== federation.feed(grant) || !res.ok) return res
      asked.push(url.searchParams.get('cursor')!)
      return new Response(`${future.map((e) => JSON.stringify(e)).join('\n')}\n${await res.text()}`, { status: 200, headers: res.headers })
    }
    const pull = async () => {
      asked.length = 0
      b.server.jobs.enqueue('pull', id)
      await settle()
      return bobs()
    }
    const same = (now: Awaited<ReturnType<typeof bobs>>) => {
      assert.deepEqual([...now.assets.keys()].sort(), [...before.assets.keys()].sort())
      assert.deepEqual([...now.albums.values()].map((x) => [x.name, x.assetIds.length]), [...before.albums.values()].map((x) => [x.name, x.assetIds.length]))
    }

    same(await pull())
    assert.equal(share().unread, BUILD, 'the share remembers which build left something unread')
    assert.ok(!asked.includes('0'))

    // The same build asks no differently the next time. Another build reads it all again, once.
    same(await pull())
    assert.ok(!asked.includes('0'))
    b.server.db.prepare("UPDATE remote_share SET unread = '0.1.0' WHERE id = ?").run(id)
    same(await pull())
    assert.deepEqual(asked.slice(0, 1), ['0'])
    assert.equal(share().unread, BUILD, 'and still can’t read it, so remembers again')
    assert.notEqual(share().cursor, '0')

    rewrite = null
    b.server.db.prepare('UPDATE remote_share SET unread = NULL WHERE id = ?').run(id)
  })

  it('refuses to share with a server it has no protocol in common with, and says which of them is behind', async () => {
    const speaking = (said: object) => {
      inFront = (url) =>
        url.host === 'b.test' && url.pathname === federation.wellKnown
          ? Response.json({ server: 'https://b.test', instance: 'elsewhere', jwksUri: `https://b.test${federation.keys}`, user: { name: 'Zoe', address: 'zoe@b.test' }, ...said })
          : undefined
    }
    const refusal = async (address: string) => {
      const res = await a.request('POST', api.albumPeople(ALBUM), { address, access: 'view' })
      return [res.status, ((await res.json()) as { error: string }).error]
    }
    speaking({ federation: 3, federationMin: 2 })
    assert.deepEqual(await refusal('zoe@b.test'), [409, 'b.test runs a newer Imagery than this server can share with: this server needs updating'])
    speaking({ federation: 0 })
    assert.deepEqual(await refusal('zoe@b.test'), [409, 'b.test runs an older Imagery than this server can share with: it needs updating'])
    inFront = null
    assert.equal((await aliceAlbum()).sharedWith?.length, 1)
  })

  it('refuses another server’s grant to the server that asks', async () => {
    const grant = (b.server.db.prepare('SELECT grant_id FROM remote_share').get() as { grant_id: string }).grant_id
    const unsigned = await a.server.app.request(`https://a.test${federation.feed(grant)}`)
    assert.equal(unsigned.status, 401)
    const asA = await a.server.federation.request(`https://a.test${federation.feed(grant)}`, 'GET')
    assert.equal(asA.status, 404)
  })

  it('sends a photo the account adds to the album’s server, which keeps it in Contributions', async () => {
    const photo = outside('b1.jpg')
    await makePhoto(b.server, photo, { tags: { DateTimeOriginal: '2026:05:04 10:00:00' }, color: { r: 200, g: 200, b: 40 } })
    mine = await as(b, bob, () => b.upload(photo, 'b1.jpg'))
    await b.server.jobs.drain()
    const shareId = [...(await bobs()).albums.keys()][0]!
    assert.deepEqual(await statuses(b, bob, { type: 'AddToAlbum', opId: opId(), albumId: shareId, assetIds: [mine.id] }), ['applied'])
    let album = (await bobs()).albums.get(shareId)!
    assert.equal(album.assetIds.at(-1), mine.id, 'shown in the album at once, as the account’s own photo')
    assert.equal(album.addedBy?.[mine.id], 'Bob')

    await settle()
    const there = await aliceAlbum()
    assert.equal(there.assetIds.length, 4)
    const copy = (await a.assets()).get(there.assetIds.at(-1)!)!
    assert.equal(copy.path, 'Alice/Contributions/Lisbon/bob@b.test/b1.jpg')
    assert.equal(copy.checksum, mine.checksum)
    assert.equal(copy.albumOnly, true)
    assert.equal(there.addedBy?.[copy.id], 'Bob')
    assert.deepEqual((await a.json<TimelineBuckets>('GET', api.buckets)).buckets.reduce((n, b) => n + b.count, 0), 2, 'never in its owner’s Photos')

    const after = await bobs()
    album = after.albums.get(shareId)!
    assert.deepEqual(album.assetIds.map((id) => after.assets.get(id)?.path.split('/').pop()), ['p2.jpg', 'p3.jpg', 'b1.jpg'])
    assert.equal(album.assetIds.at(-1), mine.id, 'still the account’s own photo once its server has it')
    const detail = await as(b, bob, () => b.json<AlbumDetail>('GET', api.album(shareId)))
    assert.deepEqual(detail.assets.map((x) => [x.path.split('/').pop(), x.shared ?? false]), [['b1.jpg', false], ['p3.jpg', true], ['p2.jpg', true]])
  })

  it('refuses what only the album’s owner may do', async () => {
    const [shareId, album] = [...(await bobs()).albums.entries()][0]!
    const theirs = album.assetIds[0]!
    assert.deepEqual(
      await statuses(
        b,
        bob,
        { type: 'RemoveFromAlbum', opId: opId(), albumId: shareId, assetIds: [theirs] },
        { type: 'AddToAlbum', opId: opId(), albumId: shareId, assetIds: [theirs] },
        { type: 'RenameAlbum', opId: opId(), albumId: shareId, name: 'Mine' },
        { type: 'SetAlbumCover', opId: opId(), albumId: shareId, assetId: theirs },
      ),
      ['rejected', 'rejected', 'rejected', 'rejected'],
    )
  })

  it('takes a photo the account added back out, and its copy there goes to the trash', async () => {
    const shareId = [...(await bobs()).albums.keys()][0]!
    assert.deepEqual(await statuses(b, bob, { type: 'RemoveFromAlbum', opId: opId(), albumId: shareId, assetIds: [mine.id] }), ['applied'])
    assert.ok(!(await bobs()).albums.get(shareId)!.assetIds.includes(mine.id))
    await settle()
    assert.equal((await aliceAlbum()).assetIds.length, 3)
    const trashed = (await a.json<{ assets: AssetV1[] }>('GET', api.trash)).assets.filter((x) => x.checksum === mine.checksum)
    assert.equal(trashed.length, 1)
    assert.equal((await as(b, bob, () => b.assets())).get(mine.id)?.deletedAt, null, 'the account keeps its own')
    await send(a, { type: 'DeleteForever', opId: opId(), assetId: trashed[0]!.id })
  })

  it('saves a photo from afar into the account’s own library', async () => {
    const { albums, assets } = await bobs()
    const copy = assets.get([...albums.values()][0]!.assetIds[0]!)!
    const saved = await as(b, bob, () => b.json<SavedAsset>('POST', api.saveAsset(copy.id)))
    assert.equal(saved.already, false)
    await b.server.jobs.drain()
    const own = (await as(b, bob, () => b.assets())).get(saved.assetId)!
    assert.deepEqual([own.checksum, own.takenLocal, own.shared ?? false, own.path.startsWith('Bob/')], [copy.checksum, copy.takenLocal, false, true])
    assert.deepEqual(await as(b, bob, () => b.json<SavedAsset>('POST', api.saveAsset(copy.id))), { assetId: saved.assetId, already: true })
  })

  it('takes the album away when the account leaves, and tells its owner', async () => {
    const { albums } = await bobs()
    const id = [...albums.keys()][0]!
    assert.deepEqual(await statuses(b, bob, { type: 'AddToAlbum', opId: opId(), albumId: id, assetIds: [mine.id] }), ['applied'])
    await settle()
    assert.equal((await aliceAlbum()).assetIds.length, 4)
    const me = (await as(b, bob, () => b.json<{ id: string }>('GET', api.me))).id
    assert.equal((await as(b, bob, () => b.request('DELETE', api.albumPerson(id, me)))).status, 204)
    await settle()
    const left = await bobs()
    assert.equal(left.albums.size, 0)
    assert.equal(left.assets.size, 2, 'the account’s own photos stay')
    const there = await aliceAlbum()
    assert.equal(there.sharedWith, undefined)
    assert.equal(there.assetIds.length, 3, 'what it added leaves with it')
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
    assert.deepEqual([...gone.assets.values()].filter((x) => x.shared), [])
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

  it('keeps what is shared between the servers through a rebuild of either database', async () => {
    await send(a, { type: 'CreateAlbum', opId: opId(), albumId: THIRD, name: 'Porto' }, { type: 'AddToAlbum', opId: opId(), albumId: THIRD, assetIds: [p2] })
    await shareWith('bob@b.test', 'add', THIRD)
    await settle()
    const shareId = [...(await bobs()).albums.keys()][0]!
    assert.deepEqual(await statuses(b, bob, { type: 'AddToAlbum', opId: opId(), albumId: shareId, assetIds: [mine.id] }), ['applied'])
    await settle()
    assert.equal((await aliceAlbum(THIRD)).assetIds.length, 2)

    // Bob's server first: once his account is made again, his albums from afar come back from his folder.
    await b.rebuild()
    await b.json('PUT', api.serverSettings, { publicUrl: 'https://b.test' })
    await b.json('POST', api.users, { name: 'Bob', password: 'another horse' })
    bob = await signIn(b, 'Bob', 'another horse')
    await b.settle()
    // Then Alice's, which reads its album's people on other servers back from the album's file.
    await a.rebuild()
    await a.json('PUT', api.serverSettings, { publicUrl: 'https://a.test' })
    for (const id of acceptedShares(b.server.db)) b.server.jobs.enqueue('pull', id)
    await settle()

    const there = await aliceAlbum(THIRD)
    assert.deepEqual(there.sharedWith?.map((p) => [p.address, p.access, p.pending ?? false]), [['bob@b.test', 'add', false]])
    assert.deepEqual(Object.values(there.addedBy ?? {}), ['Bob'])
    const after = await bobs()
    assert.equal(after.albums.size, 1)
    const [id, album] = [...after.albums.entries()][0]!
    const own = [...after.assets.values()].find((x) => x.checksum === mine.checksum && !x.shared)!
    assert.deepEqual(album.assetIds.map((x) => after.assets.get(x)?.path.split('/').pop()), ['p2.jpg', 'b1.jpg'])
    assert.equal(album.assetIds.at(-1), own.id, 'still the account’s own photo')
    assert.equal(album.access, 'add')
    assert.equal(
      (b.server.db.prepare("SELECT count(*) AS n FROM remote_contact WHERE state = 'blocked'").get() as { n: number }).n,
      1,
      'someone blocked stays blocked',
    )

    assert.deepEqual(await statuses(b, bob, { type: 'RemoveFromAlbum', opId: opId(), albumId: id, assetIds: [own.id] }), ['applied'])
    await settle()
    assert.equal((await aliceAlbum(THIRD)).assetIds.length, 1, 'what he added is still his to take out')
  })

  it('sends a request again for two weeks, and gives it up sooner only when Imagery refuses it', async () => {
    const db = b.server.db
    const DAY = 24 * 60 * 60_000
    const path = '/federation/v1/nowhere'
    const waiting = () => db.prepare('SELECT count(*) AS n FROM outbox WHERE path = ?').get(path) as { n: number }
    const tryAgain = async (age: number) => {
      db.prepare('UPDATE outbox SET created_at = ?, next_at = 0 WHERE path = ?').run(Date.now() - age, path)
      b.server.jobs.enqueue('deliver', 'outbox')
      await b.server.jobs.drain()
    }
    db.transaction(() => sendLater(db, 'https://a.test', 'POST', path, {}))()
    inFront = (url) => (url.host === 'a.test' ? 'unreachable' : undefined)
    await b.server.jobs.drain()
    assert.equal(waiting().n, 1)
    await tryAgain(13 * DAY)
    assert.equal(waiting().n, 1, 'still sent after thirteen days')
    await tryAgain(15 * DAY)
    assert.equal(waiting().n, 0, 'given up after two weeks')

    db.transaction(() => sendLater(db, 'https://a.test', 'POST', path, {}))()
    inFront = (url) => (url.host === 'a.test' ? new Response('<h1>Not Found</h1>', { status: 404, headers: { 'content-type': 'text/html' } }) : undefined)
    await b.server.jobs.drain()
    assert.equal(waiting().n, 1, 'a page in front of the server is not its answer')
    inFront = null
    await tryAgain(0)
    assert.equal(waiting().n, 0, 'Imagery’s own refusal ends it')
  })

  it('keeps an album while something else answers for its server, and lets it go once Imagery says it is gone', async () => {
    const shareId = [...(await bobs()).albums.keys()][0]!
    inFront = (url) => (url.host === 'a.test' ? new Response('<h1>Not Found</h1>', { status: 404, headers: { 'content-type': 'text/html' } }) : undefined)
    b.server.jobs.enqueue('pull', shareId)
    await settle()
    assert.equal((await bobs()).albums.size, 1, 'a page in front of the server takes nothing away')

    // The owner takes Bob out while his server can't hear it, so only the album's feed can tell.
    inFront = (url) => (url.host === 'b.test' && url.pathname === federation.revoked ? 'unreachable' : undefined)
    await a.request('DELETE', api.albumPerson(THIRD, (await aliceAlbum(THIRD)).sharedWith![0]!.id))
    await settle()
    assert.equal((await bobs()).albums.size, 1)
    b.server.jobs.enqueue('pull', shareId)
    await settle()
    assert.equal((await bobs()).albums.size, 0)
    inFront = null
  })

  it('turned off, answers no server and sends nothing, and loses nothing', async () => {
    a.server.db.prepare('UPDATE outbox SET next_at = 0').run()
    a.server.jobs.enqueue('deliver', 'outbox')
    await shareWith('bob@b.test', 'view', THIRD)
    await settle()
    assert.equal(outbox(a), 0)
    const shareId = [...(await bobs()).albums.keys()][0]!
    assert.ok(shareId, 'accepted at once, as Alice was before')

    assert.equal((await a.json<FederationSettings>('PUT', api.federationSettings, { enabled: false })).enabled, false)
    assert.equal((await a.server.app.request(federation.wellKnown)).status, 404)
    assert.equal((await a.server.app.request(federation.keys)).status, 404)
    assert.equal((await a.request('POST', api.albumPeople(THIRD), { address: 'zed@b.test', access: 'view' })).status, 409)
    const grant = (b.server.db.prepare('SELECT grant_id FROM remote_share WHERE id = ?').get(shareId) as { grant_id: string }).grant_id
    assert.equal((await b.server.federation.request(`https://a.test${federation.feed(grant)}`, 'GET')).status, 404, 'signed or not')
    b.server.jobs.enqueue('pull', shareId)
    await settle()
    assert.equal((await bobs()).albums.size, 1, 'a server turned off takes nothing from the servers it shares with')

    await a.request('DELETE', api.albumPerson(THIRD, (await aliceAlbum(THIRD)).sharedWith![0]!.id))
    await settle()
    assert.equal(outbox(a), 1, 'what it has to tell them waits')
    assert.equal((await bobs()).albums.size, 1)

    assert.equal((await a.json<FederationSettings>('PUT', api.federationSettings, { enabled: true })).enabled, true)
    await settle()
    assert.equal(outbox(a), 0)
    assert.equal((await bobs()).albums.size, 0, 'and goes once it is on again')
  })

  it('blocks a whole server for an admin: what is shared either way ends without a word to it, and nothing more is heard from it', async () => {
    await shareWith('bob@b.test', 'add', THIRD)
    await as(b, bob, () => send(b, { type: 'CreateAlbum', opId: opId(), albumId: BOBS, name: 'Bob’s' }))
    await as(b, bob, () => b.json('POST', api.albumPeople(BOBS), { address: 'alice@a.test', access: 'view' }))
    await settle()
    const shareId = [...(await bobs()).albums.keys()][0]!
    assert.deepEqual((await a.json<FederationSettings>('GET', api.federationSettings)).servers, [{ host: 'b.test', sharedTo: 1, sharedFrom: 1, librariesTo: 0, librariesFrom: 0, blockedAt: null }])
    assert.equal((await a.json<AlbumList>('GET', api.albums)).invites?.[0]?.server, 'b.test')

    await a.json('POST', api.users, { name: 'Dana', password: 'fourth horse' })
    const dana = await signIn(a, 'Dana', 'fourth horse')
    assert.equal((await as(a, dana, () => a.request('POST', api.blockedServers, { server: 'b.test' }))).status, 403, 'admins only')
    assert.equal((await a.request('POST', api.blockedServers, { server: 'a.test' })).status, 400, 'never this server')
    const blocked = await a.json<FederationSettings>('POST', api.blockedServers, { server: 'bob@B.test' })
    assert.deepEqual(blocked.servers.map((x) => [x.host, x.sharedTo, x.sharedFrom, x.blockedAt !== null]), [['b.test', 0, 0, true]])
    assert.equal((await aliceAlbum(THIRD)).sharedWith, undefined)
    assert.deepEqual((await a.json<AlbumList>('GET', api.albums)).invites, [])
    assert.equal(outbox(a, 'https://b.test'), 0, 'nothing is sent to it')

    // Its server is told there is nothing here for it, by Imagery, and lets the album go.
    b.server.jobs.enqueue('pull', shareId)
    await settle()
    assert.equal((await bobs()).albums.size, 0)

    const alice = (await as(b, bob, () => b.json<AlbumDetail>('GET', api.album(BOBS)))).album.sharedWith![0]!.id
    await as(b, bob, () => b.request('DELETE', api.albumPerson(BOBS, alice)))
    await as(b, bob, () => b.json('POST', api.albumPeople(BOBS), { address: 'alice@a.test', access: 'view' }))
    await settle()
    assert.deepEqual((await a.json<AlbumList>('GET', api.albums)).invites, [], 'nothing more reaches its accounts')
    assert.equal(outbox(b, 'https://a.test'), 0, 'and its server stops asking')
    assert.equal((await a.request('POST', api.albumPeople(THIRD), { address: 'bob@b.test', access: 'view' })).status, 403)
    assert.equal((await a.request('POST', api.albumPeople(THIRD), { address: 'zed@photos.b.test', access: 'view' })).status, 403, 'nor anything under it')

    assert.deepEqual((await a.json<FederationSettings>('DELETE', `${api.blockedServers}/b.test`)).servers, [])
    await shareWith('bob@b.test', 'view', THIRD)
    await settle()
    assert.equal((await bobs()).albums.size, 1, 'let in again, it is shared with as before')
  })

  it('blocks the server an invitation came from, when an admin declines it so', async () => {
    await a.json('POST', api.users, { name: 'Erin', password: 'fifth horse' })
    const erin = await signIn(a, 'Erin', 'fifth horse')
    await as(a, erin, () => send(a, { type: 'CreateAlbum', opId: opId(), albumId: ERINS, name: 'Erin’s' }))
    await as(a, erin, () => a.json('POST', api.albumPeople(ERINS), { address: 'alice@b.test', access: 'view' }))
    await as(a, erin, () => a.json('POST', api.albumPeople(ERINS), { address: 'bob@b.test', access: 'view' }))
    await settle()
    const invite = (await b.json<AlbumList>('GET', api.albums)).invites![0]!
    assert.equal(invite.server, 'a.test')
    const bobsInvite = (await as(b, bob, () => b.json<AlbumList>('GET', api.albums))).invites!.find((i) => i.owner.name === 'Erin')!
    assert.equal((await as(b, bob, () => b.request('POST', `${api.invite(bobsInvite.id)}/decline`, { blockServer: true }))).status, 403, 'admins only')

    assert.equal((await b.request('POST', `${api.invite(invite.id)}/decline`, { blockServer: true })).status, 204)
    const settings = await b.json<FederationSettings>('GET', api.federationSettings)
    assert.deepEqual(settings.servers.filter((x) => x.blockedAt !== null).map((x) => x.host), ['a.test'])
    const { albums, invites } = await bobs()
    assert.equal(albums.size, 0, 'everything from it goes, for every account')
    assert.equal(invites.size, 0)
    await b.request('DELETE', `${api.blockedServers}/a.test`)
  })

  it('takes only so much from people elsewhere, and never the room kept for the owner', async () => {
    await a.request('DELETE', api.albumPerson(THIRD, (await aliceAlbum(THIRD)).sharedWith![0]!.id))
    await shareWith('bob@b.test', 'add', THIRD)
    await settle()
    const shareId = [...(await bobs()).albums.keys()][0]!
    const grant = (b.server.db.prepare('SELECT grant_id FROM remote_share WHERE id = ?').get(shareId) as { grant_id: string }).grant_id
    const tooLarge = await b.server.federation.request(`https://a.test${federation.uploads(grant)}`, 'POST', {
      files: [{ role: 'original', name: 'huge.mov', size: 5 * 1024 ** 3, checksum: mine.checksum }],
    })
    assert.equal(tooLarge.status, 413)
    assert.deepEqual({ ...((await tooLarge.json()) as object), error: undefined }, { error: undefined, limit: 'file', max: 4 * 1024 ** 3 }, 'naming the limit')

    // His own photo, under the id his rebuilt server gave it.
    const own = [...(await bobs()).assets.values()].find((x) => x.checksum === mine.checksum && !x.shared)!
    a.server.config.keepFreeBytes = Number.MAX_SAFE_INTEGER
    assert.deepEqual(await statuses(b, bob, { type: 'AddToAlbum', opId: opId(), albumId: shareId, assetIds: [own.id] }), ['applied'])
    await settle()
    assert.equal((await aliceAlbum(THIRD)).assetIds.length, 1, 'not while the owner’s disk is nearly full')
    assert.deepEqual(unsentContributions(b.server.db), [shareId], 'and kept to send again')
    delete a.server.config.keepFreeBytes
    b.server.jobs.enqueue('contribute', shareId)
    await settle()
    assert.equal((await aliceAlbum(THIRD)).assetIds.length, 2)
  })

  it('tells the account why the album’s server refused a photo of theirs, until they dismiss it', async () => {
    const shareId = [...(await bobs()).albums.keys()][0]!
    const photo = outside('b2.jpg')
    await makePhoto(b.server, photo, { tags: { DateTimeOriginal: '2026:05:05 10:00:00' }, color: { r: 40, g: 200, b: 200 } })
    const second = await as(b, bob, () => b.upload(photo, 'b2.jpg'))
    const limits = REMOTE_CONTRIBUTION_LIMITS as { maxItemsPerPerson: number }
    const was = limits.maxItemsPerPerson
    limits.maxItemsPerPerson = 1
    try {
      assert.deepEqual(await statuses(b, bob, { type: 'AddToAlbum', opId: opId(), albumId: shareId, assetIds: [second.id] }), ['applied'])
      await settle()
    } finally {
      limits.maxItemsPerPerson = was
    }
    assert.equal((await aliceAlbum(THIRD)).assetIds.length, 2)
    const album = (await bobs()).albums.get(shareId)!
    assert.ok(!album.assetIds.includes(second.id), 'out of the album on his devices')
    assert.equal(album.refused?.count, 1)
    assert.equal(album.refused?.reason, 'Alice’s server takes up to 1 photo from each person in an album')
    assert.ok((await bobs()).assets.has(second.id), 'and still in his library')

    // Added again, it is sent again, and the notice is gone while it goes.
    assert.deepEqual(await statuses(b, bob, { type: 'AddToAlbum', opId: opId(), albumId: shareId, assetIds: [second.id] }), ['applied'])
    assert.equal((await bobs()).albums.get(shareId)!.refused, undefined)
    await settle()
    assert.equal((await aliceAlbum(THIRD)).assetIds.length, 3)

    // Taken down to view only while one is on its way: Bob is told that too.
    const third = outside('b3.jpg')
    await makePhoto(b.server, third, { tags: { DateTimeOriginal: '2026:05:06 10:00:00' }, color: { r: 200, g: 40, b: 200 } })
    const late = await as(b, bob, () => b.upload(third, 'b3.jpg'))
    await statuses(b, bob, { type: 'AddToAlbum', opId: opId(), albumId: shareId, assetIds: [late.id] })
    b.server.db.prepare("UPDATE remote_share SET access = 'view' WHERE id = ?").run(shareId)
    await b.server.jobs.drain()
    assert.equal((await bobs()).albums.get(shareId)!.refused?.reason, 'Alice changed the album so you can only look at it')
    b.server.db.prepare("UPDATE remote_share SET access = 'add' WHERE id = ?").run(shareId)

    const dismissed = await as(b, bob, () => b.request('DELETE', api.albumRefused(shareId)))
    assert.equal(dismissed.status, 204)
    assert.equal((await bobs()).albums.get(shareId)!.refused, undefined)
    const carols = await as(b, bob, () => b.request('DELETE', api.albumRefused(ALBUM)))
    assert.equal(carols.status, 404, 'only an album of his own from elsewhere')
  })

  it('joins an album from its link on another server, as someone it is shared with, and from a link here', async () => {
    for (const [name, color] of [['porto1', 60], ['porto2', 160], ['porto3', 250]] as const) {
      await makePhoto(a.server, join(a.root, 'Alice', '2026', `${name}.jpg`), { tags: { DateTimeOriginal: `2026:06:0${name.at(-1)} 09:00:00` }, color: { r: 90, g: color, b: 40 } })
    }
    await a.settle()
    const ids = new Map([...(await a.assets()).values()].map((x) => [x.path.split('/').pop()!, x.id]))
    const [o1, o2, o3] = [ids.get('porto1.jpg')!, ids.get('porto2.jpg')!, ids.get('porto3.jpg')!]
    await send(a, { type: 'CreateAlbum', opId: opId(), albumId: PORTO, name: 'Porto' }, { type: 'AddToAlbum', opId: opId(), albumId: PORTO, assetIds: [o1, o3] })
    const link = await a.json<ShareLink>('POST', api.links, { albumId: PORTO, access: 'add', password: 'port wine' })
    assert.equal(link.url, `https://a.test/s/${link.token}`)
    const preview = (body: object) => as(b, bob, () => b.request('POST', api.joinPreview, body))
    const joinAs = (body: object) => as(b, bob, () => b.request('POST', api.join, body))

    const locked = (await (await preview({ link: link.url })).json()) as JoinPreview
    assert.deepEqual(locked, { server: 'a.test', passwordRequired: true, name: null, owner: null, access: null, count: null })
    assert.equal((await preview({ link: link.url, password: 'sherry' })).status, 403)
    const shown = (await (await preview({ link: link.url, password: 'port wine' })).json()) as JoinPreview
    assert.deepEqual(shown, { server: 'a.test', passwordRequired: true, name: 'Porto', owner: { name: 'Alice', address: 'alice@a.test' }, access: 'add', count: 2 })

    const unasked = await joinAs({ link: link.url })
    assert.equal(unasked.status, 401)
    assert.equal(((await unasked.json()) as { passwordRequired?: boolean }).passwordRequired, true)
    const joined = (await (await joinAs({ link: `${link.url}?from=messages`, password: 'port wine' })).json()) as AlbumV1
    assert.equal(joined.name, 'Porto')
    assert.equal(joined.access, 'add')
    await settle()
    const album = (await bobs()).albums.get(joined.id)!
    assert.equal(album.owner?.address, 'alice@a.test')
    assert.equal(album.assetIds.length, 2, 'its photos arrive with no invitation to answer')
    assert.equal((await bobs()).invites.size, 0)
    const member = (await aliceAlbum(PORTO)).sharedWith!.find((x) => x.address === 'bob@b.test')!
    assert.equal(member.access, 'add')
    assert.ok(!member.pending, 'accepted on Alice’s side too')

    // A link is a way in, not the membership: turned off, it lets no one else in, and Bob stays.
    await a.request('DELETE', api.link(link.id))
    assert.equal((await joinAs({ link: link.url, password: 'port wine' })).status, 404)
    await send(a, { type: 'AddToAlbum', opId: opId(), albumId: PORTO, assetIds: [o2] })
    await settle()
    assert.equal((await bobs()).albums.get(joined.id)!.assetIds.length, 3)

    // Only a link that gives what a member gets can be joined.
    const few = await a.json<ShareLink>('POST', api.links, { assetIds: [o2], access: 'view' })
    const fewRes = await preview({ link: few.url })
    assert.equal(fewRes.status, 403)
    assert.equal(((await fewRes.json()) as { error: string }).error, 'a link to a few photos can only be looked at')
    const noOriginals = await a.json<ShareLink>('POST', api.links, { albumId: PORTO, access: 'view', allowDownload: false })
    assert.equal((await preview({ link: noOriginals.url })).status, 403)
    const view = await a.json<ShareLink>('POST', api.links, { albumId: PORTO, access: 'view' })
    a.server.db.prepare('UPDATE share_grant SET expires_at = 1 WHERE id = ?').run(view.id)
    assert.equal((await preview({ link: view.url })).status, 410)
    a.server.db.prepare('UPDATE share_grant SET expires_at = NULL WHERE id = ?').run(view.id)
    assert.equal((await preview({ link: 'https://a.test/photos/123' })).status, 400)

    // Joining from a link that lets him only look leaves him able to add, as he could.
    assert.equal(((await (await joinAs({ link: view.url })).json()) as AlbumV1).access, 'add')

    // A link here: Fern joins Alice's album on the same server, and Alice can't join her own.
    await a.json('POST', api.users, { name: 'Fern', password: 'sixth horse' })
    const fern = await signIn(a, 'Fern', 'sixth horse')
    const ferns = await as(a, fern, () => a.json<AlbumV1>('POST', api.join, { link: view.url }))
    assert.equal(ferns.access, 'view')
    assert.ok((await as(a, fern, () => a.json<AlbumList>('GET', api.albums))).shared?.some((x) => x.id === PORTO))
    assert.equal((await a.request('POST', api.join, { link: view.url })).status, 409)

    // Off, or blocked, nothing is joined.
    await a.json('PUT', api.federationSettings, { enabled: false })
    const off = await preview({ link: view.url })
    assert.equal(off.status, 404)
    assert.equal(((await off.json()) as { error: string }).error, 'a.test doesn’t share albums with other servers')
    await a.json('PUT', api.federationSettings, { enabled: true })
    await b.json('POST', api.blockedServers, { server: 'a.test' })
    assert.equal((await preview({ link: view.url })).status, 403)
    await b.request('DELETE', `${api.blockedServers}/a.test`)
    await settle()
  })

  it('shares a whole library with someone on another server, who chooses whether it is in their Photos', async () => {
    await b.json('POST', api.users, { name: 'Gus', password: 'seventh horse' })
    const gus = await signIn(b, 'Gus', 'seventh horse')
    const name = (x: AssetV1) => x.path.split('/').pop()!
    /** Alice's own photos in her Photos, by file name, from a day on. */
    const alices = async (since: string) =>
      [...(await a.assets()).values()].filter((x) => !x.shared && !x.albumOnly && !x.archived && x.deletedAt === null && x.takenLocal >= since).map(name).sort()
    /** What Gus's devices hold of the libraries shared with him, having followed his feed from the start. */
    const guss = async () => {
      const partners = new Map<string, PartnerV1>()
      const photos = new Map<string, AssetV1>()
      for (const e of (await as(b, gus, () => b.feed())).events) {
        if (e.type === 'PartnerV1') partners.set(e.data.id, e.data)
        if (e.type === 'PartnerDeleteV1') partners.delete(e.data.id)
        if (e.type === 'AssetV1' && e.data.partner) photos.set(e.data.id, e.data)
        if (e.type === 'AssetDeleteV1') photos.delete(e.data.id)
      }
      return { partners, photos, names: [...photos.values()].map(name).sort() }
    }
    const gusLists = () => as(b, gus, () => b.json<PartnerList>('GET', api.partners))
    const june = await alices('2026-06-01')
    assert.ok(june.length >= 3)

    // An invitation first, which Gus answers.
    const shared = await a.json<PartnerV1>('POST', api.partners, { address: 'gus@b.test', since: '2026-06-01' })
    assert.deepEqual([shared.library, shared.person.address, shared.since, shared.pending], ['yours', 'gus@b.test', '2026-06-01', true])
    await settle()
    const invite = (await as(b, gus, () => b.json<AlbumList>('GET', api.albums))).invites!.find((i) => i.kind === 'library')!
    assert.deepEqual([invite.name, invite.owner.address, invite.server], ['Alice', 'alice@a.test', 'a.test'])
    assert.deepEqual((await gusLists()).theirs, [])
    assert.equal((await guss()).photos.size, 0)
    const accepted = await as(b, gus, () => b.json<PartnerV1>('POST', `${api.invite(invite.id)}/accept`))
    assert.deepEqual([accepted.library, accepted.person.address, accepted.inPhotos], ['theirs', 'alice@a.test', false])
    await settle()

    // Her photos from that day on reach his devices as a partner's, out of his Photos.
    let now = await guss()
    assert.deepEqual(now.names, june)
    const partner = [...now.partners.values()][0]!
    assert.deepEqual([partner.library, partner.libraryId, partner.since, partner.inPhotos], ['theirs', accepted.libraryId, '2026-06-01', false])
    assert.ok([...now.photos.values()].every((x) => x.albumOnly && x.shared && x.libraryId === partner.libraryId && !x.favorite))
    const library = (await gusLists()).theirs[0]!
    assert.deepEqual([library.count, library.person.name], [june.length, 'Alice'])
    assert.ok(!(await a.json<PartnerList>('GET', api.partners)).yours.find((p) => p.person.address === 'gus@b.test')!.pending, 'accepted on her side')
    const alice = library.person.id
    const page = await as(b, gus, () => b.json<TimelineBuckets>('GET', api.partnerBuckets(alice)))
    assert.deepEqual(page.buckets, [{ month: '2026-06', count: june.length }])
    const month = await as(b, gus, () => b.json<TimelineBucket>('GET', api.partnerBucket(alice, '2026-06')))
    assert.deepEqual(new Set(month.sharedBy), new Set(['Alice']))
    assert.deepEqual((await as(b, gus, () => b.json<TimelineBuckets>('GET', api.buckets))).buckets, [], 'not in his Photos')
    const thumb = await as(b, gus, () => b.request('GET', `/api/assets/${month.ids[0]}/thumbnail`))
    assert.equal(thumb.status, 200)
    assert.equal(thumb.headers.get('content-type'), 'image/webp')

    // In his Photos, they are in his timeline and search, and his devices hear so.
    assert.equal((await as(b, gus, () => b.json<PartnerV1>('PUT', api.partnerView(alice), { inPhotos: true }))).inPhotos, true)
    assert.deepEqual((await as(b, gus, () => b.json<TimelineBuckets>('GET', api.buckets))).buckets, [{ month: '2026-06', count: june.length }])
    const found = await as(b, gus, () => b.json<SearchResults>('GET', `${api.search}?q=porto`))
    assert.deepEqual(found.assets.map(name).sort(), june.filter((n) => n.includes('porto')))
    assert.ok(found.assets.every((x) => x.partner && !x.albumOnly))
    const first = name(found.assets[0]!)
    const described = [...(await a.assets()).values()].find((x) => name(x) === first)!
    await send(a, { type: 'SetDescription', opId: opId(), assetId: described.id, value: 'Ribeira at dusk' })
    await settle()
    const ribeira = await as(b, gus, () => b.json<SearchResults>('GET', `${api.search}?q=ribeira`))
    assert.deepEqual(ribeira.assets.map(name), [first], 'found by what she wrote after it was sent')
    assert.equal((await as(b, gus, () => b.json<MapPoints>('GET', api.map))).ids.length, 0, 'none of them says where it was taken')
    assert.ok([...(await guss()).photos.values()].every((x) => !x.albumOnly))

    // She shares from an earlier day, and archives one: his devices follow.
    const onA = (await a.json<PartnerList>('GET', api.partners)).yours.find((p) => p.person.address === 'gus@b.test')!.person.id
    assert.equal((await a.json<PartnerV1>('PUT', api.partner(onA), { since: '2026-05-01' })).since, '2026-05-01')
    const porto2 = [...(await a.assets()).values()].find((x) => name(x) === 'porto2.jpg')!
    await send(a, { type: 'SetArchived', opId: opId(), assetId: porto2.id, value: true })
    await settle()
    now = await guss()
    assert.deepEqual(now.names, await alices('2026-05-01'))
    assert.ok(!now.names.includes('porto2.jpg'))
    assert.equal([...now.partners.values()][0]!.since, '2026-05-01')
    await send(a, { type: 'SetArchived', opId: opId(), assetId: porto2.id, value: false })
    await settle()

    // He saves one into his own library.
    const one = [...(await guss()).photos.values()].find((x) => name(x) === 'porto1.jpg')!
    const saved = await as(b, gus, () => b.json<SavedAsset>('POST', api.saveAsset(one.id)))
    assert.equal(saved.already, false)
    await b.settle()
    assert.equal((await as(b, gus, () => b.assets())).get(saved.assetId)?.checksum, one.checksum)

    // Both folders say so, and either database rebuilt reads it back: the grant keeps its id.
    const grant = a.server.db.prepare('SELECT id FROM remote_partner').get() as { id: string }
    const alicesFile = JSON.parse(readFileSync(join(a.root, '.imagery', 'partners', 'Alice.json'), 'utf8')) as { remote: { address: string; grant: string; since: string }[] }
    assert.deepEqual(alicesFile.remote.map((r) => [r.address, r.grant, r.since]), [['gus@b.test', grant.id, '2026-05-01']])
    const gusFile = JSON.parse(readFileSync(join(b.root, '.imagery', 'remote', 'Gus.json'), 'utf8')) as {
      shares: { kind?: string; grant: string; inPhotos?: boolean; since?: string }[]
    }
    assert.deepEqual(gusFile.shares.map((s) => [s.kind, s.grant, s.inPhotos, s.since]), [['library', grant.id, true, '2026-05-01']])
    a.server.db.transaction(() => {
      a.server.db.prepare('DELETE FROM remote_partner').run()
      a.server.db.prepare("DELETE FROM job WHERE kind = 'partners'").run()
    })()
    importPartnersFiles(a.server.db, a.root, a.server.library.libraries())
    assert.deepEqual(a.server.db.prepare('SELECT id, since, accepted_at IS NOT NULL AS accepted FROM remote_partner').get(), { id: grant.id, since: '2026-05-01', accepted: 1 })
    b.server.db.transaction(() => {
      b.server.db.prepare("DELETE FROM remote_share WHERE kind = 'library'").run()
      b.server.db.prepare("DELETE FROM job WHERE kind = 'remote'").run()
    })()
    importRemoteFiles(b.server.db, b.root, b.server.library.libraries())
    await settle()
    now = await guss()
    assert.deepEqual(now.names, await alices('2026-05-01'))
    assert.ok([...now.photos.values()].every((x) => !x.albumOnly), 'still in his Photos')

    // He stops seeing it, and her server hears.
    const hers = (await gusLists()).theirs[0]!.person.id
    await as(b, gus, () => b.request('DELETE', api.partnerView(hers)))
    await settle()
    now = await guss()
    assert.deepEqual([now.partners.size, now.photos.size], [0, 0])
    assert.ok(!(await a.json<PartnerList>('GET', api.partners)).yours.some((p) => p.person.address === 'gus@b.test'))

    // Bob, accepted before, has it at once; she stops sharing, and it leaves him.
    const toBob = await a.json<PartnerV1>('POST', api.partners, { address: 'bob@b.test', since: null })
    await settle()
    assert.deepEqual((await as(b, bob, () => b.json<PartnerList>('GET', api.partners))).theirs.map((p) => [p.person.address, p.count]), [
      ['alice@a.test', (await alices('0000')).length],
    ])
    await a.request('DELETE', api.partner(toBob.person.id))
    await settle()
    assert.deepEqual((await as(b, bob, () => b.json<PartnerList>('GET', api.partners))).theirs, [])

    // A blocked server's people lose it without a word, and its server lets it go.
    await a.json<PartnerV1>('POST', api.partners, { address: 'bob@b.test', since: null })
    await settle()
    assert.equal((await as(b, bob, () => b.json<PartnerList>('GET', api.partners))).theirs.length, 1)
    await a.json('POST', api.blockedServers, { server: 'b.test' })
    assert.deepEqual((await a.json<PartnerList>('GET', api.partners)).yours.filter((p) => p.person.address?.endsWith('@b.test')), [])
    assert.equal(outbox(a, 'https://b.test'), 0, 'not told')
    for (const id of acceptedShares(b.server.db)) b.server.jobs.enqueue('pull', id)
    await settle()
    assert.deepEqual((await as(b, bob, () => b.json<PartnerList>('GET', api.partners))).theirs, [])
    await a.request('DELETE', `${api.blockedServers}/b.test`)

    // An address here is an account here.
    const fern = await a.json<PartnerV1>('POST', api.partners, { address: 'fern@a.test', since: null })
    assert.deepEqual([fern.person.name, fern.pending], ['Fern', undefined])
    await a.request('DELETE', api.partner(fern.person.id))
    await settle()
  })

  // What Bob's server sends Alice's for the next hour waits too.
  it('asks a server that sends too many invitations in an hour to wait', async () => {
    let res: Response | null = null
    const statuses: number[] = []
    for (let i = 0; i <= 60 && res?.status !== 429; i++) {
      await res?.body?.cancel()
      res = await b.server.federation.request(`https://a.test${federation.invites}`, 'POST', {})
      statuses.push(res.status)
    }
    assert.equal(res!.status, 429)
    assert.ok(Number(res!.headers.get('retry-after')) > 0)
    assert.deepEqual(new Set(statuses.slice(0, -1)), new Set([400]), 'each one before it checked and read')
  })

  // After everything else Alice's server sends: Bob's server finds a new key within a minute, and a
  // request signed with it before then waits for the outbox to send it again.
  it('replaces its key at once for an admin, listing only the new one', async () => {
    const keys = async () => ((await (await a.server.app.request(federation.keys)).json()) as KeySet).keys.map((k) => k.kid)
    const [before] = await keys()
    const made = (await a.json<FederationSettings>('GET', api.federationSettings)).keyCreatedAt!
    const after = await a.json<FederationSettings>('POST', api.federationKey)
    assert.ok(after.keyCreatedAt! >= made)
    const now = await keys()
    assert.equal(now.length, 1)
    assert.notEqual(now[0], before)
    assert.equal(now[0], `https://a.test#${a.server.federation.key.id}`, 'and signs with it')
    const dana = await signIn(a, 'Dana', 'fourth horse')
    assert.equal((await as(a, dana, () => a.request('POST', api.federationKey))).status, 403, 'admins only')
  })

})
