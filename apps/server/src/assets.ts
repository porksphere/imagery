import type { AssetKind, AssetV1, DatePrecision, FeedEvent, MapPoints, TimelineBucket, TimelineBuckets, TimelinePart } from '@imagery/contracts'
import { extname, isEditedCopy } from '@imagery/contracts/files'
import { cached, type Db, getState, onChange, setState } from './db.ts'
import { baseOf } from './library/paths.ts'
import { partnerFor, type PhotoScope } from './partners.ts'
import { albumFor, assetFor, type Viewer } from './people.ts'
import { inviteFor, type RemoteRow, remoteAlbumFor, remoteAssetFor, remoteRows, shareOwnerName } from './federation/member.ts'

interface AssetJoinRow {
  id: string
  library_id: string
  kind: AssetKind
  checksum: string
  mime: string
  taken_local: string
  taken_offset: number | null
  taken_precision: DatePrecision
  width: number | null
  height: number | null
  duration_ms: number | null
  thumbhash: string | null
  favorite: number
  archived: number
  album_only: number
  rating: number | null
  description: string | null
  deleted_at: number | null
  updated_at: number
  ready: number
  drawn: string | null
  path: string | null
  edit_path: string | null
  edit_checksum: string | null
  lat: number | null
  lon: number | null
  camera: string | null
  place_city: string | null
  place_area: string | null
  place_region: string | null
  place_country: string | null
}

const FILES = `a.*, f.path, e.path AS edit_path, e.checksum AS edit_checksum`
const FILES_OF = `
  LEFT JOIN asset_file f ON f.asset_id = a.id AND f.role = 'original'
  LEFT JOIN asset_file e ON e.asset_id = a.id AND e.role = 'rendition'`
const SELECT_ASSET = `SELECT ${FILES} FROM asset a ${FILES_OF} WHERE a.id = ?`

/** `shown` is the file a photo is as it is now, from the library root: its edit, or its original. */
export type LoadedAsset = AssetV1 & { ready: boolean; shown: string }

/** The name a photo's file goes out under: its own, with its edit's ending where the edit is what is sent. */
export function nameShown(asset: { path: string; shown: string }): string {
  const name = baseOf(asset.path)
  return asset.shown === asset.path ? name : `${name.slice(0, name.length - extname(name).length)}${asset.shown.slice(asset.shown.length - extname(asset.shown).length)}`
}

export interface FileToShare {
  role: 'original' | 'paired_video'
  path: string
  name: string
  checksum: string | null
}

/**
 * A photo's files as a copy of it for someone else is made from them, the photo first. An edited
 * one is its edit alone, under the photo's name: what it was edited from stays its owner's, and so
 * does a Live Photo's video, which is of what the edit may have cut away.
 */
export function filesToShare(db: Db, assetId: string): FileToShare[] {
  const rows = db.prepare("SELECT role, path, checksum FROM asset_file WHERE asset_id = ? AND role IN ('original', 'paired_video', 'rendition')").all(assetId) as {
    role: 'original' | 'paired_video' | 'rendition'
    path: string
    checksum: string | null
  }[]
  const original = rows.find((r) => r.role === 'original')
  if (!original) return []
  const edit = rows.find((r) => r.role === 'rendition' && isEditedCopy(original.path, r.path))
  if (edit) return [{ role: 'original', path: edit.path, name: nameShown({ path: original.path, shown: edit.path }), checksum: edit.checksum }]
  const video = rows.find((r) => r.role === 'paired_video')
  return [original, ...(video ? [video] : [])].map((r) => ({ role: r.role as FileToShare['role'], path: r.path, name: baseOf(r.path), checksum: r.checksum }))
}

/** What a photo's pictures were drawn from, as their addresses carry it. */
export const versionOf = (row: { drawn?: string | null; checksum: string }) => (row.drawn ?? row.checksum).slice(0, 12)

/** A feed's page of photos, loaded at once while the page is rendered; see `changeFeed`. */
let page: { db: Db; assets: Map<string, LoadedAsset> } | null = null

export function loadAsset(db: Db, id: string): LoadedAsset | null {
  if (page?.db === db) {
    const held = page.assets.get(id)
    if (held) return held
  }
  const row = cached(db, SELECT_ASSET).get(id) as AssetJoinRow | undefined
  if (!row) return null
  const versions = cached(db, 'SELECT checksum FROM asset_version WHERE asset_id = ? ORDER BY seen_at, rowid').all(id) as { checksum: string }[]
  return assetOf(row, versions.map((v) => v.checksum))
}

/** Photos by id, in two statements however many there are. */
export function loadAssets(db: Db, ids: string[]): Map<string, LoadedAsset> {
  const json = JSON.stringify(ids)
  const rows = cached(
    db,
    `SELECT ${FILES} FROM json_each(?) j JOIN asset a ON a.id = j.value ${FILES_OF}`,
  ).all(json) as AssetJoinRow[]
  const checksums = new Map<string, string[]>()
  const versions = cached(db, 'SELECT asset_id, checksum FROM asset_version WHERE asset_id IN (SELECT value FROM json_each(?)) ORDER BY seen_at, rowid')
  for (const v of versions.all(json) as { asset_id: string; checksum: string }[]) {
    const list = checksums.get(v.asset_id)
    if (list) list.push(v.checksum)
    else checksums.set(v.asset_id, [v.checksum])
  }
  return new Map(rows.map((row) => [row.id, assetOf(row, checksums.get(row.id) ?? [])]))
}

function assetOf(row: AssetJoinRow, versions: string[]): LoadedAsset {
  const path = row.path ?? ''
  const edited = row.edit_path !== null && isEditedCopy(path, row.edit_path)
  return {
    id: row.id,
    libraryId: row.library_id,
    kind: row.kind,
    checksum: row.checksum,
    checksums: row.edit_checksum && !versions.includes(row.edit_checksum) ? [...versions, row.edit_checksum] : versions,
    mime: row.mime,
    takenLocal: row.taken_local,
    takenOffset: row.taken_offset,
    takenPrecision: row.taken_precision,
    width: row.width,
    height: row.height,
    durationMs: row.duration_ms,
    thumbhash: row.thumbhash,
    favorite: row.favorite === 1,
    archived: row.archived === 1,
    albumOnly: row.album_only === 1,
    rating: row.rating,
    description: row.description,
    deletedAt: row.deleted_at,
    path,
    updatedAt: row.updated_at,
    latitude: row.lat,
    longitude: row.lon,
    place: row.place_country
      ? { city: row.place_city, area: row.place_area, region: row.place_region, country: row.place_country }
      : null,
    camera: row.camera || null,
    edited,
    version: versionOf(row),
    ready: row.ready === 1,
    shown: edited ? row.edit_path! : path,
  }
}

export function toAssetV1(asset: LoadedAsset): AssetV1 {
  const { ready: _, shown: __, ...rest } = asset
  return rest
}

/** A page is rendered whole before any of it is sent: at this size it holds other requests up for a couple of milliseconds. */
const FEED_PAGE = 100
/** The longest a feed read waits for a change, so no proxy or phone gives up on it first. */
export const FEED_WAIT_MAX_S = 30

/**
 * Holds a feed read until there is something past the cursor in the libraries it can see, or until
 * `ms` have gone by or the reader has gone: a phone with the app open keeps one of these waiting,
 * and hears of a change as it is made rather than at its next look.
 */
export async function waitForFeed(db: Db, libraries: string[], after: number, ms: number, signal?: AbortSignal): Promise<void> {
  if (libraries.length === 0 || ms <= 0) return
  const marks = libraries.map(() => '?').join(', ')
  const pending = db.prepare(`SELECT 1 FROM change_log WHERE seq > ? AND library_id IN (${marks}) LIMIT 1`)
  const deadline = Date.now() + ms
  while (!signal?.aborted && Date.now() < deadline) {
    if ((after > 0 && after < feedFloor(db)) || pending.get(after, ...libraries)) return
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer)
        stop()
        signal?.removeEventListener('abort', done)
        resolve()
      }
      const timer = setTimeout(done, Math.max(0, deadline - Date.now()))
      const stop = onChange(db, done)
      signal?.addEventListener('abort', done)
    })
  }
}

/**
 * A feed from a cursor over some libraries' changes. Each change row names an entity, which `render`
 * sends as it is now, so a page that changed one asset ten times sends it once.
 */
export async function* changeFeed(
  db: Db,
  libraries: string[],
  after: number,
  render: (entity: string, id: string, op: string) => FeedEvent | null,
): AsyncGenerator<FeedEvent> {
  if (after > 0 && after < feedFloor(db)) {
    yield { type: 'ResetRequiredV1' }
    return
  }
  let cursor = after
  if (libraries.length === 0) {
    yield { type: 'CursorV1', cursor: String(cursor), done: true }
    return
  }
  const marks = libraries.map(() => '?').join(', ')
  const changes = cached(db, `SELECT seq, entity, entity_id, op FROM change_log WHERE seq > ? AND library_id IN (${marks}) ORDER BY seq LIMIT ${FEED_PAGE}`)
  for (;;) {
    const rows = changes.all(cursor, ...libraries) as { seq: number; entity: string; entity_id: string; op: string }[]
    if (rows.length === 0) break
    const last = new Map<string, number>()
    for (const r of rows) last.set(`${r.entity}:${r.entity_id}`, r.seq)
    const latest = rows.filter((r) => last.get(`${r.entity}:${r.entity_id}`) === r.seq)
    // Rendered whole before any of it is sent, so the page's photos, loaded together, can't change under it.
    page = { db, assets: loadAssets(db, latest.filter((r) => r.entity === 'asset' && r.op !== 'delete').map((r) => r.entity_id)) }
    let events: (FeedEvent | null)[]
    try {
      events = latest.map((r) => render(r.entity, r.entity_id, r.op))
    } finally {
      page = null
    }
    for (const event of events) if (event) yield event
    cursor = rows[rows.length - 1]!.seq
    yield { type: 'CursorV1', cursor: String(cursor), done: false }
    if (rows.length < FEED_PAGE) break
    // better-sqlite3 is synchronous: give other requests a turn between pages.
    await new Promise((resolve) => setImmediate(resolve))
  }
  yield { type: 'CursorV1', cursor: String(cursor), done: true }
}

/** The change feed a device reads: everything the reader sees, as the reader is shown it. */
export function feed(db: Db, viewer: Viewer, after: number): AsyncGenerator<FeedEvent> {
  return changeFeed(db, viewer.libraries, after, (entity, id, op): FeedEvent | null => {
    if (entity === 'album') {
      const album = op === 'delete' ? null : albumFor(db, viewer, id)
      return album ? { type: 'AlbumV1', data: album } : { type: 'AlbumDeleteV1', data: { id } }
    }
    if (entity === 'partner') {
      const partner = op === 'delete' ? null : partnerFor(db, viewer, id)
      return partner ? { type: 'PartnerV1', data: partner } : { type: 'PartnerDeleteV1', data: { id } }
    }
    if (entity === 'invite') {
      const invite = op === 'delete' ? null : inviteFor(db, viewer, id)
      return invite ? { type: 'InviteV1', data: invite } : { type: 'InviteDeleteV1', data: { id } }
    }
    if (entity === 'remote_share') {
      const album = op === 'delete' ? null : remoteAlbumFor(db, viewer, id)
      return album ? { type: 'AlbumV1', data: album } : { type: 'AlbumDeleteV1', data: { id } }
    }
    if (entity === 'remote_asset') {
      const asset = op === 'delete' ? null : remoteAssetFor(db, viewer, id)
      return asset ? { type: 'AssetV1', data: asset } : { type: 'AssetDeleteV1', data: { id } }
    }
    const asset = op === 'delete' ? null : loadAsset(db, id)
    const shown = asset && assetFor(db, viewer, asset)
    if (shown) return { type: 'AssetV1', data: shown }
    // One of the reader's own still being read is sent once it has been; anything else they no longer see.
    if (!asset || !viewer.libraries.includes(asset.libraryId)) return { type: 'AssetDeleteV1', data: { id } }
    return null
  })
}

const FLOOR = 'feed_floor'
export const DELETE_RETENTION_MS = 90 * 24 * 60 * 60_000

function feedFloor(db: Db): number {
  return Number(getState(db, FLOOR) ?? 0)
}

/**
 * Keeps the change log from growing with every edit. Only the newest change per entity matters,
 * since the feed sends entities as they are now. A delete older than the retention can go too, but
 * a device whose cursor predates it would then never hear of it, so the floor rises past it and
 * such a cursor is told to sync from the start.
 */
export function compactFeed(db: Db, deleteRetentionMs = DELETE_RETENTION_MS): { removed: number; floor: number } {
  return db.transaction(() => {
    let removed = db
      .prepare('DELETE FROM change_log WHERE seq NOT IN (SELECT max(seq) FROM change_log GROUP BY library_id, entity, entity_id)')
      .run().changes
    const cutoff = Date.now() - deleteRetentionMs
    const top = (db.prepare("SELECT max(seq) AS seq FROM change_log WHERE op = 'delete' AND at <= ?").get(cutoff) as { seq: number | null }).seq
    let floor = feedFloor(db)
    if (top !== null) {
      removed += db.prepare("DELETE FROM change_log WHERE op = 'delete' AND at <= ?").run(cutoff).changes
      floor = Math.max(floor, top + 1)
      setState(db, FLOOR, String(floor))
    }
    return { removed, floor }
  })()
}

/** Whether the timeline shows a photo under `a`: the month counts' triggers in db.ts say it again. */
export const LISTED = 'a.deleted_at IS NULL AND a.ready = 1 AND a.archived = 0 AND a.album_only = 0'

/** Whose each photo is, by its owner's name, where any isn't one of the viewer's own: for a list a partner's photos are in. */
function sharedByOf(db: Db, scope: PhotoScope, rows: { library_id: string }[]): (string | null)[] | undefined {
  if (rows.every((r) => scope.own.has(r.library_id))) return undefined
  const names = new Map<string, string>()
  const ownerName = db.prepare('SELECT u.name FROM library l JOIN user u ON u.id = l.owner_id WHERE l.id = ?')
  const nameOf = (id: string) => (ownerName.get(id) as { name: string } | undefined)?.name ?? shareOwnerName(db, id) ?? ''
  return rows.map((r) => {
    if (scope.own.has(r.library_id)) return null
    if (!names.has(r.library_id)) names.set(r.library_id, nameOf(r.library_id))
    return names.get(r.library_id)!
  })
}

/**
 * A photo of a library from another server as a row of the lists below, from what its server sent:
 * a favorite there is its owner's, never the viewer's.
 */
function remoteListed(r: RemoteRow) {
  const a = JSON.parse(r.data) as AssetV1
  return {
    id: r.id,
    library_id: r.share_id,
    kind: a.kind,
    width: a.width,
    height: a.height,
    thumbhash: a.thumbhash,
    duration_ms: a.durationMs,
    taken_local: a.takenLocal,
    checksum: a.checksum,
    drawn: a.version ?? null,
    favorite: 0,
    lat: a.latitude ?? null,
    lon: a.longitude ?? null,
  }
}

/** The library's own rows and those from other servers, newest first as one list. */
function withRemote<T extends { id: string; taken_local: string }>(rows: T[], remote: T[]): T[] {
  if (!remote.length) return rows
  return [...rows, ...remote].sort((a, b) => (a.taken_local === b.taken_local ? b.id.localeCompare(a.id) : b.taken_local.localeCompare(a.taken_local)))
}

/** A favorite is the account's own mark: a partner's hearts are theirs, so the viewer sees them as plain photos. */
const favoriteIn = (scope: PhotoScope, row: { library_id: string; favorite: number }) => row.favorite === 1 && scope.own.has(row.library_id)

/**
 * A part of the timeline: as SQL over an asset under `a` with what it binds, and whether a photo
 * from another server is in it. Favorites are the viewer's own, so none of those is one.
 */
function partOf(scope: PhotoScope, part: TimelinePart | undefined): { sql: string; params: unknown[]; remote: (row: { kind: AssetKind }) => boolean } {
  if (part === 'favorites') {
    return { sql: 'AND a.favorite = 1 AND a.library_id IN (SELECT value FROM json_each(?))', params: [JSON.stringify([...scope.own])], remote: () => false }
  }
  if (part === 'videos') return { sql: "AND a.kind = 'video'", params: [], remote: (row) => row.kind === 'video' }
  return { sql: '', params: [], remote: () => true }
}

export function mapPoints(db: Db, scope: PhotoScope): MapPoints {
  const points: MapPoints = {
    ids: [],
    latitudes: [],
    longitudes: [],
    versions: [],
    ratios: [],
    thumbhashes: [],
    kinds: [],
    durations: [],
    takenLocal: [],
    favorites: [],
  }
  const rows = db
    .prepare(
      `SELECT a.id, a.library_id, a.lat, a.lon, a.checksum, a.drawn, a.width, a.height, a.thumbhash, a.kind, a.duration_ms, a.taken_local, a.favorite FROM asset a
       WHERE ${scope.where} AND ${LISTED} AND a.lat IS NOT NULL AND a.lon IS NOT NULL
       ORDER BY a.taken_local DESC, a.id DESC`,
    )
    .all(...scope.params) as {
    id: string
    library_id: string
    lat: number
    lon: number
    checksum: string
    drawn: string | null
    width: number | null
    height: number | null
    thumbhash: string | null
    kind: AssetKind
    duration_ms: number | null
    taken_local: string
    favorite: number
  }[]
  const remote = remoteRows(db, scope.remote)
    .map(remoteListed)
    .filter((r): r is typeof r & { lat: number; lon: number } => r.lat !== null && r.lon !== null)
  for (const r of withRemote(rows, remote)) {
    points.ids.push(r.id)
    points.latitudes.push(r.lat)
    points.longitudes.push(r.lon)
    points.versions.push(versionOf(r))
    points.ratios.push(r.width && r.height ? Math.round((r.width / r.height) * 1000) / 1000 : 1)
    points.thumbhashes.push(r.thumbhash)
    points.kinds.push(r.kind)
    points.durations.push(r.duration_ms)
    points.takenLocal.push(r.taken_local)
    points.favorites.push(favoriteIn(scope, r))
  }
  const sharedBy = sharedByOf(db, scope, withRemote(rows, remote))
  return sharedBy ? { ...points, sharedBy } : points
}

/** What the timeline leaves out, for the web's Archive and Trash. */
export function listAssets(db: Db, libraries: string[], which: 'archive' | 'trash'): AssetV1[] {
  if (libraries.length === 0) return []
  const marks = libraries.map(() => '?').join(', ')
  const where =
    which === 'archive'
      ? 'deleted_at IS NULL AND ready = 1 AND archived = 1 ORDER BY taken_local DESC, id DESC'
      : 'deleted_at IS NOT NULL ORDER BY deleted_at DESC, id DESC'
  const ids = db.prepare(`SELECT id FROM asset WHERE library_id IN (${marks}) AND ${where}`).all(...libraries) as { id: string }[]
  const assets: AssetV1[] = []
  for (const { id } of ids) {
    const asset = loadAsset(db, id)
    if (asset) {
      const { ready: _ready, ...rest } = asset
      assets.push(rest)
    }
  }
  return assets
}

/**
 * The months the timeline holds photos in, from the counts the database keeps as photos come and go;
 * a partner's library shown from a day on has its first month counted from that day.
 */
export function timelineBuckets(db: Db, scope: PhotoScope, part?: TimelinePart): TimelineBuckets {
  const counts = new Map<string, number>()
  const add = (rows: unknown[]) => {
    for (const r of rows as { month: string; count: number }[]) counts.set(r.month, (counts.get(r.month) ?? 0) + r.count)
  }
  const sorted = () => {
    const buckets = [...counts].filter(([, count]) => count > 0).map(([month, count]) => ({ month, count }))
    return { buckets: buckets.sort((a, b) => b.month.localeCompare(a.month)) }
  }
  // A part has no counts kept for it: it is counted, which the whole timeline is too large for.
  if (part) {
    const only = partOf(scope, part)
    const sql = `SELECT substr(a.taken_local, 1, 7) AS month, count(*) AS count FROM asset a WHERE ${scope.where} AND ${LISTED} ${only.sql} GROUP BY month`
    add(db.prepare(sql).all(...scope.params, ...only.params))
    add(remoteRows(db, scope.remote).map(remoteListed).filter(only.remote).map((r) => ({ month: r.taken_local.slice(0, 7), count: 1 })))
    return sorted()
  }
  const whole = [...scope.libraries.filter((l) => l.since === null).map((l) => l.id), ...scope.remote]
  add(cached(db, 'SELECT month, count FROM month_count WHERE library_id IN (SELECT value FROM json_each(?))').all(JSON.stringify(whole)))
  for (const { id, since } of scope.libraries) {
    if (since === null) continue
    const first = since.slice(0, 7)
    add(cached(db, 'SELECT month, count FROM month_count WHERE library_id = ? AND month > ?').all(id, first))
    const from = cached(db, `SELECT count(*) AS count FROM asset a WHERE a.library_id = ? AND a.taken_local >= ? AND a.taken_local < ? AND ${LISTED}`)
    add([{ month: first, ...(from.get(id, since, `${first}-99`) as { count: number }) }])
  }
  return sorted()
}

export function timelineBucket(db: Db, scope: PhotoScope, month: string, part?: TimelinePart): TimelineBucket {
  const only = partOf(scope, part)
  const bucket: TimelineBucket = {
    month,
    ids: [],
    ratios: [],
    thumbhashes: [],
    kinds: [],
    durations: [],
    takenLocal: [],
    versions: [],
    favorites: [],
  }
  const rows = db
    .prepare(
      `SELECT a.id, a.library_id, a.kind, a.width, a.height, a.thumbhash, a.duration_ms, a.taken_local, a.checksum, a.drawn, a.favorite FROM asset a
       WHERE ${scope.where} AND ${LISTED} AND a.taken_local >= ? AND a.taken_local < ? ${only.sql}
       ORDER BY a.taken_local DESC, a.id DESC`,
    )
    .all(...scope.params, `${month}-00`, `${month}-99`, ...only.params) as {
    id: string
    library_id: string
    kind: AssetKind
    width: number | null
    height: number | null
    thumbhash: string | null
    duration_ms: number | null
    taken_local: string
    checksum: string
    drawn: string | null
    favorite: number
  }[]
  const remote = remoteRows(db, scope.remote, `${month}-00`, `${month}-99`).map(remoteListed).filter(only.remote)
  const listed = withRemote(rows, remote)
  for (const r of listed) {
    bucket.ids.push(r.id)
    bucket.ratios.push(r.width && r.height ? Math.round((r.width / r.height) * 1000) / 1000 : 1)
    bucket.thumbhashes.push(r.thumbhash)
    bucket.kinds.push(r.kind)
    bucket.durations.push(r.duration_ms)
    bucket.takenLocal.push(r.taken_local)
    bucket.versions.push(versionOf(r))
    bucket.favorites.push(favoriteIn(scope, r))
  }
  const sharedBy = sharedByOf(db, scope, listed)
  return sharedBy ? { ...bucket, sharedBy } : bucket
}
