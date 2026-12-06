import { join } from 'node:path'
import type { KeyObject } from 'node:crypto'
import { type Address, FEDERATION_ABILITIES, FEDERATION_VERSION, federation, federationSpoken, type KeySet, ServerKey, sharedProtocol, WellKnown } from '@imagery/contracts'
import { HttpError } from '../auth.ts'
import { type Db, getState, setState } from '../db.ts'
import { addressDomain, handleOf } from '../people.ts'
import { VERSION } from '../version.ts'
import { KeyRing, publicKeyOf, SignatureError, type Signer, type SigningKey, signRequest, verifyRequest } from './signatures.ts'

/** Someone on another server, as their domain's `.well-known` answered for them. */
export interface Discovered {
  address: string
  name: string
  server: string
  instance: string
}

/** A request from another server, signed by it, from a library that is still the one it was. */
export interface Verified extends Signer {
  instance: string
}

const KEYS_TTL_MS = 60 * 60_000
const KEYS_REFETCH_MS = 60_000
const DISCOVERY_TTL_MS = 10 * 60_000
const TIMEOUT_MS = 20_000
/** A part of an upload is 16 MB, which a home connection may take minutes to send. */
const SENDING_TIMEOUT_MS = 10 * 60_000

/** The host name a server's address, an address's domain or a typed host names, without its port. */
export function hostOf(server: string): string | null {
  const bare = server.trim().toLowerCase().replace(/^.*@/, '')
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(bare) ? bare : `https://${bare}`).hostname || null
  } catch {
    return null
  }
}

/** Whether a host is one of the blocked ones, or under one. */
export function blockedBy(db: Db, server: string): string | null {
  const host = hostOf(server)
  if (!host) return null
  const blocks = db.prepare('SELECT host FROM blocked_server').all() as { host: string }[]
  return blocks.find((b) => host === b.host || host.endsWith(`.${b.host}`))?.host ?? null
}

/**
 * This server as other servers know it (docs/SHARING.md → Between servers): its public address, its
 * library's id and its key, and the requests it makes of them and checks from them.
 */
const SPOKEN = { min: FEDERATION_VERSION, max: FEDERATION_VERSION }

/** Two servers talk in the newest protocol both speak. With none, one of them is to be updated, and this says which. */
function refuseIfApart(known: WellKnown, host: string): void {
  const theirs = federationSpoken(known)
  if (sharedProtocol(theirs, SPOKEN) !== null) return
  throw new HttpError(
    409,
    theirs.min > SPOKEN.max
      ? `${host} runs a newer Imagery than this server can share with: this server needs updating`
      : `${host} runs an older Imagery than this server can share with: it needs updating`,
  )
}

export class Federation {
  readonly #db: Db
  readonly #keyFile: string
  readonly #fetch: (url: string, init: RequestInit) => Promise<Response>
  #ring: KeyRing | null = null
  readonly #keys = new Map<string, { at: number; instance: string; keys: Map<string, KeyObject> }>()
  readonly #discovered = new Map<string, { at: number; person: Discovered }>()

  constructor(db: Db, dataDir: string, fetchImpl?: (url: string, init: RequestInit) => Promise<Response>) {
    this.#db = db
    this.#keyFile = join(dataDir, 'federation-key.json')
    this.#fetch = fetchImpl ?? ((url, init) => fetch(url, init))
  }

  get #keyRing(): KeyRing {
    this.#ring ??= new KeyRing(this.#keyFile)
    return this.#ring
  }

  /** The key this server signs with. */
  get key(): SigningKey {
    return this.#keyRing.current
  }

  /** A new key from now on, the old one out of the key set at once: for a key that may have been copied. */
  replaceKey(): SigningKey {
    return this.#keyRing.replace(true)
  }

  /** When the key this server signs with was made, for a server other servers can reach. */
  keyCreatedAt(): number | null {
    return this.server() ? this.key.createdAt : null
  }

  /** The daily turn of the server's keys, for a server other servers can reach. */
  rotateKeyIfDue(): void {
    if (this.server()) this.#keyRing.rotateIfDue()
  }

  /** The server's public address, without which no other server can reach it or check what it signs. */
  server(): string | null {
    return getState(this.#db, 'public_url')
  }

  /**
   * Whether this server shares with other servers at all. An admin can turn it off: then it answers
   * none of them, as a server with no public address doesn't, and sends them nothing, and nothing
   * shared is lost, so turned on again everything picks up where it was.
   */
  enabled(): boolean {
    return getState(this.#db, 'federation_off') === null
  }

  setEnabled(on: boolean): void {
    setState(this.#db, 'federation_off', on ? null : '1')
  }

  #refuseIfOff(): void {
    if (!this.enabled()) throw new HttpError(409, 'sharing with other servers is turned off on this server')
  }

  #refuseIfBlocked(server: string): void {
    const block = blockedBy(this.#db, server)
    if (block) throw new HttpError(403, `${block} is blocked on this server`)
  }

  #ownServer(): string {
    const server = this.server()
    if (!server) throw new HttpError(409, 'set this server’s public address first, under Settings → Sharing')
    return server
  }

  instance(): string {
    return getState(this.#db, 'library_id') ?? ''
  }

  /** What `/.well-known/imagery` answers: this server, and the account asked for where there is one. */
  wellKnown(user?: string): WellKnown | null {
    const server = this.server()
    if (!server || !this.enabled()) return null
    const answer: WellKnown = {
      server,
      instance: this.instance(),
      jwksUri: `${server}${federation.keys}`,
      federation: FEDERATION_VERSION,
      version: VERSION,
      abilities: [...FEDERATION_ABILITIES],
    }
    if (user === undefined) return answer
    const account = this.localAccount(user)
    if (!account) return null
    return { ...answer, user: { name: account.name, address: `${handleOf(account.name)}@${addressDomain(this.#db)}` } }
  }

  /** The keys this server signs with, as other servers check them. */
  keySet(): KeySet | null {
    const server = this.server()
    return server && this.enabled() ? { keys: this.#keyRing.published(server) } : null
  }

  /** The account here a handle names, matched as addresses are, without case. */
  localAccount(handle: string): { id: string; name: string } | null {
    const wanted = handle.toLowerCase()
    const rows = this.#db.prepare('SELECT id, name FROM user ORDER BY created_at').all() as { id: string; name: string }[]
    return rows.find((r) => handleOf(r.name) === wanted) ?? null
  }

  /** Whether an address is an account on this server rather than on another. */
  isLocal(address: Address): boolean {
    const domain = address.slice(address.lastIndexOf('@') + 1)
    return domain === addressDomain(this.#db)?.toLowerCase()
  }

  /** Finds someone on another server through their domain. */
  async discover(address: Address): Promise<Discovered> {
    const at = address.lastIndexOf('@')
    const handle = address.slice(0, at)
    const domain = address.slice(at + 1)
    this.#refuseIfOff()
    this.#refuseIfBlocked(domain)
    const cached = this.#discovered.get(address)
    if (cached && Date.now() - cached.at < DISCOVERY_TTL_MS) {
      this.#refuseIfBlocked(cached.person.server)
      return cached.person
    }
    let res: Response
    try {
      res = await this.#fetch(`https://${domain}${federation.wellKnown}?user=${encodeURIComponent(handle)}`, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
    } catch {
      throw new HttpError(404, `${domain} doesn’t answer for Imagery`)
    }
    if (res.status === 404) throw new HttpError(404, `there is no ${address}`)
    const parsed = WellKnown.safeParse(res.ok ? await res.json().catch(() => null) : null)
    if (!parsed.success || !parsed.data.user) throw new HttpError(404, `${domain} doesn’t answer for Imagery`)
    const known = parsed.data
    refuseIfApart(known, domain)
    const person: Discovered = { address, name: known.user!.name, server: known.server.replace(/\/+$/, ''), instance: known.instance }
    this.#refuseIfBlocked(person.server)
    this.#discovered.set(address, { at: Date.now(), person })
    return person
  }

  /**
   * Whether Imagery answers at a server's address, asked afresh. A refusal that would drop an album
   * or a request for good is taken as that server's word only then, never a proxy's in front of it
   * or a page put up while it is away.
   */
  async answersAt(server: string): Promise<boolean> {
    try {
      const res = await this.#fetch(`${server}${federation.wellKnown}`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) })
      const parsed = WellKnown.safeParse(res.ok ? await res.json() : null)
      return parsed.success && parsed.data.server.replace(/\/+$/, '') === server
    } catch {
      return false
    }
  }

  /**
   * The Imagery server at an address someone pasted a link from, which must answer for itself there.
   * Checked before anything signed is sent to an address an account typed.
   */
  async serverAt(base: string): Promise<{ server: string; instance: string }> {
    this.#ownServer()
    this.#refuseIfOff()
    this.#refuseIfBlocked(base)
    const host = new URL(base).host
    let known: WellKnown | null = null
    try {
      const res = await this.#fetch(`${base}${federation.wellKnown}`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) })
      const parsed = WellKnown.safeParse(res.ok ? await res.json() : null)
      if (parsed.success) known = parsed.data
    } catch {}
    if (!known || known.server.replace(/\/+$/, '') !== base) throw new HttpError(404, `${host} doesn’t share albums with other servers`)
    refuseIfApart(known, host)
    return { server: base, instance: known.instance }
  }

  /**
   * A server's keys, found through its `.well-known`: a server answers for itself only, so one that
   * names another address as its own is not it, and its key set is at its own address, holding keys
   * under its own name.
   */
  async #fetchKeys(server: string): Promise<void> {
    const get = async (url: string) => {
      const res = await this.#fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) })
      return res.ok ? ((await res.json()) as unknown) : null
    }
    const known = WellKnown.safeParse(await get(`${server}${federation.wellKnown}`))
    if (!known.success || known.data.server.replace(/\/+$/, '') !== server || new URL(known.data.jwksUri).origin !== new URL(server).origin) return
    if (sharedProtocol(federationSpoken(known.data), SPOKEN) === null) return
    const set = (await get(known.data.jwksUri)) as { keys?: unknown } | null
    const keys = new Map<string, KeyObject>()
    for (const k of Array.isArray(set?.keys) ? set.keys : []) {
      const key = ServerKey.safeParse(k)
      if (key.success && key.data.kid.startsWith(`${server}#`)) keys.set(key.data.kid, publicKeyOf(key.data))
    }
    this.#keys.set(server, { at: Date.now(), instance: known.data.instance, keys })
  }

  async #serverKeys(server: string, keyid: string): Promise<{ instance: string; key: KeyObject } | null> {
    let known = this.#keys.get(server)
    const stale = !known || Date.now() - known.at > KEYS_TTL_MS || (!known.keys.has(keyid) && Date.now() - known.at > KEYS_REFETCH_MS)
    if (stale) {
      try {
        await this.#fetchKeys(server)
      } catch {
        // Keep what was known; a key never fetched leaves the request unverified.
      }
      known = this.#keys.get(server)
    }
    const key = known?.keys.get(keyid)
    return known && key ? { instance: known.instance, key } : null
  }

  /**
   * Sends a signed request to another server: a body as JSON, or bytes as they are. The time allowed
   * is for the answer to begin, so a video can take as long as it takes to stream.
   */
  async request(url: string, method: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
    const server = this.#ownServer()
    this.#refuseIfOff()
    this.#refuseIfBlocked(url)
    const raw = body instanceof Uint8Array
    const bytes = body === undefined ? null : raw ? body : new TextEncoder().encode(JSON.stringify(body))
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(new Error(`${new URL(url).host} took too long to answer`)), raw ? SENDING_TIMEOUT_MS : TIMEOUT_MS)
    try {
      return await this.#fetch(url, {
        method,
        headers: {
          ...headers,
          ...(bytes ? { 'content-type': raw ? 'application/octet-stream' : 'application/json' } : {}),
          ...signRequest(this.key, server, method, url, bytes),
        },
        body: bytes ?? undefined,
        signal: abort.signal,
      })
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * Checks a request another server signed, addressed to this server's public address. A blocked
   * server is told there is nothing here for it, before its keys are fetched: then it drops what it
   * was shown of this server's albums, as it would for an album gone.
   */
  async verify(request: Request, body: Uint8Array): Promise<Verified> {
    const server = this.#ownServer()
    const url = new URL(request.url)
    let instance = ''
    try {
      const signer = await verifyRequest({ method: request.method, uri: `${server}${url.pathname}${url.search}`, headers: request.headers, body }, async (from, keyid) => {
        if (blockedBy(this.#db, from)) throw new HttpError(404, 'not found')
        const found = await this.#serverKeys(from, keyid)
        instance = found?.instance ?? ''
        return found?.key ?? null
      })
      return { ...signer, instance }
    } catch (err) {
      if (err instanceof SignatureError) throw new HttpError(401, err.message)
      throw err
    }
  }
}
