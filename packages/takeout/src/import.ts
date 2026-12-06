import type { AssetV1, CreateUploadRequest, Op, User } from '@imagery/contracts'
import { createSHA256 } from 'hash-wasm'
import { ApiError, type ImageryClient } from './client.ts'
import type { SourceFile } from './source.ts'
import type { Takeout, TakeoutItem } from './takeout.ts'

export interface ImportProgress {
  /** Photos and videos dealt with, of `total`. */
  done: number
  total: number
  /** Bytes worked through, of `size`: each read once to be checked and once to be sent. */
  bytes: number
  size: number
  uploaded: number
  /** Already in the library: only what Google knew about them was added. */
  present: number
  /** Deleted in Imagery, and left deleted. */
  deleted: number
  failed: { name: string; error: string }[]
  /** Albums made, or added to where one of the name was already there. */
  albums: number
  stopped: boolean
}

export interface ImportOptions {
  signal?: AbortSignal
  /** Called a few times a second at most, and once at the end. */
  onProgress?: (progress: ImportProgress) => void
  /** How many photos are worked on at once. */
  concurrency?: number
  /** Minutes east of UTC at a moment, for a photo whose only date is Google's, which is in UTC. This device's, unless told. */
  offsetAt?: (at: number) => number
}

const DAY = 24 * 60 * 60_000
const ALBUM_BATCH = 500

/**
 * Imports what a Takeout holds into the account the client is signed in as, through the API a phone
 * backs up with: each photo is checked by its checksum and sent only if the library hasn't got it,
 * then given what Google knew about it, and put in its albums. Running it again sends nothing twice
 * and undoes nothing changed since in Imagery: a photo deleted there stays deleted, and a favorite
 * taken off there stays off, since each change has an id of its own that the server applies once.
 */
export async function importTakeout(takeout: Takeout, client: ImageryClient, options: ImportOptions = {}): Promise<ImportProgress> {
  const { signal } = options
  const offsetAt = options.offsetAt ?? ((at: number) => -new Date(at).getTimezoneOffset())
  const progress: ImportProgress = {
    done: 0,
    total: takeout.items.length,
    bytes: 0,
    size: takeout.size,
    uploaded: 0,
    present: 0,
    deleted: 0,
    failed: [],
    albums: 0,
    stopped: false,
  }
  let user: User
  try {
    user = await retrying(() => client.me(), signal)
  } catch (err) {
    if (signal?.aborted) return { ...progress, stopped: true }
    throw err
  }
  const owner = user.id.replaceAll('-', '').slice(-12)
  // Not stopped with the rest: what was imported before a stop still goes into its albums.
  const albums = new Albums(client, takeout, (name, err) => progress.failed.push({ name, error: messageOf(err) }))

  const working = new Map<TakeoutItem, number>()
  let shown = 0
  const report = (now = false) => {
    if (!options.onProgress || (!now && Date.now() - shown < 250)) return
    shown = Date.now()
    let live = 0
    for (const bytes of working.values()) live += bytes
    options.onProgress({ ...progress, bytes: progress.bytes + live, failed: [...progress.failed] })
  }

  const one = async (item: TakeoutItem) => {
    const files = item.files
    const add = (bytes: number) => {
      working.set(item, (working.get(item) ?? 0) + bytes)
      report()
    }
    // Reading a file to check it is half its work, and sending it the other half.
    const checksums: string[] = []
    for (const f of files) checksums.push(await sha256(f.source, (n) => add(n / 2), signal))
    const [found] = (await retrying(() => client.check([checksums[0]!]), signal)).results
    if (found?.status === 'trashed' || found?.status === 'tombstoned') {
      progress.deleted++
      return
    }
    // A photo already there with no edit takes Google's. One it has stays: the library's is the later.
    const offered = files.map((f, i) => ({ ...f, checksum: checksums[i]! })).filter((f) => !(found?.edited && f.role === 'rendition'))
    const request: CreateUploadRequest = {
      files: offered.map((f) => ({ role: f.role, name: f.name.slice(0, 255), size: f.source.size, checksum: f.checksum })),
      deviceName: 'Google Photos',
      ...(item.takenAt !== null && { takenAt: item.takenAt, takenOffset: offsetAt(item.takenAt) }),
    }
    const created = await retrying(() => client.createUpload(request), signal)
    let asset: AssetV1
    if (created.status === 'present') {
      asset = created.asset
      progress.present++
    } else {
      for (const { index, parts } of created.files) {
        await sendFile(client, created.uploadId, index, offered[index]!.source, created.partSize, parts, (n) => add(n / 2), signal)
      }
      asset = (await retrying(() => client.completeUpload(created.uploadId), signal)).asset
      progress.uploaded++
    }

    const id = (what: string) => `takeout-${what}-${checksums[0]!.slice(0, 32)}-${owner}`
    const ops: Op[] = []
    if (item.favorite && !asset.favorite) ops.push({ type: 'SetFavorite', opId: id('fav'), assetId: asset.id, value: true })
    if (item.archived && !asset.archived) ops.push({ type: 'SetArchived', opId: id('arch'), assetId: asset.id, value: true })
    if (item.description && !asset.description) ops.push({ type: 'SetDescription', opId: id('desc'), assetId: asset.id, value: item.description.slice(0, 4000) })
    const date = correctedDate(asset, item.takenAt, offsetAt)
    if (date) ops.push({ type: 'SetTakenDate', opId: id('date'), assetId: asset.id, ...date })
    if (ops.length > 0) {
      const { results } = await retrying(() => client.ops(ops), signal)
      for (const r of results) if (r.status === 'rejected') progress.failed.push({ name: files[0]!.name, error: `Imported, but ${r.error ?? 'a detail was refused'}` })
    }
    await albums.add(item.albums, asset.id)
  }

  let next = 0
  const worker = async () => {
    while (next < takeout.items.length && !signal?.aborted) {
      const item = takeout.items[next++]!
      try {
        await one(item)
      } catch (err) {
        if (signal?.aborted) break
        progress.failed.push({ name: item.files[0]!.name, error: messageOf(err) })
      } finally {
        working.delete(item)
      }
      progress.bytes += item.files.reduce((sum, f) => sum + f.source.size, 0)
      progress.done++
      report()
    }
  }
  await Promise.all(Array.from({ length: options.concurrency ?? 3 }, worker))
  await albums.flushAll()
  progress.albums = albums.count
  progress.stopped = signal?.aborted ?? false
  report(true)
  return progress
}

/**
 * Google's date where it is over a day from the one the library has, which a photo with a date of
 * its own keeps: one that far out is a date set by hand in Google Photos. Anything nearer is only two
 * readings of one time zone.
 */
export function correctedDate(asset: AssetV1, takenAt: number | null, offsetAt: (at: number) => number): { local: string; offset: number } | null {
  if (takenAt === null) return null
  const offset = asset.takenOffset ?? offsetAt(takenAt)
  const has = Date.parse(`${asset.takenLocal}Z`) - offset * 60_000
  if (Math.abs(has - takenAt) <= DAY) return null
  return { local: new Date(takenAt + offset * 60_000).toISOString().slice(0, 19), offset }
}

/** The albums a Takeout names, found by name in the library or made there, and filled as photos arrive. */
class Albums {
  readonly #client: ImageryClient
  readonly #takeout: Takeout
  readonly #failed: (name: string, err: unknown) => void
  readonly #ids = new Map<string, string>()
  readonly #pending = new Map<string, string[]>()
  #existing: Promise<Map<string, string>> | null = null
  /** One album change at a time, so two photos arriving together never make an album twice. */
  #queue: Promise<void> = Promise.resolve()
  count = 0

  constructor(client: ImageryClient, takeout: Takeout, failed: (name: string, err: unknown) => void) {
    this.#client = client
    this.#takeout = takeout
    this.#failed = failed
  }

  add(keys: string[], assetId: string): Promise<void> {
    const full: string[] = []
    for (const key of keys) {
      const list = this.#pending.get(key) ?? []
      list.push(assetId)
      this.#pending.set(key, list)
      if (list.length >= ALBUM_BATCH) full.push(key)
    }
    return full.length > 0 ? this.#serially(() => Promise.all(full.map((key) => this.#flush(key))).then(() => undefined)) : Promise.resolve()
  }

  flushAll(): Promise<void> {
    return this.#serially(async () => {
      for (const key of this.#pending.keys()) await this.#flush(key)
    })
  }

  #serially(work: () => Promise<void>): Promise<void> {
    const run = this.#queue.then(work)
    this.#queue = run.catch(() => undefined)
    return run
  }

  async #flush(key: string): Promise<void> {
    const assetIds = this.#pending.get(key) ?? []
    if (assetIds.length === 0) return
    this.#pending.set(key, [])
    const name = this.#takeout.albums.find((a) => a.key === key)?.name ?? key
    try {
      const albumId = await this.#albumId(key, name)
      for (let i = 0; i < assetIds.length; i += ALBUM_BATCH) {
        const op: Op = { type: 'AddToAlbum', opId: randomId(), albumId, assetIds: assetIds.slice(i, i + ALBUM_BATCH) }
        const [result] = (await retrying(() => this.#client.ops([op]))).results
        if (result?.status === 'rejected') throw new ApiError(409, result.error ?? 'the album refused its photos')
      }
    } catch (err) {
      this.#failed(`Album “${name}”`, err)
    }
  }

  async #albumId(key: string, name: string): Promise<string> {
    const known = this.#ids.get(key)
    if (known) return known
    this.#existing ??= retrying(() => this.#client.albums()).then((list) => new Map(list.albums.map((a) => [a.name.trim().toLowerCase(), a.id])))
    let albumId = (await this.#existing).get(name.trim().toLowerCase())
    if (!albumId) {
      albumId = randomId()
      const op: Op = { type: 'CreateAlbum', opId: randomId(), albumId, name }
      const [result] = (await retrying(() => this.#client.ops([op]))).results
      if (result?.status === 'rejected') throw new ApiError(409, result.error ?? "the album couldn't be made")
    }
    this.#ids.set(key, albumId)
    this.count++
    return albumId
  }
}

async function sha256(source: SourceFile, read: (bytes: number) => void, signal: AbortSignal | undefined): Promise<string> {
  const hasher = await createSHA256()
  hasher.init()
  const reader = (await source.stream()).getReader()
  try {
    for (;;) {
      signal?.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      hasher.update(value)
      read(value.byteLength)
    }
  } catch (err) {
    await reader.cancel().catch(() => undefined)
    throw err
  }
  return hasher.digest('hex')
}

/** Sends a file in the server's parts: sliced where its bytes can be read in any order, gathered from its stream where they can't. */
async function sendFile(
  client: ImageryClient,
  uploadId: string,
  index: number,
  source: SourceFile,
  partSize: number,
  parts: number,
  sent: (bytes: number) => void,
  signal: AbortSignal | undefined,
): Promise<void> {
  const blob = await source.blob()
  if (blob) {
    for (let part = 0; part < parts; part++) {
      signal?.throwIfAborted()
      const body = blob.slice(part * partSize, Math.min(blob.size, (part + 1) * partSize))
      await retrying(() => client.putPart(uploadId, index, part, body), signal)
      sent(body.size)
    }
    return
  }
  const reader = (await source.stream()).getReader()
  const buffer = new Uint8Array(Math.min(partSize, Math.max(source.size, 1)))
  let filled = 0
  let part = 0
  const flush = async () => {
    signal?.throwIfAborted()
    const body = buffer.subarray(0, filled)
    await retrying(() => client.putPart(uploadId, index, part, body), signal)
    sent(filled)
    part++
    filled = 0
  }
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      for (let at = 0; at < value.byteLength; ) {
        const n = Math.min(buffer.byteLength - filled, value.byteLength - at)
        buffer.set(value.subarray(at, at + n), filled)
        filled += n
        at += n
        if (filled === buffer.byteLength) await flush()
      }
    }
    if (filled > 0 || part === 0) await flush()
  } catch (err) {
    await reader.cancel().catch(() => undefined)
    throw err
  }
}

/** Tries again after a dropped connection or a server error, waiting longer each time; a refusal is final. */
async function retrying<T>(attempt: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (let tries = 1; ; tries++) {
    signal?.throwIfAborted()
    try {
      return await attempt()
    } catch (err) {
      const transient = err instanceof TypeError || (err instanceof ApiError && (err.status >= 500 || err.status === 429))
      if (!transient || tries === 5 || signal?.aborted) throw err
      await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** (tries - 1)))
    }
  }
}

function messageOf(err: unknown): string {
  if (err instanceof ApiError && err.status === 401) return 'Signed out. Sign in again and import again.'
  if (err instanceof TypeError) return "Couldn't reach the server."
  return err instanceof Error ? err.message : String(err)
}

function randomId(): string {
  // getRandomValues, since randomUUID is only there in a secure context and Imagery is often opened over plain http.
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('')
}
