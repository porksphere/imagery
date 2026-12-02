import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { gunzipSync, gzipSync } from 'node:zlib'
import { api, type AssetV1 } from '@imagery/contracts'
import { renamePlaces } from '../src/places.ts'
import { type Harness, harness, makePhoto } from './helpers.ts'

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'places.tsv.gz')

describe('the list of places, downloaded from where Imagery publishes it', () => {
  let h: Harness
  let site: ReturnType<typeof createServer>
  // What the published release holds: nothing yet, then a month whose list calls Lisbon Lisboa.
  let published: { manifest: object; file: Buffer } | null = null
  const lisbon = async () => [...(await h.assets()).values()].find((a) => a.path === 'Alice/lisbon.jpg') as AssetV1

  before(async () => {
    site = createServer((req, res) => {
      if (published && req.url === '/places.json') return res.end(JSON.stringify(published.manifest))
      if (published && req.url === '/places-v2.tsv.gz') return res.end(published.file)
      res.statusCode = 404
      res.end()
    })
    await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve))
    h = await harness({ placesUrl: `http://127.0.0.1:${(site.address() as AddressInfo).port}` })
    await makePhoto(h.server, join(h.root, 'Alice', 'lisbon.jpg'), { tags: { GPSLatitude: 38.7139, GPSLongitude: -9.1394 } })
    await h.settle()
  })
  after(async () => {
    await h.close()
    site.close()
  })

  it('names photos by the list built in until one is published', async () => {
    assert.equal(h.server.places.version, 'built-in')
    assert.equal((await lisbon()).place?.city, 'Lisbon')
  })

  it('refuses a published file that is not the one its manifest describes', async () => {
    const text = gunzipSync(readFileSync(FIXTURE)).toString('utf8')
    published = { manifest: { version: 'v2', file: 'places-v2.tsv.gz', count: 1, bytes: 0 }, file: gzipSync(text) }
    assert.equal(await h.server.places.check(), false)
    assert.equal(h.server.places.version, 'built-in')
  })

  it('downloads a newer list, keeps it, and names the library again by it', async () => {
    const text = gunzipSync(readFileSync(FIXTURE)).toString('utf8').replaceAll('\tLisbon\t', '\tLisboa\t')
    const count = text.split('\n').filter(Boolean).length
    published = { manifest: { version: 'v2', file: 'places-v2.tsv.gz', count, bytes: 0 }, file: gzipSync(text) }
    const { cursor } = await h.feed()
    assert.equal(await h.server.places.check(), true)
    assert.equal(h.server.places.version, 'v2')
    assert.ok(existsSync(join(h.server.config.dataDir, 'places', 'places.tsv.gz')))
    assert.ok((await renamePlaces(h.server.db, h.server.places)) >= 1)
    const renamed = (await h.feed(cursor)).events.find((e) => e.type === 'AssetV1' && e.data.path === 'Alice/lisbon.jpg')
    assert.ok(renamed && renamed.type === 'AssetV1' && renamed.data.place?.city === 'Lisboa')
    assert.equal(await renamePlaces(h.server.db, h.server.places), 0, 'a list names the library once')
  })

  it('says which list it names by, and checks again when an admin asks', async () => {
    const status = await h.json<{ places: { version: string; checkedAt: number; error: string | null } }>('GET', api.libraryStatus)
    assert.equal(status.places.version, 'v2')
    assert.ok(status.places.checkedAt > 0)
    assert.equal(status.places.error, null)
    const checked = await h.json<{ newer: boolean; version: string; renamed: number }>('POST', api.placesCheck)
    assert.deepEqual(checked, { newer: false, version: 'v2', renamed: 0 })
    published = null
    await h.json('POST', api.placesCheck)
    const failed = await h.json<{ places: { error: string | null } }>('GET', api.libraryStatus)
    assert.match(failed.places.error ?? '', /404/)
  })
})
