import {
  type About,
  type AccountList,
  type AlbumDetail,
  type AlbumList,
  type AcceptedInvite,
  type AlbumV1,
  type PartnerList,
  type PartnerV1,
  type PersonAccess,
  type PersonList,
  type SavedAsset,
  type SaveEditRequest,
  api,
  type ApplyOpsResponse,
  type AssetList,
  type AssetV1,
  type MapPoints,
  type PlacesCheckResult,
  type ServerInfo,
  type SearchResults,
  type SearchSuggestions,
  type AuthStatus,
  type CompleteUploadResponse,
  type CreateLinkRequest,
  type CreateUploadRequest,
  type CreateUploadResponse,
  type DeviceList,
  type EditOpened,
  type GuestCompleteResponse,
  type GuestUploadResponse,
  type JoinPreview,
  type JoinShareResponse,
  type ServerSettings,
  type FederationSettings,
  type ShareLink,
  type ShareLinkList,
  type ShareView,
  type UpdateLinkRequest,
  type UploadCheckResponse,
  type LibraryStatus,
  type Op,
  type Session,
  type TimelineBucket,
  type TimelineBuckets,
  type TimelinePart,
  type User,
} from '@imagery/contracts'

export class ApiError extends Error {
  readonly status: number
  /** What the server added beside its message: that a link wants its password, say. */
  readonly detail: Record<string, unknown>
  constructor(status: number, message: string, detail: Record<string, unknown> = {}) {
    super(message)
    this.status = status
    this.detail = detail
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
    const error = (await res.json().catch(() => null)) as ({ error?: string } & Record<string, unknown>) | null
    throw new ApiError(res.status, error?.error ?? res.statusText, error ?? {})
  }
  const text = await res.text()
  return (text === '' ? undefined : JSON.parse(text)) as T
}

export const authStatus = () => call<AuthStatus>('GET', api.authStatus)
export const me = () => call<User>('GET', api.me)
export const setup = (name: string, password: string) => call<Session>('POST', api.setup, { name, password, deviceName: 'Web' })
export const login = (name: string, password: string) => call<Session>('POST', api.login, { name, password, deviceName: 'Web' })
export const logout = () => call<void>('POST', api.logout)
export const buckets = () => call<TimelineBuckets>('GET', api.buckets)
export const bucket = (month: string) => call<TimelineBucket>('GET', api.bucket(month))
export const partBuckets = (part: TimelinePart) => call<TimelineBuckets>('GET', api.partBuckets(part))
export const partBucket = (part: TimelinePart, month: string) => call<TimelineBucket>('GET', api.partBucket(part, month))
export const libraryStatus = () => call<LibraryStatus>('GET', api.libraryStatus)
export const confirmMissing = () => call<void>('POST', api.confirmMissing)
export const scanNow = () => call<void>('POST', api.scan)
export const checkPlaces = () => call<PlacesCheckResult>('POST', api.placesCheck)
export const serverInfo = () => call<ServerInfo>('GET', api.serverInfo)
export const about = () => call<About>('GET', api.about)
export const devices = () => call<DeviceList>('GET', api.devices)
export const accounts = () => call<AccountList>('GET', api.users)
export const createAccount = (name: string, password: string) => call<User>('POST', api.users, { name, password })
export const setAccountPassword = (id: string, password: string) => call<void>('PUT', api.userPassword(id), { password })
export const changePassword = (current: string, password: string) => call<void>('POST', api.myPassword, { current, password })
export const applyOps = (ops: Op[]) => call<ApplyOpsResponse>('POST', api.ops, { ops })
export const albums = () => call<AlbumList>('GET', api.albums)
export const album = (id: string) => call<AlbumDetail>('GET', api.album(id))
export const dismissRefused = (id: string) => call<void>('DELETE', api.albumRefused(id))
export const people = () => call<PersonList>('GET', api.people)
export const sharePerson = (albumId: string, userId: string, access: PersonAccess) => call<AlbumV1>('PUT', api.albumPerson(albumId, userId), { access })
export const shareAddress = (albumId: string, address: string, access: PersonAccess) => call<AlbumV1>('POST', api.albumPeople(albumId), { address, access })
export const acceptInvite = (id: string) => call<AcceptedInvite>('POST', `${api.invite(id)}/accept`)
export const previewJoin = (link: string, password?: string) => call<JoinPreview>('POST', api.joinPreview, { link, password })
export const joinLink = (link: string, password?: string) => call<AlbumV1>('POST', api.join, { link, password })
export const declineInvite = (id: string, block: boolean, blockServer = false) => call<void>('POST', `${api.invite(id)}/decline`, { block, blockServer })
export const unsharePerson = (albumId: string, userId: string) => call<void>('DELETE', api.albumPerson(albumId, userId))
export const saveAsset = (id: string) => call<SavedAsset>('POST', api.saveAsset(id))
export const partners = () => call<PartnerList>('GET', api.partners)
export const sharePartner = (userId: string, since: string | null) => call<PartnerV1>('PUT', api.partner(userId), { since })
export const sharePartnerAddress = (address: string, since: string | null) => call<PartnerV1>('POST', api.partners, { address, since })
export const unsharePartner = (userId: string) => call<void>('DELETE', api.partner(userId))
export const setPartnerView = (userId: string, inPhotos: boolean) => call<PartnerV1>('PUT', api.partnerView(userId), { inPhotos })
export const leavePartner = (userId: string) => call<void>('DELETE', api.partnerView(userId))
export const partnerBuckets = (userId: string) => call<TimelineBuckets>('GET', api.partnerBuckets(userId))
export const partnerBucket = (userId: string, month: string) => call<TimelineBucket>('GET', api.partnerBucket(userId, month))
export const asset = (id: string) => call<AssetV1>('GET', api.asset(id))
export const openEdit = (id: string) => call<EditOpened>('GET', api.edit(id))
export const saveEdit = (id: string, request: SaveEditRequest) => call<void>('PUT', api.edit(id), request)
export const archived = () => call<AssetList>('GET', api.archive)
export const trashed = () => call<AssetList>('GET', api.trash)
export const mapPoints = () => call<MapPoints>('GET', api.map)
export const uploadCheck = (checksums: string[]) => call<UploadCheckResponse>('POST', api.uploadCheck, { checksums })
export const createUpload = (request: CreateUploadRequest) => call<CreateUploadResponse>('POST', api.uploads, request)
export const completeUpload = (uploadId: string) => call<CompleteUploadResponse>('POST', `${api.uploads}/${uploadId}/complete`)
export const links = (albumId?: string) => call<ShareLinkList>('GET', albumId ? `${api.links}?album=${encodeURIComponent(albumId)}` : api.links)
export const createLink = (request: CreateLinkRequest) => call<ShareLink>('POST', api.links, request)
export const updateLink = (id: string, patch: UpdateLinkRequest) => call<ShareLink>('PATCH', api.link(id), patch)
export const revokeLink = (id: string) => call<void>('DELETE', api.link(id))
export const serverSettings = () => call<ServerSettings>('GET', api.serverSettings)
export const saveServerSettings = (settings: ServerSettings) => call<ServerSettings>('PUT', api.serverSettings, settings)
export const federationSettings = () => call<FederationSettings>('GET', api.federationSettings)
export const replaceFederationKey = () => call<FederationSettings>('POST', api.federationKey)
export const setFederationEnabled = (enabled: boolean) => call<FederationSettings>('PUT', api.federationSettings, { enabled })
export const blockServer = (server: string) => call<FederationSettings>('POST', api.blockedServers, { server })
export const unblockServer = (host: string) => call<FederationSettings>('DELETE', `${api.blockedServers}/${encodeURIComponent(host)}`)

/** A link's address: at the server's public address where one is set, else at the address this page was opened at. */
export const linkUrl = (link: ShareLink) => link.url ?? `${location.origin}/s/${link.token}`

/** What a link's page asks of the server, with no account: the link's secret is the only key. */
export const share = {
  view: (token: string) => call<ShareView>('GET', api.share(token)),
  unlock: (token: string, password: string) => call<{ unlock: string }>('POST', `${api.share(token)}/unlock`, { password }),
  join: (token: string, name: string) => call<JoinShareResponse>('POST', `${api.share(token)}/guest`, { name }),
  remove: (token: string, assetId: string) => call<void>('DELETE', `${api.share(token)}/assets/${assetId}`),
  createUpload: (token: string, request: CreateUploadRequest) => call<GuestUploadResponse>('POST', `${api.share(token)}/uploads`, request),
  completeUpload: (token: string, uploadId: string) => call<GuestCompleteResponse>('POST', `${api.share(token)}/uploads/${uploadId}/complete`),
}

export const search = (q: string) => call<SearchResults>('GET', `${api.search}?q=${encodeURIComponent(q)}`)
export const suggestions = (q: string) => call<SearchSuggestions>('GET', `${api.searchSuggestions}?q=${encodeURIComponent(q)}`)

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
