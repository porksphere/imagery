import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parseIgnore } from './ignore.ts'

describe('parseIgnore', () => {
  const rules = parseIgnore(`
# private things
Private/
*.png
!keep.png
/Alice/Screenshots
**/drafts/**
`)

  it('ignores a folder by name at any depth, and everything in it', () => {
    assert.ok(rules.ignores('Alice/Private', true))
    assert.ok(rules.ignores('Alice/Private/a.jpg', false))
    assert.ok(rules.ignores('Bob/2026/Private/b.jpg', false))
    assert.ok(!rules.ignores('Alice/Private.jpg', false))
  })

  it('matches names whatever their case, and re-includes with !', () => {
    assert.ok(rules.ignores('Alice/shot.PNG', false))
    assert.ok(!rules.ignores('Alice/keep.png', false))
  })

  it('anchors a pattern with a slash to the root', () => {
    assert.ok(rules.ignores('Alice/Screenshots/s.jpg', false))
    assert.ok(!rules.ignores('Bob/Alice/Screenshots/s.jpg', false))
  })

  it('understands ** in the middle', () => {
    assert.ok(rules.ignores('Alice/x/drafts/y/z.jpg', false))
  })

  it('cannot bring back a file inside an ignored folder', () => {
    const r = parseIgnore('Private/\n!Private/ok.jpg')
    assert.ok(r.ignores('Alice/Private/ok.jpg', false))
  })

  it('ignores nothing when empty', () => {
    assert.ok(!parseIgnore('').ignores('anything/at/all.jpg', false))
  })
})
