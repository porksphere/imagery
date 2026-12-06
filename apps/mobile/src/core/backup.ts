import Constants from 'expo-constants'
import { addListener } from 'expo-media-library'
import { useSyncExternalStore } from 'react'
import { AppState } from 'react-native'
import { deleteFromDevice } from '@/lib/actions'
import { isRemote, remoteChanged, timelineChanged } from '@/lib/library'
import { type BackupRunnerStatus, ImageryMedia } from '../../modules/imagery-media'
import { type Account, loadAccount, serverClient } from './account'
import { database, getValue, setValue } from './db'
import { syncDevice } from './device'
import { type ServerClient, ServerError } from './server'
import { syncFeed } from './sync'

export type BackupPhase =
  | 'off'
  | 'signed-out'
  | 'unavailable'
  | 'preparing'
  | 'uploading'
  | 'paused'
  | 'offline'
  | 'done'

export interface BackupStatus {
  enabled: boolean
  phase: BackupPhase
  /** Items in the photo library, and how many of them the server has. */
  total: number
  backedUp: number
  /** Items the server refused or that couldn't be read, after their retries. */
  failed: number
  /** Items on this iPhone that are safely on the server, and could be removed from it. */
  freeable: number
  /** Items chosen to back up by hand that haven't gone up yet. */
  requested: number
  message: string | null
}

const ATTEMPTS = 3
/** How long the feed is left between assets finishing before it is read for them. */
const SETTLE_MS = 1500

let status: BackupStatus = { enabled: false, phase: 'off', total: 0, backedUp: 0, failed: 0, freeable: 0, requested: 0, message: null }
const listeners = new Set<() => void>()

function update(change: Partial<BackupStatus>) {
  status = { ...status, ...change }
  for (const listener of listeners) listener()
}

export function useBackup(): BackupStatus {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => status,
  )
}

/** Waiting to go up: not on the server yet, and not given up on. */
const WAITING = `(state = 'pending' OR state = 'done' OR (state = 'failed' AND attempts < ${ATTEMPTS}))
  AND NOT (checksum IS NOT NULL AND EXISTS (SELECT 1 FROM remote_checksum r WHERE r.checksum = l.checksum))`

function requestsWaiting(): number {
  return database().getFirstSync<{ n: number }>(`SELECT count(*) AS n FROM local_asset l WHERE requested = 1 AND ${WAITING}`)?.n ?? 0
}

let configured: string | null = null

/**
 * The runner needs the server, the token and the switch with no JavaScript running. With backup
 * off it may still upload the photos chosen by hand, but finds no new ones by itself. Sent only
 * when it changes: the runner answers a configuration with its status, which this hears and
 * configures from, and sent every time the two went round without end while backup was off.
 */
function configure(account: Account | null) {
  const chosen = !status.enabled && account !== null && requestsWaiting() > 0
  const config = [account?.url ?? null, account?.token ?? null, account !== null && (status.enabled || chosen), Constants.deviceName ?? null, status.enabled] as const
  const key = JSON.stringify(config)
  if (key === configured) return
  configured = key
  ImageryMedia?.configureBackup?.(...config)
}

let installed = false

/**
 * Starts backup with the app, and again whenever it comes back to the front or the library
 * changes. The native runner does the work, and goes on with it in the background; this decides
 * what it should back up and words what it is doing.
 */
export function installBackup(): void {
  if (installed) return
  installed = true
  update({ enabled: getValue('backup.enabled') === '1' })
  refreshCounts()
  ImageryMedia?.addListener?.('onBackupChange', (runner) => heard(runner))
  startBackup()
  AppState.addEventListener('change', (state) => {
    if (state === 'active') startBackup()
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  addListener(() => {
    clearTimeout(timer)
    timer = setTimeout(startBackup, 2000)
  })
}

export function setBackupEnabled(on: boolean): void {
  setValue('backup.enabled', on ? '1' : '0')
  update({ enabled: on })
  // The runner's queue holds the whole library; turned off, only the photos chosen by hand go on.
  if (!on) ImageryMedia?.forgetBackup?.()
  void loadAccount().then(configure)
  startBackup()
}

/** Safely on the server: the original's checksum is a server photo's that isn't in its trash. */
const BACKED = `EXISTS (SELECT 1 FROM remote_checksum c JOIN remote_asset r ON r.id = c.asset_id
  WHERE c.checksum = l.checksum AND r.deleted_at IS NULL)`

/**
 * Backed up, and edited on this iPhone since its edit was last looked at: the runner looks again,
 * and sends the edit where it is another than the server was given (docs/LIBRARY.md → A photo and
 * its edit). A favorite or an album moves `modified` too, which is why the runner tells an edit by
 * its adjustments before it reads the photo.
 */
const EDIT_CHANGED = `l.edited = 1 AND (l.edit_checked IS NULL OR l.modified > l.edit_checked + 1) AND ${BACKED}`

/**
 * An edit this iPhone sent and has since taken off, with Revert in Photos, goes from the server
 * too, where it waits in the trash's edits for its 30 days. Only one this iPhone sent: a photo the
 * server has an edit of from somewhere else was never this iPhone's to revert.
 */
async function sendReverts(server: ServerClient): Promise<void> {
  const db = database()
  const reverted = db.getAllSync<{ id: string; mark: string; remote: string | null }>(
    `SELECT l.id, l.edit_mark AS mark,
       (SELECT r.id FROM remote_checksum c JOIN remote_asset r ON r.id = c.asset_id
        WHERE c.checksum = l.checksum AND r.deleted_at IS NULL AND r.edited = 1 LIMIT 1) AS remote
     FROM local_asset l WHERE l.edited = 0 AND l.edit_mark IS NOT NULL AND l.edit_mark != ''`,
  )
  if (reverted.length === 0) return
  const onServer = reverted.filter((row) => row.remote !== null)
  const refused = new Set<string>()
  for (let i = 0; i < onServer.length; i += 500) {
    const batch = onServer.slice(i, i + 500)
    // Named for the edit it takes off, so a pass cut short asks for the same change again.
    const ops = batch.map((row) => ({ type: 'RevertToOriginal' as const, opId: `revert-${row.remote}-${row.mark.slice(0, 16)}`, assetId: row.remote! }))
    const { results } = await server.applyOps(ops)
    results.forEach((result, n) => result.status === 'rejected' && refused.add(batch[n]!.id))
  }
  db.withTransactionSync(() => {
    for (const row of reverted) if (!refused.has(row.id)) db.runSync("UPDATE local_asset SET edit_mark = '' WHERE id = ?", row.id)
  })
}

/**
 * The photos whose edits the runner is to look at again, once the edits taken off on this iPhone
 * are off the server too. None for a server that says nothing of edits when asked about a photo:
 * one from before photos kept their edits would take nothing, and the look would be for nothing
 * on every pass.
 */
async function editsToFollow(server: ServerClient): Promise<{ id: string; created: number }[]> {
  await sendReverts(server)
  const changed = database().getAllSync<{ id: string; created: number; checksum: string }>(
    `SELECT id, created, checksum FROM local_asset l WHERE ${EDIT_CHANGED}`,
  )
  if (changed.length === 0) return []
  const [asked] = (await server.check([changed[0]!.checksum])).results
  return asked?.edited === undefined ? [] : changed
}

/** Whether a photo on this iPhone is safely on the server already. */
export function isBackedUp(id: string): boolean {
  const local = id.replace(/^ph:\/\//, '')
  return database().getFirstSync(`SELECT 1 FROM local_asset l WHERE l.id = ? AND ${BACKED}`, local) !== null
}

/** The photos on this iPhone that are safely on the server, as ph:// ids, for an album's grid. */
export function backedUpIds(): Set<string> {
  return new Set(database().getAllSync<{ id: string }>(`SELECT l.id FROM local_asset l WHERE ${BACKED}`).map((row) => `ph://${row.id}`))
}

/** Backup's counts again, after photos leave this iPhone. */
export function backupCountsChanged(): void {
  refreshCounts()
}

/**
 * Backs up the photos chosen, whether backup is on or off: they go to the front of what the runner
 * does, and one that failed is tried again. Resolves with how many were on this iPhone and not yet
 * on the server.
 */
export function requestBackup(ids: string[]): number {
  const local = ids.filter((id) => !isRemote(id) && !isBackedUp(id)).map((id) => id.replace(/^ph:\/\//, ''))
  if (local.length === 0) return 0
  const db = database()
  db.withTransactionSync(() => {
    for (const id of local) {
      db.runSync(
        `UPDATE local_asset SET requested = 1,
           attempts = CASE WHEN state = 'failed' THEN 0 ELSE attempts END,
           state = CASE WHEN state = 'failed' THEN 'pending' ELSE state END
         WHERE id = ?`,
        id,
      )
    }
  })
  refreshCounts()
  startBackup()
  return local.length
}

/** Signed out, or another server: the runner forgets its queue. */
export function forgetBackup(): void {
  ImageryMedia?.forgetBackup?.()
  configure(null)
}

export function retryFailedBackups(): void {
  database().runSync("UPDATE local_asset SET state = 'pending', attempts = 0, error = NULL WHERE state = 'failed'")
  ImageryMedia?.retryFailedBackups?.()
  refreshCounts()
  startBackup()
}

let running: Promise<void> | null = null
let again = false

/** Runs a pass, or asks for another once the one running finishes. */
export function startBackup(): void {
  if (running) {
    again = true
    return
  }
  running = pass()
    .catch((error: unknown) => update({ phase: 'paused', message: messageOf(error) }))
    .finally(() => {
      running = null
      if (again) {
        again = false
        startBackup()
      }
    })
}

/** Reads the feed, finds what the server doesn't have, and hands it to the runner, newest first. */
async function pass(): Promise<void> {
  const account = await loadAccount()
  configure(account)
  const server = serverClient()
  // With backup off, a pass backs up only the photos chosen by hand, if there are any.
  const manual = !status.enabled
  if (manual && requestsWaiting() === 0) return update({ phase: 'off', message: null })
  if (!account || !server) return update({ phase: 'signed-out', message: null })
  if (!ImageryMedia?.enqueueBackup) {
    return update({ phase: 'unavailable', message: 'This build of Imagery can’t back up the photo library.' })
  }
  update({ phase: 'preparing', message: null })
  absorb()
  try {
    await syncFeed(server)
  } catch (error) {
    return update(stopped(error))
  }
  if (await syncDevice()) timelineChanged()
  refreshCounts()
  // Chosen photos first, then (with backup on) everything else, newest first.
  const waiting = database().getAllSync<{ id: string; created: number }>(
    `SELECT id, created FROM local_asset l
     WHERE ${WAITING} ${manual ? 'AND requested = 1' : ''}
     ORDER BY requested DESC, created DESC`,
  )
  // Edits follow by themselves only with backup on, as new photos do.
  let edited: { id: string; created: number }[] = []
  if (!manual) {
    try {
      edited = await editsToFollow(server)
    } catch (error) {
      // New photos go up whatever became of an edit; a server out of reach stops both alike.
      if (error instanceof ServerError && (error.status === 0 || error.status === 401)) return update(stopped(error))
    }
  }
  ImageryMedia.enqueueBackup(
    [...waiting, ...edited].map((row) => row.id),
    [...waiting, ...edited].map((row) => row.created),
    edited.map((row) => row.id),
  )
  ImageryMedia.startBackup()
  heard(ImageryMedia.backupStatus())
}

let settling: ReturnType<typeof setTimeout> | undefined

/** The runner moved on: what it finished is written down, and its state worded. */
function heard(runner: BackupRunnerStatus) {
  if (absorb()) {
    // Backed up means the asset came back through the feed, so the feed is read once things settle.
    clearTimeout(settling)
    settling = setTimeout(() => {
      const server = serverClient()
      if (!server) return
      syncFeed(server)
        .then(refreshCounts)
        .catch(() => {})
    }, SETTLE_MS)
  }
  if (status.phase === 'preparing') return
  if (!status.enabled && requestsWaiting() === 0) {
    // The chosen photos are up: the runner goes back to not uploading.
    void loadAccount().then(configure)
    return update({ phase: 'off', message: null })
  }
  const busy = runner.running || runner.active > 0
  switch (runner.state) {
    case 'off':
      return update({ phase: 'off', message: null })
    case 'signed-out':
      return update({ phase: 'signed-out', message: runner.message ?? 'The server signed this iPhone out. Sign in again to carry on.' })
    case 'offline':
      return update({ phase: 'offline', message: runner.message ?? null })
    default:
      return update({ phase: busy || runner.waiting > 0 ? 'uploading' : 'done', message: null })
  }
}

/** Takes what the runner finished into the database; says whether anything was backed up. */
function absorb(): boolean {
  const results = ImageryMedia?.takeBackupResults?.() ?? []
  if (results.length === 0) return false
  const db = database()
  db.withTransactionSync(() => {
    for (const result of results) {
      db.runSync(
        `UPDATE local_asset SET state = ?, checksum = COALESCE(?, checksum), error = ?, attempts = ?,
           edit_mark = COALESCE(?, edit_mark), edit_checked = COALESCE(?, edit_checked)
         WHERE id = ?`,
        result.state,
        result.checksum ?? null,
        result.error ?? null,
        result.attempts,
        result.edit ?? null,
        result.edit === undefined ? null : (result.modified ?? null),
        result.id,
      )
    }
  })
  refreshCounts()
  remoteChanged()
  return results.some((result) => result.state === 'done')
}

function stopped(error: unknown): Partial<BackupStatus> {
  if (error instanceof ServerError && error.status === 401) {
    return { phase: 'signed-out', message: 'The server signed this iPhone out. Sign in again to carry on.' }
  }
  if (error instanceof ServerError && error.status === 0) return { phase: 'offline', message: error.message }
  return { phase: 'paused', message: messageOf(error) }
}

/**
 * Items on this iPhone whose originals the server holds: it verified their bytes, they came back
 * through the feed, and they aren't in its trash. Only these are ever offered to free up space.
 */
const FREEABLE = `SELECT DISTINCT l.id FROM local_asset l
  JOIN remote_checksum c ON c.checksum = l.checksum
  JOIN remote_asset r ON r.id = c.asset_id
  WHERE r.deleted_at IS NULL`

/** Removes from this iPhone what is safely on the server; iOS asks first and keeps them in
 *  Recently Deleted. Resolves with how many went, 0 if the person said no. */
export async function freeUpSpace(): Promise<number> {
  const ids = database().getAllSync<{ id: string }>(FREEABLE).map((row) => row.id)
  if (ids.length === 0) return 0
  if (!(await deleteFromDevice(ids.map((id) => `ph://${id}`)))) return 0
  const db = database()
  db.withTransactionSync(() => {
    for (const id of ids) db.runSync('DELETE FROM local_asset WHERE id = ?', id)
  })
  refreshCounts()
  return ids.length
}

function refreshCounts() {
  const counts = database().getFirstSync<{ total: number; backed: number | null; failed: number | null }>(
    `SELECT count(*) AS total,
       sum(CASE WHEN checksum IS NOT NULL AND EXISTS (SELECT 1 FROM remote_checksum r WHERE r.checksum = l.checksum) THEN 1 ELSE 0 END) AS backed,
       sum(CASE WHEN state = 'failed' AND attempts >= ${ATTEMPTS} THEN 1 ELSE 0 END) AS failed
     FROM local_asset l`,
  )
  const freeable = database().getFirstSync<{ n: number }>(`SELECT count(*) AS n FROM (${FREEABLE})`)
  update({
    total: counts?.total ?? 0,
    backedUp: counts?.backed ?? 0,
    failed: counts?.failed ?? 0,
    freeable: freeable?.n ?? 0,
    requested: requestsWaiting(),
  })
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
