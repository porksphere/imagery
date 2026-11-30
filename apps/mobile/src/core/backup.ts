import Constants from 'expo-constants'
import { addListener, AssetField, MediaType, Query } from 'expo-media-library'
import { useSyncExternalStore } from 'react'
import { AppState } from 'react-native'
import { ImageryMedia } from '../../modules/imagery-media'
import { loadAccount, serverClient } from './account'
import { database, getValue, setValue } from './db'
import { ServerClient, ServerError } from './server'
import { saveRemote, syncFeed } from './sync'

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
  message: string | null
}

const PAGE = 1000
const ATTEMPTS = 3

let status: BackupStatus = { enabled: false, phase: 'off', total: 0, backedUp: 0, failed: 0, message: null }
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

let installed = false

/** Starts backup with the app, and again whenever it comes back to the front or the library changes. */
export function installBackup(): void {
  if (installed) return
  installed = true
  update({ enabled: getValue('backup.enabled') === '1' })
  refreshCounts()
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

async function pass(): Promise<void> {
  const account = await loadAccount()
  const server = serverClient()
  if (!status.enabled) return update({ phase: 'off', message: null })
  if (!account || !server) return update({ phase: 'signed-out', message: null })
  if (!ImageryMedia) return update({ phase: 'unavailable', message: 'This build of Imagery can’t read the photo library’s originals.' })
  update({ phase: 'preparing', message: null })
  try {
    await syncFeed(server)
  } catch (error) {
    return update(stopped(error))
  }
  await scanLibrary()
  refreshCounts()
  for (;;) {
    if (!status.enabled) return update({ phase: 'off' })
    if (AppState.currentState !== 'active') return update({ phase: 'paused', message: null })
    const next = database().getFirstSync<{ id: string }>(
      `SELECT id FROM local_asset l
       WHERE (state = 'pending' OR (state = 'failed' AND attempts < ${ATTEMPTS}))
         AND NOT (checksum IS NOT NULL AND EXISTS (SELECT 1 FROM remote_checksum r WHERE r.checksum = l.checksum))
       ORDER BY created DESC LIMIT 1`,
    )
    if (!next) break
    update({ phase: 'uploading' })
    try {
      await backUp(server, account.token, next.id)
    } catch (error) {
      if (error instanceof ServerError && (error.status === 0 || error.status === 401)) return update(stopped(error))
      database().runSync(
        "UPDATE local_asset SET state = 'failed', attempts = attempts + 1, error = ? WHERE id = ?",
        messageOf(error),
        next.id,
      )
    }
    refreshCounts()
  }
  refreshCounts()
  update({ phase: 'done', message: null })
}

function stopped(error: unknown): Partial<BackupStatus> {
  if (error instanceof ServerError && error.status === 401) {
    return { phase: 'signed-out', message: 'The server signed this iPhone out. Sign in again to carry on.' }
  }
  if (error instanceof ServerError && error.status === 0) return { phase: 'offline', message: error.message }
  return { phase: 'paused', message: messageOf(error) }
}

/**
 * One item: its files exported and hashed, then checked, created, sent in parts and completed. An
 * item the server already has, or that was deleted there, is only marked.
 */
async function backUp(server: ServerClient, token: string, id: string): Promise<void> {
  const db = database()
  const exported = await ImageryMedia!.exportAsset(id)
  try {
    const original = exported.files[0]!
    db.runSync('UPDATE local_asset SET checksum = ? WHERE id = ?', original.checksum, id)
    const [checked] = (await server.check([original.checksum])).results
    if (checked?.status === 'trashed' || checked?.status === 'tombstoned') {
      db.runSync("UPDATE local_asset SET state = 'skipped', error = NULL WHERE id = ?", id)
      return
    }
    if (checked?.status !== 'present') {
      const created = await server.create({
        files: exported.files.map(({ role, name, size, checksum }) => ({ role, name, size, checksum })),
        takenAt: exported.takenAt,
        deviceName: Constants.deviceName ?? undefined,
      })
      if (created.status === 'present') {
        saveRemote(created.asset)
      } else {
        for (const { index, parts } of created.files) {
          const file = exported.files[index]!
          for (let part = 0; part < parts; part++) {
            const offset = part * created.partSize
            const length = Math.min(created.partSize, file.size - offset)
            let answer: number
            try {
              answer = await ImageryMedia!.uploadPart(server.partUrl(created.uploadId, index, part), token, file.path, offset, length)
            } catch (error) {
              throw new ServerError(`Couldn't reach the server. ${messageOf(error)}`, 0)
            }
            if (answer === 401) throw new ServerError('Signed out.', 401)
            if (answer < 200 || answer >= 300) throw new ServerError(`The server refused part of ${file.name} (${answer}).`, answer)
          }
        }
        saveRemote(await server.complete(created.uploadId))
      }
    }
    db.runSync("UPDATE local_asset SET state = 'done', error = NULL WHERE id = ?", id)
  } finally {
    for (const file of exported.files) ImageryMedia!.remove(file.path)
  }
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

function refreshCounts() {
  const counts = database().getFirstSync<{ total: number; backed: number | null; failed: number | null }>(
    `SELECT count(*) AS total,
       sum(CASE WHEN checksum IS NOT NULL AND EXISTS (SELECT 1 FROM remote_checksum r WHERE r.checksum = l.checksum) THEN 1 ELSE 0 END) AS backed,
       sum(CASE WHEN state = 'failed' AND attempts >= ${ATTEMPTS} THEN 1 ELSE 0 END) AS failed
     FROM local_asset l`,
  )
  update({ total: counts?.total ?? 0, backedUp: counts?.backed ?? 0, failed: counts?.failed ?? 0 })
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
