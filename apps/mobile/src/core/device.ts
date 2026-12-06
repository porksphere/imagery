import { ImageryMedia } from '../../modules/imagery-media'
import type { Place } from '@imagery/places'
import { database, dims, getValue, setValue } from './db'
import { fold } from '@/lib/fold'
import { timelineChanged } from '@/lib/library'
import { onPlacesChange, placeFor, placesVersion } from '@/lib/places'
import { trace } from '@/lib/trace'

const TOKEN = 'device.token'

let running: Promise<boolean> | null = null
let again = false

/**
 * Brings the phone's copy of its photo library up to date from PhotoKit's change history: only what
 * changed since the last token is read, and the whole library only the first time or when PhotoKit
 * has let the token go. Resolves with whether anything changed. Overlapping calls run once more
 * after the one under way, never twice at once.
 */
export function syncDevice(): Promise<boolean> {
  if (running) {
    again = true
    return running
  }
  const started = Date.now()
  running = read()
    .then((changed) => {
      trace(`device sync ${changed ? 'changed' : 'unchanged'} in ${Date.now() - started}ms`)
      return changed
    })
    .catch(() => false)
    .finally(() => {
      running = null
      if (again) {
        again = false
        void syncDevice()
      }
    })
  return running
}

/** A place as the columns hold it, and the folded text search reads it by. */
function named_(place: Place | null) {
  return {
    $city: place?.city ?? null,
    $area: place?.area ?? null,
    $region: place?.region ?? null,
    $country: place?.country ?? null,
    $text: place ? fold([place.area, place.city, place.region, place.country].filter(Boolean).join(' ')) : null,
  }
}

const NAMED_BY = 'places.local'

/**
 * Names every photo on the phone again by a list it wasn't named by: the first list downloaded,
 * and each month's after it. A few hundred at a time, handing the thread back between.
 */
async function nameAll(): Promise<void> {
  const version = placesVersion()
  if (!version || getValue(NAMED_BY) === version) return
  const db = database()
  const write = db.prepareSync(
    `UPDATE local_asset SET place_city = $city, place_area = $area, place_region = $region, place_country = $country,
       search_text = $text WHERE rowid = $rowid`,
  )
  try {
    for (let after = 0; ; ) {
      const rows = db.getAllSync<{ rowid: number; lat: number; lon: number }>(
        'SELECT rowid, lat, lon FROM local_asset WHERE rowid > ? AND lat IS NOT NULL AND lon IS NOT NULL ORDER BY rowid LIMIT 500',
        after,
      )
      if (rows.length === 0) break
      db.withTransactionSync(() => {
        for (const row of rows) write.executeSync({ ...named_(placeFor(row.lat, row.lon)), $rowid: row.rowid })
      })
      after = rows[rows.length - 1]!.rowid
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
  } finally {
    write.finalizeSync()
  }
  setValue(NAMED_BY, version)
  timelineChanged()
}

let naming = false

/** Keeps the phone's photos named by the list on hand. */
export function installLocalPlaces(): void {
  if (naming) return
  naming = true
  onPlacesChange(() => void nameAll().catch(() => {}))
}

/** A coordinate PhotoKit gave, or null for none (NaN), or from a build that doesn't send them. */
function degrees(value: number | undefined): number | null {
  return value !== undefined && Number.isFinite(value) ? value : null
}

async function read(): Promise<boolean> {
  if (!ImageryMedia?.libraryChanges) return false
  const changes = await ImageryMedia.libraryChanges(getValue(TOKEN))
  const db = database()
  const upsert = db.prepareSync(
    `INSERT INTO local_asset (id, modified, created, video, width, height, live, screenshot, duration_ms, favorite, shot_sec, dims, lat, lon,
       place_city, place_area, place_region, place_country, search_text, edited)
     VALUES ($id, $modified, $created, $video, $width, $height, $live, $screenshot, $duration, $favorite, $shot, $dims, $lat, $lon,
       $city, $area, $region, $country, $text, coalesce($edited, 0))
     ON CONFLICT (id) DO UPDATE SET modified = excluded.modified, created = excluded.created, video = excluded.video,
       width = excluded.width, height = excluded.height, live = excluded.live, screenshot = excluded.screenshot,
       duration_ms = excluded.duration_ms, favorite = excluded.favorite, shot_sec = excluded.shot_sec, dims = excluded.dims,
       edited = coalesce($edited, local_asset.edited),
       lat = excluded.lat, lon = excluded.lon, place_city = excluded.place_city, place_area = excluded.place_area,
       place_region = excluded.place_region, place_country = excluded.place_country, search_text = excluded.search_text`,
  )
  try {
    db.withTransactionSync(() => {
      // An original's bytes never change in PhotoKit (an edit is a new rendition), so its checksum
      // and backup state are kept however often the item changes.
      // A build that says nothing of edits leaves what is known of them: read as "not edited",
      // every edit this iPhone had sent would look reverted, and be taken off the server.
      const edited = changes.edited
      changes.ids.forEach((id, i) => {
        const created = changes.created[i] ?? 0
        const lat = degrees(changes.latitudes?.[i])
        const lon = degrees(changes.longitudes?.[i])
        const named = named_(lat !== null && lon !== null ? placeFor(lat, lon) : null)
        upsert.executeSync({
          ...named,
          $id: id,
          $modified: changes.modified[i] ?? 0,
          $created: created,
          $video: changes.videos[i] ? 1 : 0,
          $width: changes.widths[i] ?? null,
          $height: changes.heights[i] ?? null,
          $live: changes.lives[i] ? 1 : 0,
          $screenshot: changes.screenshots[i] ? 1 : 0,
          $duration: changes.videos[i] ? Math.round(changes.durations[i] ?? 0) : null,
          $favorite: changes.favorites[i] ? 1 : 0,
          $edited: edited ? (edited[i] ? 1 : 0) : null,
          $shot: created ? Math.round(created / 1000) : null,
          $dims: dims(changes.widths[i] ?? null, changes.heights[i] ?? null),
          $lat: lat,
          $lon: lon,
        })
      })
      if (changes.reset) {
        const present = new Set(changes.ids)
        for (const row of db.getAllSync<{ id: string }>('SELECT id FROM local_asset')) {
          if (!present.has(row.id)) db.runSync('DELETE FROM local_asset WHERE id = ?', row.id)
        }
      } else {
        for (const id of changes.deleted) db.runSync('DELETE FROM local_asset WHERE id = ?', id)
      }
      if (changes.token) setValue(TOKEN, changes.token)
    })
  } finally {
    upsert.finalizeSync()
  }
  return changes.reset || changes.ids.length > 0 || changes.deleted.length > 0
}
