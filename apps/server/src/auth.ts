import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import type { Account, Device, User } from '@imagery/contracts'
import type { Db } from './db.ts'
import { randomToken, sha256, uuidv7 } from './ids.ts'
import { sanitizeName, toAbs } from './library/paths.ts'

const SCRYPT = { N: 16384, r: 8, p: 1 }

export function hashPassword(password: string): string {
  const salt = randomBytes(16)
  const hash = scryptSync(password, salt, 64, SCRYPT)
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${hash.toString('base64')}`
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, n, r, p, salt, hash] = stored.split('$')
  if (scheme !== 'scrypt' || !salt || !hash) return false
  const expected = Buffer.from(hash, 'base64')
  const actual = scryptSync(password, Buffer.from(salt, 'base64'), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
  })
  return timingSafeEqual(expected, actual)
}

interface UserRow {
  id: string
  name: string
  is_admin: number
  password_hash: string
  folder: string
}

const USER_SELECT = `
  SELECT user.id, user.name, user.is_admin, user.password_hash, library.folder
  FROM user JOIN library ON library.owner_id = user.id`

function toUser(row: UserRow): User {
  return { id: row.id, name: row.name, folder: row.folder, isAdmin: row.is_admin === 1 }
}

export function userCount(db: Db): number {
  return (db.prepare('SELECT count(*) AS n FROM user').get() as { n: number }).n
}

/** Every account has its own top-level folder in the library, named after it. */
export function createUser(db: Db, root: string, name: string, password: string, isAdmin: boolean): User {
  const folder = sanitizeName(name, 'user')
  const taken = db.prepare('SELECT 1 FROM library WHERE folder = ?').get(folder)
  if (taken) throw new HttpError(409, `the folder ${folder} already belongs to another account`)
  const id = uuidv7()
  const now = Date.now()
  db.transaction(() => {
    db.prepare('INSERT INTO user (id, name, password_hash, is_admin, created_at) VALUES (?, ?, ?, ?, ?)').run(
      id,
      name,
      hashPassword(password),
      isAdmin ? 1 : 0,
      now,
    )
    db.prepare('INSERT INTO library (id, owner_id, folder, created_at) VALUES (?, ?, ?, ?)').run(uuidv7(), id, folder, now)
  })()
  mkdirSync(toAbs(root, folder), { recursive: true })
  return { id, name, folder, isAdmin }
}

export function listAccounts(db: Db): Account[] {
  const rows = db
    .prepare(
      `SELECT user.id, user.name, user.is_admin, user.created_at, library.folder,
         (SELECT count(*) FROM asset WHERE asset.library_id = library.id AND asset.deleted_at IS NULL) AS assets,
         (SELECT count(*) FROM session WHERE session.user_id = user.id) AS sessions
       FROM user JOIN library ON library.owner_id = user.id ORDER BY user.created_at`,
    )
    .all() as (Omit<UserRow, 'password_hash'> & { created_at: number; assets: number; sessions: number })[]
  return rows.map((r) => ({ id: r.id, name: r.name, folder: r.folder, isAdmin: r.is_admin === 1, createdAt: r.created_at, assets: r.assets, sessions: r.sessions }))
}

/** A new password signs out every device the account had, but the one that set it. */
export function setPassword(db: Db, userId: string, password: string, keepToken?: string): void {
  db.transaction(() => {
    const changed = db.prepare('UPDATE user SET password_hash = ? WHERE id = ?').run(hashPassword(password), userId)
    if (changed.changes === 0) throw new HttpError(404, 'no such account')
    db.prepare('DELETE FROM session WHERE user_id = ? AND token_hash != ?').run(userId, keepToken ? sha256(keepToken) : '')
  })()
}

export function checkPassword(db: Db, userId: string, password: string): boolean {
  const row = db.prepare('SELECT password_hash FROM user WHERE id = ?').get(userId) as { password_hash: string } | undefined
  return row !== undefined && verifyPassword(password, row.password_hash)
}

export function login(db: Db, name: string, password: string): User | null {
  const row = db.prepare(`${USER_SELECT} WHERE user.name = ?`).get(name) as UserRow | undefined
  if (!row || !verifyPassword(password, row.password_hash)) return null
  return toUser(row)
}

export function createSession(db: Db, userId: string, deviceName?: string): string {
  const token = randomToken()
  const now = Date.now()
  db.prepare('INSERT INTO session (token_hash, user_id, device_name, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)').run(
    sha256(token),
    userId,
    deviceName ?? null,
    now,
    now,
  )
  return token
}

export function sessionUser(db: Db, token: string): User | null {
  const row = db.prepare(`${USER_SELECT} JOIN session ON session.user_id = user.id WHERE session.token_hash = ?`).get(
    sha256(token),
  ) as UserRow | undefined
  return row ? toUser(row) : null
}

/** How often a session's last request is written down: every request would be a write a thumbnail. */
const SEEN_EVERY_MS = 5 * 60_000
const seen = new Map<string, { at: number; app: string | null }>()

/**
 * The app a request names itself as, in a header of its own: `0.2.0.14 (iOS; 812)`. Not the
 * User-Agent, which on a phone is three things by turns: the app's requests, the system's
 * uploader's and the image loader's each send their own.
 */
export const APP_HEADER = 'imagery-app'

export function appOf(header: string | undefined): string | null {
  return header !== undefined && /^[\w.+-]{1,40}(?: \([^()]{1,60}\))?$/.test(header) ? header : null
}

/** Notes that a session asked just now, and with which app where the request said. */
export function sessionSeen(db: Db, token: string, app: string | null): void {
  const hash = sha256(token)
  const last = seen.get(hash)
  const now = Date.now()
  if (last && (app === null || last.app === app) && now - last.at < SEEN_EVERY_MS) return
  seen.set(hash, { at: now, app: app ?? last?.app ?? null })
  if (seen.size > 10_000) seen.clear()
  db.prepare('UPDATE session SET last_seen_at = ?, app = coalesce(?, app) WHERE token_hash = ?').run(now, app, hash)
}

/** Every phone and browser signed in, the one that asked last first. */
export function listDevices(db: Db): Device[] {
  const rows = db
    .prepare('SELECT user.name AS account, session.device_name, session.app, session.last_seen_at FROM session JOIN user ON user.id = session.user_id ORDER BY session.last_seen_at DESC')
    .all() as { account: string; device_name: string | null; app: string | null; last_seen_at: number }[]
  return rows.map((r) => ({ account: r.account, name: r.device_name, app: r.app, lastSeenAt: r.last_seen_at }))
}

export function userById(db: Db, id: string): User | null {
  const row = db.prepare(`${USER_SELECT} WHERE user.id = ?`).get(id) as UserRow | undefined
  return row ? toUser(row) : null
}

export function endSession(db: Db, token: string): void {
  db.prepare('DELETE FROM session WHERE token_hash = ?').run(sha256(token))
}

/** The libraries a user can see: their own and Shared/. Grants (docs/SHARING.md) add to this later. */
export function visibleLibraries(db: Db, user: User): string[] {
  return (db.prepare('SELECT id FROM library WHERE owner_id = ? OR owner_id IS NULL').all(user.id) as { id: string }[]).map((r) => r.id)
}

export function ownLibrary(db: Db, user: User): string {
  const row = db.prepare('SELECT id FROM library WHERE owner_id = ?').get(user.id) as { id: string } | undefined
  if (!row) throw new HttpError(500, 'account has no library')
  return row.id
}

export class HttpError extends Error {
  readonly status: number
  /** More for a program to go on, answered beside `error`. */
  readonly detail: Record<string, unknown> | undefined
  constructor(status: number, message: string, detail?: Record<string, unknown>) {
    super(message)
    this.status = status
    this.detail = detail
  }
}
