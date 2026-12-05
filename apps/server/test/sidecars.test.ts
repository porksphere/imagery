import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { api, type ApplyOpsResponse, type AssetV1, type Op, type TimelineBucket } from '@imagery/contracts'
import { type Harness, harness, makePhoto, outside } from './helpers.ts'

let next = 0
const opId = () => `op-${Date.now()}-${next++}`

describe('changes made in Imagery live in sidecars', () => {
  let h: Harness
  const at = async (path: string) => [...(await h.assets()).values()].find((a) => a.path === path) as AssetV1
  const send = (...ops: Op[]) => h.json<ApplyOpsResponse>('POST', api.ops, { ops })
  const sidecarTags = (rel: string) => h.server.processing.exiftool.read(join(h.root, rel)) as Promise<Record<string, unknown>>

  before(async () => {
    h = await harness()
    await makePhoto(h.server, join(h.root, 'Alice', '2026', 'a.jpg'), { tags: { DateTimeOriginal: '2026:03:01 09:00:00' } })
    await h.settle()
  })
  after(() => h.close())

  it('writes a favorite to a new sidecar beside the photo', async () => {
    const asset = await at('Alice/2026/a.jpg')
    const result = await send({ type: 'SetFavorite', opId: opId(), assetId: asset.id, value: true })
    assert.equal(result.results[0]!.status, 'applied')
    assert.equal((await at('Alice/2026/a.jpg')).favorite, true)

    await h.server.jobs.drain()
    assert.ok(existsSync(join(h.root, 'Alice', '2026', 'a.jpg.xmp')))
    const tags = await sidecarTags('Alice/2026/a.jpg.xmp')
    assert.ok(tags.Favorite === true || tags.Favorite === 'True')

    await h.settle()
    assert.equal((await at('Alice/2026/a.jpg')).favorite, true)
  })

  it("doesn't let a sidecar read undo a change it hasn't been written to yet", async () => {
    const asset = await at('Alice/2026/a.jpg')
    await send({ type: 'SetArchived', opId: opId(), assetId: asset.id, value: true })
    await h.server.processing.metadata(asset.id)
    assert.equal((await at('Alice/2026/a.jpg')).archived, true)
    await h.server.jobs.drain()
    await send({ type: 'SetArchived', opId: opId(), assetId: asset.id, value: false })
    await h.server.jobs.drain()
  })

  it('applies an op once however often it is sent', async () => {
    const asset = await at('Alice/2026/a.jpg')
    const op: Op = { type: 'SetRating', opId: opId(), assetId: asset.id, value: 3 }
    assert.equal((await send(op)).results[0]!.status, 'applied')
    const { cursor } = await h.feed()
    assert.equal((await send({ ...op, value: 1 })).results[0]!.status, 'duplicate')
    assert.equal((await h.feed(cursor)).events.filter((e) => e.type === 'AssetV1').length, 0)
    assert.equal((await at('Alice/2026/a.jpg')).rating, 3)
  })

  it('rejects a change to a photo that is not in your library', async () => {
    const result = await send({ type: 'SetFavorite', opId: opId(), assetId: 'nope', value: true })
    assert.equal(result.results[0]!.status, 'rejected')
  })

  it('follows a sidecar edited by another program', async () => {
    await h.server.jobs.drain()
    await h.server.processing.exiftool.write(join(h.root, 'Alice', '2026', 'a.jpg.xmp'), { 'XMP-imagery:Favorite': null } as never, [
      '-overwrite_original',
    ])
    await h.settle()
    assert.equal((await at('Alice/2026/a.jpg')).favorite, false)
  })

  it('moves a photo whose date is corrected in the timeline, and leaves it where it is on disk', async () => {
    const asset = await at('Alice/2026/a.jpg')
    await send({ type: 'SetTakenDate', opId: opId(), assetId: asset.id, local: '2019-05-05T10:00:00', offset: 120 })
    await h.server.jobs.drain()
    const bucket = await h.json<TimelineBucket>('GET', api.bucket('2019-05'))
    assert.deepEqual(bucket.ids, [asset.id])
    assert.ok(existsSync(join(h.root, 'Alice', '2026', 'a.jpg')))
    await h.settle()
    const after = await at('Alice/2026/a.jpg')
    assert.equal(after.takenLocal, '2019-05-05T10:00:00')
    assert.equal(after.takenOffset, 120)
  })

  it('keeps what another program wrote when it adds to that sidecar', async () => {
    await makePhoto(h.server, join(h.root, 'Alice', '2026', 'b.jpg'), { color: { r: 1, g: 90, b: 9 } })
    writeFileSync(
      join(h.root, 'Alice', '2026', 'b.jpg.xmp'),
      `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
        <rdf:Description xmlns:darktable="http://darktable.sf.net/" xmlns:dc="http://purl.org/dc/elements/1.1/"
          darktable:xmp_version="5"><dc:creator><rdf:Seq><rdf:li>Alice</rdf:li></rdf:Seq></dc:creator>
        </rdf:Description></rdf:RDF></x:xmpmeta>`,
    )
    await h.settle()
    const asset = await at('Alice/2026/b.jpg')
    await send({ type: 'SetRating', opId: opId(), assetId: asset.id, value: 4 })
    await h.server.jobs.drain()
    const xml = readFileSync(join(h.root, 'Alice', '2026', 'b.jpg.xmp'), 'utf8')
    assert.match(xml, /xmp_version/)
    assert.match(xml, /Alice/)
    assert.equal((await sidecarTags('Alice/2026/b.jpg.xmp')).Rating, 4)
  })

  it('writes the date an upload gave a photo with none of its own to its sidecar, and no other upload date', async () => {
    const plain = await makePhoto(h.server, outside('plain.jpg'), { color: { r: 70, g: 7, b: 7 } })
    await h.upload(plain, 'plain.jpg', [], { takenAt: Date.UTC(2025, 6, 4, 23, 30), takenOffset: -240 })
    const dated = await makePhoto(h.server, outside('dated.jpg'), { color: { r: 7, g: 70, b: 7 }, tags: { DateTimeOriginal: '2024:02:02 08:00:00' } })
    await h.upload(dated, 'dated.jpg', [], { takenAt: Date.UTC(2025, 6, 4, 23, 30), takenOffset: -240 })
    await h.server.jobs.drain()
    assert.equal(((await sidecarTags('Alice/2025/2025-07/plain.jpg.xmp')).DateTimeOriginal as { rawValue: string }).rawValue, '2025:07:04 19:30:00-04:00')
    assert.ok(!existsSync(join(h.root, 'Alice', '2024', '2024-02', 'dated.jpg.xmp')), 'a photo with a date of its own keeps it, with nothing beside it')
    await h.settle()
    assert.deepEqual([(await at('Alice/2025/2025-07/plain.jpg')).takenLocal, (await at('Alice/2025/2025-07/plain.jpg')).takenOffset], ['2025-07-04T19:30:00', -240])
  })

  it('rebuilds favorites, ratings and corrected dates from the folder alone', async () => {
    const b = await at('Alice/2026/b.jpg')
    await send({ type: 'SetFavorite', opId: opId(), assetId: b.id, value: true })
    await h.server.jobs.drain()

    await h.rebuild()
    const a = await at('Alice/2026/a.jpg')
    const rebuilt = await at('Alice/2026/b.jpg')
    assert.notEqual(rebuilt.id, b.id)
    assert.equal(rebuilt.favorite, true)
    assert.equal(rebuilt.rating, 4)
    assert.equal(a.takenLocal, '2019-05-05T10:00:00')
    assert.equal(a.rating, 3)
    const plain = await at('Alice/2025/2025-07/plain.jpg')
    assert.deepEqual([plain.takenLocal, plain.takenOffset], ['2025-07-04T19:30:00', -240], "an upload's date, from the sidecar")
  })
})
