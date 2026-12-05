import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type DiskFile, groupFolder } from './groups.ts'
import { sanitizeName } from './paths.ts'
import { renderTemplate, withSuffix } from './template.ts'

const files = (...names: string[]): DiskFile[] =>
  names.map((name, i) => ({ name, rel: `Alice/2026/${name}`, size: 1, mtimeMs: 0, fileId: String(i) }))

const shape = (names: string[]) =>
  groupFolder(files(...names))
    .map((g) => ({
      original: g.original.name,
      ...(g.pairedVideo && { pairedVideo: g.pairedVideo.name }),
      ...(g.rendition && { rendition: g.rendition.name }),
      ...(g.adjustments && { adjustments: g.adjustments.name }),
      ...(g.sidecar && { sidecar: g.sidecar.name }),
    }))
    .sort((a, b) => a.original.localeCompare(b.original))

describe('groupFolder', () => {
  it("pairs a Live Photo's still and video", () => {
    assert.deepEqual(shape(['IMG_1234.HEIC', 'IMG_1234.MOV']), [{ original: 'IMG_1234.HEIC', pairedVideo: 'IMG_1234.MOV' }])
  })

  it("puts an iPhone edit and its adjustments with the original", () => {
    assert.deepEqual(shape(['IMG_1234.HEIC', 'IMG_E1234.HEIC', 'IMG_1234.AAE']), [
      { original: 'IMG_1234.HEIC', rendition: 'IMG_E1234.HEIC', adjustments: 'IMG_1234.AAE' },
    ])
  })

  it('keeps the suffix a clash added when matching an edit', () => {
    assert.deepEqual(shape(['IMG_1234 (2).HEIC', 'IMG_E1234 (2).HEIC']), [{ original: 'IMG_1234 (2).HEIC', rendition: 'IMG_E1234 (2).HEIC' }])
    assert.deepEqual(shape(['beach (2).jpg', 'beach (edited) (2).jpg']), [{ original: 'beach (2).jpg', rendition: 'beach (edited) (2).jpg' }])
  })

  it('puts an edited copy with its original, a Live Photo included, and leaves one without an original alone', () => {
    assert.deepEqual(shape(['PXL_0001.jpg', 'PXL_0001 (edited).jpg']), [{ original: 'PXL_0001.jpg', rendition: 'PXL_0001 (edited).jpg' }])
    assert.deepEqual(shape(['IMG_1234.HEIC', 'IMG_1234.MP4', 'IMG_1234 (edited).jpg']), [
      { original: 'IMG_1234.HEIC', pairedVideo: 'IMG_1234.MP4', rendition: 'IMG_1234 (edited).jpg' },
    ])
    assert.deepEqual(shape(['beach (edited).jpg']), [{ original: 'beach (edited).jpg' }])
    assert.deepEqual(shape(['clip.mp4', 'clip (edited).mp4']), [{ original: 'clip (edited).mp4' }, { original: 'clip.mp4' }])
  })

  it("pairs a RAW with the camera's JPEG", () => {
    assert.deepEqual(shape(['DSC_0001.NEF', 'DSC_0001.JPG']), [{ original: 'DSC_0001.NEF', rendition: 'DSC_0001.JPG' }])
  })

  it('prefers a sidecar that names its photo exactly', () => {
    assert.deepEqual(shape(['DSC_0001.JPG', 'DSC_0001.PNG', 'DSC_0001.JPG.xmp', 'DSC_0001.xmp']), [
      { original: 'DSC_0001.JPG', sidecar: 'DSC_0001.JPG.xmp' },
      { original: 'DSC_0001.PNG' },
    ])
    assert.deepEqual(shape(['DSC_0002.JPG', 'DSC_0002.xmp']), [{ original: 'DSC_0002.JPG', sidecar: 'DSC_0002.xmp' }])
  })

  it('leaves unrelated files of one name apart', () => {
    assert.deepEqual(shape(['clip.mp4', 'clip.mkv']), [{ original: 'clip.mkv' }, { original: 'clip.mp4' }])
  })
})

describe('names and templates', () => {
  it('makes names safe on every filesystem', () => {
    assert.equal(sanitizeName('a:b*c?.jpg'), 'a_b_c_.jpg')
    assert.equal(sanitizeName('CON.jpg'), '_CON.jpg')
    assert.equal(sanitizeName('trailing. '), 'trailing')
    assert.equal(sanitizeName('.hidden.jpg'), 'hidden.jpg')
    assert.equal(sanitizeName(''), 'file')
  })

  it('files by the local date, with the whole date in each folder', () => {
    assert.deepEqual(renderTemplate('{account}/{yyyy}/{yyyy}-{mm}/{filename}', { account: 'Alice', local: '2026-12-01T01:00:00', filename: 'IMG_1.HEIC' }), {
      dir: 'Alice/2026/2026-12',
      name: 'IMG_1.HEIC',
    })
    assert.equal(renderTemplate('{account}/{filename}', { account: 'Family/Alice', local: '2026-12-01T01:00:00', filename: 'a.jpg' }).dir, 'Family/Alice')
  })

  it('numbers clashes before the extension', () => {
    assert.equal(withSuffix('IMG_1234.HEIC', 1), 'IMG_1234.HEIC')
    assert.equal(withSuffix('IMG_1234.HEIC', 2), 'IMG_1234 (2).HEIC')
  })
})
