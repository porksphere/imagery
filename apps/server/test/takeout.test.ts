import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { type AlbumList, api, type AssetV1 } from '@imagery/contracts'
import { httpClient, type ImportProgress, importTakeout, readTakeout, readZip, type Takeout } from '@imagery/takeout'
import { googleJson, makeZip, type ZipInput } from '@imagery/takeout/testing'
import { sha256File } from '../src/library/hash.ts'
import { type Harness, harness, makePhoto, makeVideo, outside } from './helpers.ts'

describe('importing a Google Takeout through the API, as a browser does', () => {
  let h: Harness
  let takeout: Takeout
  let first: ImportProgress
  // Through the server's own routes, signed in as Alice, exactly as the web page's worker calls them.
  const client = () =>
    httpClient({
      fetch: async (input, init) => h.server.app.request(input, { ...init, headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${h.token}` } }),
    })
  const run = () => importTakeout(takeout, client(), { offsetAt: () => 120 })
  const named = async (name: string) => [...(await h.assets()).values()].find((a) => a.path.endsWith(`/${name}`)) as AssetV1
  const albums = async () =>
    Object.fromEntries((await h.json<AlbumList>('GET', api.albums)).albums.map((a) => [a.name, a.count]))

  before(async () => {
    h = await harness()
    let color = 0
    const photo = async (name: string, tags?: Record<string, string>) =>
      readFileSync(await makePhoto(h.server, outside(name), { color: { r: 40 + 20 * color++, g: 90, b: 140 }, ...(tags && { tags }) }))

    const g = 'Takeout/Google Photos'
    const year = `${g}/Photos from 2019`
    const beach = await photo('IMG_0001.jpg')
    const sixth = await photo('IMG_0006.jpg')
    const third = await photo('IMG_0003.jpg')
    const seven = await makePhoto(h.server, outside('IMG_0007.jpg'), { color: { r: 10, g: 200, b: 10 } })
    const eight = await makePhoto(h.server, outside('IMG_0008.jpg'), { color: { r: 10, g: 10, b: 200 } })
    const files: ZipInput[] = [
      // No date of its own: Google's is the one it has.
      { name: `${year}/IMG_0001.jpg`, data: beach },
      { name: `${year}/IMG_0001.jpg.supplemental-metadata.json`, data: googleJson('IMG_0001.jpg', '2019-06-01T10:00:00Z', { favorited: true, description: 'At the beach' }) },
      // A date of its own, which Google's was set over by hand.
      { name: `${year}/IMG_0002.jpg`, data: await photo('IMG_0002.jpg', { DateTimeOriginal: '2020:01:01 12:00:00' }) },
      { name: `${year}/IMG_0002.jpg.json`, data: googleJson('IMG_0002.jpg', '2015-05-05T08:00:00Z') },
      { name: `${year}/IMG_0003.jpg`, data: third, deflate: true },
      { name: `${year}/IMG_0003-edited.jpg`, data: await photo('IMG_0003-edited.jpg'), deflate: true },
      { name: `${year}/IMG_0003.jpg.json`, data: googleJson('IMG_0003.jpg', '2019-06-03T10:00:00Z'), deflate: true },
      { name: `${year}/IMG_0004.jpg`, data: await photo('IMG_0004.jpg') },
      { name: `${year}/IMG_0004.MP4`, data: readFileSync(makeVideo(outside('IMG_0004.MP4'))), deflate: true },
      { name: `${year}/IMG_0004.jpg.json`, data: googleJson('IMG_0004.jpg', '2019-06-04T10:00:00Z') },
      { name: `${year}/IMG_0005.jpg`, data: await photo('IMG_0005.jpg') },
      { name: `${year}/IMG_0005.jpg.json`, data: googleJson('IMG_0005.jpg', '2019-06-05T10:00:00Z', { trashed: true }) },
      { name: `${year}/IMG_0006.jpg`, data: sixth },
      { name: `${year}/IMG_0006.jpg.json`, data: googleJson('IMG_0006.jpg', '2019-06-06T10:00:00Z', { archived: true }) },
      { name: `${year}/IMG_0007.jpg`, data: readFileSync(seven) },
      { name: `${year}/IMG_0007.jpg.json`, data: googleJson('IMG_0007.jpg', '2019-06-07T10:00:00Z', { description: 'Already here' }) },
      { name: `${year}/IMG_0008.jpg`, data: readFileSync(eight) },
      { name: `${year}/IMG_0008.jpg.json`, data: googleJson('IMG_0008.jpg', '2019-06-08T10:00:00Z', { favorited: true }) },
      { name: `${g}/Summer/metadata.json`, data: JSON.stringify({ title: 'Summer', description: '', access: 'protected' }) },
      { name: `${g}/Summer/IMG_0001.jpg`, data: beach },
      { name: `${g}/Summer/IMG_0001.jpg.supplemental-metadata.json`, data: googleJson('IMG_0001.jpg', '2019-06-01T10:00:00Z', { favorited: true, description: 'At the beach' }) },
      { name: `${g}/Summer/IMG_0006.jpg`, data: sixth },
      { name: `${g}/Summer/IMG_0006.jpg.json`, data: googleJson('IMG_0006.jpg', '2019-06-06T10:00:00Z', { archived: true }) },
      { name: `${g}/Lisboa/métadonnées.json`, data: JSON.stringify({ title: 'Lisbon 2019' }) },
      { name: `${g}/Lisboa/IMG_0003.jpg`, data: third },
      { name: `${g}/Lisboa/IMG_0003.jpg.json`, data: googleJson('IMG_0003.jpg', '2019-06-03T10:00:00Z') },
    ]
    // Already in the library before the import: one as it is, one deleted since; and an album of
    // the same name as one of Google's.
    await h.upload(seven, 'IMG_0007.jpg')
    const deleted = await h.upload(eight, 'IMG_0008.jpg')
    await h.json('POST', api.ops, { ops: [{ type: 'SetTrashed', opId: 'pre-trash-eight', assetId: deleted.id, value: true }] })
    await h.json('POST', api.ops, { ops: [{ type: 'CreateAlbum', opId: 'pre-album-summer', albumId: 'summer-already-here', name: 'summer' }] })

    // Takeout splits one export across zips with no regard for what goes together.
    const parts = [makeZip(files.filter((_, i) => i % 2 === 0)), makeZip(files.filter((_, i) => i % 2 === 1), { zip64: true })]
    takeout = await readTakeout((await Promise.all(parts.map((p) => readZip(new Blob([p]))))).flat())
    first = await run()
    await h.settle()
  })
  after(() => h.close())

  it('sends each photo once, the copies in albums and what the library already holds included', () => {
    assert.deepEqual(
      { total: first.total, uploaded: first.uploaded, present: first.present, deleted: first.deleted, failed: first.failed, albums: first.albums, stopped: first.stopped },
      { total: 7, uploaded: 5, present: 1, deleted: 1, failed: [], albums: 2, stopped: false },
    )
    assert.equal(first.bytes, first.size)
  })

  it('keeps what Google knew: its date for a photo without one, a date set by hand, favorites, descriptions, the archive', async () => {
    const beach = await named('IMG_0001.jpg')
    assert.deepEqual([beach.takenLocal, beach.takenOffset, beach.favorite, beach.description], ['2019-06-01T12:00:00', 120, true, 'At the beach'])
    assert.match(beach.path, /^Alice\/2019\/2019-06\/IMG_0001\.jpg$/)
    assert.equal((await named('IMG_0002.jpg')).takenLocal, '2015-05-05T10:00:00')
    assert.equal((await named('IMG_0006.jpg')).archived, true)
    assert.equal((await named('IMG_0007.jpg')).description, 'Already here')
    assert.equal(await named('IMG_0005.jpg'), undefined, 'what was in Google’s trash stays out')
  })

  it('keeps an edited copy with its original, and a Live Photo’s halves together', async () => {
    const third = await named('IMG_0003.jpg')
    const files = h.server.db.prepare('SELECT role, path FROM asset_file WHERE asset_id = ? ORDER BY role').all(third.id)
    assert.deepEqual(files, [
      { role: 'original', path: 'Alice/2019/2019-06/IMG_0003.jpg' },
      { role: 'rendition', path: 'Alice/2019/2019-06/IMG_0003 (edited).jpg' },
      // Google's date, since the photo has none of its own.
      { role: 'sidecar', path: 'Alice/2019/2019-06/IMG_0003.jpg.xmp' },
    ])
    assert.equal(await named('IMG_0003 (edited).jpg'), undefined)
    assert.equal((await named('IMG_0004.jpg')).kind, 'live')
  })

  it('leaves a photo deleted in Imagery deleted', async () => {
    const row = h.server.db.prepare("SELECT deleted_at, favorite FROM asset WHERE id IN (SELECT asset_id FROM asset_file WHERE path LIKE '%IMG_0008.jpg')").get() as {
      deleted_at: number | null
      favorite: number
    }
    assert.notEqual(row.deleted_at, null)
    assert.equal(row.favorite, 0)
  })

  it('fills the albums, an album of the same name taken for Google’s', async () => {
    assert.deepEqual(await albums(), { summer: 2, 'Lisbon 2019': 1 })
  })

  it('sends nothing again and undoes nothing changed since, run a second time', async () => {
    const beach = await named('IMG_0001.jpg')
    await h.json('POST', api.ops, { ops: [{ type: 'SetFavorite', opId: 'unfavorite-beach', assetId: beach.id, value: false }] })
    const again = await run()
    await h.settle()
    assert.deepEqual([again.uploaded, again.present, again.deleted, again.failed], [0, 6, 1, []])
    assert.equal((await named('IMG_0001.jpg')).favorite, false)
    assert.deepEqual(await albums(), { summer: 2, 'Lisbon 2019': 1 })
  })

  it("brings Google's edit to a photo that has none, and leaves one that has its own", async () => {
    const third = await named('IMG_0003.jpg')
    const edit = () => (h.server.db.prepare("SELECT checksum FROM asset_file WHERE asset_id = ? AND role = 'rendition'").get(third.id) as { checksum: string } | undefined)?.checksum
    const googles = edit()
    await h.json('POST', api.ops, { ops: [{ type: 'RevertToOriginal', opId: 'revert-third', assetId: third.id }] })
    assert.equal(edit(), undefined)
    const back = await run()
    assert.deepEqual([back.uploaded, back.present, back.failed], [1, 5, []])
    assert.equal(edit(), googles)

    const own = await makePhoto(h.server, outside('FullSizeRender.jpg'), { width: 120, color: { r: 250, g: 250, b: 0 } })
    await h.upload(join(h.root, 'Alice', '2019', '2019-06', 'IMG_0003.jpg'), 'IMG_0003.jpg', [{ role: 'rendition', abs: own, name: 'FullSizeRender.jpg' }])
    const kept = await run()
    await h.settle()
    assert.deepEqual([kept.uploaded, kept.present, kept.failed], [0, 6, []])
    assert.equal(edit(), await sha256File(own))
  })

  it('leaves a library its folder alone can rebuild, edits and albums and all', async () => {
    await h.rebuild()
    const third = await named('IMG_0003.jpg')
    assert.equal((h.server.db.prepare("SELECT count(*) AS n FROM asset_file WHERE asset_id = ? AND role = 'rendition'").get(third.id) as { n: number }).n, 1)
    const beach = await named('IMG_0001.jpg')
    assert.deepEqual([beach.description, beach.favorite, beach.takenLocal], ['At the beach', false, '2019-06-01T12:00:00'])
    assert.equal((await named('IMG_0002.jpg')).takenLocal, '2015-05-05T10:00:00')
    assert.deepEqual(await albums(), { summer: 2, 'Lisbon 2019': 1 })
  })
})
