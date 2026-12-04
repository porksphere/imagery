import {
  AlbumList,
  AcceptedInvite,
  AlbumV1,
  api,
  ApplyOpsResponse,
  type AssetV1,
  AuthStatus,
  CompleteUploadResponse,
  type CreateLinkRequest,
  type CreateUploadRequest,
  CreateUploadResponse,
  type Credentials,
  FeedEvent,
  type InviteV1,
  JoinPreview,
  type Op,
  PartnerList,
  PartnerV1,
  type PersonAccess,
  PersonList,
  SavedAsset,
  Session,
  ShareLink,
  ShareLinkList,
  type UpdateLinkRequest,
  UploadCheckResponse,
} from '@imagery/contracts'

export class ServerError extends Error {
  /** 0 when the server couldn't be reached at all. */
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

/**
 * What someone types for their server, as a base URL. A server at home is usually reached by its
 * address on the network and a port, over plain http; anything else is taken to be https.
 */
export function normalizeUrl(input: string): string {
  const trimmed = input.trim().replace(/\/+$/, '')
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  const host = trimmed.split('/')[0]!.replace(/:\d+$/, '')
  const local = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host === 'localhost' || host.endsWith('.local') || !host.includes('.')
  return `${local ? 'http' : 'https'}://${trimmed}`
}

/** The Imagery server's API, as the contracts describe it, every response checked against them. */
export class ServerClient {
  readonly url: string
  readonly token: string | null

  constructor(url: string, token: string | null = null) {
    this.url = url
    this.token = token
  }

  async #request(path: string, init: { method?: string; json?: unknown } = {}): Promise<Response> {
    const headers: Record<string, string> = {}
    if (this.token) headers.authorization = `Bearer ${this.token}`
    if (init.json !== undefined) headers['content-type'] = 'application/json'
    let response: Response
    try {
      response = await fetch(this.url + path, {
        method: init.method ?? (init.json === undefined ? 'GET' : 'POST'),
        headers,
        body: init.json === undefined ? undefined : JSON.stringify(init.json),
      })
    } catch (error) {
      throw new ServerError(`Couldn't reach the server. ${error instanceof Error ? error.message : ''}`.trim(), 0)
    }
    if (!response.ok) {
      let message: string | undefined
      try {
        message = ((await response.json()) as { error?: string }).error
      } catch {}
      throw new ServerError(message ? sentence(message) : `The server answered ${response.status}.`, response.status)
    }
    return response
  }

  async authStatus(): Promise<AuthStatus> {
    return AuthStatus.parse(await (await this.#request(api.authStatus)).json())
  }

  /** Signs in, or on a server with no accounts yet, makes the first one. */
  async signIn(credentials: Credentials, setup: boolean): Promise<Session> {
    const response = await this.#request(setup ? api.setup : api.login, { json: credentials })
    return Session.parse(await response.json())
  }

  async signOut(): Promise<void> {
    await this.#request(api.logout, { method: 'POST' })
  }

  async check(checksums: string[]): Promise<UploadCheckResponse> {
    return UploadCheckResponse.parse(await (await this.#request(api.uploadCheck, { json: { checksums } })).json())
  }

  async create(request: CreateUploadRequest): Promise<CreateUploadResponse> {
    return CreateUploadResponse.parse(await (await this.#request(api.uploads, { json: request })).json())
  }

  partUrl(uploadId: string, file: number, part: number): string {
    return `${this.url}${api.uploads}/${uploadId}/files/${file}/parts/${part}`
  }

  async complete(uploadId: string): Promise<AssetV1> {
    const response = await this.#request(`${api.uploads}/${uploadId}/complete`, { method: 'POST' })
    return CompleteUploadResponse.parse(await response.json()).asset
  }

  /** The account's share links, the newest first; an album's alone when one is named. */
  async links(albumId?: string): Promise<ShareLink[]> {
    const path = albumId ? `${api.links}?album=${encodeURIComponent(albumId)}` : api.links
    return ShareLinkList.parse(await (await this.#request(path)).json()).links
  }

  async createLink(request: CreateLinkRequest): Promise<ShareLink> {
    return ShareLink.parse(await (await this.#request(api.links, { json: request })).json())
  }

  async updateLink(id: string, patch: UpdateLinkRequest): Promise<ShareLink> {
    return ShareLink.parse(await (await this.#request(api.link(id), { method: 'PATCH', json: patch })).json())
  }

  async revokeLink(id: string): Promise<void> {
    await this.#request(api.link(id), { method: 'DELETE' })
  }

  /** The other accounts on the server, the people an album can be shared with, and the account itself with its address. */
  async people(): Promise<PersonList> {
    return PersonList.parse(await (await this.#request(api.people)).json())
  }

  /** Shares an album with someone by their address, on this server or on another. */
  async shareAddress(albumId: string, address: string, access: PersonAccess): Promise<AlbumV1> {
    return AlbumV1.parse(await (await this.#request(api.albumPeople(albumId), { json: { address, access } })).json())
  }

  /** The albums people on other servers want to share, waiting for an answer. */
  async invites(): Promise<InviteV1[]> {
    return AlbumList.parse(await (await this.#request(api.albums)).json()).invites ?? []
  }

  /** Accepts an album or a whole library from someone on another server; it is then shared with the account like any other. */
  async acceptInvite(id: string): Promise<AcceptedInvite> {
    return AcceptedInvite.parse(await (await this.#request(`${api.invite(id)}/accept`, { method: 'POST' })).json())
  }

  /** What joining a link someone sent would bring; a link with a password says only that until it is given. */
  async previewJoin(link: string, password?: string): Promise<JoinPreview> {
    return JoinPreview.parse(await (await this.#request(api.joinPreview, { json: { link, password } })).json())
  }

  /** Joins a link's album, on this server or another, as someone it is shared with. */
  async joinLink(link: string, password?: string): Promise<AlbumV1> {
    return AlbumV1.parse(await (await this.#request(api.join, { json: { link, password } })).json())
  }

  /** Declines an album from someone on another server, with `block` anything more from them, and with `blockServer` from their server. */
  async declineInvite(id: string, block: boolean, blockServer = false): Promise<void> {
    await this.#request(`${api.invite(id)}/decline`, { json: { block, blockServer } })
  }

  /** Dismisses the photos an album from another server refused. */
  async dismissRefused(albumId: string): Promise<void> {
    await this.#request(api.albumRefused(albumId), { method: 'DELETE' })
  }

  /** Shares an album with someone on the server, or changes what they may do in it. */
  async sharePerson(albumId: string, userId: string, access: PersonAccess): Promise<AlbumV1> {
    return AlbumV1.parse(await (await this.#request(api.albumPerson(albumId, userId), { method: 'PUT', json: { access } })).json())
  }

  /** Takes someone out of an album; with the account's own id, leaves an album shared with it. */
  async unsharePerson(albumId: string, userId: string): Promise<void> {
    await this.#request(api.albumPerson(albumId, userId), { method: 'DELETE' })
  }

  /** Who the account shares its library with, and whose libraries are shared with it. */
  async partners(): Promise<PartnerList> {
    return PartnerList.parse(await (await this.#request(api.partners)).json())
  }

  /** Shares the account's whole library with someone, from a day on or (null) all of it. */
  async sharePartner(userId: string, since: string | null): Promise<PartnerV1> {
    return PartnerV1.parse(await (await this.#request(api.partner(userId), { method: 'PUT', json: { since } })).json())
  }

  /** Shares the account's library with an address, on this server or another, where it waits to be accepted. */
  async sharePartnerAddress(address: string, since: string | null): Promise<PartnerV1> {
    return PartnerV1.parse(await (await this.#request(api.partners, { json: { address, since } })).json())
  }

  async unsharePartner(userId: string): Promise<void> {
    await this.#request(api.partner(userId), { method: 'DELETE' })
  }

  /** Puts a partner's photos in the account's Library, or keeps them on their library's own page. */
  async setPartnerView(ownerId: string, inPhotos: boolean): Promise<PartnerV1> {
    return PartnerV1.parse(await (await this.#request(api.partnerView(ownerId), { method: 'PUT', json: { inPhotos } })).json())
  }

  /** Stops seeing a library someone shares with the account. */
  async leavePartner(ownerId: string): Promise<void> {
    await this.#request(api.partnerView(ownerId), { method: 'DELETE' })
  }

  /** Copies a photo seen through a shared album into the account's own library. */
  async saveAsset(assetId: string): Promise<SavedAsset> {
    return SavedAsset.parse(await (await this.#request(api.saveAsset(assetId), { method: 'POST' })).json())
  }

  /** Changes to assets, each applied once however often it is sent (its `opId` says which). */
  async applyOps(ops: Op[]): Promise<ApplyOpsResponse> {
    return ApplyOpsResponse.parse(await (await this.#request(api.ops, { json: { ops } })).json())
  }

  /** The changes since `cursor`; with `wait`, the server holds the read up to that many seconds
   *  while nothing has changed, and answers at the first change. An event of a type this build
   *  doesn't know is a newer server's, and is skipped, as the feed's versioning promises. */
  async feed(cursor: string, wait = 0): Promise<FeedEvent[]> {
    const query = `cursor=${encodeURIComponent(cursor)}${wait > 0 ? `&wait=${wait}` : ''}`
    const text = await (await this.#request(`${api.feed}?${query}`)).text()
    const events: FeedEvent[] = []
    for (const line of text.split('\n')) {
      if (line.trim() === '') continue
      const raw = JSON.parse(line) as { type?: unknown }
      if (typeof raw.type === 'string' && !KNOWN_EVENTS.has(raw.type)) continue
      events.push(FeedEvent.parse(raw))
    }
    return events
  }
}

const KNOWN_EVENTS = new Set<string>(FeedEvent.options.map((option) => option.shape.type.value))

function sentence(message: string): string {
  const capital = message.charAt(0).toUpperCase() + message.slice(1)
  return /[.!?]$/.test(capital) ? capital : `${capital}.`
}
