import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { api, type ApplyOpsResponse, type FeedEvent, type Session } from '@imagery/contracts'
import { type Harness, harness, makePhoto, outside } from './helpers.ts'

describe('Shared/', () => {
  let h: Harness
  let bob: string
  before(async () => {
    h = await harness()
    await h.json('POST', api.users, { name: 'Bob', password: 'another horse' })
    const res = await h.server.app.request(api.login, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Bob', password: 'another horse' }),
    })
    bob = ((await res.json()) as Session).token
  })
  after(() => h.close())

  const feedOf = async (token: string) => {
    const res = await h.server.app.request(api.feed, { headers: { authorization: `Bearer ${token}` } })
    return (await res.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l) as FeedEvent)
  }

  it('exists from the start, and everyone sees what is in it', async () => {
    assert.ok(existsSync(join(h.root, 'Shared')))
    await makePhoto(h.server, join(h.root, 'Shared', 'Holiday', 'group.jpg'))
    await h.settle()
    const forAlice = (await feedOf(h.token)).filter((e) => e.type === 'AssetV1')
    const forBob = (await feedOf(bob)).filter((e) => e.type === 'AssetV1')
    assert.equal(forAlice.length, 1)
    assert.equal(forBob.length, 1)
  })

  it("can't be changed by anyone yet, until each person has favorites of their own", async () => {
    const [shared] = [...(await h.assets()).values()]
    const res = await h.json<ApplyOpsResponse>('POST', api.ops, {
      ops: [{ type: 'SetFavorite', opId: 'op-shared-1', assetId: shared!.id, value: true }],
    })
    assert.equal(res.results[0]!.status, 'rejected')
  })

  it("files each account's uploads in its own folder, never in Shared/", async () => {
    const src = await makePhoto(h.server, outside('mine.jpg'), { color: { r: 3, g: 4, b: 5 }, tags: { DateTimeOriginal: '2026:01:02 03:04:05' } })
    assert.equal((await h.upload(src, 'mine.jpg')).path, 'Alice/2026/2026-01/mine.jpg')
  })
})

describe('.imageryignore', () => {
  let h: Harness
  before(async () => {
    h = await harness()
  })
  after(() => h.close())

  const paths = async () => [...(await h.assets()).values()].map((a) => a.path).sort()

  it('keeps out what it names', async () => {
    writeFileSync(join(h.root, '.imageryignore'), 'Private/\n*.png\n!keep.png\n')
    await makePhoto(h.server, join(h.root, 'Alice', 'Private', 'secret.jpg'))
    await makePhoto(h.server, join(h.root, 'Alice', 'a.jpg'), { color: { r: 1, g: 1, b: 1 } })
    await makePhoto(h.server, join(h.root, 'Alice', 'Trip', 'b.jpg'), { color: { r: 2, g: 2, b: 2 } })
    await h.settle()
    assert.deepEqual(await paths(), ['Alice/Trip/b.jpg', 'Alice/a.jpg'])
  })

  it('takes out photos a new rule names, and leaves their files alone', async () => {
    writeFileSync(join(h.root, '.imageryignore'), 'Private/\nTrip/\n')
    await h.settle()
    assert.deepEqual(await paths(), ['Alice/a.jpg'])
    assert.ok(existsSync(join(h.root, 'Alice', 'Trip', 'b.jpg')))
    const trashed = [...(await h.assets()).values()].filter((a) => a.deletedAt !== null)
    assert.equal(trashed.length, 0)
  })

  it('brings them back when the rule goes', async () => {
    writeFileSync(join(h.root, '.imageryignore'), '')
    await h.settle()
    assert.deepEqual(await paths(), ['Alice/Private/secret.jpg', 'Alice/Trip/b.jpg', 'Alice/a.jpg'])
  })
})
