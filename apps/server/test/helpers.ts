import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import {
  api,
  type AssetV1,
  type CompleteUploadResponse,
  type CreateUploadResponse,
  type FeedEvent,
  type Session,
  type UploadFileRole,
} from '@imagery/contracts'
import { LISTED } from '../src/assets.ts'
import type { Config } from '../src/config.ts'
import { assetText, type Db, remoteText } from '../src/db.ts'
import { sha256File } from '../src/library/hash.ts'
import { createServer, type Server } from '../src/server.ts'

export interface Harness {
  root: string
  token: string
  readonly server: Server
  /** Scans the whole folder, then runs every job that scan asked for. */
  settle(): Promise<void>
  request(method: string, path: string, body?: unknown): Promise<Response>
  json<T>(method: string, path: string, body?: unknown): Promise<T>
  feed(cursor?: string): Promise<{ events: FeedEvent[]; cursor: string }>
  assets(): Promise<Map<string, AssetV1>>
  upload(abs: string, name: string, extra?: { role: UploadFileRole; abs: string; name: string }[], hints?: { takenAt?: number; takenOffset?: number; modifiedAt?: number; modifiedOffset?: number }): Promise<AssetV1>
  /** Throws the database away and starts a fresh server on the same folder, as after losing it. */
  rebuild(): Promise<void>
  close(): Promise<void>
}

export async function harness(overrides: Partial<Config> = {}): Promise<Harness> {
  const base = mkdtempSync(join(tmpdir(), 'imagery-'))
  const config: Config = {
    libraryRoot: join(base, 'library'),
    dataDir: join(base, 'data'),
    host: '127.0.0.1',
    port: 0,
    webDist: null,
    settleMs: 0,
    missingGraceMs: 0,
    scanIntervalMs: 60 * 60_000,
    massMissingRatio: 0.5,
    massMissingMin: 3,
    workers: 1,
    // A few places around Lisbon, Porto and Tokyo, cut from the published list; nothing is downloaded.
    placesUrl: null,
    placesFile: join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'places.tsv.gz'),
    ...overrides,
  }
  let server = createServer(config)
  await server.start({ watch: false, workers: false })

  const raw = async (method: string, path: string, body: unknown, token: string | null) =>
    server.app.request(path, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined && !(body instanceof Uint8Array) ? { 'content-type': 'application/json' } : {}),
      },
      body: body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body),
    })

  const signUp = async () => (await (await raw('POST', api.setup, { name: 'Alice', password: 'correct horse' }, null)).json()) as Session
  const session = await signUp()

  const h: Harness = {
    get server() {
      return server
    },
    root: config.libraryRoot,
    token: session.token,
    async settle() {
      await server.library.scanAll()
      await server.jobs.drain()
      assertKeptUp(server.db)
    },
    async request(method, path, body) {
      const res = await raw(method, path, body, h.token)
      if (method !== 'GET') assertKeptUp(server.db)
      return res
    },
    async json<T>(method: string, path: string, body?: unknown) {
      const res = await h.request(method, path, body)
      if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`)
      return (await res.json()) as T
    },
    async feed(cursor = '0') {
      const res = await h.request('GET', `${api.feed}?cursor=${cursor}`)
      const events = (await res.text())
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as FeedEvent)
      const last = events.findLast((e) => e.type === 'CursorV1')
      return { events, cursor: last && last.type === 'CursorV1' ? last.cursor : cursor }
    },
    async assets() {
      const map = new Map<string, AssetV1>()
      for (const e of (await h.feed()).events) {
        if (e.type === 'AssetV1') map.set(e.data.id, e.data)
        if (e.type === 'AssetDeleteV1') map.delete(e.data.id)
      }
      return map
    },
    async upload(abs, name, extra = [], hints = {}) {
      const all = [{ role: 'original' as const, abs, name }, ...extra]
      const files = await Promise.all(
        all.map(async (f) => ({ role: f.role, name: f.name, size: readFileSync(f.abs).length, checksum: await sha256File(f.abs) })),
      )
      const created = await h.json<CreateUploadResponse>('POST', api.uploads, { files, ...hints })
      if (created.status === 'present') return created.asset
      for (const { index: i } of created.files) {
        const bytes = readFileSync(all[i]!.abs)
        for (let part = 0; part * created.partSize < Math.max(bytes.length, 1); part++) {
          const chunk = bytes.subarray(part * created.partSize, (part + 1) * created.partSize)
          const res = await h.request('PUT', `${api.uploads}/${created.uploadId}/files/${i}/parts/${part}`, new Uint8Array(chunk))
          if (res.status !== 204) throw new Error(`part ${part}: ${res.status} ${await res.text()}`)
        }
      }
      return (await h.json<CompleteUploadResponse>('POST', `${api.uploads}/${created.uploadId}/complete`)).asset
    },
    async rebuild() {
      await server.stop()
      rmSync(config.dataDir, { recursive: true, force: true })
      server = createServer(config)
      await server.start({ watch: false, workers: false })
      h.token = (await signUp()).token
      await server.library.settled()
      await h.settle()
    },
    async close() {
      assertKeptUp(server.db)
      await server.stop()
      rmSync(base, { recursive: true, force: true })
    },
  }
  return h
}

/**
 * What the database's triggers keep, against what it says worked out again from the photos: checked
 * after every change a scenario makes and at its end, so that no write goes around them.
 */
function assertKeptUp(db: Db): void {
  const recounted = db
    .prepare(
      `SELECT library_id, month, count FROM (
         SELECT a.library_id, substr(a.taken_local, 1, 7) AS month, count(*) AS count FROM asset a WHERE ${LISTED} GROUP BY 1, 2
         UNION ALL SELECT share_id, substr(taken_local, 1, 7), count(*) FROM remote_asset GROUP BY 1, 2
       ) ORDER BY 1, 2`,
    )
    .all()
  assert.deepEqual(db.prepare('SELECT library_id, month, count FROM month_count WHERE count > 0 ORDER BY 1, 2').all(), recounted, 'month counts')
  const texts = db
    .prepare(
      `SELECT id, text FROM (SELECT asset.id, ${assetText('asset.id')} AS text FROM asset
         UNION ALL SELECT remote_asset.id, ${remoteText('remote_asset')} FROM remote_asset) ORDER BY id`,
    )
    .all()
  assert.deepEqual(db.prepare('SELECT id, text FROM search_text ORDER BY id').all(), texts, 'search text')
  db.prepare("INSERT INTO search_index (search_index) VALUES ('integrity-check')").run()
}

let fixtureDir: string | null = null
function fixtures(): string {
  fixtureDir ??= mkdtempSync(join(tmpdir(), 'imagery-fixtures-'))
  return fixtureDir
}

export interface PhotoOptions {
  width?: number
  height?: number
  color?: { r: number; g: number; b: number }
  /** EXIF tags to write, in exiftool's names and formats. */
  tags?: Record<string, string | number>
}

/** A real JPEG with real EXIF, written where asked (inside a library, or outside it for uploading). */
export async function makePhoto(server: Server, abs: string, opts: PhotoOptions = {}): Promise<string> {
  mkdirSync(dirname(abs), { recursive: true })
  await sharp({
    create: { width: opts.width ?? 300, height: opts.height ?? 200, channels: 3, background: opts.color ?? { r: 200, g: 80, b: 40 } },
  })
    .jpeg()
    .toFile(abs)
  if (opts.tags) await server.processing.exiftool.write(abs, opts.tags as never, ['-overwrite_original'])
  return abs
}

export function makeVideo(abs: string, seconds = 1): string {
  mkdirSync(dirname(abs), { recursive: true })
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc=duration=${seconds}:size=320x240:rate=10`, '-pix_fmt', 'yuv420p', abs])
  return abs
}

export function outside(name: string): string {
  return join(fixtures(), `${Date.now()}-${Math.random().toString(36).slice(2)}`, name)
}
