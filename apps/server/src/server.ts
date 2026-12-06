import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Config } from './config.ts'
import { writeAlbumFile } from './albums.ts'
import { writePartnersFile } from './partners.ts'
import { compactFeed } from './assets.ts'
import { type Db, openDb } from './db.ts'
import { createApp } from './http.ts'
import { type JobKind, Jobs } from './jobs.ts'
import { Places, renamePlaces } from './places.ts'
import { Library } from './library/library.ts'
import { Processing } from './media/processing.ts'
import { Uploads } from './uploads.ts'
import { Edits } from './edits.ts'
import { Federation } from './federation/federation.ts'
import { ping } from './federation/home.ts'
import { acceptedShares, contribute, pull, unsentContributions, writeRemoteFile } from './federation/member.ts'
import { deliver, outboxDue } from './federation/outbox.ts'

/** How often an accepted album on another server is read without a ping: a ping can be lost. */
const PULL_EVERY_MS = 15 * 60_000

export interface Server {
  config: Config
  db: Db
  library: Library
  jobs: Jobs
  processing: Processing
  places: Places
  uploads: Uploads
  edits: Edits
  federation: Federation
  app: ReturnType<typeof createApp>
  /** Opens the library, then scans, watches and processes in the background. */
  start(options?: { watch?: boolean; workers?: boolean }): Promise<void>
  stop(): Promise<void>
}

export function createServer(config: Config): Server {
  mkdirSync(config.dataDir, { recursive: true })
  const db = openDb(join(config.dataDir, 'imagery.db'))
  let jobs: Jobs
  const enqueue = (kind: JobKind, assetId: string) => jobs.enqueue(kind, assetId)
  const library = new Library(db, config, enqueue)
  const places = new Places(config.dataDir, config.placesUrl, config.placesFile)
  const processing = new Processing(db, config, enqueue, places)
  const federation = new Federation(db, config.dataDir, config.fetch)
  jobs = new Jobs(
    db,
    {
      metadata: processing.metadata,
      derivatives: processing.derivatives,
      sidecar: processing.sidecar,
      album: async (albumId) => writeAlbumFile(db, config.libraryRoot, albumId),
      partners: async (libraryId) => writePartnersFile(db, config.libraryRoot, libraryId),
      remote: async (libraryId) => writeRemoteFile(db, config.libraryRoot, libraryId),
      ping: (grantId) => ping(federation, db, grantId),
      pull: (shareId) => pull(federation, db, config.dataDir, shareId),
      contribute: (shareId) => contribute(federation, db, config.libraryRoot, shareId, () => enqueue('pull', shareId)),
      deliver: () => deliver(federation, db, (shareId) => enqueue('pull', shareId)),
    },
    config.workers,
  )
  const uploads = new Uploads(db, config, library, processing.exiftool, enqueue)
  const edits = new Edits(db, library, processing)
  let compaction: NodeJS.Timeout | null = null
  let remote: NodeJS.Timeout | null = null

  const server: Server = {
    config,
    db,
    library,
    jobs,
    processing,
    places,
    uploads,
    edits,
    federation,
    app: undefined as never,
    async start(options = {}) {
      library.open()
      // Photos read before the camera was kept are read once more for it; a photo with none keeps
      // an empty one, so this finds nothing the next time.
      for (const { id } of db.prepare('SELECT id FROM asset WHERE ready = 1 AND camera IS NULL').all() as { id: string }[]) {
        jobs.enqueue('metadata', id)
      }
      // Each list of places names the library once, the first one included.
      await places.start(() => void renamePlaces(db, places).catch(() => {}))
      const daily = () => {
        compactFeed(db)
        uploads.sweep()
        federation.rotateKeyIfDue()
      }
      daily()
      compaction = setInterval(daily, 24 * 60 * 60_000)
      compaction.unref()
      // Albums from other servers are read once on start and on a timer, and photos added to them
      // that failed to go are sent again; the outbox is tried again as it falls due.
      const readAll = () => {
        if (!federation.enabled()) return
        for (const id of acceptedShares(db)) enqueue('pull', id)
        for (const id of unsentContributions(db)) enqueue('contribute', id)
      }
      readAll()
      let minutes = 0
      remote = setInterval(() => {
        if (federation.enabled() && outboxDue(db)) enqueue('deliver', 'outbox')
        if (++minutes % (PULL_EVERY_MS / 60_000) === 0) readAll()
      }, 60_000)
      remote.unref()
      if (options.workers !== false) jobs.start()
      const scan = library.scanAll()
      if (options.watch !== false) {
        await library.watch()
        library.startTimers()
      }
      await scan
    },
    async stop() {
      places.stop()
      if (compaction) clearInterval(compaction)
      if (remote) clearInterval(remote)
      await library.close()
      await jobs.stop()
      await processing.close()
      db.close()
    },
  }
  server.app = createApp(server)
  return server
}
