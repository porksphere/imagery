import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { type AlbumDetail, type AlbumList, type AlbumV1, api, type ApplyOpsResponse, type AssetV1, type Op } from '@imagery/contracts'
import { type Harness, harness, makePhoto } from './helpers.ts'

let next = 0
const opId = () => `op-${Date.now()}-${next++}`
const LISBON = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b'
const PORTO = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c'

describe('albums are kept in the database and in readable files beside the library', () => {
  let h: Harness
  const at = async (path: string) => [...(await h.assets()).values()].find((a) => a.path === path) as AssetV1
  const send = (...ops: Op[]) => h.json<ApplyOpsResponse>('POST', api.ops, { ops })
  const albums = async () => {
    const map = new Map<string, AlbumV1>()
    for (const e of (await h.feed()).events) {
      if (e.type === 'AlbumV1') map.set(e.data.id, e.data)
      if (e.type === 'AlbumDeleteV1') map.delete(e.data.id)
    }
    return map
  }
  const file = (name: string) => JSON.parse(readFileSync(join(h.root, '.imagery', 'albums', 'Alice', name), 'utf8')) as {
    id: string
    name: string
    cover: string | null
    photos: string[]
  }

  before(async () => {
    h = await harness()
    await makePhoto(h.server, join(h.root, 'Alice', '2026', 'a.jpg'), { tags: { DateTimeOriginal: '2026:03:01 09:00:00' } })
    await makePhoto(h.server, join(h.root, 'Alice', '2026', 'b.jpg'), { tags: { DateTimeOriginal: '2026:03:02 09:00:00' }, color: { r: 10, g: 200, b: 40 } })
    await makePhoto(h.server, join(h.root, 'Alice', '2026', 'c.jpg'), { tags: { DateTimeOriginal: '2026:03:03 09:00:00' }, color: { r: 10, g: 20, b: 240 } })
    await h.settle()
  })
  after(() => h.close())

  it('makes an album, sends it through the feed and writes its file', async () => {
    const a = await at('Alice/2026/a.jpg')
    const b = await at('Alice/2026/b.jpg')
    const result = await send(
      { type: 'CreateAlbum', opId: opId(), albumId: LISBON, name: 'Lisbon 2026' },
      { type: 'AddToAlbum', opId: opId(), albumId: LISBON, assetIds: [b.id, a.id] },
      { type: 'AddToAlbum', opId: opId(), albumId: LISBON, assetIds: [a.id] },
    )
    assert.deepEqual(
      result.results.map((r) => r.status),
      ['applied', 'applied', 'applied'],
    )
    const album = (await albums()).get(LISBON)!
    assert.equal(album.name, 'Lisbon 2026')
    assert.deepEqual(album.assetIds, [b.id, a.id])

    await h.server.jobs.drain()
    const written = file('Lisbon 2026.json')
    assert.equal(written.id, LISBON)
    assert.deepEqual(written.photos, ['Alice/2026/b.jpg', 'Alice/2026/a.jpg'])
  })

  it('lists albums with a count and a cover, and shows one newest first', async () => {
    const list = await h.json<AlbumList>('GET', api.albums)
    const lisbon = list.albums.find((x) => x.id === LISBON)!
    assert.equal(lisbon.count, 2)
    assert.equal(lisbon.coverId, (await at('Alice/2026/b.jpg')).id)
    const detail = await h.json<AlbumDetail>('GET', api.album(LISBON))
    assert.deepEqual(
      detail.assets.map((x) => x.path),
      ['Alice/2026/b.jpg', 'Alice/2026/a.jpg'],
    )
    assert.equal((await h.request('GET', api.album('0190a1b2-0000-7000-8000-000000000000'))).status, 404)
  })

  it('renames the file with the album, and keeps a second album of the same name apart', async () => {
    await send({ type: 'RenameAlbum', opId: opId(), albumId: LISBON, name: 'Lisbon: spring' })
    await send({ type: 'CreateAlbum', opId: opId(), albumId: PORTO, name: 'Lisbon: spring' })
    await h.server.jobs.drain()
    assert.equal(existsSync(join(h.root, '.imagery', 'albums', 'Alice', 'Lisbon 2026.json')), false)
    assert.equal(file('Lisbon_ spring.json').id, LISBON)
    assert.equal(file('Lisbon_ spring (2).json').id, PORTO)
    assert.equal((await albums()).get(LISBON)!.name, 'Lisbon: spring')
  })

  it('takes photos out, and clears a cover that was taken out', async () => {
    const a = await at('Alice/2026/a.jpg')
    await send({ type: 'SetAlbumCover', opId: opId(), albumId: LISBON, assetId: a.id })
    await h.server.jobs.drain()
    assert.equal(file('Lisbon_ spring.json').cover, 'Alice/2026/a.jpg')
    await send({ type: 'RemoveFromAlbum', opId: opId(), albumId: LISBON, assetIds: [a.id] })
    await h.server.jobs.drain()
    assert.deepEqual(file('Lisbon_ spring.json').photos, ['Alice/2026/b.jpg'])
    assert.equal(file('Lisbon_ spring.json').cover, null)
    assert.equal((await albums()).get(LISBON)!.coverId, null)
  })

  it('refuses a photo it cannot see, an album that is not there, and a cover from outside', async () => {
    const c = await at('Alice/2026/c.jpg')
    const result = await send(
      { type: 'AddToAlbum', opId: opId(), albumId: LISBON, assetIds: ['nope'] },
      { type: 'AddToAlbum', opId: opId(), albumId: '0190a1b2-0000-7000-8000-000000000000', assetIds: [c.id] },
      { type: 'SetAlbumCover', opId: opId(), albumId: LISBON, assetId: c.id },
    )
    assert.deepEqual(
      result.results.map((r) => r.status),
      ['rejected', 'rejected', 'rejected'],
    )
  })

  it('follows a photo moved by hand', async () => {
    const b = await at('Alice/2026/b.jpg')
    mkdirSync(join(h.root, 'Alice', '2026', 'Trip'), { recursive: true })
    renameSync(join(h.root, 'Alice', '2026', 'b.jpg'), join(h.root, 'Alice', '2026', 'Trip', 'b.jpg'))
    await h.settle()
    assert.equal((await at('Alice/2026/Trip/b.jpg')).id, b.id)
    assert.deepEqual((await albums()).get(LISBON)!.assetIds, [b.id])
    assert.deepEqual(file('Lisbon_ spring.json').photos, ['Alice/2026/Trip/b.jpg'])
  })

  it('leaves a trashed photo out of the file, and drops it from the album once it is gone for good', async () => {
    const c = await at('Alice/2026/c.jpg')
    await send({ type: 'AddToAlbum', opId: opId(), albumId: LISBON, assetIds: [c.id] })
    await send({ type: 'SetTrashed', opId: opId(), assetId: c.id, value: true })
    await h.server.jobs.drain()
    assert.deepEqual(file('Lisbon_ spring.json').photos, ['Alice/2026/Trip/b.jpg'])
    assert.ok((await albums()).get(LISBON)!.assetIds.includes(c.id))

    const { cursor } = await h.feed()
    h.server.library.purgeTrash(Date.now() + 31 * 24 * 60 * 60_000)
    await h.server.jobs.drain()
    const later = (await h.feed(cursor)).events.find((e) => e.type === 'AlbumV1' && e.data.id === LISBON)
    assert.ok(later && later.type === 'AlbumV1' && !later.data.assetIds.includes(c.id))
  })

  it('deletes an album and its file, and leaves its photos', async () => {
    await send({ type: 'DeleteAlbum', opId: opId(), albumId: PORTO })
    await h.server.jobs.drain()
    assert.equal((await albums()).has(PORTO), false)
    assert.equal(existsSync(join(h.root, '.imagery', 'albums', 'Alice', 'Lisbon_ spring (2).json')), false)
    assert.ok(await at('Alice/2026/a.jpg'))
  })

  it('gets its albums back from the folder when the database is lost', async () => {
    const a = await at('Alice/2026/a.jpg')
    await send({ type: 'AddToAlbum', opId: opId(), albumId: LISBON, assetIds: [a.id] })
    await send({ type: 'SetAlbumCover', opId: opId(), albumId: LISBON, assetId: a.id })
    await h.server.jobs.drain()
    await h.rebuild()
    const album = (await albums()).get(LISBON)!
    assert.equal(album.name, 'Lisbon: spring')
    const rebuilt = await h.assets()
    const paths = album.assetIds.map((id) => rebuilt.get(id)!.path)
    assert.deepEqual(paths, ['Alice/2026/Trip/b.jpg', 'Alice/2026/a.jpg'])
    assert.equal(rebuilt.get(album.coverId!)!.path, 'Alice/2026/a.jpg')
  })
})
