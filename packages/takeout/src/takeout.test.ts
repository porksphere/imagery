import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { fileSource, readText } from './source.ts'
import { describedFile, editedCopies, readTakeout, type Takeout } from './takeout.ts'
import { googleJson, makeZip } from './testing.ts'
import { readZip } from './zip.ts'

describe('the photo a JSON describes', () => {
  const find = (json: string, names: string[], title: string | null = null, taken: string[] = []) => describedFile(json, title, names, new Set(taken))

  it('reads the old name and the supplemental one, cut short or not', () => {
    assert.equal(find('IMG_1234.HEIC.json', ['IMG_1234.HEIC', 'IMG_1234.MP4']), 'IMG_1234.HEIC')
    assert.equal(find('IMG_1234.HEIC.supplemental-metadata.json', ['IMG_1234.HEIC']), 'IMG_1234.HEIC')
    assert.equal(find('PXL_20230612_101112345.MP.jpg.supplemental-met.json', ['PXL_20230612_101112345.MP.jpg']), 'PXL_20230612_101112345.MP.jpg')
    assert.equal(find('PXL_20230612_101112345_NIGHT.jpg.su.json', ['PXL_20230612_101112345_NIGHT.jpg']), 'PXL_20230612_101112345_NIGHT.jpg')
  })

  it('finds a second photo of a name by the number moved to the end of its JSON', () => {
    const names = ['IMG_1234.jpg', 'IMG_1234(1).jpg']
    assert.equal(find('IMG_1234.jpg(1).json', names), 'IMG_1234(1).jpg')
    assert.equal(find('IMG_1234.jpg.supplemental-metadata(1).json', names), 'IMG_1234(1).jpg')
    assert.equal(find('IMG_1234.jpg.json', names), 'IMG_1234.jpg')
    assert.equal(find('IMG_1234.jpg.json', names, null, ['IMG_1234.jpg']), null, 'never a photo another JSON took')
  })

  it('finds a long name Takeout cut short by its start', () => {
    const name = 'Screenshot_20190725-213503_Some Long App Name.jpg'
    assert.equal(find(`${name.slice(0, 46)}.json`, [name, 'other.jpg']), name)
    assert.equal(find(`${name.slice(0, 30)}.supplemental-me.json`, [name]), name)
  })

  it('falls back on the name the photo was uploaded under', () => {
    assert.equal(find('odd.json', ['IMG_9.jpg'], 'IMG_9.jpg'), 'IMG_9.jpg')
    assert.equal(find('odd.json', ['IMG_9.jpg'], 'IMG_8.jpg'), null)
  })
})

describe('edited copies', () => {
  it('belong to the photo whose name they start with, in any language, one each', () => {
    const names = ['IMG_1.jpg', 'IMG_1-modifié.jpg', 'IMG_10.jpg', 'IMG_10-edited.jpg', 'IMG_10-edited(1).jpg', 'IMG_2.MP4', 'IMG_2-edited.mp4']
    const described = new Map(['IMG_1.jpg', 'IMG_10.jpg', 'IMG_2.MP4'].map((n) => [n, true]))
    assert.deepEqual(Object.fromEntries(editedCopies(names, described)), {
      'IMG_1-modifié.jpg': 'IMG_1.jpg',
      'IMG_10-edited.jpg': 'IMG_10.jpg',
      'IMG_2-edited.mp4': 'IMG_2.MP4',
    })
    assert.deepEqual(Object.fromEntries(editedCopies(['IMG_3.jpg', 'IMG_3-edited.mp4'], new Map([['IMG_3.jpg', true]]))), {})
  })
})

const photos = 'Takeout/Google Photos'
const shape = (t: Takeout) => ({
  items: t.items.map((i) => ({
    files: i.files.map((f) => `${f.role}:${f.name}`),
    ...(i.favorite && { favorite: true }),
    ...(i.archived && { archived: true }),
    ...(i.description && { description: i.description }),
    ...(i.takenAt !== null && { takenAt: new Date(i.takenAt).toISOString() }),
    ...(i.albums.length > 0 && { albums: i.albums.map((key) => t.albums.find((a) => a.key === key)?.name) }),
  })),
  albums: t.albums.map((a) => a.name),
  trashed: t.trashed,
})

const exported = [
  { name: `${photos}/Photos from 2019/IMG_0001.HEIC`, data: 'live still' },
  { name: `${photos}/Photos from 2019/IMG_0001.MP4`, data: 'live video', deflate: true },
  {
    name: `${photos}/Photos from 2019/IMG_0001.HEIC.supplemental-metadata.json`,
    data: googleJson('IMG_0001.HEIC', '2019-06-01T10:00:00Z', { favorited: true, description: 'At the beach ' }),
    deflate: true,
  },
  { name: `${photos}/Photos from 2019/IMG_0002.jpg`, data: 'two' },
  { name: `${photos}/Photos from 2019/IMG_0002-edited.jpg`, data: 'two, edited' },
  { name: `${photos}/Photos from 2019/IMG_0002.jpg.json`, data: googleJson('IMG_0002.jpg', '2019-06-02T10:00:00Z', { archived: true }) },
  { name: `${photos}/Photos from 2019/IMG_0003.jpg`, data: 'three' },
  { name: `${photos}/Photos from 2019/IMG_0003.jpg.json`, data: googleJson('IMG_0003.jpg', '2019-06-03T10:00:00Z', { trashed: true }) },
  { name: `${photos}/Photos from 2019/IMG_0004.jpg`, data: 'four' },
  { name: `${photos}/Photos from 2019/IMG_0004.jpg.json`, data: googleJson('IMG_0004.jpg', '2019-06-04T10:00:00Z') },
  { name: `${photos}/Photos from 2019/IMG_0004(1).jpg`, data: 'another four' },
  { name: `${photos}/Photos from 2019/IMG_0004.jpg(1).json`, data: googleJson('IMG_0004.jpg', '2019-06-05T10:00:00Z') },
  { name: `${photos}/Photos from 2019/IMG_0005.jpg`, data: 'five, no JSON' },
  { name: `${photos}/Lisbon/metadata.json`, data: JSON.stringify({ title: 'Lisbon', description: '', access: 'protected' }) },
  { name: `${photos}/Lisbon/IMG_0002.jpg`, data: 'two' },
  { name: `${photos}/Lisbon/IMG_0002.jpg.json`, data: googleJson('IMG_0002.jpg', '2019-06-02T10:00:00Z', { archived: true }) },
  { name: `${photos}/Lisbon/IMG_0002-edited.jpg`, data: 'two, edited' },
  { name: `${photos}/Paris/métadonnées.json`, data: JSON.stringify({ title: 'Paris' }) },
  { name: `${photos}/Paris/IMG_0003.jpg`, data: 'three' },
  { name: `${photos}/Paris/IMG_0003.jpg.json`, data: googleJson('IMG_0003.jpg', '2019-06-03T10:00:00Z', { trashed: true }) },
  { name: `${photos}/print-subscriptions.json`, data: '[]' },
  { name: 'Takeout/archive_browser.html', data: '<html></html>' },
  { name: 'Takeout/Drive/notes.jpg', data: 'not a photo of Google Photos' },
]

const expected = {
  items: [
    { files: ['original:IMG_0001.HEIC', 'paired_video:IMG_0001.MP4'], favorite: true, description: 'At the beach', takenAt: '2019-06-01T10:00:00.000Z' },
    { files: ['original:IMG_0002.jpg', 'rendition:IMG_0002 (edited).jpg'], archived: true, takenAt: '2019-06-02T10:00:00.000Z', albums: ['Lisbon'] },
    { files: ['original:IMG_0004.jpg'], takenAt: '2019-06-04T10:00:00.000Z' },
    { files: ['original:IMG_0004.jpg'], takenAt: '2019-06-05T10:00:00.000Z' },
    { files: ['original:IMG_0005.jpg'] },
  ],
  albums: ['Lisbon'],
  trashed: 1,
}

describe('reading a Takeout', () => {
  it('finds every photo with what Google knew, its versions together, and its albums, from the folder it was extracted to', async () => {
    const sources = exported.map((f) => fileSource(f.name.replaceAll('/', '\\'), new Blob([f.data])))
    assert.deepEqual(shape(await readTakeout(sources)), expected)
  })

  it('reads the same from its zips, whichever part a photo and its JSON landed in', async () => {
    const first = makeZip(exported.filter((_, i) => i % 2 === 0))
    const second = makeZip(exported.filter((_, i) => i % 2 === 1), { zip64: true })
    const sources = [...(await readZip(new Blob([first]))), ...(await readZip(new Blob([second])))]
    const takeout = await readTakeout(sources)
    assert.deepEqual(shape(takeout), expected)
    assert.equal(await readText(takeout.items[0]!.files[1]!.source), 'live video', 'a deflated file, inflated')
    assert.equal(await (await takeout.items[0]!.files[0]!.source.blob())?.text(), 'live still', 'a stored file, read in place')
    assert.equal(await takeout.items[0]!.files[1]!.source.blob(), null)
  })

  it('says so for a Takeout of something else', async () => {
    await assert.rejects(readTakeout([fileSource('Takeout/Drive/a.jpg', new Blob(['a']))]), /isn't a Google Takeout of Google Photos/)
  })
})
