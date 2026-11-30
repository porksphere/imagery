const WEEK = 7 * 24 * 60 * 60 * 1000

/** Photos' viewer title: the weekday for the last week, the date before that. */
export function dayTitle(created: number | null, now = Date.now()): string {
  if (created === null) return ''
  const date = new Date(created)
  if (now - created < WEEK) return date.toLocaleDateString(undefined, { weekday: 'long' })
  const sameYear = date.getFullYear() === new Date(now).getFullYear()
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'long', ...(sameYear ? {} : { year: 'numeric' }) })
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

export function itemCount(n: number): string {
  return `${n.toLocaleString()} ${n === 1 ? 'Item' : 'Items'}`
}
