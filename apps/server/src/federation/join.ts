import {
  type AlbumV1,
  FederatedJoined,
  FederatedLinkPreview,
  FederatedLinkRefusal,
  federation,
  type JoinLinkRequest,
  type JoinPreview,
  type User,
} from '@imagery/contracts'
import type { z } from 'zod'
import { HttpError, userById } from '../auth.ts'
import type { Db } from '../db.ts'
import type { JobKind } from '../jobs.ts'
import { albumFor, albumRole, sharePerson, viewerOf } from '../people.ts'
import { openLink } from '../sharing.ts'
import type { Federation } from './federation.ts'
import { joinableLink, linkAlbum, ownAddress } from './home.ts'
import { capped, receiveJoined, remoteAlbumFor } from './member.ts'

/**
 * An account joins the album of a link someone sent it (docs/SHARING.md → Joining from a link): a
 * link here makes it someone the album is shared with, and a link to another server is redeemed
 * there by this server, signed, as an invitation the account has already accepted.
 */

/** A link's server, as everything before `/s/`, and its secret after it. */
export function parseLink(link: string): { base: string; token: string } {
  let url: URL
  try {
    url = new URL(link)
  } catch {
    throw new HttpError(400, 'that isn’t a link')
  }
  const at = /^(.*?)\/s\/([A-Za-z0-9_-]{8,100})\/?$/.exec(url.pathname)
  if (!at || (url.protocol !== 'https:' && url.protocol !== 'http:')) throw new HttpError(400, 'that isn’t a link to an Imagery album')
  return { base: `${url.origin}${at[1]}`, token: at[2]! }
}

/** A secret this server holds is this server's link, whatever address it was copied from. */
const isHere = (db: Db, fed: Federation, base: string, token: string, origin: string) =>
  openLink(db, token) !== null || base === fed.server() || new URL(base).origin === origin

export interface JoinContext {
  fed: Federation
  db: Db
  user: User
  /** The address the account reached this server at, a link copied from which is a link here. */
  origin: string
  wrongPassword: () => void
  enqueue: (kind: JobKind, id: string) => void
}

const locked = (server: string | null): JoinPreview => ({ server, passwordRequired: true, name: null, owner: null, access: null, count: null })

export async function previewJoin(ctx: JoinContext, request: JoinLinkRequest): Promise<JoinPreview> {
  const { fed, db, user } = ctx
  const { base, token } = parseLink(request.link)
  const unlocked = request.password !== undefined
  const here = isHere(db, fed, base, token, ctx.origin)
  try {
    if (here) {
      const link = joinableLink(db, token, request.password, ctx.wrongPassword)
      if (link.owner.id === user.id) throw new HttpError(409, 'this album is yours')
      const preview = linkAlbum(db, link)
      return {
        server: null,
        passwordRequired: link.grant.password_hash !== null,
        name: preview.name,
        owner: { name: preview.from.name },
        access: preview.access,
        count: preview.count,
      }
    }
    const at = await fed.serverAt(base)
    const preview = await ask(ctx, at.server, federation.linkPreview, { token, password: request.password }, FederatedLinkPreview)
    return {
      server: new URL(at.server).host,
      passwordRequired: unlocked,
      name: preview.name,
      owner: { name: preview.from.name, address: preview.from.address },
      access: preview.access,
      count: preview.count,
    }
  } catch (err) {
    if (err instanceof HttpError && err.detail?.passwordRequired && !unlocked) return locked(here ? null : new URL(base).host)
    throw err
  }
}

export async function joinByLink(ctx: JoinContext, request: JoinLinkRequest): Promise<AlbumV1> {
  const { fed, db, user } = ctx
  const { base, token } = parseLink(request.link)
  const viewer = viewerOf(db, user)
  if (isHere(db, fed, base, token, ctx.origin)) {
    const link = joinableLink(db, token, request.password, ctx.wrongPassword)
    if (link.owner.id === user.id) throw new HttpError(409, 'this album is yours')
    const owner = userById(db, link.owner.id)!
    const access = albumRole(db, viewer, link.album.id) === 'add' ? 'add' : link.grant.access
    sharePerson(db, owner, link.album.id, user.id, access, ctx.enqueue)
    return albumFor(db, viewer, link.album.id)!
  }
  const at = await fed.serverAt(base)
  const joined = await ask(ctx, at.server, federation.linkRedeem, { token, password: request.password, address: ownAddress(db, user) }, FederatedJoined)
  const shareId = await receiveJoined(fed, db, user, at, joined)
  ctx.enqueue('pull', shareId)
  return remoteAlbumFor(db, viewer, shareId)!
}

const REFUSALS: Record<NonNullable<FederatedLinkRefusal['reason']>, [number, string]> = {
  locked: [401, 'this link has a password'],
  password: [403, 'that is not the password'],
  photos: [403, 'a link to a few photos can only be looked at'],
  downloads: [403, 'this link doesn’t offer the photos to download, so it can only be looked at'],
}

/**
 * A signed request to the link's server, its refusals told in our own words: what any server says
 * of itself is shown as plain text, and not much of it.
 */
async function ask<T extends z.ZodType>(ctx: JoinContext, server: string, path: string, body: unknown, schema: T): Promise<z.infer<T>> {
  const { fed } = ctx
  const host = new URL(server).host
  let status: number
  let text: string
  try {
    const res = await fed.request(`${server}${path}`, 'POST', body)
    status = res.status
    text = await capped(res, 64 * 1024)
  } catch (err) {
    if (err instanceof HttpError) throw err
    throw new HttpError(502, `${host} didn’t answer`)
  }
  let json: unknown = null
  try {
    json = JSON.parse(text)
  } catch {}
  if (status >= 200 && status < 300) {
    const parsed = schema.safeParse(json)
    if (!parsed.success) throw new HttpError(502, `${host} answered with something Imagery doesn’t read`)
    return parsed.data
  }
  const refusal = FederatedLinkRefusal.safeParse(json)
  const reason = refusal.success ? refusal.data.reason : undefined
  if (reason && REFUSALS[reason][0] === status) {
    if (reason === 'password') ctx.wrongPassword()
    const [code, message] = REFUSALS[reason]
    throw new HttpError(code, message, reason === 'locked' ? { passwordRequired: true } : undefined)
  }
  if (status === 404) throw new HttpError(404, 'this link has been turned off, or never was')
  if (status === 410) throw new HttpError(410, 'this link has expired')
  if (status === 429) throw new HttpError(429, `${host} asks this server to wait; try again in a few minutes`)
  const said = refusal.success ? refusal.data.error.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim().slice(0, 200) : ''
  throw new HttpError(502, said ? `${host} refused: ${said}` : `${host} refused (${status})`)
}
