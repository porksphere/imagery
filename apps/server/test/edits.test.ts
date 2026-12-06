import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import {
  api,
  type ApplyOpsResponse,
  type AssetV1,
  type CreateUploadResponse,
  type JoinShareResponse,
  type SavedAsset,
  type Session,
  type ShareLink,
  type ShareView,
  type UploadCheckResponse,
  type UploadFileRole,
} from '@imagery/contracts'
import { sha256File } from '../src/library/hash.ts'
import { EDITS_TRASH, TRASH_DAYS } from '../src/library/library.ts'
import { type Harness, harness, makePhoto, makeVideo, outside } from './helpers.ts'

const JUNE = { DateTimeOriginal: '2026:06:01 10:00:00' }
const IN_JUNE = { takenAt: Date.UTC(2026, 5, 1, 10), takenOffset: 0 }
const FOLDER = 'Alice/2026/2026-06'
const DAY = 24 * 60 * 60_000
const ALBUM = '0193b0c0-0000-7000-8000-00000000ed17'

type Extra = { role: UploadFileRole; abs: string; name: string }

describe('edits', () => {
  let h: Harness
  let n = 0
  const at = (name: string, folder = FOLDER) => join(h.root, ...folder.split('/'), name)
  const bytes = (abs: string) => new Uint8Array(readFileSync(abs))
  const photo = (name: string, width = 300, tags?: Record<string, string>) =>
    makePhoto(h.server, outside(name), { width, color: { r: (n += 7) % 255, g: 120, b: 60 }, ...(tags && { tags }) })
  const text = (name: string, content: string) => {
    const abs = outside(name)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, content)
    return abs
  }
  /** A file put into the library folder by hand, as one that was there before. */
  const filed = (from: string, name: string, folder: string) => {
    mkdirSync(dirname(at(name, folder)), { recursive: true })
    copyFileSync(from, at(name, folder))
  }
  /** An edit as an iPhone sends one: under names that say nothing of the photo. */
  const iphone = (edit: string, adjustments?: string): Extra[] => [
    { role: 'rendition', abs: edit, name: 'FullSizeRender.jpg' },
    ...(adjustments ? [{ role: 'adjustments' as const, abs: adjustments, name: 'Adjustments.plist' }] : []),
  ]
  /** What the server asks to be sent, without sending it. */
  const plan = async (abs: string, name: string, extra: Extra[]) => {
    const files = await Promise.all(
      [{ role: 'original' as const, abs, name }, ...extra].map(async (f) => ({ role: f.role, name: f.name, size: readFileSync(f.abs).length, checksum: await sha256File(f.abs) })),
    )
    const created = await h.json<CreateUploadResponse>('POST', api.uploads, { files })
    return created.status === 'upload' ? created.files.map((f) => f.index) : created.status
  }
  const asset = async (id: string) => (await h.assets()).get(id)!
  const got = async (path: string) => {
    const res = await h.request('GET', path)
    assert.equal(res.status, 200, path)
    return { bytes: new Uint8Array(await res.arrayBuffer()), type: res.headers.get('content-type'), name: decodeURIComponent(/''(.*)$/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? '') }
  }
  const version = async (abs: string) => (await sha256File(abs)).slice(0, 12)
  const setAside = (id: string) =>
    readdirSync(join(h.root, ...EDITS_TRASH.split('/')))
      .filter((name) => name.endsWith(id))
      .sort()
      .map((name) => readdirSync(join(h.root, ...EDITS_TRASH.split('/'), name)).sort())
  const revert = (assetId: string) => h.json<ApplyOpsResponse>('POST', api.ops, { ops: [{ type: 'RevertToOriginal', opId: crypto.randomUUID(), assetId }] })
  const as = async <T>(token: string, fn: () => Promise<T>): Promise<T> => {
    const mine = h.token
    h.token = token
    try {
      return await fn()
    } finally {
      h.token = mine
    }
  }

  let first: { id: string; original: string; edit: string }
  let later: { id: string; original: string; edit: string }
  let live: { id: string; original: string; edit: string }

  before(async () => {
    h = await harness()
  })
  after(() => h.close())

  it("files an iPhone's edit beside its photo, under the photo's name", async () => {
    const original = await photo('IMG_0100.jpg', 300, JUNE)
    const edit = await photo('FullSizeRender.jpg', 240)
    const sent = await h.upload(original, 'IMG_0100.jpg', iphone(edit, text('Adjustments.plist', 'cropped')))
    assert.equal(sent.path, `${FOLDER}/IMG_0100.jpg`)
    assert.deepEqual(readdirSync(at('')).sort(), ['IMG_0100 (edited).jpg', 'IMG_0100.AAE', 'IMG_0100.jpg'])
    await h.server.jobs.drain()

    const shown = await asset(sent.id)
    assert.equal(shown.edited, true)
    assert.ok(!('shown' in shown))
    assert.deepEqual([shown.width, shown.height, shown.takenLocal], [240, 200, '2026-06-01T10:00:00'])
    assert.equal(shown.version, await version(edit))
    assert.deepEqual(shown.checksums, [await sha256File(original), await sha256File(edit)])
    assert.deepEqual((await got(api.original(sent.id))).bytes, bytes(edit))
    assert.deepEqual((await got(`${api.original(sent.id)}?unedited`)).bytes, bytes(original))
    first = { id: sent.id, original, edit }
  })

  it('takes an edit made after the photo was backed up', async () => {
    const original = await photo('IMG_0200.jpg', 300, JUNE)
    const sent = await h.upload(original, 'IMG_0200.jpg')
    await h.server.jobs.drain()
    assert.ok(!(await asset(sent.id)).edited)
    assert.equal((await asset(sent.id)).version, await version(original))
    const check = async (abs: string) => (await h.json<UploadCheckResponse>('POST', api.uploadCheck, { checksums: [await sha256File(abs)] })).results[0]!
    assert.deepEqual([(await check(original)).status, (await check(original)).edited], ['present', false])

    const edit = await photo('FullSizeRender.jpg', 200)
    const files = iphone(edit, text('Adjustments.plist', 'filtered'))
    assert.deepEqual(await plan(original, 'IMG_0200.jpg', files), [1, 2])
    assert.equal((await h.upload(original, 'IMG_0200.jpg', files)).id, sent.id)
    assert.deepEqual(bytes(at('IMG_0200 (edited).jpg')), bytes(edit))
    assert.equal(readFileSync(at('IMG_0200.AAE'), 'utf8'), 'filtered')
    await h.server.jobs.drain()

    const shown = await asset(sent.id)
    assert.deepEqual([shown.edited, shown.width, shown.version], [true, 200, await version(edit)])
    assert.deepEqual([(await check(original)).status, (await check(original)).edited], ['present', true])
    assert.deepEqual([(await check(edit)).status, (await check(edit)).assetId], ['present', sent.id])
    assert.equal(await plan(original, 'IMG_0200.jpg', files), 'present')
    assert.equal((await h.assets()).size, 2)
    later = { id: sent.id, original, edit }
  })

  it('replaces an edit with a later one, and keeps the one it replaced in the trash', async () => {
    const edit = await photo('FullSizeRender.jpg', 180)
    assert.deepEqual(await plan(later.original, 'IMG_0200.jpg', iphone(edit)), [1])
    await h.upload(later.original, 'IMG_0200.jpg', iphone(edit))
    assert.deepEqual(bytes(at('IMG_0200 (edited).jpg')), bytes(edit))
    assert.ok(!existsSync(at('IMG_0200.AAE')))
    assert.deepEqual(setAside(later.id), [['IMG_0200 (edited).jpg', 'IMG_0200.AAE']])
    await h.server.jobs.drain()
    assert.deepEqual([(await asset(later.id)).width, (await asset(later.id)).version], [180, await version(edit)])
    later.edit = edit
  })

  it('reverts a photo to its original, the edit kept in the trash for its days', async () => {
    assert.equal((await revert(later.id)).results[0]!.status, 'applied')
    assert.ok(!existsSync(at('IMG_0200 (edited).jpg')))
    assert.deepEqual(setAside(later.id), [['IMG_0200 (edited).jpg', 'IMG_0200.AAE'], ['IMG_0200 (edited).jpg']])
    await h.server.jobs.drain()
    const shown = await asset(later.id)
    assert.deepEqual([shown.edited, shown.width, shown.version], [false, 300, await version(later.original)])
    assert.deepEqual((await got(api.original(later.id))).bytes, bytes(later.original))
    assert.equal((await revert(later.id)).results[0]!.status, 'applied')
    assert.deepEqual(setAside(later.id).length, 2)

    h.server.library.purgeTrash(Date.now() + (TRASH_DAYS - 1) * DAY)
    assert.equal(setAside(later.id).length, 2)
    h.server.library.purgeTrash(Date.now() + (TRASH_DAYS + 1) * DAY)
    assert.equal(setAside(later.id).length, 0)
    assert.ok(existsSync(at('IMG_0200.jpg')))

    // The same edit made again on the phone is taken again.
    assert.deepEqual(await plan(later.original, 'IMG_0200.jpg', iphone(later.edit)), [1])
  })

  it('puts right an edit that was filed as a photo of its own', async () => {
    // As uploads were filed before they were named after their photo: the folder reads two photos.
    const original = await photo('IMG_0300.jpg', 300, JUNE)
    const edit = await photo('FullSizeRender.jpg', 220)
    const adjustments = text('Adjustments.plist', 'straightened')
    filed(original, 'IMG_0300.jpg', FOLDER)
    filed(edit, 'FullSizeRender.jpg', FOLDER)
    filed(adjustments, 'Adjustments.plist', FOLDER)
    await h.settle()
    const byPath = async (path: string) => [...(await h.assets()).values()].find((a) => a.path === path)
    const id = (await byPath(`${FOLDER}/IMG_0300.jpg`))!.id
    assert.ok(await byPath(`${FOLDER}/FullSizeRender.jpg`))

    assert.equal(await plan(original, 'IMG_0300.jpg', iphone(edit, adjustments)), 'present')
    assert.deepEqual(
      ['IMG_0300 (edited).jpg', 'IMG_0300.AAE', 'FullSizeRender.jpg', 'Adjustments.plist'].map((name) => existsSync(at(name))),
      [true, true, false, false],
    )
    await h.server.jobs.drain()
    assert.equal(await byPath(`${FOLDER}/FullSizeRender.jpg`), undefined)
    assert.deepEqual([(await asset(id)).edited, (await asset(id)).width], [true, 220])
  })

  it('leaves one somebody has marked as the photo it became, and takes other adjustments than those beside it', async () => {
    const old = 'Alice/2025'
    const original = await photo('IMG_0400.jpg')
    const edit = await photo('FullSizeRender.jpg', 210)
    const kept = await photo('IMG_0500.jpg')
    const marked = await photo('FullSizeRender.jpg', 190)
    filed(original, 'IMG_0400.jpg', old)
    filed(edit, 'FullSizeRender (2).jpg', old)
    filed(text('Adjustments.plist', 'an earlier edit'), 'Adjustments (2).plist', old)
    filed(kept, 'IMG_0500.jpg', old)
    filed(marked, 'FullSizeRender.jpg', old)
    await h.settle()
    const byPath = async (path: string) => [...(await h.assets()).values()].find((a) => a.path === path)

    const adjustments = text('Adjustments.plist', 'a later edit')
    assert.deepEqual(await plan(original, 'IMG_0400.jpg', iphone(edit, adjustments)), [2])
    assert.ok(existsSync(at('IMG_0400 (edited).jpg', old)) && existsSync(at('Adjustments (2).plist', old)))
    await h.upload(original, 'IMG_0400.jpg', iphone(edit, adjustments))
    assert.equal(readFileSync(at('IMG_0400.AAE', old), 'utf8'), 'a later edit')
    assert.deepEqual(bytes(at('IMG_0400 (edited).jpg', old)), bytes(edit))

    const favorite = (await byPath(`${old}/FullSizeRender.jpg`))!.id
    await h.json('POST', api.ops, { ops: [{ type: 'SetFavorite', opId: crypto.randomUUID(), assetId: favorite, value: true }] })
    assert.deepEqual(await plan(kept, 'IMG_0500.jpg', iphone(marked)), [1])
    await h.upload(kept, 'IMG_0500.jpg', iphone(marked))
    await h.server.jobs.drain()
    assert.equal((await asset(favorite)).favorite, true)
    assert.equal((await byPath(`${old}/IMG_0500.jpg`))!.edited, true)
  })

  it("keeps a RAW's JPEG from the camera under its own name, as no edit", async () => {
    const raw = outside('DSC_0001.DNG')
    mkdirSync(dirname(raw), { recursive: true })
    copyFileSync(await photo('DSC_0001.jpg', 300, JUNE), raw)
    const jpeg = await photo('DSC_0001.JPG', 300)
    const sent = await h.upload(raw, 'DSC_0001.DNG', [{ role: 'rendition', abs: jpeg, name: 'DSC_0001.JPG' }])
    assert.ok(existsSync(at('DSC_0001.DNG')) && existsSync(at('DSC_0001.JPG')))
    await h.server.jobs.drain()
    assert.equal((await asset(sent.id)).edited, false)
    assert.equal(await plan(raw, 'DSC_0001.DNG', [{ role: 'rendition', abs: await photo('DSC_0001.JPG', 280), name: 'DSC_0001.JPG' }]), 'present')
    assert.equal((await revert(sent.id)).results[0]!.status, 'applied')
    assert.ok(existsSync(at('DSC_0001.JPG')))
  })

  it('files an edited video beside its original, and plays the edit', async () => {
    const original = makeVideo(outside('IMG_0600.mp4'), 2)
    const edit = makeVideo(outside('FullSizeRender.mov'), 1)
    const sent = await h.upload(original, 'IMG_0600.mp4', [{ role: 'rendition', abs: edit, name: 'FullSizeRender.mov' }], IN_JUNE)
    assert.ok(existsSync(at('IMG_0600 (edited).mov')))
    await h.settle()
    const shown = await asset(sent.id)
    assert.deepEqual([shown.kind, shown.edited], ['video', true])
    assert.ok(shown.durationMs! < 1500, `${shown.durationMs}`)
    const played = await got(api.original(sent.id))
    assert.deepEqual([played.type, played.name], ['video/quicktime', 'IMG_0600.mov'])
    assert.deepEqual(played.bytes, bytes(edit))
    assert.equal((await got(`${api.original(sent.id)}?unedited`)).type, 'video/mp4')
    assert.equal((await h.assets()).size, 8)
  })

  it('gives anyone but its owner the edit alone: no original, and no video of what was cut from a Live Photo', async () => {
    const original = await photo('IMG_0700.jpg', 300, JUNE)
    const edit = await photo('FullSizeRender.jpg', 150)
    const motion = makeVideo(outside('IMG_0700.mov'))
    const sent = await h.upload(original, 'IMG_0700.jpg', [{ role: 'paired_video', abs: motion, name: 'IMG_0700.mov' }, ...iphone(edit)])
    await h.settle()
    live = { id: sent.id, original, edit }
    assert.deepEqual([(await asset(live.id)).kind, (await asset(live.id)).edited], ['live', true])
    assert.equal((await h.request('GET', `/api/assets/${live.id}/paired-video`)).status, 200)

    await h.json('POST', api.ops, {
      ops: [
        { type: 'CreateAlbum', opId: crypto.randomUUID(), albumId: ALBUM, name: 'Edited' },
        { type: 'AddToAlbum', opId: crypto.randomUUID(), albumId: ALBUM, assetIds: [first.id, live.id] },
      ],
    })
    await h.json('POST', api.users, { name: 'Bob', password: 'another horse' })
    const login = await h.server.app.request(api.login, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Bob', password: 'another horse' }) })
    const bob = ((await login.json()) as Session).token
    const bobId = (await as(bob, () => h.json<{ id: string }>('GET', api.me))).id
    await h.json('PUT', api.albumPerson(ALBUM, bobId), { access: 'view' })

    const theirs = await as(bob, () => h.assets())
    const seen = (id: string) => {
      const a = theirs.get(id) as AssetV1
      return [a.kind, a.edited, a.path, a.mime]
    }
    assert.deepEqual(seen(first.id), ['photo', false, 'IMG_0100.jpg', 'image/jpeg'])
    assert.deepEqual(seen(live.id), ['photo', false, 'IMG_0700.jpg', 'image/jpeg'])
    const fetched = await as(bob, () => got(api.original(first.id)))
    assert.deepEqual([fetched.name, fetched.bytes], ['IMG_0100.jpg', bytes(first.edit)])
    assert.equal((await as(bob, () => h.request('GET', `${api.original(first.id)}?unedited`))).status, 403)
    assert.equal((await as(bob, () => h.request('GET', `/api/assets/${live.id}/paired-video`))).status, 404)

    // One photo, asked for by itself, is what its feed says of it to whoever asks.
    const one = (id: string) => h.json<AssetV1>('GET', api.asset(id))
    const mine = await one(live.id)
    assert.deepEqual([mine.edited, mine.kind, mine.version, 'shown' in mine], [true, 'live', await version(edit), false])
    assert.deepEqual(await as(bob, () => one(live.id)), theirs.get(live.id))
    assert.equal((await as(bob, () => h.request('GET', api.asset(later.id)))).status, 404)

    const saved = await as(bob, () => h.json<SavedAsset>('POST', api.saveAsset(live.id)))
    await h.settle()
    const copy = (await as(bob, () => h.assets())).get(saved.assetId)!
    assert.deepEqual([copy.path, copy.kind, copy.edited, copy.checksum], ['Bob/2026/2026-06/IMG_0700.jpg', 'photo', false, await sha256File(edit)])
    assert.deepEqual(readdirSync(join(h.root, 'Bob', '2026', '2026-06')), ['IMG_0700.jpg'])
    assert.deepEqual(await as(bob, () => h.json<SavedAsset>('POST', api.saveAsset(live.id))), { assetId: saved.assetId, already: true })

    const link = await h.json<ShareLink>('POST', api.links, { albumId: ALBUM, access: 'add' })
    const anon = (method: string, path: string, guest?: string, body?: unknown) =>
      h.server.app.request(`${api.share(link.token)}${path}`, {
        method,
        headers: { ...(guest && { 'x-imagery-guest': guest }), ...(body !== undefined && { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    const page = (await (await anon('GET', '')).json()) as ShareView
    assert.deepEqual(page.assets.map((a) => [a.id, a.kind]).sort(), [[first.id, 'photo'], [live.id, 'photo']].sort())
    const download = await anon('GET', `/assets/${first.id}/original?download`)
    assert.match(download.headers.get('content-disposition')!, /IMG_0100\.jpg$/)
    assert.deepEqual(new Uint8Array(await download.arrayBuffer()), bytes(first.edit))
    assert.equal((await anon('GET', `/assets/${live.id}/paired-video`)).status, 404)

    // Someone adding a photo the owner already has brings it into the album, not an edit of it.
    const guest = ((await (await anon('POST', '/guest', undefined, { name: 'Carol' })).json()) as JoinShareResponse).token
    const described = async (role: UploadFileRole, abs: string, name: string) => ({ role, name, size: readFileSync(abs).length, checksum: await sha256File(abs) })
    const offered = await anon('POST', '/uploads', guest, {
      files: [await described('original', later.original, 'IMG_0200.jpg'), await described('rendition', later.edit, 'FullSizeRender.jpg')],
    })
    assert.equal(((await offered.json()) as { status: string }).status, 'present')
    assert.ok(!existsSync(at('IMG_0200 (edited).jpg')))
  })

  it('reads every edit back from the folder alone', async () => {
    const state = async () => [...(await h.assets()).values()].map((a) => `${a.path} ${a.kind}${a.edited ? ' edited' : ''} ${a.version}`).sort()
    const before = await state()
    assert.equal(before.filter((line) => line.includes(' edited')).length, 6)
    await h.rebuild()
    assert.deepEqual(await state(), before)
  })
})
