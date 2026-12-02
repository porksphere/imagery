import type { Context } from 'hono'
import { getConnInfo } from '@hono/node-server/conninfo'

/**
 * Counts failures per key over a sliding window, to slow down guessing: passwords at sign-in, a
 * link's password, a link's secret. In memory, so a restart forgets them, which costs a guesser a
 * window and nobody else anything.
 */
export class Limiter {
  readonly #max: number
  readonly #windowMs: number
  readonly #failures = new Map<string, number[]>()

  constructor(max: number, windowMs: number) {
    this.#max = max
    this.#windowMs = windowMs
  }

  #recent(key: string, now: number): number[] {
    const kept = (this.#failures.get(key) ?? []).filter((at) => now - at < this.#windowMs)
    if (kept.length === 0) this.#failures.delete(key)
    else this.#failures.set(key, kept)
    return kept
  }

  /** Seconds until the key may try again, or 0 if it may now. */
  retryAfter(key: string, now = Date.now()): number {
    const recent = this.#recent(key, now)
    return recent.length < this.#max ? 0 : Math.ceil((recent[0]! + this.#windowMs - now) / 1000)
  }

  fail(key: string, now = Date.now()): void {
    this.#failures.set(key, [...this.#recent(key, now), now])
    // Keys from addresses that never come back would otherwise collect forever.
    if (this.#failures.size > 10_000) for (const k of this.#failures.keys()) this.#recent(k, now)
  }

  clear(key: string): void {
    this.#failures.delete(key)
  }
}

const PRIVATE = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|fc|fd|::ffff:(127|10|192\.168)\.)/

/**
 * The address a request came from. A reverse proxy on the same machine or network says who it is
 * forwarding for; anyone else saying so is not believed, or a guesser could name a new address each try.
 */
export function clientAddress(c: Context): string {
  let remote = 'local'
  try {
    remote = getConnInfo(c).remote.address ?? 'local'
  } catch {
    // Requests made in-process (the tests) have no socket.
  }
  const forwarded = c.req.header('x-forwarded-for')?.split(',')[0]?.trim()
  return forwarded && (remote === 'local' || PRIVATE.test(remote)) ? forwarded : remote
}
