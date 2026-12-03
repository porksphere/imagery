import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject, randomBytes, sign, verify } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { ServerKey } from '@imagery/contracts'

/**
 * Requests between servers are signed with HTTP Message Signatures (RFC 9421) as Open Cloud Mesh
 * profiles them: Ed25519 over the method, the target URI, and the body's Content-Digest (RFC 9530)
 * and length, with a creation time and the tag `imagery`. The key id is `<server>#<id>`, the `kid`
 * of a key in that server's key set, which says where to find it.
 */

/** How far a signature's creation may be from now, either way, for clocks that disagree. */
export const SIGNATURE_WINDOW_S = 300

/** What a signature is for, so one made for another protocol is never taken for one of ours. */
export const SIGNATURE_TAG = 'imagery'

const COMPONENTS = ['"@method"', '"@target-uri"', '"content-digest"', '"content-length"'] as const

const DAY = 24 * 60 * 60_000
/** A new key every 90 days, so replacing one is something the server does routinely, not only when one leaks. */
export const ROTATE_EVERY_MS = 90 * DAY
/** A key replaced on schedule stays in the key set a day, for what was signed with it just before. */
export const RETIRED_FOR_MS = DAY

export interface SigningKey {
  id: string
  privateKey: KeyObject
  /** The public key's point, as a JWK carries it. */
  x: string
  createdAt: number
}

interface StoredKey {
  id: string
  privateKey: string
  createdAt: number
  retiredAt?: number
}

interface HeldKey extends SigningKey {
  pem: string
  retiredAt?: number
}

function held(k: StoredKey): HeldKey {
  const privateKey = createPrivateKey(k.privateKey)
  const { x } = createPublicKey(privateKey).export({ format: 'jwk' }) as { x: string }
  return { id: k.id, privateKey, x, createdAt: k.createdAt, pem: k.privateKey, ...(k.retiredAt === undefined ? {} : { retiredAt: k.retiredAt }) }
}

function newKey(now: number): HeldKey {
  const { privateKey } = generateKeyPairSync('ed25519')
  return held({ id: randomBytes(6).toString('base64url'), privateKey: privateKey.export({ format: 'pem', type: 'pkcs8' }) as string, createdAt: now })
}

const listed = (now: number) => (k: HeldKey) => k.retiredAt === undefined || now - k.retiredAt < RETIRED_FOR_MS

/**
 * The server's keys, kept beside the database (a key lost with it is a new one, which other
 * servers fetch the first time they see it): the one it signs with, and those replaced on schedule
 * that its key set still lists for a day.
 */
export class KeyRing {
  readonly #file: string
  #keys: HeldKey[]

  constructor(file: string) {
    this.#file = file
    if (!existsSync(file)) {
      this.#keys = [newKey(Date.now())]
      this.#save()
      return
    }
    const stored = JSON.parse(readFileSync(file, 'utf8')) as { keys: StoredKey[] } | { kid: string; privateKey: string }
    // A key file from before keys were replaced: one key, as old as the file.
    this.#keys = ('keys' in stored ? stored.keys : [{ id: stored.kid, privateKey: stored.privateKey, createdAt: statSync(file).mtimeMs }]).map(held)
  }

  /** The key the server signs with. */
  get current(): SigningKey {
    return this.#keys.findLast((k) => k.retiredAt === undefined)!
  }

  /** The keys other servers may check a signature against, under the server's address. */
  published(server: string, now = Date.now()): ServerKey[] {
    return this.#keys.filter(listed(now)).map((k) => publishedKey(server, k))
  }

  /**
   * Signs with a new key from now on. `atOnce`, for a key that may have been copied, takes the old
   * ones out of the key set at once; otherwise they stay a day.
   */
  replace(atOnce: boolean, now = Date.now()): SigningKey {
    const old = atOnce ? [] : this.#keys.map((k) => ({ ...k, retiredAt: k.retiredAt ?? now }))
    this.#keys = [...old, newKey(now)]
    this.#save()
    return this.current
  }

  /** On the daily timer: a new key once the one in use is old enough, and replaced ones let go once nothing they signed can still arrive. */
  rotateIfDue(now = Date.now()): void {
    if (now - this.current.createdAt >= ROTATE_EVERY_MS) this.replace(false, now)
    const kept = this.#keys.filter(listed(now))
    if (kept.length === this.#keys.length) return
    this.#keys = kept
    this.#save()
  }

  #save(): void {
    const keys: StoredKey[] = this.#keys.map((k) => ({ id: k.id, privateKey: k.pem, createdAt: k.createdAt, ...(k.retiredAt === undefined ? {} : { retiredAt: k.retiredAt }) }))
    mkdirSync(dirname(this.#file), { recursive: true })
    writeFileSync(`${this.#file}.new`, JSON.stringify({ keys }, null, 2) + '\n', { mode: 0o600 })
    renameSync(`${this.#file}.new`, this.#file)
  }
}

/** A key as the server's key set publishes it, its `kid` naming the server it belongs to. */
export const publishedKey = (server: string, key: SigningKey): ServerKey => ({
  kid: `${server}#${key.id}`,
  kty: 'OKP',
  crv: 'Ed25519',
  alg: 'Ed25519',
  use: 'sig',
  x: key.x,
})

export const publicKeyOf = (key: ServerKey): KeyObject => createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: key.x }, format: 'jwk' })

export const contentDigest = (body: Uint8Array) => `sha-256=:${createHash('sha256').update(body).digest('base64')}:`

/** The lines a signature covers, in the order its parameters list them. */
function signatureBase(components: readonly string[], values: Record<string, string>, params: string): string {
  return [...components.map((c) => `${c}: ${values[c]}`), `"@signature-params": ${params}`].join('\n')
}

const valuesOf = (method: string, uri: string, body: Uint8Array): Record<string, string> => ({
  '"@method"': method.toUpperCase(),
  '"@target-uri"': uri,
  '"content-digest"': contentDigest(body),
  // The body's own length, which a proxy may send on without the header.
  '"content-length"': String(body.length),
})

/** The headers that sign a request from `server` to `url`. */
export function signRequest(key: SigningKey, server: string, method: string, url: string, body: Uint8Array | null, now = Date.now()): Record<string, string> {
  const bytes = body ?? new Uint8Array()
  const params = `(${COMPONENTS.join(' ')});created=${Math.floor(now / 1000)};keyid="${server}#${key.id}";alg="ed25519";tag="${SIGNATURE_TAG}"`
  const signature = sign(null, Buffer.from(signatureBase(COMPONENTS, valuesOf(method, url, bytes), params)), key.privateKey).toString('base64')
  return {
    'content-digest': contentDigest(bytes),
    'signature-input': `sig1=${params}`,
    signature: `sig1=:${signature}:`,
  }
}

export class SignatureError extends Error {}

/** Who signed a request: the server its key id names, and the key id. */
export interface Signer {
  server: string
  keyid: string
}

/**
 * Checks a request's signature. `uri` is the request's target as the sender addressed it (this
 * server's public address, its path and query), never the one a proxy in front handed on. `key`
 * finds a key by the server its id names and the id, fetching that server's key set where the key
 * isn't known yet.
 */
export async function verifyRequest(
  request: { method: string; uri: string; headers: Headers; body: Uint8Array },
  key: (server: string, keyid: string) => Promise<KeyObject | null>,
  now = Date.now(),
): Promise<Signer> {
  const input = request.headers.get('signature-input')
  const signature = request.headers.get('signature')
  if (!input || !signature) throw new SignatureError('the request is not signed')
  const parsed = /^([\w-]+)=(\(([^)]*)\)(.*))$/.exec(input.trim())
  if (!parsed) throw new SignatureError('the signature input is not understood')
  const [, label, params, list, rest] = parsed as unknown as [string, string, string, string, string]
  const sig = new RegExp(`(?:^|,)\\s*${label}=:([A-Za-z0-9+/=]+):`).exec(signature)
  if (!sig) throw new SignatureError('the signature is missing')
  const param = (name: string) => new RegExp(`;${name}=(?:"([^"]*)"|(\\d+))`).exec(rest)
  if (param('tag')?.[1] !== SIGNATURE_TAG) throw new SignatureError('the signature is not one for Imagery')
  const alg = param('alg')
  if (alg && alg[1] !== 'ed25519') throw new SignatureError('the signature is not Ed25519')
  const created = Number(param('created')?.[2])
  const keyid = param('keyid')?.[1]
  if (!keyid || !Number.isFinite(created)) throw new SignatureError('the signature has no key or time')
  if (Math.abs(now / 1000 - created) > SIGNATURE_WINDOW_S) throw new SignatureError('the signature is too old, or from the future')
  const components = list.split(/\s+/).filter(Boolean)
  if (components.length !== COMPONENTS.length || COMPONENTS.some((c) => !components.includes(c))) throw new SignatureError('the signature covers the wrong parts')
  const values = valuesOf(request.method, request.uri, request.body)
  if (request.headers.get('content-digest') !== values['"content-digest"']) throw new SignatureError('the body is not the one signed')
  const hash = keyid.lastIndexOf('#')
  const server = keyid.slice(0, hash)
  // Only https: a key set is fetched before anything is known of its sender, so it mustn't reach a
  // plain-http service on the server's own network.
  if (hash < 0 || !/^https:\/\/[^/]+$/.test(server)) throw new SignatureError('the key id names no server')
  const publicKey = await key(server, keyid)
  if (!publicKey) throw new SignatureError('the signing key is not that server’s')
  const ok = verify(null, Buffer.from(signatureBase(components, values, params)), publicKey, Buffer.from(sig[1]!, 'base64'))
  if (!ok) throw new SignatureError('the signature does not match')
  return { server, keyid }
}
