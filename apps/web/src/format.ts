import { thumbHashToDataURL } from 'thumbhash'

const wall = (local: string) => {
  const [y, mo, d, h, mi, s] = local.split(/[-T:]/).map(Number) as number[]
  return Date.UTC(y!, (mo ?? 1) - 1, d ?? 1, h ?? 0, mi ?? 0, s ?? 0)
}

// Taken times are the wall clock where the photo was taken, so they are shown as is, never shifted
// into the viewer's zone.
const monthFormat = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' })
const dayFormat = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' })

const plainDayFormat = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

export const monthTitle = (month: string) => monthFormat.format(wall(`${month}-01T00:00:00`))
/** "1 Jan 2024" for a day written 2024-01-01. */
export const dayTitle = (day: string) => plainDayFormat.format(wall(`${day}T00:00:00`))
export const takenTitle = (local: string) => `${dayFormat.format(wall(local))} · ${timeFormat.format(wall(local))}`

const longDayFormat = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
const longMonthFormat = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' })

/** "Thursday, 19 November 2026", or as much of it as the photo knows: its month, or only its year. */
export function takenDay(local: string, precision: 'exact' | 'day' | 'month' | 'year'): string {
  if (precision === 'year') return local.slice(0, 4)
  return (precision === 'month' ? longMonthFormat : longDayFormat).format(wall(local))
}

/** "15:15 · GMT+1": the clock where the photo was taken, and which zone that clock was in when the photo says. */
export function takenTime(local: string, offset: number | null): string {
  const time = timeFormat.format(wall(local))
  if (offset === null) return time
  const minutes = Math.abs(offset)
  const zone = `GMT${offset === 0 ? '' : `${offset < 0 ? '−' : '+'}${Math.floor(minutes / 60)}${minutes % 60 ? `:${String(minutes % 60).padStart(2, '0')}` : ''}`}`
  return `${time} · ${zone}`
}

/** "12 MP", "4.3 MP": how many pixels, as cameras count them. */
export function megapixels(width: number, height: number): string {
  const mp = (width * height) / 1e6
  return `${mp >= 10 ? Math.round(mp) : mp >= 0.1 ? mp.toFixed(1) : mp.toFixed(2)} MP`
}

export function duration(ms: number | null): string {
  if (ms === null) return ''
  const total = Math.round(ms / 1000)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

const placeholders = new Map<string, string>()

export function placeholder(thumbhash: string | null): string | undefined {
  if (!thumbhash) return undefined
  let url = placeholders.get(thumbhash)
  if (!url) {
    url = thumbHashToDataURL(Uint8Array.from(atob(thumbhash), (c) => c.charCodeAt(0)))
    placeholders.set(thumbhash, url)
  }
  return url
}

const byteUnits = ['bytes', 'KB', 'MB', 'GB', 'TB']

/** "2.4 GB": a size as a person reads it, in powers of 1000 as Finder and Explorer's own count. */
export function formatBytes(n: number): string {
  let value = n
  let unit = 0
  while (value >= 1000 && unit < byteUnits.length - 1) {
    value /= 1000
    unit++
  }
  return unit === 0 ? `${n} bytes` : `${value < 10 ? value.toFixed(1) : Math.round(value)} ${byteUnits[unit]}`
}
