import {
  type AlbumList,
  api,
  type ApplyOpsResponse,
  type CompleteUploadResponse,
  type CreateUploadRequest,
  type CreateUploadResponse,
  type Op,
  type UploadCheckResponse,
  type User,
} from '@imagery/contracts'

/** The parts of Imagery's API an import uses: the ones a phone backing up and a browser uploading use. */
export interface ImageryClient {
  me(): Promise<User>
  check(checksums: string[]): Promise<UploadCheckResponse>
  createUpload(request: CreateUploadRequest): Promise<CreateUploadResponse>
  putPart(uploadId: string, file: number, part: number, body: Blob | Uint8Array): Promise<void>
  completeUpload(uploadId: string): Promise<CompleteUploadResponse>
  ops(ops: Op[]): Promise<ApplyOpsResponse>
  albums(): Promise<AlbumList>
}

export class ApiError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export interface HttpClientOptions {
  /** The server's address; none for the page's own. */
  base?: string
  headers?: Record<string, string>
  fetch?: (input: string, init: RequestInit) => Promise<Response>
}

export function httpClient(options: HttpClientOptions = {}): ImageryClient {
  const base = options.base?.replace(/\/$/, '') ?? ''
  const send = options.fetch ?? ((input: string, init: RequestInit) => fetch(input, init))
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const raw = body instanceof Blob || body instanceof Uint8Array
    const res = await send(`${base}${path}`, {
      method,
      credentials: 'same-origin',
      headers: { ...options.headers, ...(body !== undefined && !raw && { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : raw ? (body as RequestInit['body']) : JSON.stringify(body),
    })
    if (!res.ok) {
      const error = (await res.json().catch(() => null)) as { error?: string } | null
      throw new ApiError(res.status, error?.error ?? res.statusText)
    }
    const text = await res.text()
    return (text === '' ? undefined : JSON.parse(text)) as T
  }
  return {
    me: () => call('GET', api.me),
    check: (checksums) => call('POST', api.uploadCheck, { checksums }),
    createUpload: (request) => call('POST', api.uploads, request),
    putPart: (uploadId, file, part, body) => call('PUT', `${api.uploads}/${uploadId}/files/${file}/parts/${part}`, body),
    completeUpload: (uploadId) => call('POST', `${api.uploads}/${uploadId}/complete`),
    ops: (ops) => call('POST', api.ops, { ops }),
    albums: () => call('GET', api.albums),
  }
}
