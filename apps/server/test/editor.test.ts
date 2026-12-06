import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import sharp from 'sharp'
import { api, type ApplyOpsResponse, type EditOpened, type PhotoEdit, type Session } from '@imagery/contracts'
import { cropOf, frameOf, NEUTRAL, radians, readKept, shrunkToFit, writeKept } from '@imagery/edit'
import { sha256File } from '../src/library/hash.ts'
import { EDITS_TRASH } from '../src/library/library.ts'
import { type Harness, harness, makePhoto, makeVideo, outside } from './helpers.ts'

const JUNE = { DateTimeOriginal: '2026:06:01 10:00:00', Make: 'Imagery', Model: 'Test' }
const FOLDER = 'Alice/2026/2026-06'
const ALBUM = '0193b0c0-0000-7000-8000-00000000ed18'

const RED = [255, 0, 0]
const GREEN = [0, 255, 0]
const BLUE = [0, 0, 255]
const WHITE = [255, 255, 255]

describe('the editor', () => {
  let h: Harness
  const at = (name: string) => join(h.root, ...FOLDER.split('/'), name)
  const edit = (over: Partial<PhotoEdit>): PhotoEdit => ({ ...NEUTRAL, ...over })

  /** A photo in four quarters, so where each ends up says how it was turned: red and green over blue and white. */
  const quarters = async (name: string, tags: Record<string, string | number> = {}) => {
    const abs = outside(name)
    mkdirSync(dirname(abs), { recursive: true })
    const [width, height] = [400, 200]
    const pixels = Buffer.alloc(width * height * 3)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) pixels.set(y < height / 2 ? (x < width / 2 ? RED : GREEN) : x < width / 2 ? BLUE : WHITE, (y * width + x) * 3)
    }
    await sharp(pixels, { raw: { width, height, channels: 3 } }).jpeg({ quality: 95, chromaSubsampling: '4:4:4' }).toFile(abs)
    // Each its own photo to the library, which knows one by its bytes.
    await h.server.processing.exiftool.write(abs, { ...JUNE, Software: name, ...tags } as never, ['-overwrite_original'])
    return abs
  }
  const sent = async (name: string, abs: string) => {
    const asset = await h.upload(abs, name)
    await h.server.jobs.drain()
    return asset.id
  }
  const picture = async (abs: string) => {
    const { data, info } = await sharp(abs).raw().toBuffer({ resolveWithObject: true })
    const colour = (x: number, y: number) => [...data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3)]
    return { width: info.width, height: info.height, colour }
  }
  const near = (actual: number[], wanted: number[], within = 12) => assert.ok(actual.every((v, i) => Math.abs(v - wanted[i]!) <= within), `${actual} is not ${wanted}`)
  const open = (id: string) => h.json<EditOpened>('GET', api.edit(id))
  const save = (id: string, wanted: PhotoEdit, base: string) => h.request('PUT', api.edit(id), { edit: wanted, base })
  const saved = async (id: string, wanted: PhotoEdit) => {
    const res = await save(id, wanted, (await open(id)).base)
    assert.equal(res.status, 204, await res.text())
    await h.server.jobs.drain()
  }
  const asset = async (id: string) => (await h.assets()).get(id)!
  const setAside = (id: string) =>
    readdirSync(join(h.root, ...EDITS_TRASH.split('/')))
      .filter((name) => name.endsWith(id))
      .sort()
      .map((name) => readdirSync(join(h.root, ...EDITS_TRASH.split('/'), name)).sort())
  const revert = (assetId: string) => h.json<ApplyOpsResponse>('POST', api.ops, { ops: [{ type: 'RevertToOriginal', opId: crypto.randomUUID(), assetId }] })

  let id: string
  let original: string

  before(async () => {
    h = await harness()
    original = await quarters('IMG_0100.jpg')
    id = await sent('IMG_0100.jpg', original)
  })
  after(() => h.close())

  it('opens a photo to start on, with a picture of it to work on', async () => {
    const opened = await open(id)
    assert.deepEqual({ ...opened, auto: null }, { edit: null, over: false, base: await sha256File(original), width: 400, height: 200, auto: null })
    assert.ok(opened.auto.low <= 0.2 && opened.auto.high >= 0.75 && opened.auto.gamma > 0)
    const res = await h.request('GET', api.editSource(id))
    assert.deepEqual([res.status, res.headers.get('content-type')], [200, 'image/jpeg'])
    const source = await sharp(Buffer.from(await res.arrayBuffer())).metadata()
    assert.deepEqual([source.width, source.height], [400, 200])
  })

  it('draws an edit from the photo and files it beside it, with what the editor was set to', async () => {
    // Mirrored, turned a quarter clockwise, and its top half kept: white beside green.
    const wanted = edit({ flip: true, turns: 1, crop: { x: 0.5, y: 0.25, width: 1, height: 0.5 } })
    await saved(id, wanted)
    assert.deepEqual(readdirSync(at('')).sort(), ['IMG_0100 (edited).jpg', 'IMG_0100.AAE', 'IMG_0100.jpg'])
    const drawn = await picture(at('IMG_0100 (edited).jpg'))
    assert.deepEqual([drawn.width, drawn.height], [200, 200])
    near(drawn.colour(50, 100), WHITE)
    near(drawn.colour(150, 100), GREEN)
    assert.deepEqual(readKept(readFileSync(at('IMG_0100.AAE'), 'utf8')), { edit: wanted, over: false })

    const shown = await asset(id)
    assert.deepEqual([shown.edited, shown.width, shown.height, shown.takenLocal], [true, 200, 200, '2026-06-01T10:00:00'])
    assert.equal(shown.version, (await sha256File(at('IMG_0100 (edited).jpg'))).slice(0, 12))
    // When it was taken and with what go with the edit, for whoever is sent it.
    const tags = await h.server.processing.exiftool.read(at('IMG_0100 (edited).jpg'))
    assert.deepEqual([String(tags.DateTimeOriginal).slice(0, 19), tags.Make, tags.Orientation], ['2026-06-01T10:00:00', 'Imagery', undefined])
    const res = await h.request('GET', `${api.original(id)}?unedited`)
    assert.deepEqual(new Uint8Array(await res.arrayBuffer()), new Uint8Array(readFileSync(original)))
  })

  it('opens the photo again as it was set, to be drawn from the original', async () => {
    const opened = await open(id)
    assert.deepEqual(opened.edit, edit({ flip: true, turns: 1, crop: { x: 0.5, y: 0.25, width: 1, height: 0.5 } }))
    assert.deepEqual([opened.over, opened.base, opened.width, opened.height], [false, await sha256File(at('IMG_0100 (edited).jpg')), 400, 200])
  })

  it('leaves a photo that has changed since the editor opened it', async () => {
    const before = readFileSync(at('IMG_0100 (edited).jpg'))
    const res = await save(id, edit({ adjust: { exposure: 50 } }), await sha256File(original))
    assert.equal(res.status, 409)
    assert.deepEqual(readFileSync(at('IMG_0100 (edited).jpg')), before)
    assert.deepEqual(readdirSync(at('')).sort(), ['IMG_0100 (edited).jpg', 'IMG_0100.AAE', 'IMG_0100.jpg'])
  })

  it('replaces its edit with another drawn from the original, the old one kept in the trash', async () => {
    await saved(id, edit({ adjust: { exposure: -60, saturation: -100 } }))
    const drawn = await picture(at('IMG_0100 (edited).jpg'))
    assert.deepEqual([drawn.width, drawn.height], [400, 200])
    const [r, g, b] = drawn.colour(300, 150)
    assert.ok(r! < 200 && Math.abs(r! - g!) < 6 && Math.abs(g! - b!) < 6, `${[r, g, b]}`)
    const red = drawn.colour(100, 50)
    assert.ok(Math.abs(red[0]! - red[1]!) < 6 && red[0]! < r!)
    assert.deepEqual(setAside(id), [['IMG_0100 (edited).jpg', 'IMG_0100.AAE']])
    assert.deepEqual((await open(id)).edit, edit({ adjust: { exposure: -60, saturation: -100 } }))
  })

  it('turns the crop against the photo to straighten it', async () => {
    const bounds = { width: 400, height: 200 }
    const crop = shrunkToFit(cropOf(NEUTRAL.crop, bounds), bounds, radians(10))
    await saved(id, edit({ straighten: 10, crop: frameOf(crop, bounds) }))
    const drawn = await picture(at('IMG_0100 (edited).jpg'))
    assert.deepEqual([drawn.width, drawn.height], [Math.round(crop.width), Math.round(crop.height)])
    // The middle is still where the four meet, and nothing from outside the photo is in a corner.
    near(drawn.colour(20, 20), RED, 40)
    near(drawn.colour(drawn.width - 20, drawn.height - 20), WHITE, 40)
    near(drawn.colour(drawn.width - 20, 20), GREEN, 40)
    near(drawn.colour(1, drawn.height - 2), BLUE, 60)
  })

  it('is the original again once reverted', async () => {
    assert.equal((await revert(id)).results[0]!.status, 'applied')
    await h.server.jobs.drain()
    assert.deepEqual(readdirSync(at('')), ['IMG_0100.jpg'])
    assert.deepEqual([(await open(id)).edit, (await open(id)).base], [null, await sha256File(original)])
    assert.equal((await save(id, NEUTRAL, await sha256File(original))).status, 400)
  })

  it('draws a photo the way up its file says it is', async () => {
    // Held on its side: seen, it is blue and red over white and green.
    const abs = await quarters('IMG_0200.jpg', { 'Orientation#': 6 })
    const turned = await sent('IMG_0200.jpg', abs)
    assert.deepEqual([(await open(turned)).width, (await open(turned)).height], [200, 400])
    await saved(turned, edit({ crop: { x: 0.5, y: 0.25, width: 1, height: 0.5 } }))
    const drawn = await picture(at('IMG_0200 (edited).jpg'))
    assert.deepEqual([drawn.width, drawn.height], [200, 200])
    near(drawn.colour(50, 100), BLUE)
    near(drawn.colour(150, 100), RED)
    assert.deepEqual([(await asset(turned)).width, (await asset(turned)).height], [200, 200])
  })

  it('draws over an edit made somewhere else, and starts from the picture again after', async () => {
    const abs = await quarters('IMG_0300.jpg')
    const theirs = await makePhoto(h.server, outside('FullSizeRender.jpg'), { width: 240, height: 200, color: { r: 40, g: 90, b: 200 } })
    const plist = outside('Adjustments.plist')
    mkdirSync(dirname(plist), { recursive: true })
    writeFileSync(plist, 'cropped')
    const sentWith = await h.upload(abs, 'IMG_0300.jpg', [
      { role: 'rendition', abs: theirs, name: 'FullSizeRender.jpg' },
      { role: 'adjustments', abs: plist, name: 'Adjustments.plist' },
    ])
    await h.server.jobs.drain()
    const opened = await open(sentWith.id)
    assert.deepEqual([opened.edit, opened.over, opened.base, opened.width, opened.height], [null, true, await sha256File(theirs), 240, 200])

    await saved(sentWith.id, edit({ crop: { x: 0.5, y: 0.5, width: 0.5, height: 0.5 } }))
    const drawn = await picture(at('IMG_0300 (edited).jpg'))
    assert.deepEqual([drawn.width, drawn.height], [120, 100])
    near(drawn.colour(60, 50), [40, 90, 200])
    assert.equal(readKept(readFileSync(at('IMG_0300.AAE'), 'utf8'))?.over, true)
    assert.deepEqual(setAside(sentWith.id), [['IMG_0300 (edited).jpg', 'IMG_0300.AAE']])
    const again = await open(sentWith.id)
    assert.deepEqual([again.edit, again.over, again.width, again.height], [null, true, 120, 100])
  })

  it("is its owner's alone, and only for a photo that is there", async () => {
    await h.json('POST', api.ops, {
      ops: [
        { type: 'CreateAlbum', opId: crypto.randomUUID(), albumId: ALBUM, name: 'Edited' },
        { type: 'AddToAlbum', opId: crypto.randomUUID(), albumId: ALBUM, assetIds: [id] },
      ],
    })
    await h.json('POST', api.users, { name: 'Bob', password: 'another horse' })
    const login = await h.server.app.request(api.login, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Bob', password: 'another horse' }) })
    const bob = ((await login.json()) as Session).token
    const mine = h.token
    const base = await sha256File(original)
    const wanted = edit({ adjust: { contrast: 30 } })
    h.token = bob
    try {
      const bobId = (await h.json<{ id: string }>('GET', api.me)).id
      h.token = mine
      await h.json('PUT', api.albumPerson(ALBUM, bobId), { access: 'view' })
      h.token = bob
      assert.equal((await h.request('GET', api.thumbnail(id))).status, 200)
      assert.deepEqual([(await h.request('GET', api.edit(id))).status, (await h.request('GET', api.editSource(id))).status, (await save(id, wanted, base)).status], [403, 403, 403])
    } finally {
      h.token = mine
    }
    assert.deepEqual(readdirSync(at('')).filter((name) => name.startsWith('IMG_0100')), ['IMG_0100.jpg'])

    const video = await sent('MOV_0400.mp4', makeVideo(outside('MOV_0400.mp4')))
    assert.equal((await h.request('GET', api.edit(video))).status, 415)
    await h.json('POST', api.ops, { ops: [{ type: 'SetTrashed', opId: crypto.randomUUID(), assetId: id, value: true }] })
    assert.equal((await save(id, wanted, base)).status, 409)
    await h.json('POST', api.ops, { ops: [{ type: 'SetTrashed', opId: crypto.randomUUID(), assetId: id, value: false }] })
    assert.equal((await h.request('GET', api.edit('no-such-photo'))).status, 404)
  })

  it('keeps what Auto made of the photo with its edit, and draws it with the same again', async () => {
    const found = (await open(id)).auto
    const auto = edit({ adjust: { auto: 100 } })
    await saved(id, auto)
    assert.deepEqual(readKept(readFileSync(at('IMG_0100.AAE'), 'utf8')), { edit: auto, over: false, levels: found })
    assert.deepEqual((await open(id)).auto, found)

    // Whatever Auto would make of the photo now, the edit is taken up with what it was drawn with.
    const levels = { low: 0.1, high: 0.8, gamma: 1.2 }
    writeFileSync(at('IMG_0100.AAE'), writeKept({ edit: auto, over: false, levels }, new Date()))
    await h.settle()
    assert.deepEqual((await open(id)).auto, levels)
    const less = edit({ adjust: { auto: 40 } })
    await saved(id, less)
    assert.deepEqual(readKept(readFileSync(at('IMG_0100.AAE'), 'utf8')), { edit: less, over: false, levels })
    assert.equal((await revert(id)).results[0]!.status, 'applied')
    await h.server.jobs.drain()
  })

  it('finds what a photo was set to in the folder alone', async () => {
    const wanted = edit({ adjust: { warmth: 40, vignette: 30 }, turns: 3 })
    await saved(id, wanted)
    assert.ok(existsSync(at('IMG_0100.AAE')))
    await h.rebuild()
    await h.settle()
    const found = [...(await h.assets()).values()].find((a) => a.path === `${FOLDER}/IMG_0100.jpg`)!
    assert.deepEqual([found.edited, found.width, found.height], [true, 200, 400])
    assert.deepEqual((await open(found.id)).edit, wanted)
  })
})
