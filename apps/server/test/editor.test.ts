import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import sharp from 'sharp'
import { api, type ApplyOpsResponse, type EditOpened, type PhotoEdit, type Session } from '@imagery/contracts'
import { cropOf, finish, frameOf, isDisplayP3, NEUTRAL, radians, readKept, rendered, shrunkToFit, spaceOf, writeKept } from '@imagery/edit'
import { sha256File } from '../src/library/hash.ts'
import { EDITS_TRASH } from '../src/library/library.ts'
import { withProfile } from '../src/media/profile.ts'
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
  /** A picture's numbers as they are in the file, and what its profile says they are: which colours, and whether Display P3's own. */
  const read = async (from: Buffer) => {
    const own = await sharp(from, { ignoreIcc: true }).raw().toBuffer({ resolveWithObject: true })
    const at = (x: number, y: number) => [...own.data.subarray((y * own.info.width + x) * 3, (y * own.info.width + x) * 3 + 3)]
    const { icc } = await sharp(from).metadata()
    return { at, space: spaceOf(icc), displayP3: icc !== undefined && isDisplayP3(icc), profiled: icc !== undefined, size: [own.info.width, own.info.height] }
  }
  const source = async (id: string) => read(Buffer.from(await (await h.request('GET', api.editSource(id))).arrayBuffer()))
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
    assert.deepEqual(opened, { edit: null, over: false, base: await sha256File(original), width: 400, height: 200, space: 'srgb' })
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
    assert.deepEqual([tags.ColorSpace, (await sharp(at('IMG_0100 (edited).jpg')).metadata()).icc], ['sRGB', undefined])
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

  it('edits a photo in Display P3 on its own numbers, and saves the edit in Display P3', async () => {
    // As a phone takes it: beside a grey, a red more vivid than sRGB has a number for.
    const [vivid, grey] = [
      [250, 30, 20],
      [128, 128, 128],
    ]
    const pixels = Buffer.alloc(400 * 200 * 3)
    for (let i = 0; i < 400 * 200; i++) pixels.set(i % 400 < 200 ? vivid : grey, i * 3)
    const raw = { raw: { width: 400, height: 200, channels: 3 as const } }
    const profile = (await sharp(await sharp(pixels, raw).withIccProfile('p3').jpeg().toBuffer()).metadata()).icc!
    const abs = outside('IMG_0250.jpg')
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, withProfile(await sharp(pixels, raw).jpeg({ quality: 95, chromaSubsampling: '4:4:4' }).toBuffer(), profile))
    await h.server.processing.exiftool.write(abs, { ...JUNE, Software: 'IMG_0250.jpg' } as never, ['-overwrite_original'])
    const wide = await sent('IMG_0250.jpg', abs)

    assert.equal((await open(wide)).space, 'display-p3')
    const small = await source(wide)
    assert.equal(small.space, 'display-p3')
    near(small.at(100, 100), vivid, 3)

    // A quarter turn moves every pixel and changes none.
    await saved(wide, edit({ turns: 1 }))
    const turned = await read(readFileSync(at('IMG_0250 (edited).jpg')))
    assert.deepEqual([turned.space, turned.size], ['display-p3', [200, 400]])
    near(turned.at(100, 100), vivid, 3)
    near(turned.at(100, 300), grey, 3)
    // Whatever shows it reads the numbers by the profile: in sRGB they would be a duller red.
    near((await picture(at('IMG_0250 (edited).jpg'))).colour(100, 100), RED, 3)
    assert.equal((await h.server.processing.exiftool.read(at('IMG_0250 (edited).jpg'))).ColorSpace, 'Uncalibrated')

    // An adjustment is the package's arithmetic on those numbers, as it is on sRGB's.
    const duller = edit({ adjust: { saturation: -50, exposure: 20 } })
    await saved(wide, duller)
    const adjusted = await read(readFileSync(at('IMG_0250 (edited).jpg')))
    assert.equal(adjusted.space, 'display-p3')
    const wanted = [...finish(rendered(Uint8Array.from(vivid), 1, 1, 3, duller)).pixels]
    assert.ok(Math.abs(wanted[0]! - vivid[0]!) + Math.abs(wanted[1]! - vivid[1]!) > 20, `${wanted}`)
    near(adjusted.at(100, 100), wanted, 3)
  })

  it('brings a photo in another wide space into Display P3 for its edit, and one whose colours are sRGB into sRGB', async () => {
    // As a camera set to Adobe RGB takes it: beside a grey, a green Display P3 has a number for and sRGB has none.
    const [vivid, grey] = [
      [110, 215, 100],
      [128, 128, 128],
    ]
    const ADOBE = [
      [39960, 20389, 1276],
      [13453, 41004, 3989],
      [9777, 4143, 48796],
    ]
    const P3 = [
      [33759, 15807, -69],
      [19135, 45367, 2745],
      [10296, 4363, 51385],
    ]
    const POWER = 144128
    const pixels = Buffer.alloc(400 * 200 * 3)
    for (let i = 0; i < 400 * 200; i++) pixels.set(i % 400 < 200 ? vivid : grey, i * 3)
    const raw = { raw: { width: 400, height: 200, channels: 3 as const } }
    const jpeg = await sharp(pixels, raw).jpeg({ quality: 95, chromaSubsampling: '4:4:4' }).toBuffer()

    // Adobe RGB's profile: the library's own for Display P3, with Adobe RGB's three colours and its plain power written over.
    const adobe = Buffer.from((await sharp(await sharp(pixels, raw).withIccProfile('p3').jpeg().toBuffer()).metadata()).icc!)
    const tagged = (name: string) => {
      for (let entry = 132; entry < 132 + adobe.readUInt32BE(128) * 12; entry += 12) if (adobe.toString('latin1', entry, entry + 4) === name) return adobe.readUInt32BE(entry + 4)
      throw new Error(name)
    }
    ;['rXYZ', 'gXYZ', 'bXYZ'].forEach((name, i) => ADOBE[i]!.forEach((value, c) => adobe.writeInt32BE(value, tagged(name) + 8 + c * 4)))
    adobe.writeUInt16BE(0, tagged('rTRC') + 8)
    adobe.writeInt32BE(POWER, tagged('rTRC') + 12)
    assert.deepEqual([spaceOf(adobe), isDisplayP3(adobe)], ['display-p3', false])

    // The same by hand: off Adobe RGB's curve, through XYZ by its three colours, into Display P3's three and onto its curve.
    const dot = (a: number[], b: number[]) => a.reduce((sum, v, i) => sum + v * b[i]!, 0)
    const cross = (a: number[], b: number[]) => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!]
    const inDisplayP3 = (numbers: number[]) => {
      const light = numbers.map((v) => (v / 255) ** (POWER / 65536))
      const xyz = [0, 1, 2].map((c) => dot(light, ADOBE.map((colour) => colour[c]!)))
      const [r, g, b] = P3 as [number[], number[], number[]]
      return [cross(g, b), cross(b, r), cross(r, g)].map((across) => {
        const v = dot(xyz, across) / dot(r, cross(g, b))
        return Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055))
      })
    }
    assert.deepEqual([inDisplayP3(vivid), inDisplayP3(grey)], [[79, 213, 106], [129, 129, 129]])

    const photo = async (name: string, bytes: Buffer) => {
      const abs = outside(name)
      mkdirSync(dirname(abs), { recursive: true })
      writeFileSync(abs, bytes)
      await h.server.processing.exiftool.write(abs, { ...JUNE, Software: name } as never, ['-overwrite_original'])
      return sent(name, abs)
    }

    const wide = await photo('IMG_0260.jpg', withProfile(jpeg, adobe))
    assert.equal((await open(wide)).space, 'display-p3')
    const small = await source(wide)
    assert.equal(small.displayP3, true)
    near(small.at(100, 100), inDisplayP3(vivid), 3)
    near(small.at(300, 100), inDisplayP3(grey), 3)

    await saved(wide, edit({ turns: 1 }))
    const turned = await read(readFileSync(at('IMG_0260 (edited).jpg')))
    assert.deepEqual([turned.displayP3, turned.size], [true, [200, 400]])
    near(turned.at(100, 100), inDisplayP3(vivid), 3)
    near(turned.at(100, 300), inDisplayP3(grey), 3)
    assert.equal((await h.server.processing.exiftool.read(at('IMG_0260 (edited).jpg'))).ColorSpace, 'Uncalibrated')

    // A profile the rule reads and the library won't: the photo's numbers are taken for sRGB's, as they always were.
    const unread = Buffer.from(adobe)
    unread.write('abcd', 20, 'latin1')
    assert.equal(spaceOf(unread), 'display-p3')
    const odd = await photo('IMG_0261.jpg', withProfile(jpeg, unread))
    assert.equal((await open(odd)).space, 'srgb')
    await saved(odd, edit({ turns: 1 }))
    const kept = await read(readFileSync(at('IMG_0261 (edited).jpg')))
    assert.equal(kept.profiled, false)
    near(kept.at(100, 100), vivid, 3)

    // sRGB that says so stays sRGB, and its edit says nothing: sRGB is what a picture without a profile is.
    const plain = await photo('IMG_0262.jpg', await sharp(pixels, raw).withIccProfile('srgb').jpeg({ quality: 95, chromaSubsampling: '4:4:4' }).toBuffer())
    assert.equal((await open(plain)).space, 'srgb')
    assert.equal((await source(plain)).profiled, false)
    await saved(plain, edit({ turns: 1 }))
    const same = await read(readFileSync(at('IMG_0262 (edited).jpg')))
    assert.equal(same.profiled, false)
    near(same.at(100, 100), vivid, 3)
    assert.equal((await h.server.processing.exiftool.read(at('IMG_0262 (edited).jpg'))).ColorSpace, 'sRGB')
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

  it("opens an edit that sets something it doesn't draw as a picture to edit over, and saves no such edit", async () => {
    await saved(id, edit({ adjust: { contrast: 30 } }))
    // As a build that drew an Auto left it.
    const more = edit({ adjust: { contrast: 30, auto: 100 } })
    writeFileSync(at('IMG_0100.AAE'), writeKept({ edit: more, over: false }, new Date()))
    await h.settle()
    const opened = await open(id)
    assert.deepEqual([opened.edit, opened.over], [null, true])
    assert.equal((await save(id, more, opened.base)).status, 400)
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
