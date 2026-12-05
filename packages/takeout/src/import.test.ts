import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { AssetV1, Op, User } from '@imagery/contracts'
import type { ImageryClient } from './client.ts'
import { importTakeout } from './import.ts'
import { fileSource } from './source.ts'
import { readTakeout } from './takeout.ts'
import { googleJson, makeZip } from './testing.ts'
import { readZip } from './zip.ts'

/** A server in memory, keeping what it was sent, with parts as small as a test's files. */
function fakeServer(onComplete: (count: number) => void = () => {}) {
  const sent = new Map<string, Uint8Array>()
  const assets = new Map<string, AssetV1>()
  const albums = new Map<string, { name: string; assetIds: string[] }>()
  const applied = new Set<string>()
  const uploads = new Map<string, { names: string[]; checksums: string[]; parts: Uint8Array[][] }>()
  const client: ImageryClient = {
    me: async () => ({ id: '0190a1b2-c3d4-7000-8000-00000000abcd' }) as User,
    check: async (checksums) => ({ results: checksums.map((checksum) => ({ checksum, status: assets.has(checksum) ? 'present' : 'missing', assetId: null })) }),
    createUpload: async (request) => {
      const known = assets.get(request.files[0]!.checksum)
      if (known) return { status: 'present', asset: known }
      const id = `upload-${uploads.size}`
      uploads.set(id, { names: request.files.map((f) => f.name), checksums: request.files.map((f) => f.checksum), parts: request.files.map(() => []) })
      return { status: 'upload', uploadId: id, partSize: 4, files: request.files.map((f, index) => ({ index, parts: Math.max(1, Math.ceil(f.size / 4)) })) }
    },
    putPart: async (uploadId, file, part, body) => {
      uploads.get(uploadId)!.parts[file]![part] = body instanceof Blob ? new Uint8Array(await body.arrayBuffer()) : body.slice()
    },
    completeUpload: async (uploadId) => {
      const upload = uploads.get(uploadId)!
      upload.names.forEach((name, i) => sent.set(name, Buffer.concat(upload.parts[i]!)))
      const asset = { id: `asset-${assets.size}`, favorite: false, archived: false, description: null, takenLocal: '2019-06-01T12:00:00', takenOffset: 120 } as AssetV1
      assets.set(upload.checksums[0]!, asset)
      onComplete(assets.size)
      return { asset }
    },
    ops: async (ops: Op[]) => ({
      results: ops.map((op) => {
        if (applied.has(op.opId)) return { opId: op.opId, status: 'duplicate' as const }
        applied.add(op.opId)
        if (op.type === 'CreateAlbum') albums.set(op.albumId, { name: op.name, assetIds: [] })
        if (op.type === 'AddToAlbum') albums.get(op.albumId)!.assetIds.push(...op.assetIds)
        return { opId: op.opId, status: 'applied' as const }
      }),
    }),
    albums: async () => ({ albums: [] }) as unknown as Awaited<ReturnType<ImageryClient['albums']>>,
  }
  const albumCounts = () => Object.fromEntries([...albums.values()].map((a) => [a.name, a.assetIds.length]))
  return { client, sent, albumCounts }
}

const trip = 'Takeout/Google Photos/Trip'
const takeoutOf = (names: string[]) =>
  readTakeout([
    fileSource(`${trip}/metadata.json`, new Blob([JSON.stringify({ title: 'Trip' })])),
    ...names.flatMap((name, i) => [
      fileSource(`${trip}/${name}`, new Blob([`the photo called ${name}`])),
      fileSource(`${trip}/${name}.json`, new Blob([googleJson(name, `2019-06-0${i + 1}T10:00:00Z`)])),
    ]),
  ])

describe('an import', () => {
  it('stops when told, and still puts what it imported in its albums', async () => {
    const stop = new AbortController()
    const server = fakeServer((count) => count === 1 && stop.abort())
    const result = await importTakeout(await takeoutOf(['a.jpg', 'b.jpg', 'c.jpg']), server.client, { signal: stop.signal, concurrency: 1 })
    assert.deepEqual([result.stopped, result.uploaded, result.done, result.failed], [true, 1, 1, []])
    assert.deepEqual(server.albumCounts(), { Trip: 1 })
  })

  it('says it stopped when stopped before it began', async () => {
    const result = await importTakeout(await takeoutOf(['a.jpg']), fakeServer().client, { signal: AbortSignal.abort() })
    assert.deepEqual([result.stopped, result.done], [true, 0])
  })

  it('sends a file in the server’s parts, whether its bytes are read in place or inflated from a zip', async () => {
    const still = 'the still, stored as it is in the zip'
    const video = 'the video, deflated, so it can only be read from the start'
    const zip = makeZip([
      { name: `${trip}/IMG_1.HEIC`, data: still },
      { name: `${trip}/IMG_1.MP4`, data: video, deflate: true },
      { name: `${trip}/IMG_1.HEIC.json`, data: googleJson('IMG_1.HEIC', '2019-06-01T10:00:00Z') },
    ])
    const server = fakeServer()
    const result = await importTakeout(await readTakeout(await readZip(new Blob([zip]))), server.client)
    assert.deepEqual([result.uploaded, result.failed, result.bytes, result.size], [1, [], still.length + video.length, still.length + video.length])
    assert.equal(Buffer.from(server.sent.get('IMG_1.HEIC')!).toString(), still)
    assert.equal(Buffer.from(server.sent.get('IMG_1.MP4')!).toString(), video)
  })
})
