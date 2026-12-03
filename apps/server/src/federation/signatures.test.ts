import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { KeyRing, publicKeyOf, publishedKey, RETIRED_FOR_MS, ROTATE_EVERY_MS, signRequest, verifyRequest } from './signatures.ts'

describe('signatures between servers', () => {
  const dir = mkdtempSync(join(tmpdir(), 'imagery-keys-'))
  after(() => rmSync(dir, { recursive: true, force: true }))
  const key = new KeyRing(join(dir, 'key.json')).current
  const published = publishedKey('https://a.test', key)
  const lookup = async (server: string, keyid: string) => (server === 'https://a.test' && keyid === published.kid ? publicKeyOf(published) : null)
  const uri = 'https://b.test/federation/v1/invites?x=1'
  const body = new TextEncoder().encode('{"hello":"there"}')
  const signed = (headers: Record<string, string>, over: Partial<{ method: string; uri: string; body: Uint8Array }> = {}) => ({
    method: 'POST',
    uri,
    body,
    headers: new Headers(headers),
    ...over,
  })

  it('keeps the same key across starts', () => {
    assert.equal(new KeyRing(join(dir, 'key.json')).current.x, key.x)
  })

  it('reads a key file from before keys were replaced', () => {
    const file = join(dir, 'old.json')
    const pem = generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' })
    writeFileSync(file, JSON.stringify({ kid: 'abc', privateKey: pem }))
    const ring = new KeyRing(file)
    assert.equal(ring.current.id, 'abc')
    assert.equal(ring.current.createdAt, statSync(file).mtimeMs)
  })

  it('replaces its key every 90 days, listing the old one a day longer', () => {
    const file = join(dir, 'turning.json')
    const ring = new KeyRing(file)
    const first = ring.current
    const day = (n: number) => first.createdAt + n * 24 * 60 * 60_000
    ring.rotateIfDue(day(89))
    assert.equal(ring.current.id, first.id)
    const turned = day(90)
    ring.rotateIfDue(turned)
    assert.notEqual(ring.current.id, first.id)
    assert.equal(turned - first.createdAt, ROTATE_EVERY_MS)
    assert.deepEqual(ring.published('https://a.test', turned + 1).map((k) => k.kid), [`https://a.test#${first.id}`, `https://a.test#${ring.current.id}`])
    assert.deepEqual(new KeyRing(file).published('https://a.test', turned + 1).length, 2, 'kept across starts')
    ring.rotateIfDue(turned + RETIRED_FOR_MS)
    assert.deepEqual(ring.published('https://a.test', turned + RETIRED_FOR_MS).map((k) => k.kid), [`https://a.test#${ring.current.id}`])
    assert.equal((JSON.parse(readFileSync(file, 'utf8')) as { keys: unknown[] }).keys.length, 1, 'and let go of')
  })

  it('replaced at once, lists only the new key', () => {
    const ring = new KeyRing(join(dir, 'leaked.json'))
    const old = ring.current
    const now = ring.replace(true)
    assert.notEqual(now.id, old.id)
    assert.deepEqual(ring.published('https://a.test').map((k) => k.kid), [`https://a.test#${now.id}`])
  })

  it('publishes the key under the id a signature names, as Open Cloud Mesh asks', () => {
    assert.deepEqual(published, { kid: `https://a.test#${key.id}`, kty: 'OKP', crv: 'Ed25519', alg: 'Ed25519', use: 'sig', x: key.x })
    const headers = signRequest(key, 'https://a.test', 'POST', uri, body)
    assert.match(headers['signature-input']!, /^sig1=\("@method" "@target-uri" "content-digest" "content-length"\);created=\d+;keyid="([^"]+)";alg="ed25519";tag="imagery"$/)
    assert.equal(/keyid="([^"]+)"/.exec(headers['signature-input']!)?.[1], published.kid)
  })

  it('verifies what it signed, and says which server signed it', async () => {
    const headers = signRequest(key, 'https://a.test', 'POST', uri, body)
    assert.deepEqual(await verifyRequest(signed(headers), lookup), { server: 'https://a.test', keyid: published.kid })
    const get = signRequest(key, 'https://a.test', 'GET', uri, null)
    assert.equal((await verifyRequest(signed(get, { method: 'GET', body: new Uint8Array() }), lookup)).server, 'https://a.test')
  })

  it('refuses a changed body, method or address, an old signature, an unknown key and another tag', async () => {
    const headers = signRequest(key, 'https://a.test', 'POST', uri, body)
    const refused = (request: ReturnType<typeof signed>, now?: number) => assert.rejects(verifyRequest(request, lookup, now))
    await refused(signed(headers, { body: new TextEncoder().encode('{"hello":"you"}') }))
    await refused(signed({ ...headers, 'content-digest': 'sha-256=:AAAA:' }, { body: new TextEncoder().encode('{"hello":"you"}') }))
    await refused(signed(headers, { method: 'PUT' }))
    await refused(signed(headers, { uri: 'https://c.test/federation/v1/invites?x=1' }))
    await refused(signed(headers), Date.now() + 10 * 60_000)
    await refused(signed(signRequest(key, 'https://evil.test', 'POST', uri, body)))
    await refused(signed({ ...headers, 'signature-input': headers['signature-input']!.replace('tag="imagery"', 'tag="ocm"') }))
    await refused(signed({ ...headers, 'signature-input': headers['signature-input']!.replace(' "content-length"', '') }))
    await refused(signed({}))
  })
})
