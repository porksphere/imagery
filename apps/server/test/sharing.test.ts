import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import {
  type AlbumList,
  api,
  type AssetList,
  type GuestUploadResponse,
  type JoinShareResponse,
  type MapPoints,
  type SearchResults,
  type ShareLink,
  type ShareLinkList,
  type ShareView,
  type TimelineBucket,
  type TimelineBuckets,
} from '@imagery/contracts'
import { sha256File } from '../src/library/hash.ts'
import { type Harness, harness, makePhoto, outside } from './helpers.ts'

const LISBON = { DateTimeOriginal: '2026:05:01 10:00:00', GPSLatitude: 38.7139, GPSLongitude: -9.1394 }

describe('share links', () => {
  let h: Harness
  let inAlbum: string
  let elsewhere: string
  const albumId = '0193b0c0-0000-7000-8000-00000000a1b1'

  /** A request from someone with no account: only the link, and what their browser kept. */
  const anon = (method: string, path: string, opts: { body?: unknown; guest?: string; unlock?: string } = {}) =>
    h.server.app.request(path, {
      method,
      headers: {
        ...(opts.guest && { 'x-imagery-guest': opts.guest }),
        ...(opts.unlock && { 'x-imagery-unlock': opts.unlock }),
        ...(opts.body !== undefined && !(opts.body instanceof Uint8Array) && { 'content-type': 'application/json' }),
      },
      body: opts.body === undefined ? undefined : opts.body instanceof Uint8Array ? opts.body : JSON.stringify(opts.body),
    })
  const view = async (token: string, opts: { guest?: string; unlock?: string } = {}) => {
    const res = await anon('GET', api.share(token), opts)
    assert.equal(res.status, 200, await res.clone().text())
    return (await res.json()) as ShareView
  }
  const link = (body: object) => h.json<ShareLink>('POST', api.links, body)
  const joinAs = async (token: string, name: string) => ((await (await anon('POST', `${api.share(token)}/guest`, { body: { name } })).json()) as JoinShareResponse).token

  /** A guest's upload, through the link, in the parts the phones use. */
  const guestUpload = async (token: string, guest: string, abs: string, name: string) => {
    const bytes = readFileSync(abs)
    const res = await anon('POST', `${api.share(token)}/uploads`, {
      guest,
      body: { files: [{ role: 'original', name, size: bytes.length, checksum: await sha256File(abs) }] },
    })
    if (res.status !== 200) return res
    const created = (await res.json()) as GuestUploadResponse
    if (created.status === 'present') return created
    const put = await anon('PUT', `${api.share(token)}/uploads/${created.uploadId}/files/0/parts/0`, { guest, body: new Uint8Array(bytes) })
    assert.equal(put.status, 204)
    return anon('POST', `${api.share(token)}/uploads/${created.uploadId}/complete`, { guest })
  }

  before(async () => {
    h = await harness()
    inAlbum = (await h.upload(await makePhoto(h.server, outside('belem.jpg'), { color: { r: 1, g: 90, b: 200 }, tags: LISBON }), 'belem.jpg')).id
    elsewhere = (await h.upload(await makePhoto(h.server, outside('home.jpg'), { color: { r: 200, g: 9, b: 1 }, tags: LISBON }), 'home.jpg')).id
    await h.settle()
    await h.json('POST', api.ops, {
      ops: [
        { type: 'CreateAlbum', opId: crypto.randomUUID(), albumId, name: 'Lisbon' },
        { type: 'AddToAlbum', opId: crypto.randomUUID(), albumId, assetIds: [inAlbum] },
      ],
    })
  })
  after(() => h.close())

  it("shows an album to anyone with its link, where the photos were taken only if it says, and only the album's photos", async () => {
    const shared = await link({ albumId, access: 'view' })
    assert.equal(shared.expiresAt, null)
    assert.equal(shared.url, null)
    const page = await view(shared.token)
    assert.equal(page.name, 'Lisbon')
    assert.equal(page.owner, 'Alice')
    assert.deepEqual(page.assets.map((a) => [a.id, a.place, a.addedBy, a.yours]), [[inAlbum, null, 'Alice', false]])
    assert.ok(!('path' in page.assets[0]!) && !('checksum' in page.assets[0]!))

    await h.json('PATCH', api.link(shared.id), { showLocation: true })
    assert.equal((await view(shared.token)).assets[0]!.place?.city, 'Lisbon')

    assert.equal((await anon('GET', `${api.share(shared.token)}/assets/${inAlbum}/thumbnail`)).status, 200)
    assert.equal((await anon('GET', `${api.share(shared.token)}/assets/${elsewhere}/thumbnail`)).status, 404)
    const original = await anon('GET', `${api.share(shared.token)}/assets/${inAlbum}/original?download`)
    assert.equal(original.status, 200)
    assert.match(original.headers.get('content-disposition')!, /^attachment/)
    assert.match(original.headers.get('content-security-policy')!, /sandbox/)

    await h.json('PATCH', api.link(shared.id), { allowDownload: false })
    assert.equal((await anon('GET', `${api.share(shared.token)}/assets/${inAlbum}/original`)).status, 403)
    assert.equal((await anon('POST', `${api.share(shared.token)}/guest`, { body: { name: 'Sam' } })).status, 403)
    assert.equal((await anon('GET', api.share('not-a-link-at-all'))).status, 404)
  })

  it('stops at once when turned off, ends when it expires, and asks for its password', async () => {
    const shared = await link({ albumId, access: 'view', password: 'tram 28' })
    const locked = await anon('GET', api.share(shared.token))
    assert.equal(locked.status, 401)
    assert.equal(((await locked.json()) as { passwordRequired: boolean }).passwordRequired, true)
    assert.equal((await anon('GET', `${api.share(shared.token)}/assets/${inAlbum}/thumbnail`)).status, 401)
    assert.equal((await anon('POST', `${api.share(shared.token)}/unlock`, { body: { password: 'tram 15' } })).status, 403)
    const { unlock } = (await (await anon('POST', `${api.share(shared.token)}/unlock`, { body: { password: 'tram 28' } })).json()) as { unlock: string }
    assert.equal((await view(shared.token, { unlock })).name, 'Lisbon')
    assert.equal((await anon('GET', `${api.share(shared.token)}/assets/${inAlbum}/thumbnail?unlock=${encodeURIComponent(unlock)}`)).status, 200)
    // A new password, and what the old one opened is closed again.
    await h.json('PATCH', api.link(shared.id), { password: 'tram 12' })
    assert.equal((await anon('GET', api.share(shared.token), { unlock })).status, 401)

    await h.json('PATCH', api.link(shared.id), { password: null, expiresAt: Date.now() - 1000 })
    assert.equal((await anon('GET', api.share(shared.token))).status, 410)
    await h.json('PATCH', api.link(shared.id), { expiresAt: null })
    assert.equal((await anon('GET', api.share(shared.token))).status, 200)

    assert.equal((await h.request('DELETE', api.link(shared.id))).status, 204)
    assert.equal((await anon('GET', api.share(shared.token))).status, 404)
    assert.ok(!(await h.json<ShareLinkList>('GET', api.links)).links.some((l) => l.id === shared.id))
  })

  it("takes guests' photos into the owner's Contributions folder and the album, and lets each remove only their own", async () => {
    const collect = await link({ albumId, access: 'add' })
    assert.ok(collect.expiresAt! > Date.now() + 29 * 86_400_000 && collect.expiresAt! < Date.now() + 31 * 86_400_000)
    const sam = await joinAs(collect.token, 'Sam')
    const kim = await joinAs(collect.token, 'Kim')
    assert.equal((await anon('POST', `${api.share(collect.token)}/uploads`, { body: { files: [] } })).status, 401)

    const photo = await makePhoto(h.server, outside('sams-tram.jpg'), { color: { r: 250, g: 200, b: 0 }, tags: LISBON })
    h.server.config.keepFreeBytes = Number.MAX_SAFE_INTEGER
    assert.equal(((await guestUpload(collect.token, sam, photo, 'tram.jpg')) as Response).status, 507, 'never past the room kept for the owner')
    delete h.server.config.keepFreeBytes
    const res = (await guestUpload(collect.token, sam, photo, 'tram.jpg')) as Response
    assert.equal(res.status, 200)
    const { assetId } = (await res.json()) as { assetId: string }
    assert.ok(existsSync(join(h.root, 'Alice', 'Contributions', 'Lisbon', 'Sam', 'tram.jpg')))
    await h.settle()

    const asSam = await view(collect.token, { guest: sam })
    assert.equal(asSam.guest?.name, 'Sam')
    assert.deepEqual(
      asSam.assets.map((a) => [a.id === assetId ? 'tram' : 'belem', a.addedBy, a.yours]).sort(),
      [
        ['belem', 'Alice', false],
        ['tram', 'Sam', true],
      ],
    )
    assert.equal((await view(collect.token, { guest: kim })).assets.find((a) => a.id === assetId)!.yours, false)
    assert.equal((await h.json<{ links: ShareLink[] }>('GET', `${api.links}?album=${albumId}`)).links.find((l) => l.id === collect.id)!.guests, 2)

    // The same photo again joins the album once; the owner's own photo, sent by a guest, joins it too.
    const again = (await guestUpload(collect.token, kim, photo, 'tram.jpg')) as GuestUploadResponse
    assert.deepEqual(again, { status: 'present', assetId })

    const page = outside('page.jpg')
    mkdirSync(dirname(page), { recursive: true })
    writeFileSync(page, '<html><script>alert(1)</script></html>')
    assert.equal(((await guestUpload(collect.token, sam, page, 'page.jpg')) as Response).status, 415)

    assert.equal((await anon('DELETE', `${api.share(collect.token)}/assets/${assetId}`, { guest: kim })).status, 403)
    assert.equal((await anon('DELETE', `${api.share(collect.token)}/assets/${inAlbum}`, { guest: sam })).status, 403)
    assert.equal((await anon('DELETE', `${api.share(collect.token)}/assets/${assetId}`, { guest: sam })).status, 204)
    assert.ok(!(await view(collect.token)).assets.some((a) => a.id === assetId))
    assert.ok((await h.json<AssetList>('GET', api.trash)).assets.some((a) => a.id === assetId))

    // The owner's own photo, which a guest's copy joined, stays the owner's when the guest takes it out.
    const own = join(h.root, (await h.assets()).get(elsewhere)!.path)
    assert.deepEqual(await guestUpload(collect.token, sam, own, 'home.jpg'), { status: 'present', assetId: elsewhere })
    assert.equal((await anon('DELETE', `${api.share(collect.token)}/assets/${elsewhere}`, { guest: sam })).status, 204)
    assert.equal((await h.assets()).get(elsewhere)?.deletedAt, null)
  })

  it("keeps guests' photos out of the owner's Photos, map and search, until the owner moves the file out of Contributions", async () => {
    const collect = await link({ albumId, access: 'add' })
    const ana = await joinAs(collect.token, 'Ana')
    const photo = await makePhoto(h.server, outside('anas-castle.jpg'), { color: { r: 20, g: 220, b: 90 }, tags: LISBON })
    const { assetId } = (await ((await guestUpload(collect.token, ana, photo, 'castle.jpg')) as Response).json()) as { assetId: string }
    await h.settle()

    const inPhotos = async () => {
      const ids: string[] = []
      for (const { month } of (await h.json<TimelineBuckets>('GET', api.buckets)).buckets) ids.push(...(await h.json<TimelineBucket>('GET', api.bucket(month))).ids)
      return ids.includes(assetId)
    }
    assert.equal(await inPhotos(), false)
    assert.ok(!(await h.json<MapPoints>('GET', api.map)).ids.includes(assetId))
    assert.ok(!(await h.json<SearchResults>('GET', `${api.search}?q=castle`)).assets.some((a) => a.id === assetId))
    assert.equal((await h.assets()).get(assetId)?.albumOnly, true)
    assert.ok((await view(collect.token)).assets.some((a) => a.id === assetId))

    renameSync(join(h.root, 'Alice', 'Contributions', 'Lisbon', 'Ana', 'castle.jpg'), join(h.root, 'Alice', 'castle.jpg'))
    await h.settle()
    assert.equal(await inPhotos(), true)
    assert.equal((await h.assets()).get(assetId)?.albumOnly, false)
  })

  it('shares a few photos as an album only the link shows, until it is given a name', async () => {
    const shared = await link({ assetIds: [inAlbum, elsewhere], access: 'view' })
    assert.equal(shared.selection, true)
    assert.equal(shared.name, '2 photos')
    assert.equal((await view(shared.token)).assets.length, 2)
    assert.ok(!(await h.json<AlbumList>('GET', api.albums)).albums.some((a) => a.id === shared.albumId))
    assert.ok(!(await h.feed()).events.some((e) => e.type === 'AlbumV1' && e.data.id === shared.albumId))
    await h.server.jobs.drain()
    assert.ok(!existsSync(join(h.root, '.imagery', 'albums', 'Alice', '.json')))

    const named = await h.json<ShareLink>('PATCH', api.link(shared.id), { albumName: 'Picnic' })
    assert.equal(named.selection, false)
    assert.ok((await h.json<AlbumList>('GET', api.albums)).albums.some((a) => a.id === shared.albumId && a.name === 'Picnic'))
    await h.server.jobs.drain()
    assert.ok(existsSync(join(h.root, '.imagery', 'albums', 'Alice', 'Picnic.json')))

    const brief = await link({ assetIds: [elsewhere], access: 'view' })
    await h.request('DELETE', api.link(brief.id))
    assert.equal((await anon('GET', api.share(brief.token))).status, 404)
    assert.ok(!(await h.feed()).events.some((e) => e.type === 'AlbumV1' && e.data.id === brief.albumId))
  })

  it('makes links from the public address once one is set', async () => {
    await h.json('PUT', api.serverSettings, { publicUrl: 'https://photos.example.com/' })
    const shared = await link({ albumId, access: 'view' })
    assert.equal(shared.url, `https://photos.example.com/s/${shared.token}`)
  })
})

describe("guests' folders", () => {
  let h: Harness
  const albumId = '0193b0c0-0000-7000-8000-00000000b2c2'
  before(async () => {
    h = await harness()
    await h.json('POST', api.ops, { ops: [{ type: 'CreateAlbum', opId: crypto.randomUUID(), albumId, name: 'Party' }] })
  })
  after(() => h.close())

  const anon = (method: string, path: string, opts: { body?: unknown; guest?: string } = {}) =>
    h.server.app.request(path, {
      method,
      headers: {
        ...(opts.guest && { 'x-imagery-guest': opts.guest }),
        ...(opts.body !== undefined && !(opts.body instanceof Uint8Array) && { 'content-type': 'application/json' }),
      },
      body: opts.body === undefined ? undefined : opts.body instanceof Uint8Array ? opts.body : JSON.stringify(opts.body),
    })
  const add = async (token: string, guest: string, abs: string, name: string) => {
    const bytes = readFileSync(abs)
    const created = (await (
      await anon('POST', `${api.share(token)}/uploads`, { guest, body: { files: [{ role: 'original', name, size: bytes.length, checksum: await sha256File(abs) }] } })
    ).json()) as GuestUploadResponse
    assert.equal(created.status, 'upload')
    if (created.status !== 'upload') return
    await anon('PUT', `${api.share(token)}/uploads/${created.uploadId}/files/0/parts/0`, { guest, body: new Uint8Array(bytes) })
    assert.equal((await anon('POST', `${api.share(token)}/uploads/${created.uploadId}/complete`, { guest })).status, 200)
  }
  const addedBy = async (token: string) => (await ((await anon('GET', api.share(token))).json() as Promise<ShareView>)).assets.map((a) => a.addedBy).sort()

  it('gives two guests of one name a name and a folder each, which a rebuilt library still knows them by', async () => {
    const collect = await h.json<ShareLink>('POST', api.links, { albumId, access: 'add' })
    const first = (await (await anon('POST', `${api.share(collect.token)}/guest`, { body: { name: 'Sam' } })).json()) as JoinShareResponse
    const second = (await (await anon('POST', `${api.share(collect.token)}/guest`, { body: { name: 'sam' } })).json()) as JoinShareResponse
    assert.equal(first.guest.name, 'Sam')
    assert.equal(second.guest.name, 'sam (2)')

    await add(collect.token, first.token, await makePhoto(h.server, outside('cake.jpg'), { color: { r: 240, g: 10, b: 120 } }), 'IMG_0001.jpg')
    await add(collect.token, second.token, await makePhoto(h.server, outside('balloons.jpg'), { color: { r: 10, g: 240, b: 120 } }), 'IMG_0001.jpg')
    assert.ok(existsSync(join(h.root, 'Alice', 'Contributions', 'Party', 'Sam', 'IMG_0001.jpg')))
    assert.ok(existsSync(join(h.root, 'Alice', 'Contributions', 'Party', 'sam (2)', 'IMG_0001.jpg')))
    await h.settle()
    assert.deepEqual(await addedBy(collect.token), ['Sam', 'sam (2)'])

    // The links are the database's and go with it; the album and who added what are the folder's.
    await h.rebuild()
    const again = await h.json<ShareLink>('POST', api.links, { albumId, access: 'view' })
    assert.deepEqual(await addedBy(again.token), ['Sam', 'sam (2)'])
  })
})

describe('link previews', () => {
  let h: Harness
  const albumId = '0193b0c0-0000-7000-8000-00000000c3d3'
  before(async () => {
    const web = mkdtempSync(join(tmpdir(), 'imagery-web-'))
    writeFileSync(join(web, 'index.html'), '<!doctype html><html><head><title>Imagery</title></head><body><div id="root"></div></body></html>')
    h = await harness({ webDist: web })
    const photo = (await h.upload(await makePhoto(h.server, outside('pier.jpg'), { color: { r: 30, g: 60, b: 200 }, width: 1600, height: 1200 }), 'pier.jpg')).id
    await h.settle()
    await h.json('POST', api.ops, {
      ops: [
        { type: 'CreateAlbum', opId: crypto.randomUUID(), albumId, name: 'Lisbon & "friends"' },
        { type: 'AddToAlbum', opId: crypto.randomUUID(), albumId, assetIds: [photo] },
      ],
    })
  })
  after(() => h.close())

  const page = async (token: string) => {
    const res = await h.server.app.request(`/s/${token}`, { headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'photos.example.com' } })
    assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow')
    return res.text()
  }
  const tag = (html: string, property: string) => new RegExp(`<meta property="${property}" content="([^"]*)"`).exec(html)?.[1]

  it("gives a link's page the album's name, count and cover for a messenger to show, and no more than its password allows", async () => {
    const open = await h.json<ShareLink>('POST', api.links, { albumId, access: 'add' })
    const html = await page(open.token)
    assert.equal(tag(html, 'og:title'), 'Lisbon &#38; &#34;friends&#34;')
    assert.equal(tag(html, 'og:description'), '1 item shared by Alice · Add yours too')
    assert.equal(tag(html, 'og:image'), `https://photos.example.com/api/s/${open.token}/cover.jpg`)
    assert.match(html, /<title>Lisbon &#38; &#34;friends&#34; · Imagery<\/title>/)
    const cover = await h.server.app.request(`${api.share(open.token)}/cover.jpg`)
    assert.equal(cover.status, 200)
    assert.equal(cover.headers.get('content-type'), 'image/jpeg')
    const bytes = new Uint8Array(await cover.arrayBuffer())
    assert.ok(bytes[0] === 0xff && bytes[1] === 0xd8 && bytes.length < 300_000)

    const locked = await h.json<ShareLink>('POST', api.links, { albumId, access: 'view', password: 'tram 28' })
    const quiet = await page(locked.token)
    assert.equal(tag(quiet, 'og:title'), 'Shared album')
    assert.equal(tag(quiet, 'og:image'), undefined)
    assert.ok(!quiet.includes('Lisbon'))
    assert.equal((await h.server.app.request(`${api.share(locked.token)}/cover.jpg`)).status, 401)

    await h.request('DELETE', api.link(open.id))
    assert.equal(tag(await page(open.token), 'og:description'), 'This link has ended.')
  })
})

describe('signing in', () => {
  let h: Harness
  before(async () => {
    h = await harness()
  })
  after(() => h.close())

  it('waits out a quarter of an hour after ten wrong passwords from one address', async () => {
    const tryAs = (password: string) =>
      h.server.app.request(api.login, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Alice', password }),
      })
    for (let i = 0; i < 10; i++) assert.equal((await tryAs(`wrong horse ${i}`)).status, 401)
    const limited = await tryAs('correct horse')
    assert.equal(limited.status, 429)
    assert.ok(Number(limited.headers.get('retry-after')) > 800)
  })
})
