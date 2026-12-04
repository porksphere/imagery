import { existsSync } from 'node:fs'
import { availableParallelism, homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { PLACES_URL } from './places.ts'

export interface Config {
  libraryRoot: string
  dataDir: string
  host: string
  port: number
  /** The built web app to serve at `/`, or null to serve the API alone. */
  webDist: string | null
  /** How long a file's size and modified time must hold still before it is read. */
  settleMs: number
  /** How long an original may be missing before it goes to the trash. */
  missingGraceMs: number
  scanIntervalMs: number
  /** Trashing stops for confirmation when more than this share of a library goes missing at once. */
  massMissingRatio: number
  massMissingMin: number
  /** How many jobs (reading files, drawing previews) run at once. */
  workers: number
  /** Where Imagery's list of places is published, checked weekly; null never to look. */
  placesUrl: string | null
  /** A list of places to use until one has been downloaded (the image builds one in), or null. */
  placesFile: string | null
  /**
   * Room on the library's disk that uploads from outside its accounts (a link's guests, people on
   * other servers) must leave, for the accounts' own photos. Unset, 10 GB or a twentieth of the
   * disk, whichever is less.
   */
  keepFreeBytes?: number
  /** How requests to other servers are made; tests route them to servers in the same process. */
  fetch?: (url: string, init: RequestInit) => Promise<Response>
}

function defaultDataDir(): string {
  if (process.platform === 'win32') {
    return join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'Imagery')
  }
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'Imagery')
  return join(process.env.XDG_DATA_HOME ?? join(homedir(), '.local', 'share'), 'imagery')
}

/** The list of places the image downloads as it is built, where there is one. */
function builtInPlaces(): string | null {
  const file = join(import.meta.dirname, '..', 'data', 'places.tsv.gz')
  return existsSync(file) ? file : null
}

/** One a core, up to four: past that an import barely quickens and photos are served more slowly. */
export function workerCount(env: NodeJS.ProcessEnv = process.env): number {
  return int(env.IMAGERY_WORKERS, Math.min(availableParallelism(), 4))
}

function int(value: string | undefined, fallback: number): number {
  if (value === undefined || value === '') return fallback
  const n = Number(value)
  if (!Number.isFinite(n)) throw new Error(`not a number: ${value}`)
  return n
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const libraryRoot = env.IMAGERY_LIBRARY
  if (!libraryRoot) throw new Error('IMAGERY_LIBRARY must name the library folder')
  return {
    libraryRoot: resolve(libraryRoot),
    dataDir: resolve(env.IMAGERY_DATA ?? defaultDataDir()),
    host: env.IMAGERY_HOST ?? '0.0.0.0',
    port: int(env.IMAGERY_PORT, 4100),
    webDist: env.IMAGERY_WEB_DIST ? resolve(env.IMAGERY_WEB_DIST) : null,
    settleMs: int(env.IMAGERY_SETTLE_MS, 2000),
    missingGraceMs: int(env.IMAGERY_MISSING_GRACE_MS, 60 * 60 * 1000),
    scanIntervalMs: int(env.IMAGERY_SCAN_INTERVAL_MS, 15 * 60 * 1000),
    massMissingRatio: 0.1,
    massMissingMin: 25,
    workers: workerCount(env),
    placesUrl: env.IMAGERY_PLACES_URL === undefined ? PLACES_URL : env.IMAGERY_PLACES_URL || null,
    placesFile: env.IMAGERY_PLACES_FILE ? resolve(env.IMAGERY_PLACES_FILE) : builtInPlaces(),
    ...(env.IMAGERY_KEEP_FREE_BYTES ? { keepFreeBytes: int(env.IMAGERY_KEEP_FREE_BYTES, 0) } : {}),
  }
}
