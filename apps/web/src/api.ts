import {
  type AlbumDetail,
  type AlbumList,
  api,
  type ApplyOpsResponse,
  type AssetList,
  type MapPoints,
  type SearchResults,
  type AuthStatus,
  type LibraryStatus,
  type Op,
  type Session,
  type TimelineBucket,
  type TimelineBuckets,
  type User,
} from '@imagery/contracts'

export class ApiError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!res.ok) {
    const error = (await res.json().catch(() => null)) as { error?: string } | null
    throw new ApiError(res.status, error?.error ?? res.statusText)
  }
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T)
}

export const authStatus = () => call<AuthStatus>('GET', api.authStatus)
export const me = () => call<User>('GET', api.me)
export const setup = (name: string, password: string) => call<Session>('POST', api.setup, { name, password, deviceName: 'Web' })
export const login = (name: string, password: string) => call<Session>('POST', api.login, { name, password, deviceName: 'Web' })
export const logout = () => call<void>('POST', api.logout)
export const buckets = () => call<TimelineBuckets>('GET', api.buckets)
export const bucket = (month: string) => call<TimelineBucket>('GET', api.bucket(month))
export const libraryStatus = () => call<LibraryStatus>('GET', api.libraryStatus)
export const confirmMissing = () => call<void>('POST', api.confirmMissing)
export const applyOps = (ops: Op[]) => call<ApplyOpsResponse>('POST', api.ops, { ops })
export const albums = () => call<AlbumList>('GET', api.albums)
export const album = (id: string) => call<AlbumDetail>('GET', api.album(id))
export const archived = () => call<AssetList>('GET', api.archive)
export const trashed = () => call<AssetList>('GET', api.trash)
export const mapPoints = () => call<MapPoints>('GET', api.map)
export const search = (q: string) => call<SearchResults>('GET', `${api.search}?q=${encodeURIComponent(q)}`)

/** Applies ops and throws the server's reason if it refused one. */
export async function change(ops: Op[]): Promise<void> {
  const { results } = await applyOps(ops)
  const refused = results.find((r) => r.status === 'rejected')
  if (refused) throw new Error(refused.error ?? 'The server refused the change.')
}

/**
 * A random UUID. Not crypto.randomUUID(): a browser has that only in a secure context, and the web
 * app is as often opened over plain http on the home network; getRandomValues is everywhere.
 */
export function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6]! & 0x0f) | 0x40
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export const thumbnailUrl = (id: string, version: string) => `${api.thumbnail(id)}?v=${version}`
export const previewUrl = (id: string, version: string) => `${api.preview(id)}?v=${version}`
export const originalUrl = (id: string) => api.original(id)
