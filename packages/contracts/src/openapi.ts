import { z } from 'zod'
import * as c from './index.ts'

interface Route {
  method: 'get' | 'post' | 'put'
  path: string
  summary: string
  request?: z.ZodType
  response?: z.ZodType
  /** For a response that isn't JSON: what it is instead. */
  produces?: string
  status?: number
  public?: boolean
  binaryBody?: boolean
  query?: Record<string, string>
}

const routes: Route[] = [
  { method: 'get', path: c.api.authStatus, summary: 'Whether the server still needs its first account', response: c.AuthStatus, public: true },
  { method: 'post', path: c.api.setup, summary: 'Create the first account, which is the admin', request: c.Credentials, response: c.Session, status: 201, public: true },
  { method: 'post', path: c.api.login, summary: 'Sign in', request: c.Credentials, response: c.Session, public: true },
  { method: 'post', path: c.api.logout, summary: 'End this session', status: 204 },
  { method: 'get', path: c.api.me, summary: 'The signed-in account', response: c.User },
  { method: 'get', path: c.api.users, summary: 'Every account, with its photos and signed-in devices (admins only)', response: c.AccountList },
  { method: 'post', path: c.api.users, summary: 'Create an account (admins only)', request: c.Credentials, response: c.User, status: 201 },
  {
    method: 'put',
    path: '/api/users/{id}/password',
    summary: "Set an account's password and sign out its devices (admins only)",
    request: c.NewPassword,
    status: 204,
  },
  {
    method: 'post',
    path: c.api.myPassword,
    summary: 'Change your own password; your other devices are signed out',
    request: c.ChangePassword,
    status: 204,
  },
  { method: 'get', path: c.api.serverInfo, summary: "Where the library is, and its disk's free space (admins only)", response: c.ServerInfo },
  { method: 'post', path: c.api.uploadCheck, summary: 'Which of these checksums the library already holds', request: c.UploadCheckRequest, response: c.UploadCheckResponse },
  { method: 'post', path: c.api.uploads, summary: 'Start an upload, or learn the photo is already there', request: c.CreateUploadRequest, response: c.CreateUploadResponse },
  { method: 'put', path: '/api/uploads/{id}/files/{file}/parts/{part}', summary: 'Send one part of one file', binaryBody: true, status: 204 },
  { method: 'post', path: '/api/uploads/{id}/complete', summary: 'Finish an upload: verify it, file it in the library and index it', response: c.CompleteUploadResponse },
  {
    method: 'get',
    path: c.api.feed,
    summary: 'Every change since a cursor, as JSON Lines, one FeedEvent per line',
    response: c.FeedEvent,
    produces: c.FEED_CONTENT_TYPE,
    query: {
      cursor: 'The cursor of the last CursorV1 event saved; 0 for everything',
      wait: 'Seconds, up to 30, to hold the request while nothing has changed past the cursor; it answers at the first change',
    },
  },
  { method: 'post', path: c.api.ops, summary: 'Apply changes made on a device or the web, albums included', request: c.ApplyOpsRequest, response: c.ApplyOpsResponse },
  { method: 'get', path: c.api.archive, summary: 'Your archived photos, newest first', response: c.AssetList },
  {
    method: 'get',
    path: c.api.search,
    summary: 'Photos and albums matching words: places, cameras, file names, descriptions, months, years, videos, favorites',
    response: c.SearchResults,
    query: { q: 'The words, all of which a photo must match' },
  },
  { method: 'get', path: c.api.map, summary: 'Where each photo the timeline shows was taken, for a map', response: c.MapPoints },
  { method: 'get', path: c.api.trash, summary: 'Your photos in the trash, the most recently deleted first', response: c.AssetList },
  { method: 'get', path: c.api.albums, summary: 'Your albums, newest change first', response: c.AlbumList },
  { method: 'get', path: '/api/albums/{id}', summary: 'One album and its photos', response: c.AlbumDetail },
  { method: 'get', path: c.api.buckets, summary: "The timeline's months and how many photos each holds", response: c.TimelineBuckets },
  { method: 'get', path: '/api/timeline/buckets/{month}', summary: 'One month of the timeline', response: c.TimelineBucket },
  { method: 'get', path: '/api/assets/{id}/thumbnail', summary: 'A small WebP, for grids', produces: 'image/webp' },
  { method: 'get', path: '/api/assets/{id}/preview', summary: 'A large WebP, for viewing', produces: 'image/webp' },
  { method: 'get', path: '/api/assets/{id}/original', summary: 'The original file; range requests are supported', produces: 'application/octet-stream' },
  { method: 'get', path: '/api/assets/{id}/paired-video', summary: "A Live Photo's video, for saving it back to a device as a Live Photo", produces: 'video/quicktime' },
  { method: 'get', path: c.api.libraryStatus, summary: 'Whether the library folder is there, and how processing is going', response: c.LibraryStatus },
  { method: 'post', path: c.api.scan, summary: 'Rescan the library folder (admins only)', status: 202 },
  {
    method: 'post',
    path: c.api.placesCheck,
    summary: 'Look for a newer list of places now, and name photos again by it (admins only)',
    response: c.PlacesCheckResult,
  },
  { method: 'post', path: c.api.confirmMissing, summary: 'Trash the photos a mass disappearance left missing (admins only)', status: 204 },
]

function schema(type: z.ZodType, io: 'input' | 'output'): Record<string, unknown> {
  const { $schema: _, ...rest } = z.toJSONSchema(type, { io, unrepresentable: 'any' }) as Record<string, unknown>
  return rest
}

/** The API as OpenAPI 3.1, for anyone writing a client in another language. Built from the same schemas the server checks. */
export function openapi(): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {}
  for (const r of routes) {
    const params = [...r.path.matchAll(/\{(\w+)\}/g)].map((m) => ({ name: m[1], in: 'path', required: true, schema: { type: 'string' } }))
    for (const [name, description] of Object.entries(r.query ?? {})) params.push({ name, in: 'query', required: false, schema: { type: 'string' }, description } as never)
    const status = String(r.status ?? 200)
    const content = r.response
      ? { [r.produces ?? 'application/json']: { schema: schema(r.response, 'output') } }
      : r.produces
        ? { [r.produces]: { schema: { type: 'string', format: 'binary' } } }
        : undefined
    paths[r.path] ??= {}
    paths[r.path]![r.method] = {
      summary: r.summary,
      ...(params.length ? { parameters: params } : {}),
      ...(r.request ? { requestBody: { required: true, content: { 'application/json': { schema: schema(r.request, 'input') } } } } : {}),
      ...(r.binaryBody ? { requestBody: { required: true, content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } } } : {}),
      ...(r.public ? { security: [] } : {}),
      responses: { [status]: { description: 'OK', ...(content ? { content } : {}) }, default: { description: 'An error, as { "error": string }' } },
    }
  }
  return {
    openapi: '3.1.0',
    info: { title: 'Imagery', version: '0.1.0', description: 'The self-hosted photo library server. See docs/ARCHITECTURE.md.' },
    components: {
      securitySchemes: {
        bearer: { type: 'http', scheme: 'bearer', description: 'The token a sign-in returns' },
        cookie: { type: 'apiKey', in: 'cookie', name: 'imagery_session' },
      },
    },
    security: [{ bearer: [] }, { cookie: [] }],
    paths,
  }
}
