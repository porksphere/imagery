import { ImageryMedia } from '../../modules/imagery-media'
import { database, dims, getValue, setValue } from './db'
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

/** A coordinate PhotoKit gave, or null for none (NaN), or from a build that doesn't send them. */
function degrees(value: number | undefined): number | null {
  return value !== undefined && Number.isFinite(value) ? value : null
}

async function read(): Promise<boolean> {
  if (!ImageryMedia?.libraryChanges) return false
  const changes = await ImageryMedia.libraryChanges(getValue(TOKEN))
  const db = database()
  const upsert = db.prepareSync(
    `INSERT INTO local_asset (id, modified, created, video, width, height, live, screenshot, duration_ms, favorite, shot_sec, dims, lat, lon)
     VALUES ($id, $modified, $created, $video, $width, $height, $live, $screenshot, $duration, $favorite, $shot, $dims, $lat, $lon)
     ON CONFLICT (id) DO UPDATE SET modified = excluded.modified, created = excluded.created, video = excluded.video,
       width = excluded.width, height = excluded.height, live = excluded.live, screenshot = excluded.screenshot,
       duration_ms = excluded.duration_ms, favorite = excluded.favorite, shot_sec = excluded.shot_sec, dims = excluded.dims,
       lat = excluded.lat, lon = excluded.lon`,
  )
  try {
    db.withTransactionSync(() => {
      // An original's bytes never change in PhotoKit (an edit is a new rendition), so its checksum
      // and backup state are kept however often the item changes.
      changes.ids.forEach((id, i) => {
        const created = changes.created[i] ?? 0
        upsert.executeSync({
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
          $shot: created ? Math.round(created / 1000) : null,
          $dims: dims(changes.widths[i] ?? null, changes.heights[i] ?? null),
          $lat: degrees(changes.latitudes?.[i]),
          $lon: degrees(changes.longitudes?.[i]),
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
