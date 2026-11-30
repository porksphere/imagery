#!/usr/bin/env bun
/**
 * Local development: the server (restarting on change) against ./dev-library, and the web app's
 * Vite dev server proxying /api to it. Set IMAGERY_LIBRARY to work against another folder.
 */
import { spawn } from 'bun'

const env = {
  ...process.env,
  IMAGERY_LIBRARY: process.env.IMAGERY_LIBRARY ?? `${import.meta.dir}/dev-library`,
  IMAGERY_DATA: process.env.IMAGERY_DATA ?? `${import.meta.dir}/dev-data`,
  IMAGERY_PORT: process.env.IMAGERY_PORT ?? '4100',
}

const children = [
  spawn(['node', '--watch', 'src/main.ts'], { cwd: `${import.meta.dir}/apps/server`, env, stdout: 'inherit', stderr: 'inherit' }),
  spawn(['bunx', 'vite', '--host'], { cwd: `${import.meta.dir}/apps/web`, env, stdout: 'inherit', stderr: 'inherit' }),
]

const stop = () => {
  for (const child of children) child.kill()
  process.exit(0)
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
await Promise.race(children.map((c) => c.exited))
stop()
