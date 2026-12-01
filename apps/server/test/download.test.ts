import assert from 'node:assert/strict'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { type Harness, harness, makePhoto, makeVideo } from './helpers.ts'

describe('saving a photo back to a phone', () => {
  let h: Harness
  const byPath = async (path: string) => [...(await h.assets()).values()].find((a) => a.path === path)

  before(async () => {
    h = await harness()
    await makePhoto(h.server, join(h.root, 'Alice', 'IMG_0100.jpg'), { color: { r: 200, g: 40, b: 40 } })
    makeVideo(join(h.root, 'Alice', 'IMG_0100.mov'))
    await makePhoto(h.server, join(h.root, 'Alice', 'still.jpg'), { color: { r: 40, g: 200, b: 40 } })
    await h.settle()
  })
  after(() => h.close())

  it("serves a Live Photo's video beside its original", async () => {
    const live = (await byPath('Alice/IMG_0100.jpg'))!
    assert.equal(live.kind, 'live')
    const original = await h.request('GET', `/api/assets/${live.id}/original`)
    assert.equal(original.status, 200)
    const video = await h.request('GET', `/api/assets/${live.id}/paired-video`)
    assert.equal(video.status, 200)
    assert.equal(video.headers.get('content-type'), 'video/quicktime')
    const bytes = new Uint8Array(await video.arrayBuffer())
    assert.equal(bytes.length, statSync(join(h.root, 'Alice', 'IMG_0100.mov')).size)
    assert.match(video.headers.get('content-disposition') ?? '', /IMG_0100\.mov/)
  })

  it('has no video for a photo that is not a Live Photo', async () => {
    const still = (await byPath('Alice/still.jpg'))!
    const res = await h.request('GET', `/api/assets/${still.id}/paired-video`)
    assert.equal(res.status, 404)
  })
})
