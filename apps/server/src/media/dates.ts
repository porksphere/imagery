import type { DatePrecision } from '@imagery/contracts'

export type DateSource = 'sidecar' | 'embedded' | 'device' | 'filename' | 'folder' | 'file'

export interface TakenDate {
  /** Wall clock where the photo was taken: `YYYY-MM-DDTHH:mm:ss`. */
  local: string
  /** Minutes east of UTC, when known. */
  offset: number | null
  precision: DatePrecision
  source: DateSource
}

export interface ExifDateLike {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
  tzoffsetMinutes?: number | undefined
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0')

function fieldsLocal(y: number, mo: number, d: number, h = 0, mi = 0, s = 0): string {
  return `${pad(y, 4)}-${pad(mo)}-${pad(d)}T${pad(h)}:${pad(mi)}:${pad(s)}`
}

/** The wall clock at `instant` in a place `offset` minutes east of UTC. */
export function localAt(instant: number, offset: number): string {
  const d = new Date(instant + offset * 60_000)
  return fieldsLocal(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds())
}

export function offsetOfZone(zone: string, instant: number): number | null {
  try {
    const name = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' })
      .formatToParts(new Date(instant))
      .find((p) => p.type === 'timeZoneName')?.value
    if (!name || name === 'GMT') return 0
    const m = /^GMT([+-])(\d{2}):(\d{2})$/.exec(name)
    if (!m) return null
    return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]))
  } catch {
    return null
  }
}

function valid(y: number, mo: number, d: number, h = 0, mi = 0, s = 0): boolean {
  if (y < 1826 || y > 2200 || mo < 1 || mo > 12 || d < 1 || d > 31) return false
  if (h > 23 || mi > 59 || s > 60) return false
  const probe = new Date(Date.UTC(y, mo - 1, d))
  return probe.getUTCMonth() === mo - 1
}

export function isExifDate(value: unknown): value is ExifDateLike {
  return typeof value === 'object' && value !== null && 'year' in value && 'month' in value && 'day' in value
}

/**
 * A date read from metadata. `utc` marks a value the format stores in UTC (QuickTime's creation
 * dates); `zone` is the IANA zone of where it was taken, when GPS or the file says so.
 */
export function fromExif(
  dt: ExifDateLike,
  opts: { utc: boolean; zone?: string | undefined; fallbackOffset?: ((instant: number) => number | null) | undefined },
): Pick<TakenDate, 'local' | 'offset'> | null {
  const { year, month, day, hour, minute, second } = dt
  if (!valid(year, month, day, hour, minute, second)) return null
  const wall = Date.UTC(year, month - 1, day, hour, minute, Math.floor(second))
  const stated = dt.tzoffsetMinutes ?? null
  if (opts.utc && (stated === null || stated === 0)) {
    const offset = (opts.zone ? offsetOfZone(opts.zone, wall) : null) ?? opts.fallbackOffset?.(wall) ?? null
    return { local: localAt(wall, offset ?? 0), offset }
  }
  const local = fieldsLocal(year, month, day, hour, minute, Math.floor(second))
  if (stated !== null) return { local, offset: stated }
  return { local, offset: opts.zone ? offsetOfZone(opts.zone, wall) : null }
}

const FILENAME_EXACT = /(?:^|[^0-9])((?:19|20)\d{2})[-_.]?(\d{2})[-_.]?(\d{2})[ _T.-]?(?:at )?(\d{2})[.:_-]?(\d{2})[.:_-]?(\d{2})(?:\d{3})?(?:[^0-9]|$)/
const FILENAME_DAY = /(?:^|[^0-9])((?:19|20)\d{2})[-_.]?(\d{2})[-_.]?(\d{2})(?:[^0-9]|$)/

/** Phones and apps write the date into names: `IMG_20261128_233000`, `PXL_20261128…`, `Screenshot 2026-11-28 at 23.30.00`. */
export function dateFromFilename(name: string): Pick<TakenDate, 'local' | 'precision'> | null {
  const exact = FILENAME_EXACT.exec(name)
  if (exact) {
    const [y, mo, d, h, mi, s] = exact.slice(1, 7).map(Number) as [number, number, number, number, number, number]
    if (valid(y, mo, d, h, mi, s)) return { local: fieldsLocal(y, mo, d, h, mi, s), precision: 'exact' }
  }
  const day = FILENAME_DAY.exec(name)
  if (day) {
    const [y, mo, d] = day.slice(1, 4).map(Number) as [number, number, number]
    if (valid(y, mo, d)) return { local: fieldsLocal(y, mo, d), precision: 'day' }
  }
  return null
}

const FOLDER_DAY = /^((?:19|20)\d{2})-(\d{2})-(\d{2})(?:[^0-9]|$)/
const FOLDER_MONTH = /^((?:19|20)\d{2})-(\d{2})(?:[^0-9]|$)/
const FOLDER_YEAR = /^((?:19|20)\d{2})(?:[^0-9]|$)/

/** Only for files with no date of their own: a scan in `Scans/1998-07/` is better dated July 1998 than the day it was scanned. */
export function dateFromFolder(dir: string): Pick<TakenDate, 'local' | 'precision'> | null {
  const segments = dir.split('/').reverse()
  for (const seg of segments) {
    const day = FOLDER_DAY.exec(seg)
    if (day) {
      const [y, mo, d] = day.slice(1, 4).map(Number) as [number, number, number]
      if (valid(y, mo, d)) return { local: fieldsLocal(y, mo, d), precision: 'day' }
    }
    const month = FOLDER_MONTH.exec(seg)
    if (month) {
      const [y, mo] = month.slice(1, 3).map(Number) as [number, number]
      if (valid(y, mo, 1)) return { local: fieldsLocal(y, mo, 1), precision: 'month' }
    }
    const year = FOLDER_YEAR.exec(seg)
    if (year) {
      const y = Number(year[1])
      if (valid(y, 1, 1)) return { local: fieldsLocal(y, 1, 1), precision: 'year' }
    }
  }
  return null
}

/** A file's modified time is an instant; its local date is the server's zone, the best guess left. */
export function dateFromFileTime(mtimeMs: number): TakenDate {
  const offset = -new Date(mtimeMs).getTimezoneOffset()
  return { local: localAt(mtimeMs, offset), offset, precision: 'exact', source: 'file' }
}

export interface DateInputs {
  sidecar: Pick<TakenDate, 'local' | 'offset'> | null
  embedded: Pick<TakenDate, 'local' | 'offset'> | null
  /** What the uploading device said, for files that carry no date of their own. */
  hintAt: number | null
  hintOffset: number | null
  name: string
  dir: string
  mtimeMs: number
}

/** The reading order in docs/LIBRARY.md: sidecar, embedded, the device, the filename, the folder, the file. */
export function resolveTakenDate(inputs: DateInputs): TakenDate {
  if (inputs.sidecar) return { ...inputs.sidecar, precision: 'exact', source: 'sidecar' }
  if (inputs.embedded) return { ...inputs.embedded, precision: 'exact', source: 'embedded' }
  if (inputs.hintAt !== null) {
    const offset = inputs.hintOffset ?? -new Date(inputs.hintAt).getTimezoneOffset()
    return { local: localAt(inputs.hintAt, offset), offset, precision: 'exact', source: 'device' }
  }
  const fromName = dateFromFilename(inputs.name)
  if (fromName) return { ...fromName, offset: null, source: 'filename' }
  const fromFolder = dateFromFolder(inputs.dir)
  if (fromFolder) return { ...fromFolder, offset: null, source: 'folder' }
  return dateFromFileTime(inputs.mtimeMs)
}

export function monthOf(local: string): string {
  return local.slice(0, 7)
}
