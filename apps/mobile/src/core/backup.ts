import Constants from 'expo-constants'
import { addListener, AssetField, MediaType, Query } from 'expo-media-library'
import { useSyncExternalStore } from 'react'
import { AppState } from 'react-native'
import { deleteFromDevice } from '@/lib/actions'
import { remoteChanged } from '@/lib/library'
import { type BackupRunnerStatus, ImageryMedia } from '../../modules/imagery-media'
import { type Account, loadAccount, serverClient } from './account'
import { database, getValue, setValue } from './db'
import { ServerError } from './server'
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
  message: string | null
}

const PAGE = 1000
const ATTEMPTS = 3
/** How long the feed is left between assets finishing before it is read for them. */
const SETTLE_MS = 1500

let status: BackupStatus = { enabled: false, phase: 'off', total: 0, backedUp: 0, failed: 0, freeable: 0, message: null }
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

/** The runner needs the server, the token and the switch with no JavaScript running. */
function configure(account: Account | null) {
  ImageryMedia?.configureBackup?.(
    account?.url ?? null,
    account?.token ?? null,
    status.enabled && account !== null,
    Constants.deviceName ?? null,
  )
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
  void loadAccount().then(configure)
  startBackup()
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
  if (!status.enabled) return update({ phase: 'off', message: null })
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
  await scanLibrary()
  refreshCounts()
  const waiting = database().getAllSync<{ id: string; created: number }>(
    `SELECT id, created FROM local_asset l
     WHERE (state = 'pending' OR state = 'done' OR (state = 'failed' AND attempts < ${ATTEMPTS}))
       AND NOT (checksum IS NOT NULL AND EXISTS (SELECT 1 FROM remote_checksum r WHERE r.checksum = l.checksum))
     ORDER BY created DESC`,
  )
  ImageryMedia.enqueueBackup(
    waiting.map((row) => row.id),
    waiting.map((row) => row.created),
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
  if (!status.enabled || status.phase === 'preparing') return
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
        `UPDATE local_asset SET state = ?, checksum = COALESCE(?, checksum), error = ?, attempts = ? WHERE id = ?`,
        result.state,
        result.checksum ?? null,
        result.error ?? null,
        result.attempts,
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

/** The library as PhotoKit has it now: new items join the queue, and deleted ones leave it. */
async function scanLibrary(): Promise<void> {
  const db = database()
  const seen = new Set<string>()
  const upsert = db.prepareSync(
    `INSERT INTO local_asset (id, modified, created, video) VALUES ($id, $modified, $created, $video)
     ON CONFLICT (id) DO UPDATE SET modified = excluded.modified, created = excluded.created, video = excluded.video`,
  )
  try {
    for (let offset = 0; ; offset += PAGE) {
      const page = await new Query()
        .orderBy({ key: AssetField.CREATION_TIME, ascending: true })
        .limit(PAGE)
        .offset(offset)
        .exeForMetadata()
      db.withTransactionSync(() => {
        for (const item of page) {
          // An original's bytes never change in PhotoKit (an edit is a new rendition), so its
          // checksum is kept however often the item is modified.
          const id = item.id.replace(/^ph:\/\//, '')
          seen.add(id)
          upsert.executeSync({
            $id: id,
            $modified: item.modificationTime ?? 0,
            $created: item.creationTime ?? 0,
            $video: item.mediaType === MediaType.VIDEO ? 1 : 0,
          })
        }
      })
      if (page.length < PAGE) break
    }
  } finally {
    upsert.finalizeSync()
  }
  const gone = db.getAllSync<{ id: string }>('SELECT id FROM local_asset').filter((row) => !seen.has(row.id))
  if (gone.length > 0) {
    db.withTransactionSync(() => {
      for (const row of gone) db.runSync('DELETE FROM local_asset WHERE id = ?', row.id)
    })
  }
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
  update({ total: counts?.total ?? 0, backedUp: counts?.backed ?? 0, failed: counts?.failed ?? 0, freeable: freeable?.n ?? 0 })
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
