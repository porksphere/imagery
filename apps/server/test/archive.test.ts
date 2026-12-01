import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import {
  type AlbumDetail,
  api,
  type ApplyOpsResponse,
  type AssetList,
  type AssetV1,
  type Op,
  type TimelineBucket,
  type UploadCheckResponse,
} from '@imagery/contracts'
import { sha256File } from '../src/library/hash.ts'
import { TRASH_DIR } from '../src/library/library.ts'
import { type Harness, harness, makePhoto } from './helpers.ts'

let next = 0
const opId = () => `archive-${Date.now()}-${next++}`
const ALBUM = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f9999'

describe('archiving, and deleting for good from the trash', () => {
  let h: Harness
  const send = (...ops: Op[]) => h.json<ApplyOpsResponse>('POST', api.ops, { ops })
  const at = async (path: string) => [...(await h.assets()).values()].find((a) => a.path === path) as AssetV1
  const inTimeline = async (id: string) => {
    for (const { month } of (await h.json<{ buckets: { month: string }[] }>('GET', api.buckets)).buckets) {
      if ((await h.json<TimelineBucket>('GET', api.bucket(month))).ids.includes(id)) return true
    }
    return false
  }

  before(async () => {
    h = await harness()
    await makePhoto(h.server, join(h.root, 'Alice', '2026', 'kept.jpg'), { tags: { DateTimeOriginal: '2026:04:01 09:00:00' } })
    await makePhoto(h.server, join(h.root, 'Alice', '2026', 'gone.jpg'), { tags: { DateTimeOriginal: '2026:04:02 09:00:00' }, color: { r: 9, g: 9, b: 200 } })
    await makePhoto(h.server, join(h.root, 'Alice', '2026', 'later.jpg'), { tags: { DateTimeOriginal: '2026:04:03 09:00:00' }, color: { r: 9, g: 200, b: 9 } })
    await h.settle()
  })
  after(() => h.close())

  it('takes an archived photo out of the timeline, into the archive, and leaves it in its albums', async () => {
    const kept = await at('Alice/2026/kept.jpg')
    await send(
      { type: 'CreateAlbum', opId: opId(), albumId: ALBUM, name: 'Spring' },
      { type: 'AddToAlbum', opId: opId(), albumId: ALBUM, assetIds: [kept.id] },
      { type: 'SetArchived', opId: opId(), assetId: kept.id, value: true },
    )
    assert.equal(await inTimeline(kept.id), false)
    const archive = await h.json<AssetList>('GET', api.archive)
    assert.deepEqual(
      archive.assets.map((a) => a.id),
      [kept.id],
    )
    const album = await h.json<AlbumDetail>('GET', api.album(ALBUM))
    assert.deepEqual(
      album.assets.map((a) => a.id),
      [kept.id],
    )

    await send({ type: 'SetArchived', opId: opId(), assetId: kept.id, value: false })
    assert.equal(await inTimeline(kept.id), true)
    assert.equal((await h.json<AssetList>('GET', api.archive)).assets.length, 0)
  })

  it('deletes for good only what is in the trash', async () => {
    const kept = await at('Alice/2026/kept.jpg')
    const result = await send({ type: 'DeleteForever', opId: opId(), assetId: kept.id })
    assert.equal(result.results[0]!.status, 'rejected')
    assert.ok(existsSync(join(h.root, 'Alice', '2026', 'kept.jpg')))
  })

  it('lists the trash the most recently deleted first', async () => {
    const gone = await at('Alice/2026/gone.jpg')
    const later = await at('Alice/2026/later.jpg')
    await send({ type: 'SetTrashed', opId: opId(), assetId: gone.id, value: true })
    await new Promise((resolve) => setTimeout(resolve, 5))
    await send({ type: 'SetTrashed', opId: opId(), assetId: later.id, value: true })
    const trash = await h.json<AssetList>('GET', api.trash)
    assert.deepEqual(
      trash.assets.map((a) => a.id),
      [later.id, gone.id],
    )
  })

  it('deletes a photo in the trash for good: its files, its place in albums, and its coming back from a phone', async () => {
    const gone = (await h.assets()).get((await h.json<AssetList>('GET', api.trash)).assets.find((a) => a.path.endsWith('gone.jpg'))!.id)!
    await send({ type: 'AddToAlbum', opId: opId(), albumId: ALBUM, assetIds: [(await at('Alice/2026/kept.jpg')).id] })
    const file = join(h.root, TRASH_DIR, gone.id, 'Alice', '2026', 'gone.jpg')
    const checksum = await sha256File(file)
    const { cursor } = await h.feed()

    const result = await send({ type: 'DeleteForever', opId: opId(), assetId: gone.id })
    assert.equal(result.results[0]!.status, 'applied', result.results[0]!.error)
    assert.equal(existsSync(file), false)
    assert.equal(existsSync(join(h.root, TRASH_DIR, gone.id)), false)
    const events = (await h.feed(cursor)).events
    assert.ok(events.some((e) => e.type === 'AssetDeleteV1' && e.data.id === gone.id))
    assert.equal((await h.assets()).has(gone.id), false)
    assert.ok(!(await h.json<AssetList>('GET', api.trash)).assets.some((a) => a.id === gone.id))
    const check = await h.json<UploadCheckResponse>('POST', api.uploadCheck, { checksums: [checksum] })
    assert.equal(check.results[0]!.status, 'tombstoned')
  })
})
