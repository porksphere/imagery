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

export interface Server {
  config: Config
  db: Db
  library: Library
  jobs: Jobs
  processing: Processing
  places: Places
  uploads: Uploads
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
  jobs = new Jobs(
    db,
    {
      metadata: processing.metadata,
      derivatives: processing.derivatives,
      sidecar: processing.sidecar,
      album: async (albumId) => writeAlbumFile(db, config.libraryRoot, albumId),
      partners: async (libraryId) => writePartnersFile(db, config.libraryRoot, libraryId),
    },
    config.workers,
  )
  const uploads = new Uploads(db, config, library, processing.exiftool, enqueue)
  let compaction: NodeJS.Timeout | null = null

  const server: Server = {
    config,
    db,
    library,
    jobs,
    processing,
    places,
    uploads,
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
      }
      daily()
      compaction = setInterval(daily, 24 * 60 * 60_000)
      compaction.unref()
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
      await library.close()
      await jobs.stop()
      await processing.close()
      db.close()
    },
  }
  server.app = createApp(server)
  return server
}
