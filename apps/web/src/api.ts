import {
  api,
  type ApplyOpsResponse,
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

export const thumbnailUrl = (id: string, version: string) => `${api.thumbnail(id)}?v=${version}`
export const previewUrl = (id: string, version: string) => `${api.preview(id)}?v=${version}`
export const originalUrl = (id: string) => api.original(id)
