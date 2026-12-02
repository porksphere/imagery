import { useEffect, useState } from 'react'
import { useAccount } from '@/core/account'
import { database } from '@/core/db'
import { fold } from './fold'
import { useTimelineGeneration } from './library'
import { isYear, monthOf, searchConditions, searchWords } from './search-terms'

export interface Suggestion {
  /** What it reads as: "Lisbon", "Apple iPhone 15 Pro", "June 2024". */
  title: string
  subtitle?: string
  /** The search it opens. */
  q: string
  count: number
}

export interface Suggestions {
  /** How many photos match the words as typed. */
  photos: number
  places: Suggestion[]
  cameras: Suggestion[]
  dates: Suggestion[]
}

const NONE: Suggestions = { photos: 0, places: [], cameras: [], dates: [] }
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

interface PlaceRow {
  place_city: string | null
  place_region: string | null
  place_country: string
  n: number
}

function places(words: string[], signedIn: boolean): Suggestion[] {
  // Every photo the Library shows, once: the server's named by the server, the phone's on the phone.
  const rows = database().getAllSync<PlaceRow>(
    `SELECT place_city, place_region, place_country, count(*) AS n FROM timeline_v1
     WHERE archived = 0 AND album_only = 0 AND place_country IS NOT NULL AND place_country != '' ${signedIn ? '' : 'AND remote = 0'}
     GROUP BY place_city, place_region, place_country`,
  )
  // Towns, then regions, then countries, each counted over every photo in it, as Photos lists places.
  const totals = new Map<string, Suggestion>()
  const add = (title: string, subtitle: string | undefined, n: number) => {
    const key = `${title}\u0000${subtitle ?? ''}`
    const current = totals.get(key)
    if (current) current.count += n
    else totals.set(key, { title, subtitle, q: title, count: n })
  }
  for (const row of rows) {
    // Lisbon is in the region of Lisbon: said once.
    const region = row.place_region !== row.place_city ? row.place_region : null
    if (row.place_city) add(row.place_city, [region, row.place_country].filter(Boolean).join(', '), row.n)
    if (row.place_region && row.place_region !== row.place_city) add(row.place_region, row.place_country, row.n)
    add(row.place_country, undefined, row.n)
  }
  const all = [...totals.values()]
  const matching = words.length === 0 ? all : all.filter((s) => words.every((w) => fold(`${s.title} ${s.subtitle ?? ''}`).includes(w)))
  return matching.sort((a, b) => b.count - a.count).slice(0, words.length === 0 ? 8 : 6)
}

function cameras(words: string[]): Suggestion[] {
  if (words.length === 0) return []
  const rows = database().getAllSync<{ camera: string; n: number }>(
    `SELECT camera, count(*) AS n FROM remote_asset
     WHERE deleted_at IS NULL AND archived = 0 AND album_only = 0 AND camera IS NOT NULL AND camera != '' GROUP BY camera`,
  )
  return rows
    .filter((r) => words.every((w) => fold(r.camera).includes(w)))
    .sort((a, b) => b.n - a.n)
    .slice(0, 4)
    .map((r) => ({ title: r.camera, q: r.camera, count: r.n }))
}

function count(q: string, signedIn: boolean): number {
  const where = ['archived = 0', 'album_only = 0', ...searchConditions(q), ...(signedIn ? [] : ['remote = 0'])].join(' AND ')
  return database().getFirstSync<{ n: number }>(`SELECT count(*) AS n FROM timeline_v1 WHERE ${where}`)?.n ?? 0
}

/** A month or a year typed reads as a date to jump to: "june 2024", "2023", "march". */
function dates(words: string[], signedIn: boolean): Suggestion[] {
  const year = words.find(isYear)
  const month = words.map(monthOf).find((m) => m !== null) ?? null
  if (!year && month === null) return []
  const title = [month !== null ? MONTH_NAMES[month - 1] : null, year].filter(Boolean).join(' ')
  const q = title.toLowerCase()
  const n = count(q, signedIn)
  return n > 0 ? [{ title, q, count: n }] : []
}

/**
 * What the Search tab offers for the words typed so far: how many photos match, and the places,
 * cameras and dates they could mean, each with how many photos it holds. Before anything is typed,
 * the places with the most photos.
 */
export function useSuggestions(text: string): Suggestions {
  const generation = useTimelineGeneration()
  const signedIn = useAccount() !== null
  const [value, setValue] = useState<{ key: string; suggestions: Suggestions } | null>(null)
  const key = `${generation}:${signedIn}:${text}`
  useEffect(() => {
    // Read once typing pauses, so a fast typist's every letter isn't a pass over the library.
    const timer = setTimeout(() => {
      const words = searchWords(text)
      try {
        setValue({
          key,
          suggestions: {
            photos: words.length > 0 ? count(text, signedIn) : 0,
            places: places(words, signedIn),
            cameras: signedIn ? cameras(words) : [],
            dates: dates(words, signedIn),
          },
        })
      } catch {
        setValue({ key, suggestions: NONE })
      }
    }, 150)
    return () => clearTimeout(timer)
  }, [key, text, signedIn])
  return value?.suggestions ?? NONE
}
