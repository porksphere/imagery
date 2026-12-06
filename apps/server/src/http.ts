import { createReadStream, existsSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { readFile, statfs } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { serveStatic } from '@hono/node-server/serve-static'
import sharp from 'sharp'
import { type Context, Hono } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { createMiddleware } from 'hono/factory'
import { z, ZodError } from 'zod'
import {
  api,
  ApplyOpsRequestRead,
  type ApplyOpsResponse,
  AuthStatus,
  BlockServerRequest,
  ChangePassword,
  CreateLinkRequest,
  DeclineInviteRequest,
  FederatedAccept,
  FederatedInvite,
  FederatedPartnerInvite,
  FederatedLink,
  FederatedPing,
  FederatedRedeem,
  FederatedRevoked,
  type FederationSettings,
  FederationSwitch,
  federation,
  type FeedEvent,
  CreateUploadRequest,
  Credentials,
  FEED_CONTENT_TYPE,
  JoinLinkRequest,
  JoinShareRequest,
  type LibraryStatus,
  NewPassword,
  Op,
  PartnerViewRequest,
  type ServerInfo,
  SaveEditRequest,
  ServerSettings,
  ShareAddressRequest,
  SharePartnerAddressRequest,
  SharePartnerRequest,
  SharePersonRequest,
  type Session,
  TimelinePart,
  UnlockShareRequest,
  UpdateLinkRequest,
  UploadCheckRequest,
  type User,
} from '@imagery/contracts'
import { albumDetail, listAlbums } from './albums.ts'
import { importPartnersFiles, leavePartner, listPartners, partnerPhotos, photosOf, setPartnerView, sharePartner, unsharePartner } from './partners.ts'
import { addressDomain, assetFor, claimPending, people, personOf, seesAsset, sharePerson, unsharePerson, viewerOf } from './people.ts'
import { renamePlaces } from './places.ts'
import { search, suggest } from './search.ts'
import { mimeFor } from './media/mime.ts'
import { FEED_WAIT_MAX_S, feed, type LoadedAsset, listAssets, loadAsset, mapPoints, nameShown, timelineBucket, timelineBuckets, toAssetV1, waitForFeed } from './assets.ts'
import { APP_HEADER, appOf, checkPassword, createSession, createUser, endSession, HttpError, listAccounts, listDevices, login, ownLibrary, sessionSeen, sessionUser, setPassword, userCount, visibleLibraries } from './auth.ts'
import { openapi } from '@imagery/contracts/openapi'
import { Limiter, clientAddress } from './limits.ts'
import { applyOps } from './ops.ts'
import { about } from './version.ts'
import {
  checkDiskRoom,
  checkLinkPassword,
  checkRoom,
  contributionsDir,
  createLink,
  type Guest,
  guestOf,
  isUnlocked,
  joinLink,
  linkCover,
  linkPreview,
  linkShows,
  listLinks,
  type OpenLink,
  openLink,
  publicUrl,
  removeOwn,
  revokeLink,
  setPublicUrl,
  shareView,
  unlockValue,
  updateLink,
} from './sharing.ts'
import { accountUploader, type Uploader } from './uploads.ts'
import {
  acceptGrant,
  assetForGrant,
  checkRemoteRoom,
  grantEvent,
  grantFeedFrom,
  grantFor,
  isRemoteMember,
  joinableLink,
  leaveGrant,
  linkAlbum,
  redeemLink,
  remoteUploader,
  revokeRemote,
  setRemoteAccess,
  shareWithAddress,
  takeBack,
} from './federation/home.ts'
import {
  acceptedShares,
  acceptInvite,
  declineInvite,
  dismissRefusals,
  importRemoteFiles,
  isRemoteShare,
  leaveShare,
  libraryShareOf,
  receiveInvite,
  receivePartnerInvite,
  receivePing,
  receiveRevoked,
  remoteAlbumDetail,
  remoteAssetFor,
  remoteMedia,
  saveRemote,
  setLibraryView,
  type RemoteMediaKind,
  remoteShares,
  unsentContributions,
} from './federation/member.ts'
import {
  acceptPartnerGrant,
  assetForPartnerGrant,
  changePartnerGrant,
  isPartnerGrant,
  leavePartnerGrant,
  partnerGrantEvent,
  revokePartnerGrant,
  sharePartnerWithAddress,
  signedPartnerGrant,
} from './federation/partners.ts'
import { joinByLink, type JoinContext, previewJoin } from './federation/join.ts'
import { blockServer, knownServers, unblockServer } from './federation/servers.ts'
import type { Server } from './server.ts'
import { toAbs } from './library/paths.ts'

const COOKIE = 'imagery_session'

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`)
const UNLOCK_COOKIE = 'imagery_unlock'
const GUEST_COOKIE = 'imagery_guest'

class LockedError extends Error {
  constructor() {
    super('this link needs its password')
  }
}

type Env = { Variables: { user: User; token: string } }

const KNOWN_OPS = new Set<string>(Op.options.map((option) => option.shape.type.value))

export function createApp(server: Server): Hono<Env> {
  const { db, config, library, uploads, edits, jobs, places, federation: fed } = server
  const enqueue = (kind: Parameters<typeof jobs.enqueue>[0], id: string) => jobs.enqueue(kind, id)
  const app = new Hono<Env>()

  app.onError((err, c) => {
    if (err instanceof LockedError) return c.json({ error: err.message, passwordRequired: true }, 401)
    if (err instanceof HttpError) return c.json({ ...err.detail, error: err.message }, err.status as 400)
    if (err instanceof ZodError) return c.json({ error: 'invalid request', issues: err.issues }, 400)
    console.error(err)
    return c.json({ error: 'internal error' }, 500)
  })

  const authed = createMiddleware<Env>(async (c, next) => {
    const header = c.req.header('authorization')
    const token = header?.startsWith('Bearer ') ? header.slice(7) : getCookie(c, COOKIE)
    const user = token ? sessionUser(db, token) : null
    if (!token || !user) throw new HttpError(401, 'sign in first')
    sessionSeen(db, token, appOf(c.req.header(APP_HEADER)))
    c.set('user', user)
    c.set('token', token)
    await next()
  })

  const admin = createMiddleware<Env>(async (c, next) => {
    if (!c.get('user').isAdmin) throw new HttpError(403, 'admins only')
    await next()
  })

  // Ten wrong passwords from one address in a quarter of an hour, and it waits out the rest of it.
  const signInFailures = new Limiter(10, 15 * 60_000)
  const linkPasswordFailures = new Limiter(10, 15 * 60_000)
  const linkGuesses = new Limiter(30, 15 * 60_000)
  const slowDown = (c: Context, limiter: Limiter, key: string) => {
    const wait = limiter.retryAfter(key)
    if (wait > 0) {
      c.header('retry-after', String(wait))
      throw new HttpError(429, 'too many tries; wait a few minutes and try again')
    }
  }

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
    const address = clientAddress(c)
    slowDown(c, signInFailures, address)
    const user = login(db, body.name, body.password)
    if (!user) {
      signInFailures.fail(address)
      throw new HttpError(401, 'wrong name or password')
    }
    signInFailures.clear(address)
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
    slowDown(c, signInFailures, c.get('user').id)
    if (!checkPassword(db, c.get('user').id, body.current)) {
      signInFailures.fail(c.get('user').id)
      throw new HttpError(403, 'the current password is wrong')
    }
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

  app.get(api.about, (c) => c.json(about(), 200, { 'cache-control': 'no-cache' }))

  app.get(api.devices, authed, admin, (c) => c.json({ devices: listDevices(db) }))

  app.get(api.serverInfo, authed, admin, async (c) => {
    const disk = await statfs(config.libraryRoot).catch(() => null)
    const info: ServerInfo = {
      libraryRoot: config.libraryRoot,
      publicUrl: publicUrl(db),
      freeBytes: disk ? disk.bavail * disk.bsize : null,
      totalBytes: disk ? disk.blocks * disk.bsize : null,
    }
    return c.json(info)
  })

  app.post(api.users, authed, admin, async (c) => {
    const body = Credentials.parse(await c.req.json())
    const user = createUser(db, library.root, body.name, body.password, false)
    void library.scanTree(user.folder).then(() => {
      claimPending(db, user, enqueue)
      importPartnersFiles(db, library.root, library.libraries())
      importRemoteFiles(db, library.root, library.libraries())
    })
    return c.json(user, 201)
  })

  app.post(api.uploadCheck, authed, async (c) => {
    const body = UploadCheckRequest.parse(await c.req.json())
    return c.json(uploads.check(c.get('user'), body.checksums))
  })

  const assetOf = (id: string) => toAssetV1(loadAsset(db, id)!)

  app.post(api.uploads, authed, async (c) => {
    const body = CreateUploadRequest.parse(await c.req.json())
    const created = uploads.create(accountUploader(db, c.get('user')), body)
    return c.json(created.status === 'present' ? { status: 'present', asset: assetOf(created.assetId) } : created)
  })

  app.put(`${api.uploads}/:id/files/:file/parts/:part`, authed, async (c) => {
    const body = new Uint8Array(await c.req.arrayBuffer())
    await uploads.putPart(accountUploader(db, c.get('user')), c.req.param('id'), Number(c.req.param('file')), Number(c.req.param('part')), body)
    return c.body(null, 204)
  })

  app.post(`${api.uploads}/:id/complete`, authed, async (c) => {
    return c.json({ asset: assetOf(await uploads.complete(accountUploader(db, c.get('user')), c.req.param('id'))) })
  })

  app.get(api.links, authed, (c) => c.json(listLinks(db, c.get('user'), c.req.query('album'))))

  app.post(api.links, authed, async (c) => {
    return c.json(createLink(db, c.get('user'), CreateLinkRequest.parse(await c.req.json())), 201)
  })

  app.patch(`${api.links}/:id`, authed, async (c) => {
    return c.json(updateLink(db, c.get('user'), c.req.param('id'), UpdateLinkRequest.parse(await c.req.json()), enqueue))
  })

  app.delete(`${api.links}/:id`, authed, (c) => {
    revokeLink(db, c.get('user'), c.req.param('id'), enqueue)
    return c.body(null, 204)
  })

  // Joining by link: each guess at a link, and each wrong password, counts against whoever asks (an
  // account here, or a server asking for one of its own), as a browser's count against its address.
  const joining = async <T>(c: Context, who: string, link: string, run: (wrongPassword: () => void) => Promise<T> | T): Promise<T> => {
    const key = `${who} ${link}`
    slowDown(c, linkGuesses, who)
    slowDown(c, linkPasswordFailures, key)
    try {
      return await run(() => linkPasswordFailures.fail(key))
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) linkGuesses.fail(who)
      throw err
    }
  }
  const joinContext = (c: Context<Env>, wrongPassword: () => void): JoinContext => ({
    fed,
    db,
    user: c.get('user'),
    origin: new URL(c.req.url).origin,
    wrongPassword,
    enqueue,
  })

  app.post(api.joinPreview, authed, async (c) => {
    const request = JoinLinkRequest.parse(await c.req.json())
    return c.json(await joining(c, `account ${c.get('user').id}`, request.link, (wrong) => previewJoin(joinContext(c, wrong), request)))
  })

  app.post(api.join, authed, async (c) => {
    const request = JoinLinkRequest.parse(await c.req.json())
    return c.json(await joining(c, `account ${c.get('user').id}`, request.link, (wrong) => joinByLink(joinContext(c, wrong), request)))
  })

  app.get(api.serverSettings, authed, admin, (c) => c.json({ publicUrl: publicUrl(db) }))

  app.put(api.serverSettings, authed, admin, async (c) => {
    const body = ServerSettings.parse(await c.req.json())
    if (body.publicUrl && !/^https?:\/\//.test(body.publicUrl)) throw new HttpError(400, 'the public address starts with https:// or http://')
    setPublicUrl(db, body.publicUrl)
    return c.json({ publicUrl: publicUrl(db) })
  })

  const federationSettings = (): FederationSettings => ({ enabled: fed.enabled(), keyCreatedAt: fed.keyCreatedAt(), servers: knownServers(db) })

  app.get(api.federationSettings, authed, admin, (c) => c.json(federationSettings()))

  app.put(api.federationSettings, authed, admin, async (c) => {
    const { enabled } = FederationSwitch.parse(await c.req.json())
    const was = fed.enabled()
    fed.setEnabled(enabled)
    // On again: what waited while it was off goes now, rather than on the timers.
    if (enabled && !was) {
      enqueue('deliver', 'outbox')
      for (const id of acceptedShares(db)) enqueue('pull', id)
      for (const id of unsentContributions(db)) enqueue('contribute', id)
    }
    return c.json(federationSettings())
  })

  app.post(api.blockedServers, authed, admin, async (c) => {
    blockServer(fed, db, library, config.dataDir, BlockServerRequest.parse(await c.req.json()).server, enqueue)
    return c.json(federationSettings())
  })

  app.delete(`${api.blockedServers}/:host`, authed, admin, (c) => {
    unblockServer(db, c.req.param('host'))
    return c.json(federationSettings())
  })

  app.post(api.federationKey, authed, admin, (c) => {
    if (!fed.server()) throw new HttpError(409, 'this server has no public address, so no other server knows its key')
    fed.replaceKey()
    return c.json(federationSettings())
  })

  /** A feed as JSON Lines, one event per line, written as it is read. */
  const jsonLines = (c: Context, events: AsyncGenerator<FeedEvent>) => {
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
  }

  app.get(api.feed, authed, async (c) => {
    const after = z.coerce.number().int().nonnegative().parse(c.req.query('cursor') ?? '0')
    const wait = z.coerce.number().int().min(0).max(FEED_WAIT_MAX_S).parse(c.req.query('wait') ?? '0')
    const viewer = viewerOf(db, c.get('user'))
    await waitForFeed(db, viewer.libraries, after, wait * 1000, c.req.raw.signal)
    return jsonLines(c, feed(db, viewer, after))
  })

  app.post(api.ops, authed, async (c) => {
    const body = ApplyOpsRequestRead.parse(await c.req.json())
    // A kind of change this server has never heard of is a newer app's: refused alone, where it
    // stood among the others. One it knows and can't read is a mistake, and fails the request.
    const unknown = (op: unknown) => !KNOWN_OPS.has((op as { type?: unknown } | null)?.type as string)
    const known = body.ops.filter((op) => !unknown(op)).map((op) => Op.parse(op))
    const applied = known.length ? applyOps(db, library, c.get('user'), known, (kind, id) => jobs.enqueue(kind, id)).results : []
    let next = 0
    const results = body.ops.map((op) =>
      unknown(op)
        ? { opId: String((op as { opId?: unknown } | null)?.opId ?? ''), status: 'rejected' as const, error: 'this server doesn’t know that change; it may need updating' }
        : applied[next++]!,
    )
    return c.json({ results } satisfies ApplyOpsResponse)
  })

  const photos = (c: Context<Env>) => photosOf(db, viewerOf(db, c.get('user')))

  app.get(api.buckets, authed, (c) => c.json(timelineBuckets(db, photos(c))))

  app.get(api.archive, authed, (c) => c.json({ assets: listAssets(db, visibleLibraries(db, c.get('user')), 'archive') }))
  app.get(api.search, authed, (c) => {
    return c.json(search(db, viewerOf(db, c.get('user')), c.req.query('q') ?? ''))
  })
  app.get(api.searchSuggestions, authed, (c) => c.json(suggest(db, viewerOf(db, c.get('user')), c.req.query('q') ?? '')))
  app.get(api.map, authed, (c) => c.json(mapPoints(db, photos(c))))
  app.get(api.trash, authed, (c) => c.json({ assets: listAssets(db, visibleLibraries(db, c.get('user')), 'trash') }))

  app.get(api.albums, authed, (c) => {
    const viewer = viewerOf(db, c.get('user'))
    const list = listAlbums(db, viewer)
    const remote = remoteShares(db, viewer)
    return c.json({ ...list, shared: [...(list.shared ?? []), ...remote.shared], invites: remote.invites })
  })

  app.get(`${api.albums}/:id`, authed, (c) => {
    const viewer = viewerOf(db, c.get('user'))
    const detail = albumDetail(db, viewer, c.req.param('id')) ?? remoteAlbumDetail(db, viewer, c.req.param('id'))
    if (!detail) throw new HttpError(404, 'no such album')
    return c.json(detail)
  })

  app.get(api.people, authed, (c) => {
    const user = c.get('user')
    return c.json({ people: people(db, user), you: personOf(user, addressDomain(db)) })
  })

  app.post(`${api.albums}/:id/people`, authed, async (c) => {
    const { address, access } = ShareAddressRequest.parse(await c.req.json())
    return c.json(await shareWithAddress(fed, db, c.get('user'), c.req.param('id'), address, access, enqueue))
  })

  app.put(`${api.albums}/:id/people/:userId`, authed, async (c) => {
    const { access } = SharePersonRequest.parse(await c.req.json())
    const [albumId, personId] = [c.req.param('id'), c.req.param('userId')]
    if (isRemoteMember(db, albumId, personId)) return c.json(setRemoteAccess(db, c.get('user'), albumId, personId, access))
    return c.json(sharePerson(db, c.get('user'), albumId, personId, access, enqueue))
  })

  app.delete(`${api.albums}/:id/people/:userId`, authed, (c) => {
    const user = c.get('user')
    const [albumId, personId] = [c.req.param('id'), c.req.param('userId')]
    const viewer = viewerOf(db, user)
    if (personId === user.id && isRemoteShare(db, viewer, albumId)) leaveShare(db, config.dataDir, viewer, albumId)
    else if (isRemoteMember(db, albumId, personId)) revokeRemote(db, library, user, albumId, personId, enqueue)
    else unsharePerson(db, user, albumId, personId, enqueue)
    return c.body(null, 204)
  })

  app.delete(api.albumRefused(':id'), authed, (c) => {
    dismissRefusals(db, viewerOf(db, c.get('user')), c.req.param('id')!)
    return c.body(null, 204)
  })

  app.post(`${api.invite(':id')}/accept`, authed, (c) => {
    const user = c.get('user')
    return c.json(acceptInvite(db, user, viewerOf(db, user), c.req.param('id')!))
  })

  app.post(`${api.invite(':id')}/decline`, authed, async (c) => {
    const user = c.get('user')
    const { block, blockServer: wholeServer } = DeclineInviteRequest.parse(await c.req.json().catch(() => ({})))
    if (wholeServer && !user.isAdmin) throw new HttpError(403, 'only an admin can block a server')
    const from = declineInvite(db, viewerOf(db, user), c.req.param('id')!, block)
    if (wholeServer) blockServer(fed, db, library, config.dataDir, from, enqueue)
    return c.body(null, 204)
  })

  app.get(api.partners, authed, (c) => c.json(listPartners(db, viewerOf(db, c.get('user')))))

  app.post(api.partners, authed, async (c) => {
    const user = c.get('user')
    const { address, since } = SharePartnerAddressRequest.parse(await c.req.json())
    return c.json(await sharePartnerWithAddress(fed, db, user, address, since, (userId) => sharePartner(db, user, userId, since, enqueue)))
  })

  // Someone on another server is named by the id this server keeps for them, an account here by its own.
  app.put(`${api.partners}/:userId`, authed, async (c) => {
    const user = c.get('user')
    const { since } = SharePartnerRequest.parse(await c.req.json())
    return c.json(changePartnerGrant(db, user, c.req.param('userId'), since) ?? sharePartner(db, user, c.req.param('userId'), since, enqueue))
  })

  app.delete(`${api.partners}/:userId`, authed, (c) => {
    const user = c.get('user')
    if (!revokePartnerGrant(db, user, c.req.param('userId'))) unsharePartner(db, user, c.req.param('userId'), enqueue)
    return c.body(null, 204)
  })

  app.put(`${api.partners}/:userId/view`, authed, async (c) => {
    const user = c.get('user')
    const { inPhotos } = PartnerViewRequest.parse(await c.req.json())
    const viewer = viewerOf(db, user)
    const remote = libraryShareOf(db, viewer, c.req.param('userId'))
    return c.json(remote ? setLibraryView(db, viewer, remote, inPhotos) : setPartnerView(db, user, c.req.param('userId'), inPhotos, enqueue))
  })

  app.delete(`${api.partners}/:userId/view`, authed, (c) => {
    const user = c.get('user')
    const viewer = viewerOf(db, user)
    const remote = libraryShareOf(db, viewer, c.req.param('userId'))
    if (remote) leaveShare(db, config.dataDir, viewer, remote, 'library')
    else leavePartner(db, user, c.req.param('userId'), enqueue)
    return c.body(null, 204)
  })

  const partnerScope = (c: Context<Env>) => partnerPhotos(db, viewerOf(db, c.get('user')), c.req.param('userId')!)

  app.get(`${api.partners}/:userId/buckets`, authed, (c) => c.json(timelineBuckets(db, partnerScope(c))))

  app.get(`${api.partners}/:userId/buckets/:month{[0-9]{4}-[0-9]{2}}`, authed, (c) =>
    c.json(timelineBucket(db, partnerScope(c), c.req.param('month'))),
  )

  app.post('/api/assets/:id/save', authed, async (c) => {
    const user = c.get('user')
    const fromAfar = await saveRemote(fed, db, uploads, user, viewerOf(db, user), c.req.param('id'))
    if (fromAfar) return c.json(fromAfar)
    const asset = visibleAsset(user, c.req.param('id'))
    if (seesAsset(db, viewerOf(db, user), asset) === 'own') return c.json({ assetId: asset.id, already: true })
    return c.json(await uploads.saveCopy(user, asset.id))
  })

  app.get(`${api.buckets}/:month{[0-9]{4}-[0-9]{2}}`, authed, (c) =>
    c.json(timelineBucket(db, photos(c), c.req.param('month'))),
  )

  const part = (c: Context<Env>) => TimelinePart.parse(c.req.param('part'))
  app.get('/api/timeline/:part{favorites|videos}/buckets', authed, (c) => c.json(timelineBuckets(db, photos(c), part(c))))
  app.get('/api/timeline/:part{favorites|videos}/buckets/:month{[0-9]{4}-[0-9]{2}}', authed, (c) =>
    c.json(timelineBucket(db, photos(c), c.req.param('month'), part(c))),
  )

  /** A photo the account sees: its own, from a partner's library, or through an album shared between them. */
  const visibleAsset = (user: User, id: string) => {
    const asset = loadAsset(db, id)
    if (!asset || !seesAsset(db, viewerOf(db, user), asset)) throw new HttpError(404, 'no such asset')
    return asset
  }

  const sendDerivative = async (c: Context, assetId: string, kind: 'thumbnail' | 'preview') => {
    const row = db.prepare('SELECT path FROM derivative WHERE asset_id = ? AND kind = ?').get(assetId, kind) as { path: string } | undefined
    const abs = row && join(config.dataDir, row.path)
    if (!abs || !existsSync(abs)) throw new HttpError(404, `no ${kind} yet`)
    return c.body(await readFile(abs), 200, {
      'content-type': 'image/webp',
      // The URL carries the asset's version, so a cached copy never goes stale.
      'cache-control': 'private, max-age=31536000, immutable',
    })
  }

  /** A file from the library, in ranges for a video's player, inline or as a download. */
  const sendFile = (c: Context, rel: string, mime: string, disposition: 'inline' | 'attachment', extra: Record<string, string> = {}, name = rel.split('/').pop()!) => {
    const abs = toAbs(library.root, rel)
    if (!existsSync(abs)) throw new HttpError(404, 'the file is missing from the library folder')
    const size = statSync(abs).size
    const headers: Record<string, string> = {
      'content-type': mime,
      'accept-ranges': 'bytes',
      'x-content-type-options': 'nosniff',
      'content-disposition': `${disposition}; filename*=UTF-8''${encodeURIComponent(name)}`,
      'cache-control': 'private, no-cache',
      ...extra,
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
  }

  /**
   * A Live Photo's video. Its owner's alone once the photo is edited: the video is of what the edit
   * may have cut away, and to anyone else the photo is a still then.
   */
  const pairedVideoPath = (asset: LoadedAsset, own: boolean) => {
    const row = db.prepare("SELECT path FROM asset_file WHERE asset_id = ? AND role = 'paired_video'").get(asset.id) as { path: string } | undefined
    if (!row || (asset.edited && !own)) throw new HttpError(404, 'no paired video')
    return row.path
  }

  /** A photo from an album on another server, fetched from it; null for any other id. */
  const fromAfar = (c: Context<Env>, kind: RemoteMediaKind) =>
    remoteMedia(fed, db, config.dataDir, viewerOf(db, c.get('user')), c.req.param('id')!, kind, c.req.header('range'))

  app.get('/api/assets/:id', authed, (c) => {
    const viewer = viewerOf(db, c.get('user'))
    const id = c.req.param('id')
    const local = loadAsset(db, id)
    const asset = (local && assetFor(db, viewer, local)) ?? remoteAssetFor(db, viewer, id)
    if (!asset) throw new HttpError(404, 'no such asset')
    return c.json(asset)
  })

  for (const kind of ['thumbnail', 'preview'] as const) {
    app.get(`/api/assets/:id/${kind}`, authed, async (c) => {
      return (await fromAfar(c, kind)) ?? sendDerivative(c, visibleAsset(c.get('user'), c.req.param('id')).id, kind)
    })
  }

  // A Live Photo's video, for a phone saving the photo back into its library as a Live Photo.
  app.get('/api/assets/:id/paired-video', authed, async (c) => {
    const remote = await fromAfar(c, 'paired-video')
    if (remote) return remote
    const user = c.get('user')
    const asset = visibleAsset(user, c.req.param('id'))
    return sendFile(c, pairedVideoPath(asset, seesAsset(db, viewerOf(db, user), asset) === 'own'), 'video/quicktime', 'inline')
  })

  /** A photo's file as the photo is now: its edit where it has one, in the edit's own format. */
  const sendShown = (c: Context, asset: LoadedAsset, disposition: 'inline' | 'attachment' = 'inline', extra: Record<string, string> = {}) =>
    sendFile(c, asset.shown, asset.shown === asset.path ? asset.mime : mimeFor(asset.shown), disposition, extra, nameShown(asset))

  // The photo as it is now. What it was before an edit is its owner's alone to fetch (`?unedited`):
  // an edit may have cut out the very thing that wasn't to be shared.
  app.get('/api/assets/:id/original', authed, async (c) => {
    const remote = await fromAfar(c, 'original')
    if (remote) return remote
    const user = c.get('user')
    const asset = visibleAsset(user, c.req.param('id'))
    if (c.req.query('unedited') === undefined) return sendShown(c, asset)
    if (seesAsset(db, viewerOf(db, user), asset) !== 'own') throw new HttpError(403, "only a photo's owner can get it as it was before an edit")
    return sendFile(c, asset.path, asset.mime, 'inline')
  })

  /** One of the account's own photos: only its owner edits it, whoever else is shown it. */
  const ownAsset = (c: Context<Env>) => {
    const user = c.get('user')
    const asset = visibleAsset(user, c.req.param('id')!)
    if (seesAsset(db, viewerOf(db, user), asset) !== 'own') throw new HttpError(403, "only a photo's owner can edit it")
    return asset
  }

  app.get('/api/assets/:id/edit', authed, async (c) => c.json(await edits.open(ownAsset(c).id)))

  app.get('/api/assets/:id/edit/source', authed, async (c) => {
    const picture = await edits.source(ownAsset(c).id)
    return c.body(new Uint8Array(picture), 200, { 'content-type': 'image/jpeg', 'cache-control': 'private, no-store' })
  })

  app.put('/api/assets/:id/edit', authed, async (c) => {
    const body = SaveEditRequest.parse(await c.req.json())
    await edits.save(ownAsset(c).id, body.edit, body.base)
    return c.body(null, 204)
  })

  // Between servers (docs/SHARING.md → Between servers): what a domain answers for itself and its
  // accounts, and the requests other servers make, each signed by the server that makes it.
  app.get(federation.wellKnown, (c) => {
    // A link's page in any browser asks where someone's server is, and needs "no such account" too.
    c.header('access-control-allow-origin', '*')
    const answer = fed.wellKnown(c.req.query('user'))
    if (!answer) throw new HttpError(404, c.req.query('user') === undefined ? 'this server has no public address' : 'no such account')
    return c.json(answer, 200, { 'cache-control': 'public, max-age=300' })
  })

  app.get(federation.keys, (c) => {
    const keys = fed.keySet()
    if (!keys) throw new HttpError(404, 'this server has no public address')
    return c.json(keys, 200, { 'cache-control': 'public, max-age=300' })
  })

  // A signature checked can mean a key fetched from wherever it claims to be from: an address that
  // keeps sending ones that don't check out waits, as wrong passwords do.
  const badSignatures = new Limiter(30, 15 * 60_000)
  // Each invitation is a row and a line on someone's screen: a server sending more than this in an
  // hour is asked to wait, which its outbox does.
  const invitesFrom = new Limiter(60, 60 * 60_000)
  const signed = async (c: Context) => {
    if (!fed.enabled()) throw new HttpError(404, 'not found')
    const address = clientAddress(c)
    slowDown(c, badSignatures, address)
    const body = new Uint8Array(await c.req.arrayBuffer())
    try {
      const signer = await fed.verify(c.req.raw, body)
      return { signer, body, json: () => JSON.parse(new TextDecoder().decode(body)) as unknown }
    } catch (err) {
      if (err instanceof HttpError && err.status === 401) badSignatures.fail(address)
      throw err
    }
  }

  app.post(federation.invites, async (c) => {
    const { signer, json } = await signed(c)
    slowDown(c, invitesFrom, signer.server)
    invitesFrom.fail(signer.server)
    await receiveInvite(fed, db, config.dataDir, signer, FederatedInvite.parse(json()))
    return c.body(null, 202)
  })

  app.post(federation.partnerInvites, async (c) => {
    const { signer, json } = await signed(c)
    slowDown(c, invitesFrom, signer.server)
    invitesFrom.fail(signer.server)
    await receivePartnerInvite(fed, db, config.dataDir, signer, FederatedPartnerInvite.parse(json()))
    return c.body(null, 202)
  })

  app.post(federation.pings, async (c) => {
    const { signer, json } = await signed(c)
    receivePing(db, signer, FederatedPing.parse(json()).grants, enqueue)
    return c.body(null, 202)
  })

  app.post(federation.revoked, async (c) => {
    const { signer, json } = await signed(c)
    receiveRevoked(db, config.dataDir, signer, FederatedRevoked.parse(json()).grant)
    return c.body(null, 204)
  })

  // A grant shares an album or a whole library, read at the same paths either way.
  app.post(federation.accept(':id'), async (c) => {
    const { signer, json } = await signed(c)
    const [id, { address }] = [c.req.param('id')!, FederatedAccept.parse(json())]
    if (isPartnerGrant(db, id)) acceptPartnerGrant(db, signer, id, address)
    else acceptGrant(db, signer, id, address)
    return c.body(null, 204)
  })

  app.delete(federation.grant(':id'), async (c) => {
    const { signer } = await signed(c)
    const id = c.req.param('id')!
    if (isPartnerGrant(db, id)) leavePartnerGrant(db, signer, id)
    else leaveGrant(db, library, signer, id, enqueue)
    return c.body(null, 204)
  })

  app.get(federation.feed(':id'), async (c) => {
    const { signer } = await signed(c)
    const [id, cursor] = [c.req.param('id')!, c.req.query('cursor') ?? '0']
    if (isPartnerGrant(db, id)) {
      const grant = signedPartnerGrant(db, signer, id)
      return jsonLines(c, grantFeedFrom(db, id, cursor, (entity, entityId, op) => partnerGrantEvent(db, grant, entity, entityId, op)))
    }
    const grant = grantFor(db, signer, id)
    return jsonLines(c, grantFeedFrom(db, id, cursor, (entity, entityId, op) => grantEvent(db, grant, entity, entityId, op)))
  })

  app.get(federation.asset(':id', ':assetId', ':kind{thumbnail|preview|original|paired-video}' as 'original'), async (c) => {
    const { signer } = await signed(c)
    const [id, assetId] = [c.req.param('id')!, c.req.param('assetId')!]
    const asset = isPartnerGrant(db, id) ? assetForPartnerGrant(db, signedPartnerGrant(db, signer, id), assetId) : assetForGrant(db, grantFor(db, signer, id), assetId)
    if (!asset) throw new HttpError(404, 'no such asset')
    const kind = c.req.param('kind') as RemoteMediaKind
    if (kind === 'thumbnail' || kind === 'preview') return sendDerivative(c, asset.id, kind)
    if (kind === 'paired-video') return sendFile(c, pairedVideoPath(asset, false), 'video/quicktime', 'inline')
    return sendShown(c, asset)
  })

  // Someone who may add to the album sends a photo of theirs, as an account uploads to its own server.
  app.post(federation.uploads(':id'), async (c) => {
    const { signer, json } = await signed(c)
    const body = CreateUploadRequest.parse(json())
    const sizes = body.files.map((f) => f.size)
    await checkDiskRoom(config, sizes)
    const uploader = remoteUploader(db, signer, c.req.param('id')!)
    checkRemoteRoom(db, signer, uploader, sizes)
    return c.json(uploads.create(uploader, body))
  })

  app.put(`${federation.uploads(':id')}/:uploadId/files/:file/parts/:part`, async (c) => {
    const { signer, body } = await signed(c)
    const uploader = remoteUploader(db, signer, c.req.param('id')!)
    await uploads.putPart(uploader, c.req.param('uploadId')!, Number(c.req.param('file')), Number(c.req.param('part')), body)
    return c.body(null, 204)
  })

  app.post(federation.uploadComplete(':id', ':uploadId'), async (c) => {
    const { signer } = await signed(c)
    return c.json({ assetId: await uploads.complete(remoteUploader(db, signer, c.req.param('id')!), c.req.param('uploadId')!) })
  })

  app.delete(federation.contribution(':id', ':assetId'), async (c) => {
    const { signer } = await signed(c)
    takeBack(db, library, signer, c.req.param('id')!, c.req.param('assetId')!, enqueue)
    return c.body(null, 204)
  })

  app.post(federation.linkPreview, async (c) => {
    const { signer, json } = await signed(c)
    const { token, password } = FederatedLink.parse(json())
    return c.json(await joining(c, `server ${signer.server}`, token, (wrong) => linkAlbum(db, joinableLink(db, token, password, wrong))))
  })

  app.post(federation.linkRedeem, async (c) => {
    const { signer, json } = await signed(c)
    const { token, password, address } = FederatedRedeem.parse(json())
    return c.json(await joining(c, `server ${signer.server}`, token, (wrong) => redeemLink(fed, db, signer, token, password, address, wrong)))
  })

  app.all('/federation/*', (c) => c.json({ error: 'not found' }, 404))

  // A link's page (sharing.ts): no account, only the link's secret, its password if it has one,
  // and for adding photos the token of the guest who gave a name.
  const share = (c: Context, opts: { locked?: boolean } = {}): OpenLink => {
    const address = clientAddress(c)
    slowDown(c, linkGuesses, address)
    const link = openLink(db, c.req.param('token')!)
    if (!link) {
      linkGuesses.fail(address)
      throw new HttpError(404, 'this link has been turned off, or never was')
    }
    if (link.expired) throw new HttpError(410, 'this link has expired')
    // An app's image views can't send a header, so its photos' addresses carry the unlock instead.
    const unlock = c.req.header('x-imagery-unlock') ?? c.req.query('unlock') ?? getCookie(c, UNLOCK_COOKIE)
    if (!opts.locked && !isUnlocked(db, link.grant, unlock)) {
      throw new LockedError()
    }
    return link
  }
  const guestToken = (c: Context) => c.req.header('x-imagery-guest') ?? getCookie(c, GUEST_COOKIE)
  const cookiePath = (c: Context) => api.share(c.req.param('token')!)
  const shareCookie = (c: Context, name: string, value: string) =>
    setCookie(c, name, value, {
      httpOnly: true,
      sameSite: 'Lax',
      path: cookiePath(c),
      secure: new URL(c.req.url).protocol === 'https:',
      maxAge: 60 * 60 * 24 * 365,
    })
  const shareGuest = (c: Context, link: OpenLink) => {
    if (link.grant.access !== 'add') throw new HttpError(403, 'this link is for looking only')
    const guest = guestOf(db, link, guestToken(c))
    if (!guest) throw new HttpError(401, 'give your name first')
    return guest
  }
  const guestUploader = (link: OpenLink, guest: Guest): Uploader => ({
    userId: link.owner.id,
    libraryId: link.album.library_id,
    contributor: { albumId: link.album.id, name: guest.name, dir: contributionsDir(link, guest), guest: guest.id },
  })
  const sharedFile = (c: Context, link: OpenLink) => {
    const id = c.req.param('id')!
    if (!linkShows(db, link, id)) throw new HttpError(404, 'no such photo in this album')
    return loadAsset(db, id)!
  }
  // Nothing a link serves runs as a page: a file that claims to be one is shown as text, in a sandbox.
  const SANDBOX = { 'content-security-policy': "sandbox; default-src 'none'" }

  app.get(`${api.share(':token')}`, (c) => {
    const link = share(c)
    return c.json({ ...shareView(db, link, guestOf(db, link, guestToken(c))), joinable: !link.album.hidden && link.grant.allow_download === 1 })
  })

  app.post(`${api.share(':token')}/unlock`, async (c) => {
    const link = share(c, { locked: true })
    const { password } = UnlockShareRequest.parse(await c.req.json())
    const key = `${clientAddress(c)} ${link.grant.id}`
    slowDown(c, linkPasswordFailures, key)
    if (!checkLinkPassword(link.grant, password)) {
      linkPasswordFailures.fail(key)
      throw new HttpError(403, 'that is not the password')
    }
    linkPasswordFailures.clear(key)
    const value = unlockValue(db, link.grant)
    shareCookie(c, UNLOCK_COOKIE, value)
    return c.json({ unlock: value })
  })

  app.post(`${api.share(':token')}/guest`, async (c) => {
    const link = share(c)
    const joined = joinLink(db, link, JoinShareRequest.parse(await c.req.json()).name)
    shareCookie(c, GUEST_COOKIE, joined.token)
    return c.json(joined, 201)
  })

  for (const kind of ['thumbnail', 'preview'] as const) {
    app.get(`${api.share(':token')}/assets/:id/${kind}`, async (c) => sendDerivative(c, sharedFile(c, share(c)).id, kind))
  }

  app.get(`${api.share(':token')}/assets/:id/original`, (c) => {
    const link = share(c)
    const asset = sharedFile(c, link)
    // Videos play from their original, so a link that offers no downloads still streams them.
    if (!link.grant.allow_download && asset.kind !== 'video') throw new HttpError(403, 'this link offers no downloads')
    return sendShown(c, asset, c.req.query('download') !== undefined ? 'attachment' : 'inline', SANDBOX)
  })

  app.get(`${api.share(':token')}/assets/:id/paired-video`, (c) => {
    const asset = sharedFile(c, share(c))
    return sendFile(c, pairedVideoPath(asset, false), 'video/quicktime', 'inline', SANDBOX)
  })

  // The cover as a JPEG for a messenger's preview: some take no WebP, and WhatsApp wants it small.
  app.get(`${api.share(':token')}/cover.jpg`, async (c) => {
    const cover = linkCover(db, share(c))
    if (!cover) throw new HttpError(404, 'the album is empty')
    const cached = join(config.dataDir, 'previews', `${cover.id}-${cover.version}.jpg`)
    if (!existsSync(cached)) {
      const row = db.prepare("SELECT path FROM derivative WHERE asset_id = ? AND kind = 'preview'").get(cover.id) as { path: string } | undefined
      if (!row) throw new HttpError(404, 'no preview yet')
      mkdirSync(join(config.dataDir, 'previews'), { recursive: true })
      await sharp(join(config.dataDir, row.path)).resize(1200, 1200, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 78 }).toFile(`${cached}.tmp`)
      renameSync(`${cached}.tmp`, cached)
    }
    return c.body(await readFile(cached), 200, { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=3600' })
  })

  app.delete(`${api.share(':token')}/assets/:id`, (c) => {
    const link = share(c)
    removeOwn(db, library, link, shareGuest(c, link), c.req.param('id'), enqueue)
    return c.body(null, 204)
  })

  app.post(`${api.share(':token')}/uploads`, async (c) => {
    const link = share(c)
    const guest = shareGuest(c, link)
    const body = CreateUploadRequest.parse(await c.req.json())
    const sizes = body.files.map((f) => f.size)
    await checkDiskRoom(config, sizes)
    checkRoom(db, link, guest, sizes)
    return c.json(uploads.create(guestUploader(link, guest), body))
  })

  app.put(`${api.share(':token')}/uploads/:id/files/:file/parts/:part`, async (c) => {
    const link = share(c)
    const guest = shareGuest(c, link)
    const body = new Uint8Array(await c.req.arrayBuffer())
    await uploads.putPart(guestUploader(link, guest), c.req.param('id'), Number(c.req.param('file')), Number(c.req.param('part')), body)
    return c.body(null, 204)
  })

  app.post(`${api.share(':token')}/uploads/:id/complete`, async (c) => {
    const link = share(c)
    const guest = shareGuest(c, link)
    return c.json({ assetId: await uploads.complete(guestUploader(link, guest), c.req.param('id')) })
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
    // A link's page carries its preview for messengers, which read the page's tags and run none of it.
    app.get('/s/:token', async (c) => {
      const page = await readFile(join(root, 'index.html'), 'utf8')
      const preview = linkPreview(db, c.req.param('token'))
      const forwarded = (name: string) => c.req.header(name)?.split(',')[0]?.trim()
      const here = new URL(c.req.url)
      const origin = publicUrl(db) ?? `${forwarded('x-forwarded-proto') ?? here.protocol.replace(':', '')}://${forwarded('x-forwarded-host') ?? here.host}`
      const url = `${origin}/s/${encodeURIComponent(c.req.param('token'))}`
      const tags = [
        `<meta name="robots" content="noindex, nofollow" />`,
        `<meta property="og:type" content="website" />`,
        `<meta property="og:site_name" content="Imagery" />`,
        `<meta property="og:title" content="${escapeHtml(preview.title)}" />`,
        `<meta property="og:description" content="${escapeHtml(preview.description)}" />`,
        `<meta property="og:url" content="${escapeHtml(url)}" />`,
        ...(preview.image
          ? [
              `<meta property="og:image" content="${escapeHtml(`${origin}${api.share(c.req.param('token'))}/cover.jpg`)}" />`,
              `<meta name="twitter:card" content="summary_large_image" />`,
            ]
          : []),
      ].join('\n    ')
      c.header('x-robots-tag', 'noindex, nofollow')
      return c.html(
        page.replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(preview.title === 'Imagery' ? 'Imagery' : `${preview.title} · Imagery`)}</title>`).replace('</head>', `    ${tags}\n  </head>`),
      )
    })
    app.get('*', async (c) => c.html(await readFile(join(root, 'index.html'), 'utf8')))
  }

  return app
}
