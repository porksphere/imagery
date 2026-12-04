import type { AssetKind, AssetV1, SearchResults } from '@imagery/contracts'
import { listAlbums } from './albums.ts'
import { loadAsset } from './assets.ts'
import type { Db } from './db.ts'
import { remoteAssetFor, remoteRows } from './federation/member.ts'
import { baseOf } from './library/paths.ts'
import { photosOf } from './partners.ts'
import { assetFor, type Viewer } from './people.ts'

/** The newest this many come back whole; the count says how many more there were. */
const LIMIT = 1000

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']

/** Lower case without accents, so "sao paulo" finds São Paulo and "reykjavik" Reykjavík. */
export function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
}

interface Row {
  id: string
  library_id: string
  path: string | null
  description: string | null
  camera: string | null
  place_city: string | null
  place_area: string | null
  place_region: string | null
  place_country: string | null
  taken_local: string
  kind: AssetKind
  favorite: number
  /** Whether the photo is in one of the viewer's own libraries, whose favorites are theirs. */
  own?: boolean
  /** A partner's photo from another server, kept as its server sent it. */
  remote?: boolean
}

type Test = (row: Row, words: string) => boolean

/**
 * What one word of a search asks for: a year or a month the photo was taken in, a kind of photo, a
 * favorite, or otherwise a piece of its place, its camera, its file's name or its description.
 */
function testFor(word: string): Test {
  if (/^(18|19|20)\d\d$/.test(word)) return (row) => row.taken_local.startsWith(word)
  const month = word.length >= 3 ? MONTHS.findIndex((m) => m.startsWith(word)) : -1
  if (month !== -1 && !/\d/.test(word)) {
    const mm = String(month + 1).padStart(2, '0')
    // A month name is also a word in a place or a file's name ("March", "Mayfair"): either will do.
    return (row, words) => row.taken_local.slice(5, 7) === mm || words.includes(word)
  }
  if (/^videos?$/.test(word)) return (row) => row.kind === 'video'
  if (/^live$/.test(word)) return (row, words) => row.kind === 'live' || words.includes(word)
  if (/^(photos?|pictures?)$/.test(word)) return (row) => row.kind !== 'video'
  if (/^favou?rites?$/.test(word)) return (row) => row.favorite === 1 && row.own === true
  return (_row, words) => words.includes(word)
}

/**
 * Photos and albums matching every word of `query`, as Google Photos' search box reads one: "lisbon
 * 2024", "june videos", "iphone 15", "IMG_1234". The photos are the timeline's (not archived, not in
 * the trash, a partner's where the viewer has them in Photos), newest first.
 */
export function search(db: Db, viewer: Viewer, query: string): SearchResults {
  const words = fold(query).split(/[\s,]+/).filter(Boolean)
  if (words.length === 0) return { assets: [], total: 0, albums: [] }
  const tests = words.map(testFor)
  const scope = photosOf(db, viewer)
  const rows = db
    .prepare(
      `SELECT a.id, a.library_id, f.path, a.description, a.camera, a.place_city, a.place_area, a.place_region, a.place_country, a.taken_local, a.kind, a.favorite
       FROM asset a LEFT JOIN asset_file f ON f.asset_id = a.id AND f.role = 'original'
       WHERE ${scope.where} AND a.deleted_at IS NULL AND a.ready = 1 AND a.archived = 0 AND a.album_only = 0
       ORDER BY a.taken_local DESC, a.id DESC`,
    )
    .all(...scope.params) as Row[]
  for (const r of remoteRows(db, scope.remote)) {
    const a = JSON.parse(r.data) as AssetV1
    rows.push({
      id: r.id,
      library_id: r.share_id,
      path: a.path,
      description: a.description,
      camera: a.camera ?? null,
      place_city: a.place?.city ?? null,
      place_area: a.place?.area ?? null,
      place_region: a.place?.region ?? null,
      place_country: a.place?.country ?? null,
      taken_local: a.takenLocal,
      kind: a.kind,
      favorite: 0,
      remote: true,
    })
  }
  if (scope.remote.length) rows.sort((a, b) => (a.taken_local === b.taken_local ? b.id.localeCompare(a.id) : b.taken_local.localeCompare(a.taken_local)))
  const matched: Row[] = []
  for (const row of rows) {
    row.own = scope.own.has(row.library_id)
    const text = fold(
      [row.path ? baseOf(row.path) : '', row.description, row.camera, row.place_area, row.place_city, row.place_region, row.place_country]
        .filter(Boolean)
        .join(' '),
    )
    if (tests.every((test) => test(row, text))) matched.push(row)
  }
  const assets: AssetV1[] = []
  for (const row of matched.slice(0, LIMIT)) {
    const asset = row.remote ? null : loadAsset(db, row.id)
    const shown = row.remote ? remoteAssetFor(db, viewer, row.id) : asset && assetFor(db, viewer, asset)
    if (shown) assets.push(shown)
  }
  const whole = fold(query.trim())
  const albums = listAlbums(db, viewer).albums.filter((a) => fold(a.name).includes(whole))
  return { assets, total: matched.length, albums }
}
