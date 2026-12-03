import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject, randomBytes, sign, verify } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { ServerKey } from '@imagery/contracts'

/**
 * Requests between servers are signed with HTTP Message Signatures (RFC 9421), Ed25519 over the
 * method, the target URI and, for a request with a body, its Content-Digest (RFC 9530). The key id is
 * `<server>#<kid>`, which says where to fetch the key: that server's `/.well-known/imagery`.
 */

/** How far a signature's creation may be from now, either way, for clocks that disagree. */
export const SIGNATURE_WINDOW_S = 300

export interface SigningKey {
  kid: string
  privateKey: KeyObject
  publicKey: ServerKey
}

/** The server's key, made on first start and kept beside the database; a new one is fetched by whoever asks. */
export function loadSigningKey(file: string): SigningKey {
  if (!existsSync(file)) {
    const { privateKey } = generateKeyPairSync('ed25519')
    mkdirSync(dirname(file), { recursive: true })
    const kid = randomBytes(6).toString('base64url')
    writeFileSync(file, JSON.stringify({ kid, privateKey: privateKey.export({ format: 'pem', type: 'pkcs8' }) }) + '\n', { mode: 0o600 })
  }
  const stored = JSON.parse(readFileSync(file, 'utf8')) as { kid: string; privateKey: string }
  const privateKey = createPrivateKey(stored.privateKey)
  const jwk = createPublicKey(privateKey).export({ format: 'jwk' }) as { x: string }
  return { kid: stored.kid, privateKey, publicKey: { kid: stored.kid, kty: 'OKP', crv: 'Ed25519', x: jwk.x } }
}

export const publicKeyOf = (key: ServerKey): KeyObject => createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: key.x }, format: 'jwk' })

export const contentDigest = (body: Uint8Array) => `sha-256=:${createHash('sha256').update(body).digest('base64')}:`

function signatureBase(method: string, uri: string, digest: string | null, params: string): string {
  return [
    `"@method": ${method.toUpperCase()}`,
    `"@target-uri": ${uri}`,
    ...(digest ? [`"content-digest": ${digest}`] : []),
    `"@signature-params": ${params}`,
  ].join('\n')
}

/** The headers that sign a request from `server` to `url`. */
export function signRequest(key: SigningKey, server: string, method: string, url: string, body: Uint8Array | null, now = Date.now()): Record<string, string> {
  const digest = body && body.length ? contentDigest(body) : null
  const components = ['"@method"', '"@target-uri"', ...(digest ? ['"content-digest"'] : [])].join(' ')
  const params = `(${components});created=${Math.floor(now / 1000)};keyid="${server}#${key.kid}";alg="ed25519"`
  const signature = sign(null, Buffer.from(signatureBase(method, url, digest, params)), key.privateKey).toString('base64')
  return {
    ...(digest ? { 'content-digest': digest } : {}),
    'signature-input': `sig1=${params}`,
    signature: `sig1=:${signature}:`,
  }
}

export class SignatureError extends Error {}

/** Who signed a request, by the server its key id names. */
export interface Signer {
  server: string
  kid: string
}

/**
 * Checks a request's signature. `uri` is the request's target as the sender addressed it (this
 * server's public address, its path and query), never the one a proxy in front handed on. `key`
 * finds a server's key by its id, fetching it where it isn't known yet.
 */
export async function verifyRequest(
  request: { method: string; uri: string; headers: Headers; body: Uint8Array },
  key: (server: string, kid: string) => Promise<KeyObject | null>,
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
  const components = list.split(/\s+/).filter(Boolean)
  const created = Number(/;created=(\d+)/.exec(rest)?.[1])
  const keyid = /;keyid="([^"]+)"/.exec(rest)?.[1]
  if (!keyid || !Number.isFinite(created)) throw new SignatureError('the signature has no key or time')
  if (Math.abs(now / 1000 - created) > SIGNATURE_WINDOW_S) throw new SignatureError('the signature is too old, or from the future')
  const digest = request.body.length ? contentDigest(request.body) : null
  const needed = ['"@method"', '"@target-uri"', ...(digest ? ['"content-digest"'] : [])]
  if (needed.some((c) => !components.includes(c)) || components.length !== needed.length) throw new SignatureError('the signature covers the wrong parts')
  if (digest && request.headers.get('content-digest') !== digest) throw new SignatureError('the body is not the one signed')
  const hash = keyid.lastIndexOf('#')
  const server = keyid.slice(0, hash)
  const kid = keyid.slice(hash + 1)
  // Only https: a key id is fetched before anything is known of its sender, so it mustn't reach a
  // plain-http service on the server's own network.
  if (hash < 0 || !/^https:\/\/[^/]+$/.test(server)) throw new SignatureError('the key id names no server')
  const publicKey = await key(server, kid)
  if (!publicKey) throw new SignatureError('the signing key is not that server’s')
  const ok = verify(null, Buffer.from(signatureBase(request.method, request.uri, digest, params)), publicKey, Buffer.from(sig[1]!, 'base64'))
  if (!ok) throw new SignatureError('the signature does not match')
  return { server, kid }
}
