import { type ApplyOpsResponse, type AssetOp, isAlbumOp, type Op, type User } from '@imagery/contracts'
import { applyAlbumOp } from './albums.ts'
import { applyRemoteAlbumOp, isRemoteShare } from './federation/member.ts'
import { type Db, recordChange } from './db.ts'
import type { JobKind } from './jobs.ts'
import type { Library } from './library/library.ts'
import { formatPending, parsePending, type SidecarField } from './media/sidecar.ts'
import { viewerOf } from './people.ts'

/**
 * Applies changes sent from a device or the web. The database takes each at once and the photo's
 * sidecar follows in a job, since a sidecar is where the change lives (docs/LIBRARY.md); an album's
 * file follows the same way. An op id already applied is reported and skipped, so a retried batch
 * changes nothing twice.
 */
export function applyOps(
  db: Db,
  folder: Library,
  user: User,
  ops: Op[],
  enqueue: (kind: JobKind, assetId: string) => void,
): ApplyOpsResponse {
  const viewer = viewerOf(db, user)
  const library = viewer.own
  return db.transaction(() => {
    const results: ApplyOpsResponse['results'] = []
    for (const op of ops) {
      if (db.prepare('SELECT 1 FROM op_log WHERE op_id = ?').get(op.opId)) {
        results.push({ opId: op.opId, status: 'duplicate' })
        continue
      }
      const remote = isAlbumOp(op) && isRemoteShare(db, viewer, op.albumId)
      const error = remote ? applyRemoteAlbumOp(db, viewer, op, enqueue) : isAlbumOp(op) ? applyAlbumOp(db, viewer, op) : apply(db, folder, library, op)
      db.prepare('INSERT INTO op_log (op_id, user_id, status, error, applied_at) VALUES (?, ?, ?, ?, ?)').run(
        op.opId,
        user.id,
        error ? 'rejected' : 'applied',
        error,
        Date.now(),
      )
      if (error) results.push({ opId: op.opId, status: 'rejected', error })
      else if (remote) results.push({ opId: op.opId, status: 'applied' })
      else if (isAlbumOp(op)) {
        recordChange(db, library, op.albumId, op.type === 'DeleteAlbum' ? 'delete' : 'upsert', 'album')
        enqueue('album', op.albumId)
        results.push({ opId: op.opId, status: 'applied' })
      } else if (op.type === 'DeleteForever') {
        // Gone, and the feed already says so; there is no sidecar left to write.
        results.push({ opId: op.opId, status: 'applied' })
      } else {
        recordChange(db, library, op.assetId, 'upsert')
        // Where a photo is deleted lives in where its files are, not in its sidecar; so does its edit.
        if (op.type !== 'SetTrashed' && op.type !== 'RevertToOriginal') enqueue('sidecar', op.assetId)
        results.push({ opId: op.opId, status: 'applied' })
      }
    }
    return { results }
  })()
}

function apply(db: Db, folder: Library, library: string, op: AssetOp): string | null {
  const asset = db.prepare('SELECT library_id, deleted_at, deleted_reason, sidecar_pending FROM asset WHERE id = ?').get(op.assetId) as
    | { library_id: string; deleted_at: number | null; deleted_reason: string | null; sidecar_pending: string | null }
    | undefined
  // Photos in Shared/ belong to everyone; until each person has their own favorites, only an
  // account's own photos change.
  if (!asset || asset.library_id !== library) return 'no such photo in your library'
  if (op.type === 'DeleteForever') return folder.deleteForever(op.assetId)
  if (op.type === 'SetTrashed') {
    if (op.value) return asset.deleted_at === null ? folder.trash(op.assetId) : null
    if (asset.deleted_at === null) return null
    // A file deleted outside Imagery is gone from the folder; there is nothing to put back.
    if (asset.deleted_reason !== 'user') return 'the photo was deleted outside Imagery'
    return folder.restore(op.assetId)
  }
  if (asset.deleted_at !== null) return 'the photo is in the trash'
  if (op.type === 'RevertToOriginal') return folder.revert(op.assetId)

  const set = (field: SidecarField, sql: string, ...values: unknown[]) => {
    const pending = parsePending(asset.sidecar_pending)
    pending.add(field)
    db.prepare(`UPDATE asset SET ${sql}, sidecar_pending = ?, updated_at = ? WHERE id = ?`).run(
      ...values,
      formatPending(pending),
      Date.now(),
      op.assetId,
    )
  }

  switch (op.type) {
    case 'SetFavorite':
      set('favorite', 'favorite = ?', op.value ? 1 : 0)
      break
    case 'SetArchived':
      set('archived', 'archived = ?', op.value ? 1 : 0)
      break
    case 'SetRating':
      set('rating', 'rating = ?', op.value)
      break
    case 'SetDescription':
      set('description', 'description = ?', op.value === null || op.value.trim() === '' ? null : op.value.trim())
      break
    case 'SetTakenDate':
      // A corrected date is written to the sidecar; the file stays in the folder it was filed in.
      set('date', "taken_local = ?, taken_offset = ?, taken_precision = 'exact', date_source = 'sidecar'", op.local, op.offset)
      break
  }
  return null
}
