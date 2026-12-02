import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { type AccountList, api, type ServerInfo, type Session } from '@imagery/contracts'
import { type Harness, harness } from './helpers.ts'

describe('Accounts', () => {
  let h: Harness
  before(async () => {
    h = await harness()
    await h.json('POST', api.users, { name: 'Bob', password: 'another horse' })
  })
  after(() => h.close())

  const signIn = async (name: string, password: string) => {
    const res = await h.server.app.request(api.login, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, password }),
    })
    return res.ok ? ((await res.json()) as Session).token : null
  }
  const as = (token: string, method: string, path: string, body?: unknown) =>
    h.server.app.request(path, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body !== undefined && { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })

  it('lists every account for an admin, and for no one else', async () => {
    const { accounts } = await h.json<AccountList>('GET', api.users)
    assert.deepEqual(
      accounts.map((a) => [a.name, a.folder, a.isAdmin, a.assets]),
      [
        ['Alice', 'Alice', true, 0],
        ['Bob', 'Bob', false, 0],
      ],
    )
    const bob = (await signIn('Bob', 'another horse'))!
    assert.equal((await as(bob, 'GET', api.users)).status, 403)
    assert.equal((await h.json<AccountList>('GET', api.users)).accounts.find((a) => a.name === 'Bob')!.sessions, 1)
  })

  it("lets an admin set an account's password, which signs out its devices", async () => {
    const bob = (await signIn('Bob', 'another horse'))!
    const id = (await h.json<AccountList>('GET', api.users)).accounts.find((a) => a.name === 'Bob')!.id
    assert.equal((await as(bob, 'PUT', api.userPassword(id), { password: 'brand new horse' })).status, 403)
    assert.equal((await h.request('PUT', api.userPassword(id), { password: 'short' })).status, 400)
    assert.equal((await h.request('PUT', api.userPassword(id), { password: 'brand new horse' })).status, 204)
    assert.equal((await as(bob, 'GET', api.me)).status, 401)
    assert.equal(await signIn('Bob', 'another horse'), null)
    assert.ok(await signIn('Bob', 'brand new horse'))
  })

  it('changes your own password only with the current one, keeping this device signed in', async () => {
    const laptop = (await signIn('Bob', 'brand new horse'))!
    const phone = (await signIn('Bob', 'brand new horse'))!
    assert.equal((await as(laptop, 'POST', api.myPassword, { current: 'wrong horse', password: 'third horse here' })).status, 403)
    assert.equal((await as(laptop, 'POST', api.myPassword, { current: 'brand new horse', password: 'third horse here' })).status, 204)
    assert.equal((await as(laptop, 'GET', api.me)).status, 200)
    assert.equal((await as(phone, 'GET', api.me)).status, 401)
    assert.ok(await signIn('Bob', 'third horse here'))
  })

  it('tells an admin where the library is and how much room its disk has', async () => {
    const info = await h.json<ServerInfo>('GET', api.serverInfo)
    assert.equal(info.libraryRoot, h.root)
    assert.ok(info.freeBytes! > 0 && info.totalBytes! >= info.freeBytes!)
  })
})
