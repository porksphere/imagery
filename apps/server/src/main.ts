import './threadpool.ts'
import { serve } from '@hono/node-server'
import { loadConfig } from './config.ts'
import { createServer } from './server.ts'

const config = loadConfig()
const server = createServer(config)
await server.start()

const http = serve({ fetch: server.app.fetch, hostname: config.host, port: config.port }, (info) => {
  console.log(`imagery is serving ${config.libraryRoot} on http://${info.address}:${info.port}`)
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
