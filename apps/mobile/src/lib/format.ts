const WEEK = 7 * 24 * 60 * 60 * 1000

/** Photos' viewer title: the weekday for the last week, the date before that. */
export function dayTitle(created: number | null, now = Date.now()): string {
  if (created === null) return ''
  const date = new Date(created)
  if (now - created < WEEK) return date.toLocaleDateString(undefined, { weekday: 'long' })
  const sameYear = date.getFullYear() === new Date(now).getFullYear()
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'long', ...(sameYear ? {} : { year: 'numeric' }) })
}

/** "July 8, 2023", under a place in the viewer's title. */
export function dateTitle(created: number | null): string {
  if (created === null) return ''
  return new Date(created).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })
}

export function timeTitle(created: number | null): string {
  if (created === null) return ''
  return new Date(created).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

export function duration(ms: number | null): string {
  if (ms === null) return ''
  const total = Math.round(ms / 1000)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

/**
 * The dates a stretch of photos spans, as Photos titles what is in view: "July 8, 2023",
 * "Jul 2 – 8, 2023", "Jun 28 – Jul 8, 2023", or "Dec 2022 – Jan 2023".
 */
export function dateRange(first: number, last: number): string {
  const a = new Date(first)
  const b = new Date(last)
  const sameYear = a.getFullYear() === b.getFullYear()
  const sameMonth = sameYear && a.getMonth() === b.getMonth()
  if (sameMonth && a.getDate() === b.getDate()) {
    return a.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })
  }
  const day = (d: Date) => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  if (sameMonth) return `${day(a)} – ${b.getDate()}, ${b.getFullYear()}`
  if (sameYear) return `${day(a)} – ${day(b)}, ${b.getFullYear()}`
  const month = (d: Date) => d.toLocaleDateString(undefined, { month: 'short', year: 'numeric' })
  return `${month(a)} – ${month(b)}`
}

export function itemCount(n: number): string {
  return `${n.toLocaleString()} ${n === 1 ? 'Item' : 'Items'}`
}
