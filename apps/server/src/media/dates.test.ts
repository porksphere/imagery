import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { dateFromFilename, dateFromFolder, fromExif, localAt, offsetOfZone, resolveTakenDate } from './dates.ts'

const exif = (s: string, tzoffsetMinutes?: number) => {
  const [y, mo, d, h, mi, sec] = s.split(/[-T:]/).map(Number) as [number, number, number, number, number, number]
  return { year: y, month: mo, day: d, hour: h, minute: mi, second: sec, tzoffsetMinutes }
}

describe('fromExif', () => {
  it('keeps a camera wall clock as the local date, with its stated offset', () => {
    assert.deepEqual(fromExif(exif('2026-12-01T01:00:00', 540), { utc: false }), { local: '2026-12-01T01:00:00', offset: 540 })
  })

  it('keeps a wall clock with no offset, and finds the offset from the zone when one is known', () => {
    assert.deepEqual(fromExif(exif('2026-07-04T12:00:00'), { utc: false }), { local: '2026-07-04T12:00:00', offset: null })
    assert.deepEqual(fromExif(exif('2026-07-04T12:00:00'), { utc: false, zone: 'America/New_York' }), {
      local: '2026-07-04T12:00:00',
      offset: -240,
    })
  })

  it("moves a UTC video date into the zone it was taken in, so 1am in Tokyo stays in December", () => {
    assert.deepEqual(fromExif(exif('2026-11-30T16:00:00', 0), { utc: true, zone: 'Asia/Tokyo' }), {
      local: '2026-12-01T01:00:00',
      offset: 540,
    })
  })

  it('places a UTC date with no zone by the fallback offset', () => {
    assert.deepEqual(fromExif(exif('2026-11-30T16:00:00'), { utc: true, fallbackOffset: () => 60 }), {
      local: '2026-11-30T17:00:00',
      offset: 60,
    })
  })

  it('rejects impossible dates', () => {
    assert.equal(fromExif(exif('0000-00-00T00:00:00'), { utc: false }), null)
    assert.equal(fromExif(exif('2026-02-30T00:00:00'), { utc: false }), null)
  })
})

describe('dateFromFilename', () => {
  it('reads the names phones and apps give', () => {
    assert.deepEqual(dateFromFilename('IMG_20261128_233000.jpg'), { local: '2026-11-28T23:30:00', precision: 'exact' })
    assert.deepEqual(dateFromFilename('PXL_20261128_233000123.jpg'), { local: '2026-11-28T23:30:00', precision: 'exact' })
    assert.deepEqual(dateFromFilename('Screenshot 2026-11-28 at 23.30.00.png'), { local: '2026-11-28T23:30:00', precision: 'exact' })
    assert.deepEqual(dateFromFilename('IMG-20261128-WA0001.jpg'), { local: '2026-11-28T00:00:00', precision: 'day' })
  })

  it('ignores names without a date', () => {
    assert.equal(dateFromFilename('IMG_1234.HEIC'), null)
    assert.equal(dateFromFilename('DSC_0001.NEF'), null)
  })
})

describe('dateFromFolder', () => {
  it('takes the nearest folder with a date, at the precision it has', () => {
    assert.deepEqual(dateFromFolder('Alice/Scans/1998-07'), { local: '1998-07-01T00:00:00', precision: 'month' })
    assert.deepEqual(dateFromFolder('Alice/2003/2003-05-17 Wedding'), { local: '2003-05-17T00:00:00', precision: 'day' })
    assert.deepEqual(dateFromFolder('Alice/1987/Holiday'), { local: '1987-01-01T00:00:00', precision: 'year' })
    assert.equal(dateFromFolder('Alice/Old camera'), null)
  })
})

describe('resolveTakenDate', () => {
  const base = { sidecar: null, embedded: null, hintAt: null, hintOffset: null, name: 'scan.png', dir: 'Alice/Scans', mtimeMs: Date.UTC(2026, 0, 1) }

  it('prefers the sidecar, then the file, then the device', () => {
    const sidecar = { local: '2001-01-01T00:00:00', offset: 0 }
    const embedded = { local: '2002-02-02T00:00:00', offset: 0 }
    assert.equal(resolveTakenDate({ ...base, sidecar, embedded }).source, 'sidecar')
    assert.equal(resolveTakenDate({ ...base, embedded, hintAt: 0, hintOffset: 0 }).source, 'embedded')
    assert.deepEqual(resolveTakenDate({ ...base, hintAt: Date.UTC(2026, 10, 30, 16), hintOffset: 540 }), {
      local: '2026-12-01T01:00:00',
      offset: 540,
      precision: 'exact',
      source: 'device',
    })
  })

  it('falls back to the name, the folder, and last the file time', () => {
    assert.equal(resolveTakenDate({ ...base, name: 'IMG_20261128_233000.jpg' }).source, 'filename')
    assert.equal(resolveTakenDate({ ...base, dir: 'Alice/Scans/1998-07' }).precision, 'month')
    assert.equal(resolveTakenDate(base).source, 'file')
  })
})

describe('zones', () => {
  it('knows offsets across daylight saving', () => {
    assert.equal(offsetOfZone('Europe/London', Date.UTC(2026, 0, 1)), 0)
    assert.equal(offsetOfZone('Europe/London', Date.UTC(2026, 6, 1)), 60)
    assert.equal(offsetOfZone('Not/AZone', 0), null)
    assert.equal(localAt(Date.UTC(2026, 10, 30, 16), 540), '2026-12-01T01:00:00')
  })
})
