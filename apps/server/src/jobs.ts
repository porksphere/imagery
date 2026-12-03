import { type Db, queueJob } from './db.ts'

/**
 * What a job does, to the asset its id names; an 'album' job's id is an album's, and a 'partners' or
 * a 'remote' job's (an account's albums from other servers, written to the folder) a library's.
 * Between servers: a 'ping' tells a grant's server its album changed, a 'pull' reads a
 * remote_share's album from its server, a 'contribute' sends it the photos the account added, and
 * 'deliver' sends the outbox.
 */
export type JobKind = 'metadata' | 'derivatives' | 'sidecar' | 'album' | 'partners' | 'remote' | 'ping' | 'pull' | 'contribute' | 'deliver'
export type JobHandler = (assetId: string) => Promise<void>

interface Claimed {
  id: number
  kind: JobKind
  asset_id: string
  generation: number
  attempts: number
}

const MAX_ATTEMPTS = 3

/** A queue in the library's own database, so a job commits with the rows that asked for it. */
export class Jobs {
  readonly #db: Db
  readonly #handlers: Record<JobKind, JobHandler>
  readonly #workers: number
  #running = false
  #loops: Promise<void>[] = []
  readonly #waiters = new Set<() => void>()

  constructor(db: Db, handlers: Record<JobKind, JobHandler>, workers: number) {
    this.#db = db
    this.#handlers = handlers
    this.#workers = workers
    db.prepare("UPDATE job SET state = 'queued' WHERE state = 'running'").run()
  }

  enqueue(kind: JobKind, assetId: string, delayMs = 0): void {
    queueJob(this.#db, kind, assetId, delayMs)
    this.#wakeAll()
  }

  #wakeAll(): void {
    for (const wake of this.#waiters) wake()
    this.#waiters.clear()
  }

  pending(): number {
    return (this.#db.prepare("SELECT count(*) AS n FROM job WHERE state IN ('queued', 'running')").get() as { n: number }).n
  }

  start(): void {
    if (this.#running) return
    this.#running = true
    for (let i = 0; i < this.#workers; i++) this.#loops.push(this.#loop())
  }

  async stop(): Promise<void> {
    this.#running = false
    this.#wakeAll()
    await Promise.all(this.#loops)
    this.#loops = []
  }

  /** Runs every job that is due, including the ones those jobs enqueue, then returns. */
  async drain(): Promise<void> {
    for (;;) {
      const job = this.#claim()
      if (!job) return
      await this.#run(job)
    }
  }

  async #loop(): Promise<void> {
    while (this.#running) {
      const job = this.#claim()
      if (job) {
        await this.#run(job)
        continue
      }
      await new Promise<void>((resolve) => {
        const wake = () => {
          clearTimeout(timer)
          this.#waiters.delete(wake)
          resolve()
        }
        const timer = setTimeout(wake, 1000)
        this.#waiters.add(wake)
      })
    }
  }

  #claim(): Claimed | null {
    const row = this.#db
      .prepare(
        `UPDATE job SET state = 'running', attempts = attempts + 1
         WHERE id = (SELECT id FROM job WHERE state = 'queued' AND run_after <= ? ORDER BY run_after, id LIMIT 1)
         RETURNING id, kind, asset_id, generation, attempts`,
      )
      .get(Date.now()) as Claimed | undefined
    return row ?? null
  }

  async #run(job: Claimed): Promise<void> {
    try {
      await this.#handlers[job.kind](job.asset_id)
      const done = this.#db.prepare('DELETE FROM job WHERE id = ? AND generation = ?').run(job.id, job.generation)
      if (done.changes === 0) this.#db.prepare("UPDATE job SET state = 'queued', attempts = 0 WHERE id = ?").run(job.id)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const retry = job.attempts < MAX_ATTEMPTS
      this.#db
        .prepare(
          `UPDATE job SET
             state = CASE WHEN generation != ? THEN 'queued' WHEN ? THEN 'queued' ELSE 'failed' END,
             run_after = ?,
             error = ?
           WHERE id = ?`,
        )
        .run(job.generation, retry ? 1 : 0, Date.now() + 2 ** job.attempts * 1000, message, job.id)
      if (!retry) console.warn(`${job.kind} failed for asset ${job.asset_id}: ${message}`)
    }
  }
}
