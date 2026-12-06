import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { uuidv7 } from '../ids.ts'
import { META_DIR } from './paths.ts'

export const DEFAULT_TEMPLATE = '{account}/{yyyy}/{yyyy}-{mm}/{filename}'

export interface LibraryMarker {
  id: string
  version: 1
  template: string
  createdAt: number
}

export function markerPath(root: string): string {
  return join(root, META_DIR, 'library.json')
}

/**
 * The format of what Imagery keeps in the folder (.imagery/ and its sidecars), which the marker
 * names. It goes up only when a build writes something an older one would misread, and from then on
 * no older build opens the folder (docs/RELEASES.md → The folder).
 */
export const LIBRARY_FORMAT = 1

/** A file of Imagery's own in the folder that a newer build wrote in a form this one would misread: left alone. */
export const newer = (version: unknown, known = 1): boolean => typeof version === 'number' && version > known

export function readMarker(root: string): LibraryMarker | null {
  const file = markerPath(root)
  if (!existsSync(file)) return null
  const marker = JSON.parse(readFileSync(file, 'utf8')) as LibraryMarker & { version: number }
  if (marker.version > LIBRARY_FORMAT) {
    throw new Error(
      `${root} was last used by a newer Imagery (its format is ${marker.version}; this build reads up to ${LIBRARY_FORMAT}). Update Imagery. Nothing was changed.`,
    )
  }
  return marker
}

export function createMarker(root: string): LibraryMarker {
  mkdirSync(join(root, META_DIR), { recursive: true })
  const marker: LibraryMarker = { id: uuidv7(), version: LIBRARY_FORMAT, template: DEFAULT_TEMPLATE, createdAt: Date.now() }
  writeFileSync(markerPath(root), JSON.stringify(marker, null, 2) + '\n')
  return marker
}

interface LockFile {
  pid: number
  host: string
  instance: string
  heartbeatAt: number
}

const STALE_MS = 60_000
const HEARTBEAT_MS = 20_000

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * Two servers managing one folder would both file uploads and both trash what goes missing. The lock
 * is a file in the library, so it holds across machines sharing the folder over the network.
 */
export class LibraryLock {
  readonly #file: string
  readonly #instance = uuidv7()
  #timer: NodeJS.Timeout | null = null

  constructor(root: string) {
    this.#file = join(root, META_DIR, 'lock')
  }

  acquire(): void {
    if (existsSync(this.#file)) {
      const held = JSON.parse(readFileSync(this.#file, 'utf8')) as LockFile
      const sameHostDead = held.host === hostname() && !processAlive(held.pid)
      const stale = Date.now() - held.heartbeatAt > STALE_MS
      if (held.instance !== this.#instance && !sameHostDead && !stale) {
        throw new Error(`library is in use by process ${held.pid} on ${held.host}`)
      }
    }
    this.#write()
    this.#timer = setInterval(() => this.#write(), HEARTBEAT_MS)
    this.#timer.unref()
  }

  release(): void {
    if (this.#timer) clearInterval(this.#timer)
    this.#timer = null
    try {
      const held = JSON.parse(readFileSync(this.#file, 'utf8')) as LockFile
      if (held.instance === this.#instance) rmSync(this.#file)
    } catch {
      // Already gone, or the library is offline: nothing to release.
    }
  }

  #write(): void {
    const lock: LockFile = { pid: process.pid, host: hostname(), instance: this.#instance, heartbeatAt: Date.now() }
    try {
      writeFileSync(this.#file, JSON.stringify(lock))
    } catch {
      // The root went away; the scanner reports the library offline.
    }
  }
}
