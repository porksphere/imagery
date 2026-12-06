import assert from 'node:assert/strict'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { ABILITIES, type About, type AlbumList, api, type ApplyOpsResponse, type DeviceList, PROTOCOL, type Session, sharedProtocol } from '@imagery/contracts'
import { markerPath } from '../src/library/marker.ts'
import { VERSION } from '../src/version.ts'
import { type Harness, harness, makePhoto } from './helpers.ts'

const ALBUM = '01900000-0000-7000-8000-0000000a0001'

describe('what a server says of itself, and what it does with what it can’t read', () => {
  let h: Harness
  let photo: string

  before(async () => {
    h = await harness()
    await makePhoto(h.server, join(h.root, 'Alice', '2026', 'one.jpg'), { tags: { DateTimeOriginal: '2026:05:01 09:00:00' } })
    await h.settle()
    photo = [...(await h.assets()).keys()][0]!
  })
  after(() => h?.close())

  it('tells anyone its version, the protocol it speaks and what it can do', async () => {
    const res = await h.server.app.request(api.about)
    assert.equal(res.status, 200)
    const about = (await res.json()) as About
    assert.deepEqual(about, { version: VERSION, commit: about.commit, protocol: { min: PROTOCOL, max: PROTOCOL }, abilities: [...ABILITIES] })
    assert.match(about.version, /^\d+\.\d+\.\d+/)
    assert.ok(about.abilities.includes('edits'))
    assert.equal(sharedProtocol(about.protocol, { min: PROTOCOL, max: PROTOCOL }), PROTOCOL)
  })

  it('shows an admin each device signed in, and the app it last asked with', async () => {
    const signedIn = await h.server.app.request(api.login, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Alice', password: 'correct horse', deviceName: 'Alice’s iPhone' }),
    })
    const { token } = (await signedIn.json()) as Session
    const ask = (app?: string) => h.server.app.request(api.me, { headers: { authorization: `Bearer ${token}`, ...(app ? { 'imagery-app': app } : {}) } })
    await ask('0.2.0.14 (iOS; 812)')
    const devices = async () => (await h.json<DeviceList>('GET', api.devices)).devices.map((d) => [d.account, d.name, d.app])
    // The one that asked last comes first: the iPhone, then the browser this test is.
    assert.deepEqual(await devices(), [['Alice', 'Alice’s iPhone', '0.2.0.14 (iOS; 812)'], ['Alice', null, null]])
    // The app updates, and the next request says so; one that names no app, as its uploads don't, changes nothing.
    await ask('0.3.0 (iOS; 840)')
    await ask()
    await ask('<script>')
    assert.deepEqual((await devices()).find((d) => d[1] !== null), ['Alice', 'Alice’s iPhone', '0.3.0 (iOS; 840)'])
    const other = await h.server.app.request(api.devices, { headers: { authorization: 'Bearer nobody' } })
    assert.equal(other.status, 401)
  })

  it('refuses alone a change a newer app sends that it doesn’t know, and applies the others', async () => {
    const { results } = await h.json<ApplyOpsResponse>('POST', api.ops, {
      ops: [
        { type: 'SetFavorite', opId: 'versions-fav-1', assetId: photo, value: true },
        { type: 'SetPlace', opId: 'versions-place-1', assetId: photo, latitude: 38.7, longitude: -9.1 },
        { type: 'SetRating', opId: 'versions-rate-1', assetId: photo, value: 4 },
      ],
    })
    assert.deepEqual(results, [
      { opId: 'versions-fav-1', status: 'applied' },
      { opId: 'versions-place-1', status: 'rejected', error: 'this server doesn’t know that change; it may need updating' },
      { opId: 'versions-rate-1', status: 'applied' },
    ])
    const now = (await h.assets()).get(photo)!
    assert.deepEqual([now.favorite, now.rating], [true, 4])
    // A change it knows and can't read is a mistake in the request, as before.
    const wrong = await h.request('POST', api.ops, { ops: [{ type: 'SetRating', opId: 'versions-rate-2', assetId: photo, value: 9 }] })
    assert.equal(wrong.status, 400)
  })

  it('leaves alone a file of its own that a newer build wrote, through a rebuild', async () => {
    await h.json('POST', api.ops, { ops: [{ type: 'CreateAlbum', opId: 'versions-album-1', albumId: ALBUM, name: 'Lisbon' }] })
    await h.settle()
    const dir = join(h.root, '.imagery', 'albums', 'Alice')
    const file = join(dir, readdirSync(dir)[0]!)
    const newer = JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), version: 2, chapters: [{ title: 'Day one' }] }, null, 2)
    writeFileSync(file, newer)
    await h.rebuild()
    assert.deepEqual((await h.json<AlbumList>('GET', api.albums)).albums, [])
    assert.equal(readFileSync(file, 'utf8'), newer)
  })

  it('won’t open a folder a newer build has used, and changes nothing in it', async () => {
    const marker = markerPath(h.root)
    const was = readFileSync(marker, 'utf8')
    const newer = JSON.stringify({ ...JSON.parse(was), version: 2 }, null, 2)
    writeFileSync(marker, newer)
    await assert.rejects(h.rebuild(), /was last used by a newer Imagery \(its format is 2; this build reads up to 1\)/)
    assert.equal(readFileSync(marker, 'utf8'), newer)
    writeFileSync(marker, was)
    await h.rebuild()
    assert.equal((await h.assets()).size, 1)
  })
})
