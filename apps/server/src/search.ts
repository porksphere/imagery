import type { AssetV1, SearchResults, SearchSuggestion, SearchSuggestions } from '@imagery/contracts'
import { listAlbums } from './albums.ts'
import { LISTED, loadAssets } from './assets.ts'
import type { Db } from './db.ts'
import { remoteAssetFor } from './federation/member.ts'
import { type PhotoScope, photosOf } from './partners.ts'
import { assetFor, type Viewer } from './people.ts'

/** The newest this many come back whole; the count says how many more there were. */
const LIMIT = 1000

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
const isYear = (word: string) => /^(18|19|20)\d\d$/.test(word)
/** The month a word names, from 0, as it is typed: "jun", "june". */
const monthOf = (word: string) => (word.length >= 3 && !/\d/.test(word) ? MONTHS.findIndex((m) => m.startsWith(word)) : -1)
const wordsOf = (query: string) => fold(query).split(/[\s,]+/).filter(Boolean)

/** Lower case without accents, so "sao paulo" finds São Paulo and "reykjavik" Reykjavík. */
export function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
}

/** Where a search looks, and how a word is tested there: the photos here, or those from other servers as they were sent. */
interface Source {
  from: string
  /** The same, looked up by id: a year's range of the timeline index looked better to SQLite than an id, and was read for every match. */
  byId: string
  /** The row's id, which its text in `search_text` is kept under. */
  id: string
  select: string
  where: Condition
  taken: string
  kind: string
  favorite: Condition
}

interface Condition {
  sql: string
  params: unknown[]
  /** Whether it reads the photo's text, under `t`. */
  text?: boolean
}

interface Found {
  id: string
  library_id: string
  taken_local: string
}

const phrase = (word: string) => `"${word.replaceAll('"', '""')}"`
const indexable = (word: string) => [...word].length >= 3

/**
 * Whether a photo's text holds the word anywhere: through the index, which holds every three letters,
 * or by reading the text for a shorter word, which the index can't find.
 */
const textHas = (word: string): Condition =>
  indexable(word)
    ? { sql: 't.n IN (SELECT rowid FROM search_index WHERE search_index MATCH ?)', params: [phrase(word)], text: true }
    : { sql: 'instr(lower(t.text), ?) > 0', params: [word], text: true }

/**
 * What one word of a search asks for: a year or a month the photo was taken in, a kind of photo, a
 * favorite, or otherwise a piece of its place, its camera, its file's name or its description.
 */
function conditionFor(word: string, source: Source): Condition | 'text' {
  if (isYear(word)) return { sql: `${source.taken} >= ? AND ${source.taken} < ?`, params: [word, String(Number(word) + 1)] }
  const month = monthOf(word)
  if (month !== -1) {
    const text = textHas(word)
    // A month name is also a word in a place or a file's name ("March", "Mayfair"): either will do.
    return { sql: `(substr(${source.taken}, 6, 2) = ? OR ${text.sql})`, params: [String(month + 1).padStart(2, '0'), ...text.params], text: true }
  }
  if (/^videos?$/.test(word)) return { sql: `${source.kind} = 'video'`, params: [] }
  if (/^live$/.test(word)) {
    const text = textHas(word)
    return { sql: `(${source.kind} = 'live' OR ${text.sql})`, params: text.params, text: true }
  }
  if (/^(photos?|pictures?)$/.test(word)) return { sql: `${source.kind} <> 'video'`, params: [] }
  if (/^favou?rites?$/.test(word)) return source.favorite
  return 'text'
}

/** The photos of a source matching every word, newest first. */
function matching(db: Db, words: string[], source: Source): Found[] {
  const conditions = [source.where]
  const indexed: string[] = []
  for (const word of words) {
    const condition = conditionFor(word, source)
    if (condition !== 'text') conditions.push(condition)
    else if (indexable(word)) indexed.push(phrase(word))
    else conditions.push(textHas(word))
  }
  // Led by the index where a word can be looked up in it, so that only the photos holding it are
  // read; a search of dates and kinds alone reads the timeline, and a photo's text only if a word asks.
  const from = indexed.length
    ? `search_index CROSS JOIN search_text t ON t.n = search_index.rowid CROSS JOIN ${source.byId} ON ${source.id} = t.id`
    : conditions.some((c) => c.text)
      ? `${source.from} JOIN search_text t ON t.id = ${source.id}`
      : source.from
  if (indexed.length) conditions.unshift({ sql: 'search_index MATCH ?', params: [indexed.join(' AND ')] })
  return db
    .prepare(`SELECT ${source.select} FROM ${from} WHERE ${conditions.map((c) => c.sql).join(' AND ')} ORDER BY taken_local DESC, id DESC`)
    .all(...conditions.flatMap((c) => c.params)) as Found[]
}

/** The photos of the viewer's Photos matching every word, newest first, and which of them are another server's. */
function find(db: Db, scope: PhotoScope, words: string[]): { found: Found[]; remote: Set<string> } {
  const found = matching(db, words, {
    from: 'asset a',
    byId: 'asset a INDEXED BY asset_listed',
    id: 'a.id',
    select: 'a.id AS id, a.library_id AS library_id, a.taken_local AS taken_local',
    where: { sql: `${scope.where} AND ${LISTED}`, params: scope.params },
    taken: 'a.taken_local',
    kind: 'a.kind',
    favorite: { sql: '(a.favorite = 1 AND a.library_id IN (SELECT value FROM json_each(?)))', params: [JSON.stringify([...scope.own])] },
  })
  const remote = new Set<string>()
  if (scope.remote.length) {
    const theirs = matching(db, words, {
      from: 'remote_asset r',
      byId: 'remote_asset r',
      id: 'r.id',
      select: 'r.id AS id, r.share_id AS library_id, r.taken_local AS taken_local',
      where: { sql: 'r.share_id IN (SELECT value FROM json_each(?))', params: [JSON.stringify(scope.remote)] },
      taken: 'r.taken_local',
      kind: "json_extract(r.data, '$.kind')",
      // A favorite there is its owner's, never the viewer's.
      favorite: { sql: '0', params: [] },
    })
    for (const r of theirs) {
      found.push(r)
      remote.add(r.id)
    }
    found.sort((a, b) => (a.taken_local === b.taken_local ? b.id.localeCompare(a.id) : b.taken_local.localeCompare(a.taken_local)))
  }
  return { found, remote }
}

/**
 * Photos and albums matching every word of `query`, as Google Photos' search box reads one: "lisbon
 * 2024", "june videos", "iphone 15", "IMG_1234". The photos are the timeline's (not archived, not in
 * the trash, a partner's where the viewer has them in Photos), newest first.
 */
export function search(db: Db, viewer: Viewer, query: string): SearchResults {
  const words = wordsOf(query)
  if (words.length === 0) return { assets: [], total: 0, albums: [] }
  const { found, remote } = find(db, photosOf(db, viewer), words)
  const first = found.slice(0, LIMIT)
  const loaded = loadAssets(db, first.filter((r) => !remote.has(r.id)).map((r) => r.id))
  const assets: AssetV1[] = []
  for (const { id } of first) {
    const asset = loaded.get(id)
    const shown = remote.has(id) ? remoteAssetFor(db, viewer, id) : asset && assetFor(db, viewer, asset)
    if (shown) assets.push(shown)
  }
  const whole = fold(query.trim())
  const albums = listAlbums(db, viewer).albums.filter((a) => fold(a.name).includes(whole))
  return { assets, total: found.length, albums }
}

interface Totals {
  places: SearchSuggestion[]
  cameras: SearchSuggestion[]
}

interface TotalRow {
  city: string | null
  region: string | null
  country: string | null
  camera: string | null
  n: number
}

// A pass over every photo, 50ms of 100,000, for a box that asks again at each pause in the typing:
// kept until the library next changes.
const totalsKept = new WeakMap<Db, Map<string, { seq: number; totals: Totals }>>()
const KEPT = 16

/** How many photos each place and each camera holds, the most first. */
function totals(db: Db, scope: PhotoScope): Totals {
  const seq = (db.prepare('SELECT max(seq) AS seq FROM change_log').get() as { seq: number | null }).seq ?? 0
  const key = JSON.stringify([scope.where, scope.params, scope.remote])
  const keptHere = totalsKept.get(db) ?? new Map<string, { seq: number; totals: Totals }>()
  totalsKept.set(db, keptHere)
  const kept = keptHere.get(key)
  if (kept?.seq === seq) return kept.totals
  const rows = db
    .prepare(
      `SELECT a.place_city AS city, a.place_region AS region, a.place_country AS country, a.camera AS camera, count(*) AS n
       FROM asset a WHERE ${scope.where} AND ${LISTED} GROUP BY 1, 2, 3, 4`,
    )
    .all(...scope.params) as TotalRow[]
  if (scope.remote.length) {
    rows.push(
      ...(db
        .prepare(
          `SELECT json_extract(r.data, '$.place.city') AS city, json_extract(r.data, '$.place.region') AS region,
                  json_extract(r.data, '$.place.country') AS country, json_extract(r.data, '$.camera') AS camera, count(*) AS n
           FROM remote_asset r WHERE r.share_id IN (SELECT value FROM json_each(?)) GROUP BY 1, 2, 3, 4`,
        )
        .all(JSON.stringify(scope.remote)) as TotalRow[]),
    )
  }
  // Towns, then regions, then countries, each counted over every photo in it, as Photos lists places.
  const places = new Map<string, SearchSuggestion>()
  const cameras = new Map<string, SearchSuggestion>()
  const add = (to: Map<string, SearchSuggestion>, title: string, subtitle: string | undefined, n: number) => {
    const at = `${title}\u0000${subtitle ?? ''}`
    const current = to.get(at)
    if (current) current.count += n
    else to.set(at, { title, ...(subtitle ? { subtitle } : {}), q: title, count: n })
  }
  for (const row of rows) {
    if (row.camera) add(cameras, row.camera, undefined, row.n)
    if (!row.country) continue
    // Lisbon is in the region of Lisbon: said once.
    const region = row.region && row.region !== row.city ? row.region : null
    if (row.city) add(places, row.city, [region, row.country].filter(Boolean).join(', '), row.n)
    if (region) add(places, region, row.country, row.n)
    add(places, row.country, undefined, row.n)
  }
  const most = (of: Map<string, SearchSuggestion>) => [...of.values()].sort((a, b) => b.count - a.count || a.title.localeCompare(b.title))
  const fresh = { places: most(places), cameras: most(cameras) }
  if (keptHere.size >= KEPT) keptHere.delete(keptHere.keys().next().value!)
  keptHere.set(key, { seq, totals: fresh })
  return fresh
}

/**
 * What the words typed so far could mean, as the iPhone's search tab offers it from its own copy of
 * the library: how many photos match them, and the places, the month or year, the cameras and the
 * albums they name, each with how many photos it holds. With nothing typed, the places with the
 * most photos.
 */
export function suggest(db: Db, viewer: Viewer, query: string): SearchSuggestions {
  const words = wordsOf(query)
  const scope = photosOf(db, viewer)
  const all = totals(db, scope)
  const named = (list: SearchSuggestion[]) => list.filter((s) => words.every((w) => fold(`${s.title} ${s.subtitle ?? ''}`).includes(w)))
  if (words.length === 0) return { photos: 0, places: all.places.slice(0, 8), dates: [], cameras: [], albums: [] }
  const year = words.find(isYear)
  const month = words.map(monthOf).find((m) => m !== -1)
  const dates: SearchSuggestion[] = []
  if (year || month !== undefined) {
    const name = month === undefined ? null : MONTHS[month]!
    const title = [name && name[0]!.toUpperCase() + name.slice(1), year].filter(Boolean).join(' ')
    const count = find(db, scope, wordsOf(title)).found.length
    if (count > 0) dates.push({ title, q: title.toLowerCase(), count })
  }
  const whole = fold(query.trim())
  return {
    photos: find(db, scope, words).found.length,
    places: named(all.places).slice(0, 6),
    dates,
    cameras: named(all.cameras).slice(0, 4),
    albums: listAlbums(db, viewer).albums.filter((a) => fold(a.name).includes(whole)).slice(0, 6),
  }
}
