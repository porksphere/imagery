import assert from 'node:assert/strict'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { api, type AssetV1 } from '@imagery/contracts'
import { compactFeed } from '../src/assets.ts'
import { type Harness, harness, makePhoto } from './helpers.ts'

describe('feed compaction', () => {
  let h: Harness
  const changes = () => (h.server.db.prepare('SELECT count(*) AS n FROM change_log').get() as { n: number }).n
  const snapshot = async () => [...(await h.assets()).values()].map((a: AssetV1) => `${a.path}:${a.favorite}`).sort()

  before(async () => {
    h = await harness()
    for (const name of ['a', 'b', 'c']) await makePhoto(h.server, join(h.root, 'Alice', `${name}.jpg`), { color: { r: name.charCodeAt(0), g: 0, b: 0 } })
    await h.settle()
  })
  after(() => h.close())

  it('keeps one change per photo, and the feed says the same thing after', async () => {
    const [a] = [...(await h.assets()).values()]
    for (let i = 0; i < 6; i++) {
      await h.json('POST', api.ops, { ops: [{ type: 'SetFavorite', opId: `op-compact-${i}`, assetId: a!.id, value: i % 2 === 0 }] })
    }
    await h.server.jobs.drain()
    const before = await snapshot()
    const count = changes()
    compactFeed(h.server.db)
    assert.equal(changes(), 3)
    assert.ok(count > 3)
    assert.deepEqual(await snapshot(), before)
  })

  it('still brings a device mid-way up to date', async () => {
    const { cursor } = await h.feed()
    await makePhoto(h.server, join(h.root, 'Alice', 'd.jpg'), { color: { r: 9, g: 9, b: 9 } })
    await h.settle()
    compactFeed(h.server.db)
    const later = (await h.feed(cursor)).events.filter((e) => e.type === 'AssetV1')
    assert.deepEqual(
      later.map((e) => e.type === 'AssetV1' && e.data.path),
      ['Alice/d.jpg'],
    )
  })

  it('tells a device whose cursor is behind a dropped delete to start over', async () => {
    const { cursor } = await h.feed()
    const [old] = [...(await h.assets()).values()]
    h.server.db.prepare('DELETE FROM asset WHERE id = ?').run(old!.id)
    h.server.db.prepare("INSERT INTO change_log (library_id, entity, entity_id, op, at) VALUES (?, 'asset', ?, 'delete', ?)").run(old!.libraryId, old!.id, 0)
    const { floor } = compactFeed(h.server.db, 0)
    assert.ok(floor > Number(cursor))
    const behind = await h.feed(String(Number(cursor) - 1))
    assert.deepEqual(behind.events, [{ type: 'ResetRequiredV1' }])
    const fresh = await h.feed('0')
    assert.ok(!fresh.events.some((e) => e.type === 'AssetV1' && e.data.id === old!.id))
  })
})
