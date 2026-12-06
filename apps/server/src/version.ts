import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ABILITIES, type About, PROTOCOL } from '@imagery/contracts'

const root = join(import.meta.dirname, '..', '..', '..')

/** The release this tree is, or is building on: the one number, in the root package.json (docs/RELEASES.md). */
const base = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string }).version

/** The commit a checkout is at, read from its .git; an image has none and is told as it is built. */
function checkedOut(): string | null {
  try {
    const head = readFileSync(join(root, '.git', 'HEAD'), 'utf8').trim()
    if (!head.startsWith('ref: ')) return head
    const ref = head.slice(5)
    if (existsSync(join(root, '.git', ref))) return readFileSync(join(root, '.git', ref), 'utf8').trim()
    const packed = readFileSync(join(root, '.git', 'packed-refs'), 'utf8')
    return packed.split('\n').find((line) => line.endsWith(` ${ref}`))?.slice(0, 40) ?? null
  } catch {
    return null
  }
}

export const COMMIT = process.env.IMAGERY_COMMIT || checkedOut()

/** A build is told its version. A checkout is its base's, marked as no build of it. */
export const VERSION = process.env.IMAGERY_VERSION || `${base}-dev`

/** Which build this is, to tell that the one that last ran was another. */
export const BUILD = COMMIT ? `${VERSION}+${COMMIT.slice(0, 12)}` : VERSION

export const about = (): About => ({ version: VERSION, commit: COMMIT, protocol: { min: PROTOCOL, max: PROTOCOL }, abilities: [...ABILITIES] })
