import type { Db } from '../db.ts'
import { queueJob } from '../db.ts'
import type { Federation } from './federation.ts'

const FIRST_RETRY_MS = 30_000
const LONGEST_RETRY_MS = 6 * 60 * 60_000
/** A home server may be away for a holiday: a request is sent again for two weeks before it is given up. */
const GIVE_UP_AFTER_MS = 14 * 24 * 60 * 60_000

interface OutboxRow {
  id: number
  server: string
  method: string
  path: string
  body: string | null
  then_pull: string | null
  attempts: number
  created_at: number
}

/**
 * Sends a request to another server once this transaction has committed, and again until it is
 * answered, for two weeks: a home server may be asleep for days. `thenPull` names a remote_share to
 * read once it is.
 */
export function sendLater(db: Db, server: string, method: string, path: string, body?: unknown, thenPull?: string): void {
  db.prepare('INSERT INTO outbox (server, method, path, body, then_pull, next_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    server,
    method,
    path,
    body === undefined ? null : JSON.stringify(body),
    thenPull ?? null,
    0,
    Date.now(),
  )
  queueJob(db, 'deliver', 'outbox')
}

/** Whether anything in the outbox is due. */
export const outboxDue = (db: Db) => db.prepare('SELECT 1 FROM outbox WHERE next_at <= ? LIMIT 1').get(Date.now()) !== undefined

/**
 * The 'deliver' job: everything due, each signed afresh. An answer that can't change by asking again
 * ends it, once Imagery is what answers at that address.
 */
export async function deliver(federation: Federation, db: Db, pull: (shareId: string) => void): Promise<void> {
  if (!federation.enabled()) return
  const due = db.prepare('SELECT * FROM outbox WHERE next_at <= ? ORDER BY id').all(Date.now()) as OutboxRow[]
  for (const row of due) {
    let status = 0
    try {
      const res = await federation.request(`${row.server}${row.path}`, row.method, row.body === null ? undefined : JSON.parse(row.body))
      status = res.status
      await res.body?.cancel()
    } catch {
      // Unreachable: tried again later.
    }
    const done = (status >= 200 && status < 300) || ([400, 404, 410].includes(status) && (await federation.answersAt(row.server)))
    if (done || Date.now() - row.created_at >= GIVE_UP_AFTER_MS) {
      db.prepare('DELETE FROM outbox WHERE id = ?').run(row.id)
      if (!done) console.warn(`gave up sending ${row.method} ${row.path} to ${row.server}`)
      if (status >= 200 && status < 300 && row.then_pull) pull(row.then_pull)
    } else {
      const wait = Math.min(LONGEST_RETRY_MS, FIRST_RETRY_MS * 2 ** row.attempts)
      db.prepare('UPDATE outbox SET attempts = attempts + 1, next_at = ? WHERE id = ?').run(Date.now() + wait, row.id)
    }
  }
}
