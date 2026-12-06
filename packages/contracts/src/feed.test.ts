import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type AssetV1, readFeedLine, sharedProtocol } from './index.ts'

const asset: AssetV1 = {
  id: 'a',
  libraryId: 'l',
  kind: 'photo',
  checksum: 'c'.repeat(64),
  checksums: ['c'.repeat(64)],
  mime: 'image/jpeg',
  takenLocal: '2026-12-06T10:00:00',
  takenOffset: null,
  takenPrecision: 'exact',
  width: 4,
  height: 3,
  durationMs: null,
  thumbhash: null,
  favorite: false,
  archived: false,
  rating: null,
  description: null,
  deletedAt: null,
  path: 'a/2026/2026-12/a.jpg',
  updatedAt: 1,
}

const line = (event: unknown) => JSON.stringify(event)

test('a feed line this build can read is read', () => {
  assert.deepEqual(readFeedLine(line({ type: 'AssetV1', data: asset })), { type: 'AssetV1', data: asset })
  assert.deepEqual(readFeedLine(line({ type: 'CursorV1', cursor: '7', done: true })), { type: 'CursorV1', cursor: '7', done: true })
})

test('what a newer build wrote is skipped or read without what was added, never fatal', () => {
  // A kind of event added since.
  assert.equal(readFeedLine(line({ type: 'MemoryV1', data: { id: 'm' } })), null)
  // A value added since to an event this build knows.
  assert.equal(readFeedLine(line({ type: 'AssetV1', data: { ...asset, kind: 'burst' } })), null)
  // A field added since: the event is read without it.
  assert.deepEqual(readFeedLine(line({ type: 'AssetDeleteV1', data: { id: 'a', why: 'new' } })), { type: 'AssetDeleteV1', data: { id: 'a' } })
  assert.deepEqual(readFeedLine(line({ type: 'AssetV1', data: { ...asset, people: ['p'] } })), { type: 'AssetV1', data: asset })
})

test('a line that is no event is an error, as a page put up in the feed’s place must be', () => {
  assert.throws(() => readFeedLine('<html>'))
  assert.throws(() => readFeedLine(line({ error: 'not found' })))
  assert.throws(() => readFeedLine(line(['AssetV1'])))
})

test('two sides speak the newest protocol both know, or none', () => {
  assert.equal(sharedProtocol({ min: 1, max: 1 }, { min: 1, max: 1 }), 1)
  assert.equal(sharedProtocol({ min: 1, max: 3 }, { min: 2, max: 5 }), 3)
  assert.equal(sharedProtocol({ min: 1, max: 1 }, { min: 2, max: 3 }), null)
  assert.equal(sharedProtocol({ min: 4, max: 5 }, { min: 1, max: 3 }), null)
})
