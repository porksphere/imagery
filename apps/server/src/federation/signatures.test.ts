import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { loadSigningKey, publicKeyOf, signRequest, verifyRequest } from './signatures.ts'

describe('signatures between servers', () => {
  const dir = mkdtempSync(join(tmpdir(), 'imagery-keys-'))
  after(() => rmSync(dir, { recursive: true, force: true }))
  const key = loadSigningKey(join(dir, 'key.json'))
  const lookup = async (server: string, kid: string) => (server === 'https://a.test' && kid === key.kid ? publicKeyOf(key.publicKey) : null)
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
    assert.equal(loadSigningKey(join(dir, 'key.json')).publicKey.x, key.publicKey.x)
  })

  it('verifies what it signed, and says which server signed it', async () => {
    const headers = signRequest(key, 'https://a.test', 'POST', uri, body)
    assert.deepEqual(await verifyRequest(signed(headers), lookup), { server: 'https://a.test', kid: key.kid })
    const get = signRequest(key, 'https://a.test', 'GET', uri, null)
    assert.equal((await verifyRequest(signed(get, { method: 'GET', body: new Uint8Array() }), lookup)).server, 'https://a.test')
  })

  it('refuses a changed body, method or address, an old signature and an unknown key', async () => {
    const headers = signRequest(key, 'https://a.test', 'POST', uri, body)
    const refused = (request: ReturnType<typeof signed>, now?: number) => assert.rejects(verifyRequest(request, lookup, now))
    await refused(signed(headers, { body: new TextEncoder().encode('{"hello":"you"}') }))
    await refused(signed({ ...headers, 'content-digest': 'sha-256=:AAAA:' }, { body: new TextEncoder().encode('{"hello":"you"}') }))
    await refused(signed(headers, { method: 'PUT' }))
    await refused(signed(headers, { uri: 'https://c.test/federation/v1/invites?x=1' }))
    await refused(signed(headers), Date.now() + 10 * 60_000)
    await refused(signed(signRequest(key, 'https://evil.test', 'POST', uri, body)))
    await refused(signed({}))
  })
})
