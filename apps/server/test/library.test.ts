import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { api, type CreateUploadResponse, type LibraryStatus, type TimelineBucket, type TimelineBuckets, type UploadCheckResponse } from '@imagery/contracts'
import { sha256File } from '../src/library/hash.ts'
import { type Harness, harness, makePhoto, makeVideo, outside } from './helpers.ts'

const TOKYO_NEW_YEAR = { DateTimeOriginal: '2026:12:01 01:00:00', OffsetTimeOriginal: '+09:00' }

describe('uploads', () => {
  let h: Harness
  before(async () => {
    h = await harness()
  })
  after(() => h.close())

  it('files a photo by the local date where it was taken', async () => {
    const src = await makePhoto(h.server, outside('IMG_0001.jpg'), { tags: TOKYO_NEW_YEAR })
    const asset = await h.upload(src, 'IMG_0001.jpg')
    assert.equal(asset.path, 'Alice/2026/2026-12/IMG_0001.jpg')
    assert.ok(existsSync(join(h.root, 'Alice', '2026', '2026-12', 'IMG_0001.jpg')))

    await h.server.jobs.drain()
    const synced = (await h.assets()).get(asset.id)!
    assert.equal(synced.takenLocal, '2026-12-01T01:00:00')
    assert.equal(synced.takenOffset, 540)
    assert.equal(synced.width, 300)
    assert.equal(synced.height, 200)
    assert.ok(synced.thumbhash)
  })

  it('keeps one asset when the same photo is uploaded twice', async () => {
    const src = await makePhoto(h.server, outside('IMG_0002.jpg'), { color: { r: 1, g: 2, b: 3 } })
    const first = await h.upload(src, 'IMG_0002.jpg')
    const second = await h.upload(src, 'IMG_0002.jpg')
    assert.equal(second.id, first.id)
    const check = await h.json<UploadCheckResponse>('POST', api.uploadCheck, { checksums: [await sha256File(src)] })
    assert.equal(check.results[0]!.status, 'present')
  })

  it('numbers a clash instead of overwriting', async () => {
    const a = await makePhoto(h.server, outside('IMG_0003.jpg'), { color: { r: 10, g: 0, b: 0 }, tags: TOKYO_NEW_YEAR })
    const b = await makePhoto(h.server, outside('IMG_0003.jpg'), { color: { r: 0, g: 10, b: 0 }, tags: TOKYO_NEW_YEAR })
    assert.equal((await h.upload(a, 'IMG_0003.jpg')).path, 'Alice/2026/2026-12/IMG_0003.jpg')
    assert.equal((await h.upload(b, 'IMG_0003.jpg')).path, 'Alice/2026/2026-12/IMG_0003 (2).jpg')
  })

  it("dates a file with no date of its own by the device's clock", async () => {
    const src = await makePhoto(h.server, outside('photo.jpg'), { color: { r: 3, g: 3, b: 3 } })
    const asset = await h.upload(src, 'photo.jpg', [], { takenAt: Date.UTC(2025, 6, 4, 23, 30), takenOffset: -240 })
    assert.equal(asset.path, 'Alice/2025/2025-07/photo.jpg')
    await h.server.jobs.drain()
    assert.equal((await h.assets()).get(asset.id)!.takenLocal, '2025-07-04T19:30:00')
  })

  it("dates a browser's file with no date of its own by when it was last modified, after a date in its name", async () => {
    const plain = await makePhoto(h.server, outside('scan.jpg'), { color: { r: 4, g: 4, b: 4 } })
    const modified = { modifiedAt: Date.UTC(2019, 2, 10, 12, 0), modifiedOffset: 60 }
    const asset = await h.upload(plain, 'scan.jpg', [], modified)
    assert.equal(asset.path, 'Alice/2019/2019-03/scan.jpg')
    await h.server.jobs.drain()
    assert.equal((await h.assets()).get(asset.id)!.takenLocal, '2019-03-10T13:00:00')
    const named = await makePhoto(h.server, outside('IMG_20210805_101500.jpg'), { color: { r: 5, g: 5, b: 5 } })
    assert.equal((await h.upload(named, 'IMG_20210805_101500.jpg', [], modified)).path, 'Alice/2021/2021-08/IMG_20210805_101500.jpg')
  })

  it('gives up an upload left unfinished for a week, parts and all', async () => {
    const created = await h.json<CreateUploadResponse>('POST', api.uploads, {
      files: [{ role: 'original', name: 'left.jpg', size: 10, checksum: 'a'.repeat(64) }],
    })
    assert.equal(created.status, 'upload')
    if (created.status !== 'upload') return
    assert.equal((await h.request('PUT', `${api.uploads}/${created.uploadId}/files/0/parts/0`, new Uint8Array(10))).status, 204)
    assert.equal(h.server.uploads.sweep(Date.now() + 6 * 24 * 60 * 60_000), 0)
    assert.equal(h.server.uploads.sweep(Date.now() + 8 * 24 * 60 * 60_000), 1)
    assert.ok(!existsSync(join(h.server.config.dataDir, 'uploads', created.uploadId)))
    assert.equal((await h.request('POST', `${api.uploads}/${created.uploadId}/complete`)).status, 404)
  })

  it("keeps a Live Photo's still and video together under one name", async () => {
    const still = await makePhoto(h.server, outside('IMG_0004.jpg'), { color: { r: 9, g: 9, b: 9 }, tags: TOKYO_NEW_YEAR })
    const motion = makeVideo(outside('IMG_0004.mov'))
    const asset = await h.upload(still, 'IMG_0004.jpg', [{ role: 'paired_video', abs: motion, name: 'IMG_0004.mov' }])
    assert.equal(asset.kind, 'live')
    assert.ok(existsSync(join(h.root, 'Alice', '2026', '2026-12', 'IMG_0004.mov')))
    await h.settle()
    assert.equal((await h.assets()).get(asset.id)!.kind, 'live')
  })

  it('serves thumbnails, previews and originals', async () => {
    const [asset] = [...(await h.assets()).values()]
    const thumb = await h.request('GET', api.thumbnail(asset!.id))
    assert.equal(thumb.status, 200)
    assert.equal(thumb.headers.get('content-type'), 'image/webp')
    const range = await h.server.app.request(api.original(asset!.id), {
      headers: { authorization: `Bearer ${h.token}`, range: 'bytes=0-9' },
    })
    assert.equal(range.status, 206)
    assert.equal((await range.arrayBuffer()).byteLength, 10)
  })

  it('refuses everything without a session', async () => {
    const res = await h.server.app.request(api.buckets)
    assert.equal(res.status, 401)
  })

  it('describes its API as OpenAPI, to anyone', async () => {
    const res = await h.server.app.request('/api/openapi.json')
    assert.equal(res.status, 200)
    const doc = (await res.json()) as { openapi: string; paths: Record<string, unknown> }
    assert.equal(doc.openapi, '3.1.0')
    assert.ok(doc.paths[api.ops])
    assert.ok(doc.paths['/api/uploads/{id}/complete'])
  })
})

describe('the folder is the library', () => {
  let h: Harness
  before(async () => {
    h = await harness()
  })
  after(() => h.close())

  const assetAt = async (path: string) => [...(await h.assets()).values()].find((a) => a.path === path)

  it('picks up a file dropped into an account folder', async () => {
    await makePhoto(h.server, join(h.root, 'Alice', 'Old camera', 'DSC_0001.jpg'), {
      tags: { DateTimeOriginal: '2019:08:10 14:00:00' },
    })
    await h.settle()
    const asset = await assetAt('Alice/Old camera/DSC_0001.jpg')
    assert.ok(asset)
    assert.equal(asset.takenLocal, '2019-08-10T14:00:00')
    assert.equal(asset.takenOffset, null)
  })

  it('dates a scan with no date of its own by its folder', async () => {
    await makePhoto(h.server, join(h.root, 'Alice', 'Scans', '1998-07', 'scan1.jpg'), { color: { r: 5, g: 5, b: 5 } })
    await h.settle()
    const asset = await assetAt('Alice/Scans/1998-07/scan1.jpg')
    assert.equal(asset?.takenLocal, '1998-07-01T00:00:00')
    assert.equal(asset?.takenPrecision, 'month')
  })

  it('keeps the id of a file edited in place, and remembers what it was', async () => {
    const abs = join(h.root, 'Alice', 'Old camera', 'DSC_0001.jpg')
    const before = (await assetAt('Alice/Old camera/DSC_0001.jpg'))!
    await makePhoto(h.server, abs, { color: { r: 20, g: 200, b: 20 }, tags: { DateTimeOriginal: '2019:08:10 14:00:00' } })
    await h.settle()
    const after = (await assetAt('Alice/Old camera/DSC_0001.jpg'))!
    assert.equal(after.id, before.id)
    assert.notEqual(after.checksum, before.checksum)
    assert.deepEqual(after.checksums, [before.checksum, after.checksum])
    const check = await h.json<UploadCheckResponse>('POST', api.uploadCheck, { checksums: [before.checksum] })
    assert.equal(check.results[0]!.status, 'present')
  })

  it('follows a move, and brings a sidecar left behind along', async () => {
    const before = (await assetAt('Alice/Old camera/DSC_0001.jpg'))!
    writeFileSync(join(h.root, 'Alice', 'Old camera', 'DSC_0001.jpg.xmp'), '<x:xmpmeta xmlns:x="adobe:ns:meta/"></x:xmpmeta>')
    await h.settle()
    renameSync(join(h.root, 'Alice', 'Old camera', 'DSC_0001.jpg'), join(h.root, 'Alice', 'DSC_0001.jpg'))
    await h.settle()
    const moved = (await assetAt('Alice/DSC_0001.jpg'))!
    assert.equal(moved.id, before.id)
    assert.ok(existsSync(join(h.root, 'Alice', 'DSC_0001.jpg.xmp')))
    assert.ok(!existsSync(join(h.root, 'Alice', 'Old camera', 'DSC_0001.jpg.xmp')))
  })

  it('reads a sidecar written by another program', async () => {
    const xmp = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
      <rdf:Description xmlns:exif="http://ns.adobe.com/exif/1.0/" xmlns:xmp="http://ns.adobe.com/xap/1.0/"
        exif:DateTimeOriginal="2020-02-02T10:00:00+01:00" xmp:Rating="4"/></rdf:RDF></x:xmpmeta>`
    const abs = join(h.root, 'Alice', 'DSC_0001.jpg.xmp')
    writeFileSync(abs, xmp)
    const later = new Date(Date.now() + 5000)
    utimesSync(abs, later, later)
    await h.settle()
    const asset = (await assetAt('Alice/DSC_0001.jpg'))!
    assert.equal(asset.takenLocal, '2020-02-02T10:00:00')
    assert.equal(asset.takenOffset, 60)
  })

  it('pairs a Live Photo found on disk, whichever half arrived first', async () => {
    makeVideo(join(h.root, 'Alice', 'Phone', 'IMG_0100.mov'))
    await h.settle()
    assert.equal((await assetAt('Alice/Phone/IMG_0100.mov'))?.kind, 'video')
    await makePhoto(h.server, join(h.root, 'Alice', 'Phone', 'IMG_0100.jpg'), { color: { r: 7, g: 70, b: 170 } })
    await h.settle()
    assert.equal(await assetAt('Alice/Phone/IMG_0100.mov'), undefined)
    assert.equal((await assetAt('Alice/Phone/IMG_0100.jpg'))?.kind, 'live')
  })

  it('ignores files outside any account, and says how many', async () => {
    await makePhoto(h.server, join(h.root, 'stray.jpg'))
    await h.settle()
    assert.equal(await assetAt('stray.jpg'), undefined)
    const status = await h.json<LibraryStatus>('GET', api.libraryStatus)
    assert.equal(status.unassignedFiles, 1)
  })

  it('trashes a file deleted outside Imagery once the grace period is over', async () => {
    const target = (await assetAt('Alice/Scans/1998-07/scan1.jpg'))!
    rmSync(join(h.root, 'Alice', 'Scans', '1998-07', 'scan1.jpg'))
    await h.settle()
    const asset = (await h.assets()).get(target.id)!
    assert.ok(asset.deletedAt)
    const buckets = await h.json<TimelineBuckets>('GET', api.buckets)
    assert.ok(!buckets.buckets.some((b) => b.month === '1998-07'))
  })

  it('comes back when a file deleted outside returns', async () => {
    const target = [...(await h.assets()).values()].find((a) => a.path === 'Alice/Scans/1998-07/scan1.jpg')!
    await makePhoto(h.server, join(h.root, 'Alice', 'Scans', '1998-07', 'scan1.jpg'), { color: { r: 5, g: 5, b: 5 } })
    await h.settle()
    assert.equal((await h.assets()).get(target.id)!.deletedAt, null)
  })
})

describe('safety', () => {
  let h: Harness
  before(async () => {
    h = await harness()
  })
  after(() => h.close())

  it('trashes nothing when much of the library vanishes at once, until confirmed', async () => {
    for (let i = 0; i < 6; i++) {
      await makePhoto(h.server, join(h.root, 'Alice', 'Card', `DSC_00${i}.jpg`), { color: { r: i * 30, g: 0, b: 0 } })
    }
    await h.settle()
    assert.equal((await h.assets()).size, 6)
    rmSync(join(h.root, 'Alice', 'Card'), { recursive: true })
    await h.settle()
    const status = await h.json<LibraryStatus>('GET', api.libraryStatus)
    assert.equal(status.state, 'needs_confirmation')
    assert.equal(status.waitingToTrash, 6)
    assert.ok([...(await h.assets()).values()].every((a) => a.deletedAt === null))

    await h.request('POST', api.confirmMissing)
    assert.ok([...(await h.assets()).values()].every((a) => a.deletedAt !== null))
    assert.equal((await h.json<LibraryStatus>('GET', api.libraryStatus)).state, 'online')
  })

  it('changes nothing while the library folder is offline', async () => {
    await makePhoto(h.server, join(h.root, 'Alice', 'keep.jpg'), { color: { r: 0, g: 0, b: 99 } })
    await h.settle()
    const marker = join(h.root, '.imagery', 'library.json')
    renameSync(marker, `${marker}.away`)
    rmSync(join(h.root, 'Alice', 'keep.jpg'))
    await h.settle()
    assert.equal((await h.json<LibraryStatus>('GET', api.libraryStatus)).state, 'offline')
    renameSync(`${marker}.away`, marker)
    await makePhoto(h.server, join(h.root, 'Alice', 'keep.jpg'), { color: { r: 0, g: 0, b: 99 } })
    await h.settle()
    const keep = [...(await h.assets()).values()].find((a) => a.path === 'Alice/keep.jpg')
    assert.equal(keep?.deletedAt, null)
  })
})

describe('sync feed and timeline', () => {
  let h: Harness
  before(async () => {
    h = await harness()
  })
  after(() => h.close())

  it('resumes from its cursor with only what changed since', async () => {
    await makePhoto(h.server, join(h.root, 'Alice', 'a.jpg'), { tags: TOKYO_NEW_YEAR })
    await h.settle()
    const first = await h.feed()
    assert.equal(first.events.filter((e) => e.type === 'AssetV1').length, 1)

    const quiet = await h.feed(first.cursor)
    assert.equal(quiet.events.filter((e) => e.type === 'AssetV1').length, 0)

    await makePhoto(h.server, join(h.root, 'Alice', 'b.jpg'), { color: { r: 1, g: 1, b: 1 }, tags: TOKYO_NEW_YEAR })
    await h.settle()
    const next = await h.feed(first.cursor)
    const assets = next.events.filter((e) => e.type === 'AssetV1')
    assert.equal(assets.length, 1)
    assert.equal(assets[0]!.type === 'AssetV1' && assets[0]!.data.path, 'Alice/b.jpg')
  })

  it('groups the timeline by the local month taken', async () => {
    const { buckets } = await h.json<TimelineBuckets>('GET', api.buckets)
    assert.deepEqual(buckets, [{ month: '2026-12', count: 2 }])
    const bucket = await h.json<TimelineBucket>('GET', api.bucket('2026-12'))
    assert.equal(bucket.ids.length, 2)
    assert.deepEqual(bucket.ratios, [1.5, 1.5])
  })

  it("shows another account none of this one's photos", async () => {
    await h.json('POST', api.users, { name: 'Bob', password: 'another horse' })
    const bob = await h.server.app.request(api.login, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Bob', password: 'another horse' }),
    })
    const { token } = (await bob.json()) as { token: string }
    const res = await h.server.app.request(api.buckets, { headers: { authorization: `Bearer ${token}` } })
    assert.deepEqual(await res.json(), { buckets: [] })
    assert.ok(existsSync(join(h.root, 'Bob')))
  })
})

describe('watching', () => {
  let h: Harness
  before(async () => {
    h = await harness({ settleMs: 200 })
    await h.server.library.watch()
  })
  after(() => h.close())

  it('picks up a file dropped in while the server runs, with no rescan', async () => {
    await makePhoto(h.server, join(h.root, 'Alice', 'Dropped', 'IMG_20250101_120000.jpg'))
    const deadline = Date.now() + 10_000
    let found = false
    while (!found && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100))
      await h.server.library.settled()
      await h.server.jobs.drain()
      found = [...(await h.assets()).values()].some((a) => a.path === 'Alice/Dropped/IMG_20250101_120000.jpg')
    }
    assert.ok(found)
  })
})

describe('iPhone photos', () => {
  let h: Harness
  before(async () => {
    h = await harness()
  })
  after(() => h.close())

  const hasHeifEnc = (() => {
    try {
      execFileSync('heif-enc', ['--version'], { stdio: 'ignore' })
      return true
    } catch {
      return false
    }
  })()

  it('draws thumbnails for HEVC-coded HEIC, which sharp alone cannot decode', { skip: !hasHeifEnc && 'needs heif-enc' }, async () => {
    const jpg = await makePhoto(h.server, outside('src.jpg'), { width: 600, height: 400, color: { r: 30, g: 120, b: 200 } })
    execFileSync('heif-enc', ['-q', '70', jpg, '-o', join(h.root, 'Alice', 'IMG_5000.HEIC')], { stdio: 'ignore' })
    await h.settle()
    const asset = [...(await h.assets()).values()].find((a) => a.path === 'Alice/IMG_5000.HEIC')!
    assert.ok(asset.thumbhash)
    assert.equal(asset.width, 600)
    assert.equal(asset.height, 400)
    assert.equal((await h.request('GET', api.thumbnail(asset.id))).status, 200)
  })
})
