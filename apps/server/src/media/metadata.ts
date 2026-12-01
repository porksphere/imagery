import type { Tags } from 'exiftool-vendored'
import { datesAreUtc } from '../library/paths.ts'
import { type ExifDateLike, fromExif, isExifDate, type TakenDate } from './dates.ts'

export interface FileMetadata {
  mime: string | null
  /** As displayed, after the orientation or rotation is applied. */
  width: number | null
  height: number | null
  durationMs: number | null
  lat: number | null
  lon: number | null
  date: Pick<TakenDate, 'local' | 'offset'> | null
  rating: number | null
  description: string | null
  /** Imagery's own flags, which only a sidecar carries. */
  favorite: boolean | null
  archived: boolean | null
  /** "Apple iPhone 15 Pro": the make and model, the make once where the model already says it. */
  camera: string | null
}

const PHOTO_DATES = ['DateTimeOriginal', 'SubSecDateTimeOriginal', 'DateTimeCreated', 'CreateDate'] as const
const VIDEO_LOCAL_DATES = ['CreationDate', 'DateTimeOriginal'] as const
const VIDEO_UTC_DATES = ['CreateDate', 'MediaCreateDate', 'TrackCreateDate'] as const

type AnyTags = Tags & Record<string, unknown>

function num(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value)
  return null
}

function text(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const t = value.trim()
  return t === '' ? null : t
}

function flag(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  if (typeof value === 'string') return /^(true|1|yes)$/i.test(value.trim())
  return null
}

function quarterTurns(tags: AnyTags): boolean {
  const orientation = num(tags.Orientation)
  if (orientation !== null && orientation >= 5 && orientation <= 8) return true
  const rotation = tags.Rotation
  if (typeof rotation === 'number') return Math.abs(rotation) % 180 === 90
  if (typeof rotation === 'string') return /90|270/.test(rotation)
  return false
}

/** The first date a file states, read the way its format stores it. */
export function dateFromTags(
  tags: AnyTags,
  name: string,
  fallbackOffset?: (instant: number) => number | null,
): Pick<TakenDate, 'local' | 'offset'> | null {
  const zone = text(tags.tz) ?? undefined
  const pick = (keys: readonly string[], utc: boolean) => {
    for (const key of keys) {
      const value = tags[key]
      if (!isExifDate(value)) continue
      const date = fromExif(value as ExifDateLike, { utc, zone, fallbackOffset })
      if (date) return date
    }
    return null
  }
  if (datesAreUtc(name)) return pick(VIDEO_LOCAL_DATES, false) ?? pick(VIDEO_UTC_DATES, true)
  return pick(PHOTO_DATES, false)
}

export function interpretTags(
  tags: AnyTags,
  name: string,
  fallbackOffset?: (instant: number) => number | null,
): FileMetadata {
  let width = num(tags.ImageWidth) ?? num(tags.ExifImageWidth)
  let height = num(tags.ImageHeight) ?? num(tags.ExifImageHeight)
  if (width !== null && height !== null && quarterTurns(tags)) [width, height] = [height, width]
  const duration = num(tags.Duration)
  const lat = num(tags.GPSLatitude)
  const lon = num(tags.GPSLongitude)
  const rating = num(tags.Rating)
  const make = text(tags.Make)
  const model = text(tags.Model)
  return {
    mime: text(tags.MIMEType),
    width: width === null ? null : Math.round(width),
    height: height === null ? null : Math.round(height),
    durationMs: duration === null ? null : Math.round(duration * 1000),
    lat: lat !== null && lon !== null && !(lat === 0 && lon === 0) ? lat : null,
    lon: lat !== null && lon !== null && !(lat === 0 && lon === 0) ? lon : null,
    date: dateFromTags(tags, name, fallbackOffset),
    rating: rating === null ? null : Math.max(-1, Math.min(5, Math.round(rating))),
    camera: model ? (make && !model.toLowerCase().startsWith(make.toLowerCase()) ? `${make} ${model}` : model) : make,
    description: text(tags.Description) ?? text(tags.ImageDescription) ?? text(tags.Caption),
    favorite: flag(tags.Favorite),
    archived: flag(tags.Archived),
  }
}
