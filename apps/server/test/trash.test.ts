import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { api, type ApplyOpsResponse, type AssetV1, type Op, type TimelineBucket, type UploadCheckResponse } from '@imagery/contracts'
import { sha256File } from '../src/library/hash.ts'
import { TRASH_DAYS, TRASH_DIR } from '../src/library/library.ts'
import { type Harness, harness, makePhoto, makeVideo, outside } from './helpers.ts'

let next = 0
const opId = () => `trash-${Date.now()}-${next++}`

describe("Imagery's trash", () => {
  let h: Harness
  const send = (...ops: Op[]) => h.json<ApplyOpsResponse>('POST', api.ops, { ops })
  const byPath = async (path: string) => [...(await h.assets()).values()].find((a) => a.path === path)

  before(async () => {
    h = await harness()
    await makePhoto(h.server, join(h.root, 'Alice', '2026', 'beach.jpg'), { tags: { DateTimeOriginal: '2026:06:01 10:00:00' } })
    writeFileSync(join(h.root, 'Alice', '2026', 'beach.jpg.xmp'), '<x:xmpmeta xmlns:x="adobe:ns:meta/"/>')
    await makePhoto(h.server, join(h.root, 'Alice', '2026', 'IMG_0007.jpg'), { color: { r: 10, g: 120, b: 30 } })
    makeVideo(join(h.root, 'Alice', '2026', 'IMG_0007.mov'))
    await h.settle()
  })
  after(() => h.close())

  it('moves a deleted photo and its sidecar into the trash, under the path it had', async () => {
    const asset = (await byPath('Alice/2026/beach.jpg'))!
    const result = await send({ type: 'SetTrashed', opId: opId(), assetId: asset.id, value: true })
    assert.equal(result.results[0]!.status, 'applied', result.results[0]!.error)
    assert.ok(!existsSync(join(h.root, 'Alice', '2026', 'beach.jpg')))
    assert.ok(!existsSync(join(h.root, 'Alice', '2026', 'beach.jpg.xmp')))
    const folder = join(h.root, TRASH_DIR, asset.id, 'Alice', '2026')
    assert.ok(existsSync(join(folder, 'beach.jpg')))
    assert.ok(existsSync(join(folder, 'beach.jpg.xmp')))

    const trashed = (await h.assets()).get(asset.id)!
    assert.ok(trashed.deletedAt)
    const buckets = await h.json<{ buckets: { month: string }[] }>('GET', api.buckets)
    for (const { month } of buckets.buckets) {
      const bucket = await h.json<TimelineBucket>('GET', api.bucket(month))
      assert.ok(!bucket.ids.includes(asset.id))
    }
  })

  it('is not undone by a scan, and the scan makes nothing of the trash folder', async () => {
    const before = (await h.assets()).size
    await h.settle()
    const assets = await h.assets()
    assert.equal(assets.size, before)
    assert.ok([...assets.values()].every((a) => !a.path.startsWith(`${TRASH_DIR}/`) || a.deletedAt))
  })

  it('tells a phone that still has the photo that it is in the trash', async () => {
    const checksum = await sha256File(join(h.root, TRASH_DIR, (await trashedBeach()).id, 'Alice', '2026', 'beach.jpg'))
    const check = await h.json<UploadCheckResponse>('POST', api.uploadCheck, { checksums: [checksum] })
    assert.equal(check.results[0]!.status, 'trashed')
  })

  it('puts a photo back where it was, sidecar and all', async () => {
    const asset = await trashedBeach()
    const result = await send({ type: 'SetTrashed', opId: opId(), assetId: asset.id, value: false })
    assert.equal(result.results[0]!.status, 'applied')
    assert.ok(existsSync(join(h.root, 'Alice', '2026', 'beach.jpg')))
    assert.ok(existsSync(join(h.root, 'Alice', '2026', 'beach.jpg.xmp')))
    assert.ok(!existsSync(join(h.root, TRASH_DIR, asset.id)), 'the emptied folder in the trash goes too')
    const back = (await h.assets()).get(asset.id)!
    assert.equal(back.deletedAt, null)
    assert.equal(back.path, 'Alice/2026/beach.jpg')
    await h.settle()
    assert.equal((await h.assets()).get(asset.id)!.deletedAt, null)
  })

  it("keeps a Live Photo's still and video together, in the trash and back", async () => {
    const asset = (await byPath('Alice/2026/IMG_0007.jpg'))!
    assert.equal(asset.kind, 'live')
    await send({ type: 'SetTrashed', opId: opId(), assetId: asset.id, value: true })
    const folder = join(h.root, TRASH_DIR, asset.id, 'Alice', '2026')
    assert.ok(existsSync(join(folder, 'IMG_0007.jpg')) && existsSync(join(folder, 'IMG_0007.mov')))
    await h.settle()
    await send({ type: 'SetTrashed', opId: opId(), assetId: asset.id, value: false })
    await h.settle()
    const back = (await h.assets()).get(asset.id)!
    assert.equal(back.kind, 'live')
    assert.equal(back.deletedAt, null)
  })

  it("won't put a photo back over another file that has taken its place", async () => {
    const asset = (await byPath('Alice/2026/beach.jpg'))!
    await send({ type: 'SetTrashed', opId: opId(), assetId: asset.id, value: true })
    await makePhoto(h.server, join(h.root, 'Alice', '2026', 'beach.jpg'), { color: { r: 1, g: 2, b: 3 } })
    const result = await send({ type: 'SetTrashed', opId: opId(), assetId: asset.id, value: false })
    assert.equal(result.results[0]!.status, 'rejected')
    assert.ok(existsSync(join(h.root, TRASH_DIR, asset.id, 'Alice', '2026', 'beach.jpg')))
    await h.settle()
  })

  it('empties itself after its days, and remembers the photo so a phone does not upload it again', async () => {
    const asset = await trashedBeach()
    const checksum = await sha256File(join(h.root, TRASH_DIR, asset.id, 'Alice', '2026', 'beach.jpg'))
    assert.deepEqual(h.server.library.purgeTrash(Date.now()), [])
    const removed = h.server.library.purgeTrash(Date.now() + (TRASH_DAYS + 1) * 24 * 60 * 60_000)
    assert.deepEqual(removed, [asset.id])
    assert.ok(!existsSync(join(h.root, TRASH_DIR, asset.id)))
    assert.equal((await h.assets()).get(asset.id), undefined)

    const check = await h.json<UploadCheckResponse>('POST', api.uploadCheck, { checksums: [checksum] })
    assert.equal(check.results[0]!.status, 'tombstoned')
  })

  it('rejects a change to a photo in the trash, other than putting it back', async () => {
    const photo = await makePhoto(h.server, outside('gone.jpg'), { color: { r: 90, g: 9, b: 9 } })
    const asset = await h.upload(photo, 'gone.jpg')
    await send({ type: 'SetTrashed', opId: opId(), assetId: asset.id, value: true })
    const favorite = await send({ type: 'SetFavorite', opId: opId(), assetId: asset.id, value: true })
    assert.equal(favorite.results[0]!.status, 'rejected')
  })

  async function trashedBeach(): Promise<AssetV1> {
    const all = [...(await h.assets()).values()]
    return all.find((a) => a.path.endsWith('Alice/2026/beach.jpg') && a.deletedAt !== null)!
  }
})
