import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { describe, it } from 'node:test'
import { MIGRATIONS } from './migrations.ts'

/**
 * Each migration as it shipped, by the start of its SHA-256, in order. A new migration adds its own
 * to the end; none before it ever changes or moves, since every phone out there has already run it.
 */
const SHIPPED = [
  '0a2211b76527', '334018910bf9', '31c1c2483528', '018f3bc117f0', 'ebf8d6130398', 'cc8544175c7b', 'caf674772563', '64b19165a650', 'b773faa7dfe8', '893bb3c3a56b',
  'eb5e32cf74f0', '6cc74df822a6', '982c8998cd98', '1945b8bdc7a6', '14770ff9b404', '4e57c6ce6134', '8f6edc3ef804', '3998eaadfef4', '33d1520e9835', '04fcc8b90b8a',
]

describe("the phone's database", () => {
  it('runs the migrations that shipped, unchanged and in their order', () => {
    const now = MIGRATIONS.map((sql) => createHash('sha256').update(sql).digest('hex').slice(0, 12))
    SHIPPED.forEach((hash, i) => assert.equal(now[i], hash, `migration ${i + 1} has shipped and can't change (or move): add a new one after the last`))
    assert.deepEqual(now.slice(SHIPPED.length), [], 'a new migration: add its hash to the end of SHIPPED')
  })

  it('makes a database from nothing, every migration in turn', () => {
    const db = new DatabaseSync(':memory:')
    MIGRATIONS.forEach((sql, i) => assert.doesNotThrow(() => db.exec(sql), `migration ${i + 1}`))
    // What the grid reads, which the last migration to touch either table has to leave standing.
    assert.doesNotThrow(() => db.prepare('SELECT * FROM timeline_v1 LIMIT 1').all())
    db.close()
  })
})
