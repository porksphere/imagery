import { api, type GuestUploadResponse, type JoinShareResponse, type SharedAsset, type ShareLink, type ShareView } from '@imagery/contracts'
import { File, Paths } from 'expo-file-system'
import type { ImagePickerAsset } from 'expo-image-picker'
import { useSyncExternalStore } from 'react'
import { database } from '@/core/db'
import { ImageryMedia } from '../../modules/imagery-media'
import { ownLinkByToken, ownTokens } from './share-links'

/**
 * Links to other people's albums opened on this iPhone (docs/SHARING.md → The app with no server):
 * kept under Shared With You in Collections, read from the link's server as a guest each time, and
 * added to from the camera roll where the link lets people add photos. No account is needed.
 */
export interface JoinedLink {
  base: string
  token: string
  name: string | null
  owner: string | null
  count: number | null
  /** The cover, as `<asset id>?v=<version>`. */
  cover: string | null
  access: 'view' | 'add' | null
  guestToken: string | null
  guestName: string | null
  unlock: string | null
  state: 'open' | 'locked' | 'expired' | 'gone'
}

interface Row {
  base: string
  token: string
  name: string | null
  owner: string | null
  count: number | null
  cover: string | null
  access: 'view' | 'add' | null
  guest_token: string | null
  guest_name: string | null
  unlock: string | null
  state: JoinedLink['state']
}

const fromRow = (r: Row): JoinedLink => ({
  base: r.base,
  token: r.token,
  name: r.name,
  owner: r.owner,
  count: r.count,
  cover: r.cover,
  access: r.access,
  guestToken: r.guest_token,
  guestName: r.guest_name,
  unlock: r.unlock,
  state: r.state,
})

const listeners = new Set<() => void>()
let links: JoinedLink[] = []
const views = new Map<string, ShareView>()
let version = 0

function reload() {
  links = database().getAllSync<Row>('SELECT * FROM joined_link ORDER BY added_at DESC').map(fromRow)
  version++
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void) {
  if (version === 0) reload()
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The links opened on this iPhone, the newest first. */
export function useJoinedLinks(): JoinedLink[] {
  return useSyncExternalStore(subscribe, () => links)
}

/** One link and its album as last read, re-rendering as either changes. */
export function useJoinedLink(token: string): { link: JoinedLink | null; view: ShareView | null } {
  useSyncExternalStore(subscribe, () => version)
  return { link: links.find((l) => l.token === token) ?? null, view: views.get(token) ?? null }
}

/** The server and secret in a link someone sent: `https://photos.example.com/s/<token>`. */
export function parseLink(text: string): { base: string; token: string } | null {
  const match = /(https?:\/\/[^\s/]+(?:\/[^\s]*?)?)\/s\/([A-Za-z0-9_-]{8,})/.exec(text.trim())
  return match ? { base: match[1]!.replace(/\/+$/, ''), token: match[2]! } : null
}

export class LinkError extends Error {
  readonly status: number
  readonly passwordRequired: boolean
  constructor(status: number, message: string, passwordRequired = false) {
    super(message)
    this.status = status
    this.passwordRequired = passwordRequired
  }
}

function linkOf(token: string): JoinedLink {
  if (version === 0) reload()
  const link = links.find((l) => l.token === token)
  if (!link) throw new LinkError(404, 'That link is no longer on this iPhone.')
  return link
}

async function call<T>(link: JoinedLink, method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {}
  if (link.guestToken) headers['x-imagery-guest'] = link.guestToken
  if (link.unlock) headers['x-imagery-unlock'] = link.unlock
  if (body !== undefined) headers['content-type'] = 'application/json'
  let response: Response
  try {
    response = await fetch(`${link.base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  } catch {
    throw new LinkError(0, "Couldn't reach the album's server.")
  }
  if (!response.ok) {
    const error = (await response.json().catch(() => ({}))) as { error?: string; passwordRequired?: boolean }
    const message = error.error ? `${error.error.charAt(0).toUpperCase()}${error.error.slice(1)}.` : `The server answered ${response.status}.`
    throw new LinkError(response.status, message, Boolean(error.passwordRequired))
  }
  const text = await response.text()
  return (text ? JSON.parse(text) : undefined) as T
}

const update = (token: string, sql: string, ...values: (string | number | null)[]) => {
  database().runSync(`UPDATE joined_link SET ${sql} WHERE token = ?`, ...values, token)
  reload()
}

/**
 * Keeps a link on this iPhone and reads its album; resolves with its token. One the signed-in
 * account made itself isn't someone else's album to keep: it resolves with that link instead.
 */
export async function addLink(text: string): Promise<{ token: string } | { own: ShareLink }> {
  const parsed = parseLink(text)
  if (!parsed) throw new LinkError(400, "That isn't a link to an Imagery album.")
  const own = await ownLinkByToken(parsed.token)
  if (own) {
    forgetLink(parsed.token)
    return { own }
  }
  database().runSync('INSERT OR IGNORE INTO joined_link (base, token, added_at) VALUES (?, ?, ?)', parsed.base, parsed.token, Date.now())
  reload()
  await refreshLink(parsed.token).catch(() => {})
  return { token: parsed.token }
}

/** Takes the account's own links out of Shared With You, where an earlier build kept them. */
export function forgetOwnLinks(): void {
  const own = ownTokens()
  if (version === 0) reload()
  const kept = links.filter((l) => own.has(l.token))
  if (kept.length === 0) return
  for (const link of kept) database().runSync('DELETE FROM joined_link WHERE token = ?', link.token)
  reload()
}

export function forgetLink(token: string): void {
  database().runSync('DELETE FROM joined_link WHERE token = ?', token)
  views.delete(token)
  reload()
}

/** Reads a link's album again, and notes whether it asks for a password or has ended. */
export async function refreshLink(token: string): Promise<void> {
  const link = linkOf(token)
  try {
    const view = await call<ShareView>(link, 'GET', api.share(token))
    views.set(token, view)
    const cover = view.assets[0] ? `${view.assets[0].id}?v=${view.assets[0].version}` : null
    update(
      token,
      "name = ?, owner = ?, count = ?, cover = ?, access = ?, guest_name = ?, state = 'open'",
      view.name,
      view.owner,
      view.assets.length,
      cover,
      view.access,
      view.guest?.name ?? link.guestName,
    )
  } catch (error) {
    if (!(error instanceof LinkError)) throw error
    views.delete(token)
    if (error.passwordRequired) update(token, "state = 'locked'")
    else if (error.status === 410) update(token, "state = 'expired'")
    else if (error.status === 404) update(token, "state = 'gone'")
    else throw error
  }
}

export async function unlockLink(token: string, password: string): Promise<void> {
  const { unlock } = await call<{ unlock: string }>(linkOf(token), 'POST', `${api.share(token)}/unlock`, { password })
  update(token, 'unlock = ?', unlock)
  await refreshLink(token)
}

/** Gives the name this iPhone adds photos under; the server may number it if another guest has it. */
export async function joinLinkAs(token: string, name: string): Promise<string> {
  const joined = await call<JoinShareResponse>(linkOf(token), 'POST', `${api.share(token)}/guest`, { name })
  update(token, 'guest_token = ?, guest_name = ?', joined.token, joined.guest.name)
  return joined.guest.name
}

export async function removeOwn(token: string, assetId: string): Promise<void> {
  await call<void>(linkOf(token), 'DELETE', `${api.share(token)}/assets/${assetId}`)
  await refreshLink(token)
}

/** A photo's picture from the link's server; a password's unlock rides in the address, as an image view sends no headers. */
export function linkMedia(link: JoinedLink, assetId: string, kind: 'thumbnail' | 'preview' | 'original' | 'paired-video', version?: string, download = false): string {
  const query = [version && `v=${version}`, link.unlock && `unlock=${encodeURIComponent(link.unlock)}`, download && 'download'].filter(Boolean)
  return `${link.base}${api.share(link.token)}/assets/${assetId}/${kind}${query.length ? `?${query.join('&')}` : ''}`
}

/** Saves a photo from the link into this iPhone's photo library, a Live Photo with its video. */
export async function saveToPhotos(link: JoinedLink, asset: SharedAsset): Promise<void> {
  if (!ImageryMedia) throw new Error("This build can't save photos.")
  const created = Date.parse(asset.takenLocal)
  await ImageryMedia.saveToLibrary(
    linkMedia(link, asset.id, 'original', undefined, true),
    asset.kind === 'live' ? linkMedia(link, asset.id, 'paired-video') : null,
    '',
    Number.isNaN(created) ? 0 : created,
    asset.kind === 'video',
  )
}

export interface AddProgress {
  total: number
  done: number
  failed: number
  error: string | null
}

const adding = new Map<string, AddProgress>()
const addListeners = new Set<() => void>()
let addVersion = 0
const announceAdding = () => {
  addVersion++
  addListeners.forEach((listener) => listener())
}

/** How adding photos to a link is going, or null when nothing is going up. */
export function useAdding(token: string): AddProgress | null {
  useSyncExternalStore(
    (listener) => {
      addListeners.add(listener)
      return () => addListeners.delete(listener)
    },
    () => addVersion,
  )
  return adding.get(token) ?? null
}

/** The digest as the server writes checksums: lowercase hex, whichever form the platform gives. */
function hex(digest: string): string {
  if (/^[0-9a-f]{64}$/i.test(digest)) return digest.toLowerCase()
  const binary = atob(digest)
  return Array.from(binary, (ch) => ch.charCodeAt(0).toString(16).padStart(2, '0')).join('')
}

function extension(asset: ImagePickerAsset): string {
  const fromName = asset.fileName?.match(/\.[A-Za-z0-9]+$/)?.[0]
  if (fromName) return fromName
  const fromUri = asset.uri.match(/\.[A-Za-z0-9]+$/)?.[0]
  return fromUri ?? (asset.type === 'video' ? '.mov' : '.jpg')
}

/**
 * Sends photos picked from the camera roll to the link's album, one at a time, through the same
 * part uploads the apps back up with. A Live Photo goes with its video, under its still's name so
 * the server's folder pairs them the same way.
 */
export async function addPhotos(token: string, picked: ImagePickerAsset[]): Promise<void> {
  const progress: AddProgress = { total: picked.length, done: 0, failed: 0, error: null }
  adding.set(token, progress)
  announceAdding()
  for (const asset of picked) {
    try {
      const stem = (asset.fileName ?? `IMG_${Date.now()}${extension(asset)}`).replace(/\.[^.]+$/, '')
      const files: Upload[] = [{ role: 'original', uri: asset.uri, name: `${stem}${extension(asset)}` }]
      if (asset.pairedVideoAsset) files.push({ role: 'paired_video', uri: asset.pairedVideoAsset.uri, name: `${stem}${extension(asset.pairedVideoAsset)}` })
      await sendOne(linkOf(token), files)
      progress.done++
    } catch (error) {
      progress.failed++
      progress.error = error instanceof Error ? error.message : String(error)
    }
    announceAdding()
  }
  await refreshLink(token).catch(() => {})
  if (progress.failed === 0) adding.delete(token)
  announceAdding()
}

export function clearAdding(token: string): void {
  adding.delete(token)
  announceAdding()
}

interface Upload {
  role: 'original' | 'paired_video'
  uri: string
  name: string
}

async function sendOne(link: JoinedLink, files: Upload[]): Promise<void> {
  const described = await Promise.all(
    files.map(async (f) => {
      const file = new File(f.uri)
      return { role: f.role, name: f.name, size: file.size, checksum: hex(await file.digest('SHA-256')) }
    }),
  )
  const created = await call<GuestUploadResponse>(link, 'POST', `${api.share(link.token)}/uploads`, { files: described })
  if (created.status === 'upload') {
    const headers: Record<string, string> = {}
    if (link.guestToken) headers['x-imagery-guest'] = link.guestToken
    if (link.unlock) headers['x-imagery-unlock'] = link.unlock
    for (const [index, f] of files.entries()) {
      const parts = created.files[index]!.parts
      const partUrl = (part: number) => `${link.base}${api.share(link.token)}/uploads/${created.uploadId}/files/${index}/parts/${part}`
      if (parts === 1) {
        await put(new File(f.uri), partUrl(0), headers)
        continue
      }
      // A file larger than a part goes up a part at a time, each copied out to a file of its own.
      const handle = new File(f.uri).open()
      try {
        for (let part = 0; part < parts; part++) {
          handle.offset = part * created.partSize
          const slice = new File(Paths.cache, `link-part-${created.uploadId}-${index}-${part}`)
          if (slice.exists) slice.delete()
          slice.create()
          await slice.write(await handle.readBytes(created.partSize))
          try {
            await put(slice, partUrl(part), headers)
          } finally {
            slice.delete()
          }
        }
      } finally {
        handle.close()
      }
    }
    await call(link, 'POST', `${api.share(link.token)}/uploads/${created.uploadId}/complete`)
  }
  for (const f of files) {
    try {
      new File(f.uri).delete()
    } catch {
      // The picker's copy goes with the app's cache anyway.
    }
  }
}

async function put(file: File, url: string, headers: Record<string, string>): Promise<void> {
  const result = await file.upload(url, { httpMethod: 'PUT', headers })
  if (result.status < 200 || result.status >= 300) {
    let message = `The server answered ${result.status}.`
    try {
      const error = (JSON.parse(result.body) as { error?: string }).error
      if (error) message = `${error.charAt(0).toUpperCase()}${error.slice(1)}.`
    } catch {
      // Not the server's JSON: its status says enough.
    }
    throw new LinkError(result.status, message)
  }
}
