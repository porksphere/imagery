import { z } from 'zod'
import * as c from './index.ts'

interface Route {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete'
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
  { method: 'get', path: c.api.about, summary: 'What this server is and can do: its version, the protocols it speaks, its abilities', response: c.About, public: true },
  { method: 'get', path: c.api.serverInfo, summary: "Where the library is, and its disk's free space (admins only)", response: c.ServerInfo },
  { method: 'get', path: c.api.devices, summary: 'Every phone and browser signed in, with the app each last asked with (admins only)', response: c.DeviceList },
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
  {
    method: 'get',
    path: c.api.searchSuggestions,
    summary: 'What the words typed so far could mean: places, dates, cameras and albums, each with how many photos it holds',
    response: c.SearchSuggestions,
    query: { q: 'The words typed so far; none, for the places with the most photos' },
  },
  { method: 'get', path: c.api.map, summary: 'Where each photo the timeline shows was taken, for a map', response: c.MapPoints },
  { method: 'get', path: c.api.trash, summary: 'Your photos in the trash, the most recently deleted first', response: c.AssetList },
  { method: 'get', path: c.api.albums, summary: 'Your albums, newest change first, and those shared with you', response: c.AlbumList },
  { method: 'get', path: '/api/albums/{id}', summary: 'One album, yours or shared with you, and its photos', response: c.AlbumDetail },
  { method: 'get', path: c.api.people, summary: 'The other accounts on this server, to share an album with, and your own address', response: c.PersonList },
  {
    method: 'put',
    path: '/api/albums/{id}/people/{userId}',
    summary: 'Share your album with someone on this server, or change what they may do',
    request: c.SharePersonRequest,
    response: c.AlbumV1,
  },
  {
    method: 'delete',
    path: '/api/albums/{id}/people/{userId}',
    summary: 'Stop sharing your album with someone, here or on another server, or leave one shared with you; the photos they added leave with them',
    status: 204,
  },
  {
    method: 'post',
    path: '/api/albums/{id}/people',
    summary: 'Share your album with someone by address: an account here, or someone on another server, who is sent an invitation',
    request: c.ShareAddressRequest,
    response: c.AlbumV1,
  },
  {
    method: 'delete',
    path: '/api/albums/{id}/refused',
    summary: 'Dismiss the photos an album from another server refused; they stay in your library',
    status: 204,
  },
  {
    method: 'post',
    path: '/api/invites/{id}/accept',
    summary: 'Accept an album or a library someone on another server shares with you: the album, or the partner grant',
    response: c.AcceptedInvite,
  },
  {
    method: 'post',
    path: '/api/invites/{id}/decline',
    summary: 'Decline an album or a library someone on another server shares with you, with block anything more from them, and with blockServer (admins only) anything more from their server',
    request: c.DeclineInviteRequest,
    status: 204,
  },
  {
    method: 'get',
    path: c.federation.wellKnown,
    summary: "This server's address, library id and where its keys are, for other servers; with ?user= an account's name and address",
    response: c.WellKnown,
    public: true,
    query: { user: 'The part of an address before the @' },
  },
  { method: 'get', path: c.federation.keys, summary: "The keys this server signs with, as a JWK Set", response: c.KeySet, public: true },
  { method: 'post', path: c.federation.invites, summary: 'Between servers, signed: an album shared with an account here', request: c.FederatedInvite, status: 202, public: true },
  {
    method: 'post',
    path: c.federation.partnerInvites,
    summary: 'Between servers, signed: a whole library shared with an account here, read through its grant as an album is',
    request: c.FederatedPartnerInvite,
    status: 202,
    public: true,
  },
  { method: 'post', path: c.federation.pings, summary: "Between servers, signed: these grants' albums or libraries changed", request: c.FederatedPing, status: 202, public: true },
  { method: 'post', path: c.federation.revoked, summary: 'Between servers, signed: the album’s owner took the account out, or stopped sharing their library with it', request: c.FederatedRevoked, status: 204, public: true },
  { method: 'post', path: '/federation/v1/grants/{id}/accept', summary: 'Between servers, signed: the account accepted the album or the library', request: c.FederatedAccept, status: 204, public: true },
  {
    method: 'post',
    path: c.federation.linkPreview,
    summary: "Between servers, signed: what a link's album is, before an account on the sending server joins it. 401 with passwordRequired, 403 with a reason (FederatedLinkRefusal), 410 once it has expired",
    request: c.FederatedLink,
    response: c.FederatedLinkPreview,
    public: true,
  },
  {
    method: 'post',
    path: c.federation.linkRedeem,
    summary: 'Between servers, signed: an account on the sending server joins a link’s album, as someone the album is shared with, already accepted',
    request: c.FederatedRedeem,
    response: c.FederatedJoined,
    public: true,
  },
  { method: 'delete', path: '/federation/v1/grants/{id}', summary: 'Between servers, signed: the account declined the album or the library, or left it', status: 204, public: true },
  {
    method: 'get',
    path: '/federation/v1/grants/{id}/feed',
    summary: "Between servers, signed: the grant's album as JSON Lines, from a cursor, as a device reads its own feed",
    response: c.FeedEvent,
    produces: c.FEED_CONTENT_TYPE,
    public: true,
    query: { cursor: 'The cursor of the last CursorV1 event saved; 0 for everything' },
  },
  {
    method: 'get',
    path: '/federation/v1/grants/{id}/assets/{assetId}/{kind}',
    summary: "Between servers, signed: one of the grant's photos, as thumbnail, preview, original or paired-video",
    produces: 'application/octet-stream',
    public: true,
  },
  {
    method: 'post',
    path: '/federation/v1/grants/{id}/uploads',
    summary:
      "Between servers, signed: the grant's person adds a photo to the album (Can Add Photos), sent in parts as an account's upload is; past the album's limits it is refused with 413 and a FederatedRefusal",
    request: c.CreateUploadRequest,
    response: c.FederatedUpload,
    public: true,
  },
  {
    method: 'put',
    path: '/federation/v1/grants/{id}/uploads/{uploadId}/files/{file}/parts/{part}',
    summary: "Between servers, signed: one part of a file of the person's photo, as raw bytes",
    status: 204,
    public: true,
  },
  {
    method: 'post',
    path: '/federation/v1/grants/{id}/uploads/{uploadId}/complete',
    summary: "Between servers, signed: the person's photo is all sent; it joins the album",
    response: c.FederatedUploaded,
    public: true,
  },
  { method: 'delete', path: '/federation/v1/grants/{id}/assets/{assetId}', summary: 'Between servers, signed: the person takes a photo they added out of the album', status: 204, public: true },
  {
    method: 'post',
    path: '/api/assets/{id}/save',
    summary: "Copy a photo from an album or a partner's library shared with you into your own library",
    response: c.SavedAsset,
  },
  { method: 'get', path: c.api.partners, summary: 'Who you share your library with, and whose libraries are shared with you', response: c.PartnerList },
  {
    method: 'post',
    path: c.api.partners,
    summary: 'Share your library with someone by their address: an account here at once, anyone else by an invitation their server answers',
    request: c.SharePartnerAddressRequest,
    response: c.PartnerV1,
  },
  {
    method: 'put',
    path: '/api/partners/{userId}',
    summary: 'Share your library with someone, from a day on or all of it, or change from when; someone on another server by the id it lists them under',
    request: c.SharePartnerRequest,
    response: c.PartnerV1,
  },
  { method: 'delete', path: '/api/partners/{userId}', summary: 'Stop sharing your library with someone', status: 204 },
  {
    method: 'put',
    path: '/api/partners/{userId}/view',
    summary: "Put a partner's photos in your Photos, or keep them in their library's view",
    request: c.PartnerViewRequest,
    response: c.PartnerV1,
  },
  { method: 'delete', path: '/api/partners/{userId}/view', summary: "Stop seeing someone's library", status: 204 },
  { method: 'get', path: '/api/partners/{userId}/buckets', summary: "A partner's photos by month, as the timeline lists them", response: c.TimelineBuckets },
  {
    method: 'get',
    path: '/api/partners/{userId}/buckets/{month}',
    summary: "One month of a partner's photos",
    response: c.TimelineBucket,
  },
  {
    method: 'get',
    path: c.api.links,
    summary: 'Your share links, the newest first',
    response: c.ShareLinkList,
    query: { album: "Only this album's links" },
  },
  {
    method: 'post',
    path: c.api.links,
    summary: 'Share an album, or a few photos, by a link that lets people look, or look and add photos',
    request: c.CreateLinkRequest,
    response: c.ShareLink,
    status: 201,
  },
  { method: 'patch', path: '/api/links/{id}', summary: "Change what a link allows, or name a few photos' link to make them an album", request: c.UpdateLinkRequest, response: c.ShareLink },
  { method: 'delete', path: '/api/links/{id}', summary: 'Turn a link off at once', status: 204 },
  {
    method: 'post',
    path: c.api.joinPreview,
    summary: "What joining a link someone sent would bring: its album, who shared it and what you may do. A link with a password says only that until it is given",
    request: c.JoinLinkRequest,
    response: c.JoinPreview,
  },
  {
    method: 'post',
    path: c.api.join,
    summary: "Join a link's album, on this server or another, as someone it is shared with: it is among your albums from then on, whatever becomes of the link",
    request: c.JoinLinkRequest,
    response: c.AlbumV1,
  },
  { method: 'get', path: c.api.serverSettings, summary: "The server's settings (admins only)", response: c.ServerSettings },
  { method: 'put', path: c.api.serverSettings, summary: "Change the server's settings (admins only)", request: c.ServerSettings, response: c.ServerSettings },
  {
    method: 'get',
    path: c.api.federationSettings,
    summary: 'Sharing with people on other servers: whether it is on, the key this server signs with, and the servers it shares with or has blocked (admins only)',
    response: c.FederationSettings,
  },
  {
    method: 'put',
    path: c.api.federationSettings,
    summary: 'Turn sharing with other servers on or off; off, nothing is sent or taken, and nothing is lost (admins only)',
    request: c.FederationSwitch,
    response: c.FederationSettings,
  },
  {
    method: 'post',
    path: c.api.blockedServers,
    summary: 'Block a server and its subdomains: what is shared with people on it ends, and what they shared goes, without a word to it (admins only)',
    request: c.BlockServerRequest,
    response: c.FederationSettings,
  },
  { method: 'delete', path: '/api/server/federation/blocked/{host}', summary: 'Let a blocked server in again (admins only)', response: c.FederationSettings },
  {
    method: 'post',
    path: c.api.federationKey,
    summary: "Replace this server's key at once, for a key that may have been copied (admins only)",
    response: c.FederationSettings,
  },
  {
    method: 'get',
    path: '/api/s/{token}',
    summary: "A link's album, as anyone holding it sees it. 401 with passwordRequired when it has a password not yet given; 410 once it has expired",
    response: c.ShareView,
    public: true,
  },
  { method: 'post', path: '/api/s/{token}/unlock', summary: "Give a link's password; the answer's unlock value goes in X-Imagery-Unlock from an app", request: c.UnlockShareRequest, public: true },
  {
    method: 'post',
    path: '/api/s/{token}/guest',
    summary: 'Give a name, to add photos through a link that allows it; the token goes in X-Imagery-Guest from an app',
    request: c.JoinShareRequest,
    response: c.JoinShareResponse,
    status: 201,
    public: true,
  },
  { method: 'get', path: '/api/s/{token}/assets/{id}/thumbnail', summary: "A link's photo, small", produces: 'image/webp', public: true },
  { method: 'get', path: '/api/s/{token}/assets/{id}/preview', summary: "A link's photo, large", produces: 'image/webp', public: true },
  {
    method: 'get',
    path: '/api/s/{token}/assets/{id}/original',
    summary: "A link's original, if it offers downloads (a video's always, to play it); ?download to save it",
    produces: 'application/octet-stream',
    public: true,
  },
  { method: 'delete', path: '/api/s/{token}/assets/{id}', summary: 'A guest takes back a photo they added', status: 204, public: true },
  { method: 'post', path: '/api/s/{token}/uploads', summary: 'A guest starts an upload into the album', request: c.CreateUploadRequest, response: c.GuestUploadResponse, public: true },
  { method: 'put', path: '/api/s/{token}/uploads/{id}/files/{file}/parts/{part}', summary: "Send one part of a guest's upload", binaryBody: true, status: 204, public: true },
  { method: 'post', path: '/api/s/{token}/uploads/{id}/complete', summary: "Finish a guest's upload: it joins the album", response: c.GuestCompleteResponse, public: true },
  { method: 'get', path: c.api.buckets, summary: "The timeline's months and how many photos each holds", response: c.TimelineBuckets },
  { method: 'get', path: '/api/timeline/buckets/{month}', summary: 'One month of the timeline', response: c.TimelineBucket },
  {
    method: 'get',
    path: '/api/timeline/{part}/buckets',
    summary: "A part of the timeline by months, as the timeline is listed: `favorites`, your own, or `videos`",
    response: c.TimelineBuckets,
  },
  { method: 'get', path: '/api/timeline/{part}/buckets/{month}', summary: 'One month of a part of the timeline', response: c.TimelineBucket },
  { method: 'get', path: '/api/assets/{id}', summary: 'One photo, yours or shared with you, as you are shown it', response: c.AssetV1 },
  { method: 'get', path: '/api/assets/{id}/thumbnail', summary: 'A small WebP, for grids', produces: 'image/webp' },
  { method: 'get', path: '/api/assets/{id}/preview', summary: 'A large WebP, for viewing', produces: 'image/webp' },
  {
    method: 'get',
    path: '/api/assets/{id}/original',
    summary: "The photo's file as it is now, its edit where it has one; range requests are supported",
    produces: 'application/octet-stream',
    query: { unedited: "Present, for the photo's owner alone: the original it was edited from" },
  },
  { method: 'get', path: '/api/assets/{id}/paired-video', summary: "A Live Photo's video, for saving it back to a device as a Live Photo", produces: 'video/quicktime' },
  { method: 'get', path: '/api/assets/{id}/edit', summary: 'What the editor opens one of your photos with: the edit it has, where the server drew it', response: c.EditOpened },
  { method: 'get', path: '/api/assets/{id}/edit/source', summary: 'The picture an edit is made from, at a size to work on in a browser', produces: 'image/jpeg' },
  {
    method: 'put',
    path: '/api/assets/{id}/edit',
    summary: "Save what the editor is set to: the server draws it from the photo and files it as the photo's edit",
    request: c.SaveEditRequest,
    status: 204,
  },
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
    info: {
      title: 'Imagery',
      // The protocol, not a release: what a server can do beyond it is in `abilities` (docs/RELEASES.md).
      version: String(c.PROTOCOL),
      description: 'The self-hosted photo library server. See docs/ARCHITECTURE.md.',
      'x-abilities': [...c.ABILITIES],
    },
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
