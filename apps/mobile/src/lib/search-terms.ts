import { fold } from './fold'

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']

/** A word as SQL text inside LIKE '%…%' ESCAPE '\', with nothing in it able to end the literal. */
function like(word: string): string {
  return `'%${word.replace(/[\\%_]/g, '\\$&').replace(/'/g, "''")}%' ESCAPE '\\'`
}

const YEAR = (sql: string) => `strftime('%Y', ${sql} / 1000, 'unixepoch', 'localtime')`
const MONTH = (sql: string) => `strftime('%m', ${sql} / 1000, 'unixepoch', 'localtime')`

export function searchWords(query: string): string[] {
  return fold(query)
    .split(/[\s,]+/)
    .filter(Boolean)
}

/** The month a word names, 1 to 12, from its first three letters on; null for none. */
export function monthOf(word: string): number | null {
  if (word.length < 3 || /\d/.test(word)) return null
  const i = MONTHS.findIndex((m) => m.startsWith(word))
  return i === -1 ? null : i + 1
}

export function isYear(word: string): boolean {
  return /^(18|19|20)\d\d$/.test(word)
}

/**
 * The words of a search as conditions on the timeline view, each one met, read as the server
 * reads them: a year or a month taken in, a kind of photo, a favorite, or otherwise a piece of the
 * photo's place, camera, file name or description (its server copy's: a photo only on this iPhone
 * is found by when it was taken and what it is).
 */
export function searchConditions(query: string): string[] {
  return searchWords(query).map((word) => {
    if (isYear(word)) return `${YEAR('sort')} = '${word}'`
    const month = monthOf(word)
    if (month !== null) return `(${MONTH('sort')} = '${String(month).padStart(2, '0')}' OR search_text LIKE ${like(word)})`
    if (/^videos?$/.test(word)) return 'video = 1'
    if (/^(photos?|pictures?)$/.test(word)) return 'video = 0'
    if (/^favou?rites?$/.test(word)) return 'favorite = 1'
    if (/^screenshots?$/.test(word)) return 'screenshot = 1'
    if (word === 'live') return `(live = 1 OR search_text LIKE ${like(word)})`
    return `search_text LIKE ${like(word)}`
  })
}
