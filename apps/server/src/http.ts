import { createReadStream, existsSync, statSync } from 'node:fs'
import { readFile, statfs } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { serveStatic } from '@hono/node-server/serve-static'
import { type Context, Hono } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { createMiddleware } from 'hono/factory'
import { z, ZodError } from 'zod'
import {
  api,
  ApplyOpsRequest,
  AuthStatus,
  ChangePassword,
  CreateUploadRequest,
  Credentials,
  FEED_CONTENT_TYPE,
  type LibraryStatus,
  NewPassword,
  type ServerInfo,
  type Session,
  UploadCheckRequest,
  type User,
} from '@imagery/contracts'
import { albumDetail, listAlbums } from './albums.ts'
import { renamePlaces } from './places.ts'
import { search } from './search.ts'
import { FEED_WAIT_MAX_S, feed, listAssets, loadAsset, mapPoints, timelineBucket, timelineBuckets, waitForFeed } from './assets.ts'
import { checkPassword, createSession, createUser, endSession, HttpError, listAccounts, login, ownLibrary, sessionUser, setPassword, userCount, visibleLibraries } from './auth.ts'
import { openapi } from '@imagery/contracts/openapi'
import { applyOps } from './ops.ts'
import type { Server } from './server.ts'
import { toAbs } from './library/paths.ts'

const COOKIE = 'imagery_session'

type Env = { Variables: { user: User; token: string } }

export function createApp(server: Server): Hono<Env> {
  const { db, config, library, uploads, jobs, places } = server
  const app = new Hono<Env>()

  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.message }, err.status as 400)
    if (err instanceof ZodError) return c.json({ error: 'invalid request', issues: err.issues }, 400)
    console.error(err)
    return c.json({ error: 'internal error' }, 500)
  })

  const authed = createMiddleware<Env>(async (c, next) => {
    const header = c.req.header('authorization')
    const token = header?.startsWith('Bearer ') ? header.slice(7) : getCookie(c, COOKIE)
    const user = token ? sessionUser(db, token) : null
    if (!token || !user) throw new HttpError(401, 'sign in first')
    c.set('user', user)
    c.set('token', token)
    await next()
  })

  const admin = createMiddleware<Env>(async (c, next) => {
    if (!c.get('user').isAdmin) throw new HttpError(403, 'admins only')
    await next()
  })

  const signIn = (c: Context<Env>, user: User, deviceName?: string): Session => {
    const token = createSession(db, user.id, deviceName)
    setCookie(c, COOKIE, token, {
      httpOnly: true,
      sameSite: 'Lax',
      path: '/',
      secure: new URL(c.req.url).protocol === 'https:',
      maxAge: 60 * 60 * 24 * 365,
    })
    return { token, user }
  }

  app.get(api.authStatus, (c) => c.json(AuthStatus.parse({ setupNeeded: userCount(db) === 0 })))

  const document = openapi()
  app.get('/api/openapi.json', (c) => c.json(document))

  app.post(api.setup, async (c) => {
    const body = Credentials.parse(await c.req.json())
    const user = db.transaction(() => {
      if (userCount(db) > 0) throw new HttpError(409, 'this server is already set up')
      return createUser(db, library.root, body.name, body.password, true)
    })()
    // The folder may already hold photos: an account can be made for an existing collection.
    void library.scanTree(user.folder)
    return c.json(signIn(c, user, body.deviceName), 201)
  })

  app.post(api.login, async (c) => {
    const body = Credentials.parse(await c.req.json())
    const user = login(db, body.name, body.password)
    if (!user) throw new HttpError(401, 'wrong name or password')
    return c.json(signIn(c, user, body.deviceName))
  })

  app.post(api.logout, authed, (c) => {
    endSession(db, c.get('token'))
    deleteCookie(c, COOKIE, { path: '/' })
    return c.body(null, 204)
  })

  app.get(api.me, authed, (c) => c.json(c.get('user')))

  app.post(api.myPassword, authed, async (c) => {
    const body = ChangePassword.parse(await c.req.json())
    if (!checkPassword(db, c.get('user').id, body.current)) throw new HttpError(403, 'the current password is wrong')
    setPassword(db, c.get('user').id, body.password, c.get('token'))
    return c.body(null, 204)
  })

  app.get(api.users, authed, admin, (c) => c.json({ accounts: listAccounts(db) }))

  app.put(`${api.users}/:id/password`, authed, admin, async (c) => {
    const body = NewPassword.parse(await c.req.json())
    const id = c.req.param('id')
    setPassword(db, id, body.password, id === c.get('user').id ? c.get('token') : undefined)
    return c.body(null, 204)
  })

  app.get(api.serverInfo, authed, admin, async (c) => {
    const disk = await statfs(config.libraryRoot).catch(() => null)
    const info: ServerInfo = {
      libraryRoot: config.libraryRoot,
      freeBytes: disk ? disk.bavail * disk.bsize : null,
      totalBytes: disk ? disk.blocks * disk.bsize : null,
    }
    return c.json(info)
  })

  app.post(api.users, authed, admin, async (c) => {
    const body = Credentials.parse(await c.req.json())
    const user = createUser(db, library.root, body.name, body.password, false)
    void library.scanTree(user.folder)
    return c.json(user, 201)
  })

  app.post(api.uploadCheck, authed, async (c) => {
    const body = UploadCheckRequest.parse(await c.req.json())
    return c.json(uploads.check(c.get('user'), body.checksums))
  })

  app.post(api.uploads, authed, async (c) => {
    const body = CreateUploadRequest.parse(await c.req.json())
    return c.json(uploads.create(c.get('user'), body))
  })

  app.put(`${api.uploads}/:id/files/:file/parts/:part`, authed, async (c) => {
    const body = new Uint8Array(await c.req.arrayBuffer())
    await uploads.putPart(c.get('user'), c.req.param('id'), Number(c.req.param('file')), Number(c.req.param('part')), body)
    return c.body(null, 204)
  })

  app.post(`${api.uploads}/:id/complete`, authed, async (c) => {
    return c.json(await uploads.complete(c.get('user'), c.req.param('id')))
  })

  app.get(api.feed, authed, async (c) => {
    const after = z.coerce.number().int().nonnegative().parse(c.req.query('cursor') ?? '0')
    const wait = z.coerce.number().int().min(0).max(FEED_WAIT_MAX_S).parse(c.req.query('wait') ?? '0')
    const libraries = visibleLibraries(db, c.get('user'))
    await waitForFeed(db, libraries, after, wait * 1000, c.req.raw.signal)
    const events = feed(db, libraries, after)
    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const { value, done } = await events.next()
        if (done) controller.close()
        else controller.enqueue(encoder.encode(`${JSON.stringify(value)}\n`))
      },
      async cancel() {
        await events.return(undefined)
      },
    })
    return c.body(stream, 200, { 'content-type': FEED_CONTENT_TYPE, 'cache-control': 'no-store' })
  })

  app.post(api.ops, authed, async (c) => {
    const body = ApplyOpsRequest.parse(await c.req.json())
    return c.json(applyOps(db, library, c.get('user'), body.ops, (kind, id) => jobs.enqueue(kind, id)))
  })

  app.get(api.buckets, authed, (c) => c.json(timelineBuckets(db, visibleLibraries(db, c.get('user')))))

  app.get(api.archive, authed, (c) => c.json({ assets: listAssets(db, visibleLibraries(db, c.get('user')), 'archive') }))
  app.get(api.search, authed, (c) => {
    const user = c.get('user')
    return c.json(search(db, visibleLibraries(db, user), ownLibrary(db, user), c.req.query('q') ?? ''))
  })
  app.get(api.map, authed, (c) => c.json(mapPoints(db, visibleLibraries(db, c.get('user')))))
  app.get(api.trash, authed, (c) => c.json({ assets: listAssets(db, visibleLibraries(db, c.get('user')), 'trash') }))

  app.get(api.albums, authed, (c) => c.json(listAlbums(db, ownLibrary(db, c.get('user')))))

  app.get(`${api.albums}/:id`, authed, (c) => {
    const user = c.get('user')
    const detail = albumDetail(db, ownLibrary(db, user), visibleLibraries(db, user), c.req.param('id'))
    if (!detail) throw new HttpError(404, 'no such album')
    return c.json(detail)
  })

  app.get(`${api.buckets}/:month{[0-9]{4}-[0-9]{2}}`, authed, (c) =>
    c.json(timelineBucket(db, visibleLibraries(db, c.get('user')), c.req.param('month'))),
  )

  const visibleAsset = (user: User, id: string) => {
    const asset = loadAsset(db, id)
    if (!asset || !visibleLibraries(db, user).includes(asset.libraryId)) throw new HttpError(404, 'no such asset')
    return asset
  }

  for (const kind of ['thumbnail', 'preview'] as const) {
    app.get(`/api/assets/:id/${kind}`, authed, async (c) => {
      const asset = visibleAsset(c.get('user'), c.req.param('id'))
      const row = db.prepare('SELECT path FROM derivative WHERE asset_id = ? AND kind = ?').get(asset.id, kind) as
        | { path: string }
        | undefined
      const abs = row && join(config.dataDir, row.path)
      if (!abs || !existsSync(abs)) throw new HttpError(404, `no ${kind} yet`)
      return c.body(await readFile(abs), 200, {
        'content-type': 'image/webp',
        // The URL carries the asset's version, so a cached copy never goes stale.
        'cache-control': 'private, max-age=31536000, immutable',
      })
    })
  }

  // A Live Photo's video, for a phone saving the photo back into its library as a Live Photo.
  app.get('/api/assets/:id/paired-video', authed, (c) => {
    const asset = visibleAsset(c.get('user'), c.req.param('id'))
    const row = db.prepare("SELECT path FROM asset_file WHERE asset_id = ? AND role = 'paired_video'").get(asset.id) as
      | { path: string }
      | undefined
    const abs = row && toAbs(library.root, row.path)
    if (!abs || !existsSync(abs)) throw new HttpError(404, 'no paired video')
    const size = statSync(abs).size
    const body = Readable.toWeb(createReadStream(abs)) as ReadableStream<Uint8Array>
    return c.body(body, 200, {
      'content-type': 'video/quicktime',
      'content-length': String(size),
      'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(row.path.split('/').pop()!)}`,
      'cache-control': 'private, no-cache',
    })
  })

  app.get('/api/assets/:id/original', authed, (c) => {
    const asset = visibleAsset(c.get('user'), c.req.param('id'))
    const abs = toAbs(library.root, asset.path)
    if (!existsSync(abs)) throw new HttpError(404, 'the original is missing from the library folder')
    const size = statSync(abs).size
    const headers: Record<string, string> = {
      'content-type': asset.mime,
      'accept-ranges': 'bytes',
      'x-content-type-options': 'nosniff',
      'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(asset.path.split('/').pop()!)}`,
      'cache-control': 'private, no-cache',
    }
    const range = /^bytes=(\d*)-(\d*)$/.exec(c.req.header('range') ?? '')
    if (range && (range[1] || range[2])) {
      const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]))
      const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1
      if (start > end || start >= size) return c.body(null, 416, { 'content-range': `bytes */${size}` })
      const body = Readable.toWeb(createReadStream(abs, { start, end })) as ReadableStream<Uint8Array>
      return c.body(body, 206, { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(end - start + 1) })
    }
    const body = Readable.toWeb(createReadStream(abs)) as ReadableStream<Uint8Array>
    return c.body(body, 200, { ...headers, 'content-length': String(size) })
  })

  app.get(api.libraryStatus, authed, (c) => {
    const status: LibraryStatus = {
      state: library.state(),
      assets: (db.prepare('SELECT count(*) AS n FROM asset WHERE deleted_at IS NULL').get() as { n: number }).n,
      missing: library.missingCount(),
      waitingToTrash: library.waitingToTrash(),
      pendingJobs: jobs.pending(),
      unassignedFiles: library.unassignedFiles(),
      lastScanAt: library.lastScanAt(),
      places: places.status(),
    }
    return c.json(status)
  })

  app.post(api.placesCheck, authed, admin, async (c) => {
    const newer = await places.check()
    const renamed = newer ? await renamePlaces(db, places) : 0
    return c.json({ newer, version: places.version, renamed })
  })

  app.post(api.scan, authed, admin, (c) => {
    void library.scanAll()
    return c.body(null, 202)
  })

  app.post(api.confirmMissing, authed, admin, (c) => {
    library.confirmMissing()
    return c.body(null, 204)
  })

  app.all('/api/*', (c) => c.json({ error: 'not found' }, 404))

  if (config.webDist) {
    const root = config.webDist
    app.use('/*', serveStatic({ root }))
    app.get('*', async (c) => c.html(await readFile(join(root, 'index.html'), 'utf8')))
  }

  return app
}
