import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { openDb } from './db.ts'

describe('the database', () => {
  it('has the upload dates filed before they went to sidecars written to them', () => {
    const dir = mkdtempSync(join(tmpdir(), 'imagery-db-'))
    try {
      const file = join(dir, 'imagery.db')
      let db = openDb(file)
      const version = db.pragma('user_version', { simple: true }) as number
      db.prepare("INSERT INTO library (id, folder, created_at) VALUES ('lib', 'Alice', 0)").run()
      const add = db.prepare(
        `INSERT INTO asset (id, library_id, kind, checksum, mime, taken_local, taken_precision, date_source, sidecar_pending, deleted_at, ready, created_at, updated_at)
         VALUES (?, 'lib', 'photo', ?, 'image/jpeg', '2025-07-04T19:30:00', 'exact', ?, ?, ?, 1, 0, 0)`,
      )
      add.run('device', 'a', 'device', null, null)
      add.run('device-favorited', 'b', 'device', '["favorite"]', null)
      add.run('device-trashed', 'c', 'device', null, 1)
      add.run('embedded', 'd', 'embedded', null, null)
      db.pragma(`user_version = ${version - 1}`)
      db.close()

      db = openDb(file)
      const rows = db.prepare('SELECT id, sidecar_pending FROM asset').all() as { id: string; sidecar_pending: string | null }[]
      const pending = Object.fromEntries(rows.map((r) => [r.id, r.sidecar_pending && (JSON.parse(r.sidecar_pending) as string[]).sort()]))
      assert.deepEqual(pending, { device: ['date'], 'device-favorited': ['date', 'favorite'], 'device-trashed': null, embedded: null })
      const jobs = db.prepare("SELECT asset_id FROM job WHERE kind = 'sidecar' ORDER BY asset_id").all() as { asset_id: string }[]
      assert.deepEqual(jobs.map((j) => j.asset_id), ['device', 'device-favorited'])
      db.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
