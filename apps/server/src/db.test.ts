import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import Database from 'better-sqlite3'
import { migrations, openDb } from './db.ts'

/** The schema as it was before each of these migrations, by its place among them. */
const BEFORE = { datesInSidecars: 17, drawnFrom: 18 }

/**
 * Each migration as it shipped, by the start of its SHA-256, in order. A new migration adds its own
 * to the end; none before it ever changes, since every database out there has already run it.
 */
const SHIPPED = [
  'fe284dfb21ca', '364cba41f089', '55ba3b5026ad', 'bb1c2e04f373', 'a7b700ce9d6c', 'd20f4ed9a853', 'c16b34328959', 'd3d56e6913dc', '18a19e497b91', 'cbd401dca74b',
  '93937c8f4f9d', '79cbc323e17b', '7d7dd2e5148b', 'e3d122ef78d4', '6a8d7586d060', '6768e781c7b0', 'ac7056118fe3', 'ed4a60e8350a', 'f4d98a4ef308', '82765c24cff2',
]

describe('the database', () => {
  it('runs the migrations that shipped, unchanged and in their order', () => {
    const now = migrations.map((sql) => createHash('sha256').update(sql).digest('hex').slice(0, 12))
    SHIPPED.forEach((hash, i) => assert.equal(now[i], hash, `migration ${i + 1} has shipped and can't change (or move): add a new one after the last`))
    assert.deepEqual(now.slice(SHIPPED.length), [], 'a new migration: add its hash to the end of SHIPPED')
  })

  it('refuses a database a newer build wrote, and leaves it as it was', () => {
    const dir = mkdtempSync(join(tmpdir(), 'imagery-db-'))
    try {
      const file = join(dir, 'imagery.db')
      const db = openDb(file)
      db.pragma(`user_version = ${migrations.length + 1}`)
      db.close()
      assert.throws(() => openDb(file), /written by a newer Imagery \(its schema is \d+; this build knows \d+\)/)
      const again = new Database(file)
      assert.equal(again.pragma('user_version', { simple: true }), migrations.length + 1)
      again.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('has the upload dates filed before they went to sidecars written to them', () => {
    const dir = mkdtempSync(join(tmpdir(), 'imagery-db-'))
    try {
      const file = join(dir, 'imagery.db')
      let db = openDb(file, BEFORE.datesInSidecars)
      db.prepare("INSERT INTO library (id, folder, created_at) VALUES ('lib', 'Alice', 0)").run()
      const add = db.prepare(
        `INSERT INTO asset (id, library_id, kind, checksum, mime, taken_local, taken_precision, date_source, sidecar_pending, deleted_at, ready, created_at, updated_at)
         VALUES (?, 'lib', 'photo', ?, 'image/jpeg', '2025-07-04T19:30:00', 'exact', ?, ?, ?, 1, 0, 0)`,
      )
      add.run('device', 'a', 'device', null, null)
      add.run('device-favorited', 'b', 'device', '["favorite"]', null)
      add.run('device-trashed', 'c', 'device', null, 1)
      add.run('embedded', 'd', 'embedded', null, null)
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

  it("keys a photo's pictures by what they were drawn from, an edit where it has one", () => {
    const dir = mkdtempSync(join(tmpdir(), 'imagery-db-'))
    try {
      const file = join(dir, 'imagery.db')
      let db = openDb(file, BEFORE.drawnFrom)
      db.prepare("INSERT INTO library (id, folder, created_at) VALUES ('lib', 'Alice', 0)").run()
      const add = db.prepare(
        `INSERT INTO asset (id, library_id, kind, checksum, mime, taken_local, taken_precision, date_source, ready, created_at, updated_at)
         VALUES (?, 'lib', 'photo', ?, 'image/jpeg', '2025-07-04T19:30:00', 'exact', 'embedded', ?, 0, 0)`,
      )
      add.run('edited', 'original', 1)
      add.run('plain', 'plain', 1)
      add.run('undrawn', 'undrawn', 0)
      const drawn = db.prepare("INSERT INTO derivative (asset_id, kind, path, width, height, source_checksum) VALUES (?, 'thumbnail', ?, 1, 1, ?)")
      drawn.run('edited', 'cache/edited.webp', 'edit')
      drawn.run('plain', 'cache/plain.webp', 'plain')
      db.close()

      db = openDb(file)
      const rows = db.prepare('SELECT id, drawn FROM asset ORDER BY id').all() as { id: string; drawn: string | null }[]
      assert.deepEqual(Object.fromEntries(rows.map((r) => [r.id, r.drawn])), { edited: 'edit', plain: 'plain', undrawn: null })
      db.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
