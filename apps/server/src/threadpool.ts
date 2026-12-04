import { workerCount } from './config.ts'

// libuv sizes its pool the first time it is used, after this module runs as main.ts's first import. Each
// job drawing a preview holds a thread through every sharp step, and on libuv's four, four jobs held them
// all: thumbnails waited behind the import, at a seventh of their rate. Four more than the jobs serve.
process.env.UV_THREADPOOL_SIZE ??= String(workerCount() + 4)
