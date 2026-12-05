import { classify } from '@imagery/contracts/files'
import { fileSource, httpClient, type ImportProgress, importTakeout, readTakeout, readZip, type SourceFile, type Takeout } from '@imagery/takeout'

export type ImportRequest = { kind: 'read'; files: { path: string; file: File }[] } | { kind: 'start' } | { kind: 'stop' }

export interface TakeoutSummary {
  photos: number
  videos: number
  size: number
  albums: string[]
  trashed: number
}

export type ImportReply =
  | { kind: 'reading'; read: number; of: number }
  | { kind: 'read'; summary: TakeoutSummary }
  | { kind: 'progress'; progress: ImportProgress }
  | { kind: 'done'; progress: ImportProgress }
  | { kind: 'error'; message: string }

const scope = self as unknown as { postMessage(message: ImportReply): void; onmessage: ((e: MessageEvent<ImportRequest>) => void) | null }
const reply = (message: ImportReply) => scope.postMessage(message)
const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err))

let takeout: Takeout | null = null
let running: AbortController | null = null

/**
 * Reads a Takeout and imports it off the page's thread: hashing tens of gigabytes would otherwise
 * stall the page, and the zips are read in place, a slice at a time, never unpacked.
 */
scope.onmessage = async ({ data }) => {
  if (data.kind === 'stop') {
    running?.abort()
    return
  }
  if (data.kind === 'read') {
    takeout = null
    try {
      const sources: SourceFile[] = []
      for (const { path, file } of data.files) {
        if (/\.zip$/i.test(path)) sources.push(...(await readZip(file)))
        else sources.push(fileSource(path, file))
      }
      takeout = await readTakeout(sources, (read, of) => reply({ kind: 'reading', read, of }))
      const videos = takeout.items.filter((i) => classify(i.files[0]!.name) === 'video').length
      reply({
        kind: 'read',
        summary: {
          photos: takeout.items.length - videos,
          videos,
          size: takeout.size,
          albums: takeout.albums.map((a) => a.name),
          trashed: takeout.trashed,
        },
      })
    } catch (err) {
      reply({ kind: 'error', message: messageOf(err) })
    }
    return
  }
  if (!takeout || running) return
  running = new AbortController()
  try {
    const progress = await importTakeout(takeout, httpClient(), { signal: running.signal, onProgress: (p) => reply({ kind: 'progress', progress: p }) })
    reply({ kind: 'done', progress })
  } catch (err) {
    reply({ kind: 'error', message: messageOf(err) })
  } finally {
    running = null
  }
}
