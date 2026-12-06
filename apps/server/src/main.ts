import './threadpool.ts'
import { serve } from '@hono/node-server'
import { loadConfig } from './config.ts'
import { createServer } from './server.ts'
import { VERSION } from './version.ts'

// What stops a server starting is for whoever reads its log: a database or a folder a newer build
// wrote, a folder another server holds. One line; a stack only for what wasn't thrown on purpose.
function refuse(error: unknown): never {
  console.error(`imagery ${VERSION} can’t start: ${error instanceof Error ? error.message : String(error)}`)
  if (error instanceof Error && error.constructor !== Error) console.error(error.stack)
  process.exit(1)
}

const config = loadConfig()
const server = await (async () => {
  try {
    const made = createServer(config)
    await made.start()
    return made
  } catch (error) {
    return refuse(error)
  }
})()

const http = serve({ fetch: server.app.fetch, hostname: config.host, port: config.port }, (info) => {
  console.log(`imagery ${VERSION} is serving ${config.libraryRoot} on http://${info.address}:${info.port}`)
})

let stopping = false
async function shutdown() {
  if (stopping) return
  stopping = true
  http.close()
  await server.stop()
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
