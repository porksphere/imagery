import { z } from 'zod'

export const Checksum = z.string().regex(/^[0-9a-f]{64}$/)

export const AssetKind = z.enum(['photo', 'video', 'live'])
export type AssetKind = z.infer<typeof AssetKind>

export const DatePrecision = z.enum(['exact', 'day', 'month', 'year'])
export type DatePrecision = z.infer<typeof DatePrecision>

/** Where a photo was taken, in words, named offline from GeoNames: the nearest town when one is
 *  close, its region and its country. */
export const PlaceV1 = z.object({
  city: z.string().nullable(),
  /** The part of a city, where one is close by ("Shibuya" in Tokyo). */
  area: z.string().nullable().optional(),
  region: z.string().nullable(),
  country: z.string(),
})
export type PlaceV1 = z.infer<typeof PlaceV1>

export const AssetV1 = z.object({
  id: z.string(),
  libraryId: z.string(),
  kind: AssetKind,
  checksum: Checksum,
  /**
   * Every checksum the original has had, oldest first, and its edit's last: the bytes a device may
   * hold of this photo, so its copy from before something saved over the file still matches, and so
   * does the edit saved to it.
   */
  checksums: z.array(Checksum),
  mime: z.string(),
  /** The wall-clock time where the photo was taken, `YYYY-MM-DDTHH:mm:ss`. */
  takenLocal: z.string(),
  /** Minutes east of UTC at the place it was taken, when known. */
  takenOffset: z.number().int().nullable(),
  takenPrecision: DatePrecision,
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  durationMs: z.number().int().nullable(),
  thumbhash: z.string().nullable(),
  favorite: z.boolean(),
  archived: z.boolean(),
  rating: z.number().int().nullable(),
  description: z.string().nullable(),
  deletedAt: z.number().int().nullable(),
  /** The original's path from the library root. */
  path: z.string(),
  updatedAt: z.number().int(),
  /** Where it was taken, in degrees, when it says. Absent from a server older than the map. */
  latitude: z.number().nullable().optional(),
  longitude: z.number().nullable().optional(),
  place: PlaceV1.nullable().optional(),
  /** The camera, as its make and model name it ("Apple iPhone 15 Pro"). */
  camera: z.string().nullable().optional(),
  /**
   * Shown as an edit of its original, which is kept: its pictures and its file are the edit's, the
   * original is its owner's to fetch, and reverting takes the edit off. Absent from a server older
   * than edits.
   */
  edited: z.boolean().optional(),
  /**
   * What its pictures are drawn from, to keep one by: it changes when the photo is edited or
   * reverted, which its checksum doesn't. Absent from a server older than edits.
   */
  version: z.string().optional(),
  /**
   * Added to a shared album by someone else, and kept out of Photos: it shows in its albums only.
   * Absent from a server older than share links.
   */
  albumOnly: z.boolean().optional(),
  /**
   * Someone else's photo, seen through an album shared between you: never counted as backed up, and
   * shown with none of its owner's own marks (favorite, rating, archive, folder).
   */
  shared: z.boolean().optional(),
  /**
   * A partner's photo, from the whole of their library shared with you: in their library's view, and
   * in your Photos only where you chose (then `albumOnly` is false).
   */
  partner: z.boolean().optional(),
})
export type AssetV1 = z.infer<typeof AssetV1>

/** Someone an album can be shared with: an account on this server, or on another (docs/SHARING.md). */
export const Person = z.object({
  id: z.string(),
  name: z.string(),
  /** `name@domain`, found through that domain's `.well-known`; null on a server with no public address. */
  address: z.string().nullable(),
})
export type Person = z.infer<typeof Person>

/** What a person an album is shared with may do: look, or look and add photos. */
export const PersonAccess = z.enum(['view', 'add'])
export type PersonAccess = z.infer<typeof PersonAccess>

export const AlbumMember = Person.extend({
  access: PersonAccess,
  /** Someone on another server who hasn't accepted the album yet. */
  pending: z.boolean().optional(),
})
export type AlbumMember = z.infer<typeof AlbumMember>

/** An album of Imagery's own (docs/LIBRARY.md: a readable file under `.imagery/albums`). */
export const AlbumV1 = z.object({
  id: z.string(),
  libraryId: z.string(),
  name: z.string(),
  /** Its photos, in the order they were added. A photo in the trash stays listed until it is gone. */
  assetIds: z.array(z.string()),
  /** The photo chosen to stand for it; null for its newest. */
  coverId: z.string().nullable(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  /** Whose album it is, on an album someone shared with you; absent on your own. */
  owner: Person.optional(),
  /** What you may do in an album someone shared with you; absent on your own. */
  access: PersonAccess.optional(),
  /** Who your album is shared with; absent on someone else's. */
  sharedWith: z.array(AlbumMember).optional(),
  /** Who added a photo, by its id, where that was someone other than the album's owner. */
  addedBy: z.record(z.string(), z.string()).optional(),
  /**
   * On an album from another server: photos you added that its server refused for good, how many
   * and why the last one was, until you dismiss them. They are still in your library.
   */
  refused: z.object({ count: z.number().int(), reason: z.string(), at: z.number().int() }).optional(),
})
export type AlbumV1 = z.infer<typeof AlbumV1>

/**
 * An album someone on another server shares with you, before you accept it (docs/SHARING.md →
 * Between servers). Accepted, it is an album shared with you like any other.
 */
export const InviteV1 = z.object({
  id: z.string(),
  name: z.string(),
  owner: Person,
  access: PersonAccess,
  createdAt: z.number().int(),
  /** The host of the server it came from, which an admin can block along with everyone on it. */
  server: z.string().optional(),
  /**
   * `library` for someone's whole library rather than an album (docs/SHARING.md → Partners between
   * servers), whose name is then its owner's. Absent for an album.
   */
  kind: z.enum(['album', 'library']).optional(),
})
export type InviteV1 = z.infer<typeof InviteV1>

/** A day, as a photo's own date is written: `2026-12-03`. */
export const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

/**
 * A whole library shared with someone (docs/SHARING.md → Partners): yours with them, or theirs with
 * you, on this server or between two. Their archive, their trash and what guests added to their
 * albums stay theirs.
 */
export const PartnerV1 = z.object({
  /** The grant's id: the shared library's and the partner's, together. */
  id: z.string(),
  /** Who is on the other side: the one you share with, or the one sharing with you. */
  person: Person,
  /** Whose library it shares. */
  library: z.enum(['yours', 'theirs']),
  libraryId: z.string(),
  /** Only photos taken on or after this day, or all of them. */
  since: Day.nullable(),
  /** Theirs: whether their photos are in your Photos too, which is yours to choose. */
  inPhotos: z.boolean(),
  /** Yours, with someone on another server who hasn't accepted it yet. */
  pending: z.boolean().optional(),
})
export type PartnerV1 = z.infer<typeof PartnerV1>

export const FeedEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('AssetV1'), data: AssetV1 }),
  z.object({ type: z.literal('AssetDeleteV1'), data: z.object({ id: z.string() }) }),
  z.object({ type: z.literal('AlbumV1'), data: AlbumV1 }),
  z.object({ type: z.literal('AlbumDeleteV1'), data: z.object({ id: z.string() }) }),
  z.object({ type: z.literal('PartnerV1'), data: PartnerV1 }),
  z.object({ type: z.literal('PartnerDeleteV1'), data: z.object({ id: z.string() }) }),
  z.object({ type: z.literal('InviteV1'), data: InviteV1 }),
  z.object({ type: z.literal('InviteDeleteV1'), data: z.object({ id: z.string() }) }),
  z.object({ type: z.literal('CursorV1'), cursor: z.string(), done: z.boolean() }),
  /** The cursor is older than what the server still keeps: drop the server's copy and sync from 0. */
  z.object({ type: z.literal('ResetRequiredV1') }),
])
export type FeedEvent = z.infer<typeof FeedEvent>

export const FEED_CONTENT_TYPE = 'application/jsonl'

/**
 * One line of a feed, read by a side that may be older than the one that wrote it. An event of a
 * type this build doesn't know, or one it knows carrying a value added since, is `null`: skipped,
 * and for the reader to remember, since a newer build of it would have read it (docs/RELEASES.md →
 * What a newer build wrote). Only a line that is no event at all throws.
 */
export function readFeedLine(line: string): FeedEvent | null {
  const raw: unknown = JSON.parse(line)
  const read = FeedEvent.safeParse(raw)
  if (read.success) return read.data
  if (typeof raw === 'object' && raw !== null && typeof (raw as { type?: unknown }).type === 'string') return null
  throw new Error('a feed sent a line that is not an event')
}

export const User = z.object({
  id: z.string(),
  name: z.string(),
  folder: z.string(),
  isAdmin: z.boolean(),
})
export type User = z.infer<typeof User>

export const Credentials = z.object({
  name: z.string().trim().min(1).max(64),
  password: z.string().min(8).max(256),
  deviceName: z.string().max(128).optional(),
})
export type Credentials = z.infer<typeof Credentials>

export const Session = z.object({ token: z.string(), user: User })
export type Session = z.infer<typeof Session>

export const AuthStatus = z.object({ setupNeeded: z.boolean() })
export type AuthStatus = z.infer<typeof AuthStatus>

export const UploadCheckRequest = z.object({ checksums: z.array(Checksum).min(1).max(1000) })
export type UploadCheckRequest = z.infer<typeof UploadCheckRequest>

export const UploadCheckStatus = z.enum(['missing', 'present', 'trashed', 'tombstoned'])
export type UploadCheckStatus = z.infer<typeof UploadCheckStatus>

export const UploadCheckResponse = z.object({
  results: z.array(
    z.object({
      checksum: Checksum,
      status: UploadCheckStatus,
      assetId: z.string().nullable(),
      /** The photo has an edit already, so one offered for it would take that one's place. */
      edited: z.boolean().optional(),
    }),
  ),
})
export type UploadCheckResponse = z.infer<typeof UploadCheckResponse>

export const UploadFileRole = z.enum(['original', 'paired_video', 'rendition', 'adjustments'])
export type UploadFileRole = z.infer<typeof UploadFileRole>

export const CreateUploadRequest = z.object({
  files: z
    .array(
      z.object({
        role: UploadFileRole,
        name: z.string().min(1).max(255),
        size: z.number().int().nonnegative(),
        checksum: Checksum,
      }),
    )
    .min(1)
    .max(4)
    .refine((files) => files[0]?.role === 'original', 'the first file is the original')
    .refine(
      (files) => new Set(files.map((f) => f.role)).size === files.length,
      'each role appears once',
    ),
  /** The device's own capture time, used only when the file carries no date. Milliseconds UTC. */
  takenAt: z.number().int().optional(),
  takenOffset: z.number().int().optional(),
  /**
   * The file's own modification time, as a browser or a folder knows it: used only when neither the
   * file nor its name carries a date, as the scanner uses a file's. Milliseconds UTC, and the
   * uploader's UTC offset in minutes then.
   */
  modifiedAt: z.number().int().optional(),
  modifiedOffset: z.number().int().optional(),
  deviceName: z.string().max(128).optional(),
})
export type CreateUploadRequest = z.infer<typeof CreateUploadRequest>

export const CreateUploadResponse = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('upload'),
    uploadId: z.string(),
    partSize: z.number().int(),
    /** The files to send, by their place in the request: all of them, or for a photo already in the library only the edit it lacks. */
    files: z.array(z.object({ index: z.number().int(), parts: z.number().int() })),
  }),
  z.object({ status: z.literal('present'), asset: AssetV1 }),
])
export type CreateUploadResponse = z.infer<typeof CreateUploadResponse>

export const CompleteUploadResponse = z.object({ asset: AssetV1 })
export type CompleteUploadResponse = z.infer<typeof CompleteUploadResponse>

export const TimelineBuckets = z.object({
  buckets: z.array(z.object({ month: z.string(), count: z.number().int() })),
})
export type TimelineBuckets = z.infer<typeof TimelineBuckets>

/** A part of the timeline listed on its own, by months as the timeline is: the account's favorites, or the videos. */
export const TimelinePart = z.enum(['favorites', 'videos'])
export type TimelinePart = z.infer<typeof TimelinePart>

/** One month of the timeline, as parallel arrays to keep a large month small on the wire. */
export const TimelineBucket = z.object({
  month: z.string(),
  ids: z.array(z.string()),
  ratios: z.array(z.number()),
  thumbhashes: z.array(z.string().nullable()),
  kinds: z.array(AssetKind),
  durations: z.array(z.number().int().nullable()),
  takenLocal: z.array(z.string()),
  versions: z.array(z.string()),
  favorites: z.array(z.boolean()),
  /** Whose each photo is where it isn't yours (a partner's name, else null): only in a month that holds one. */
  sharedBy: z.array(z.string().nullable()).optional(),
})
export type TimelineBucket = z.infer<typeof TimelineBucket>

const OpBase = { opId: z.string().min(8).max(64), assetId: z.string() }
/** An album's id is the device's to choose, so an album made offline can be added to at once. */
const AlbumOpBase = { opId: z.string().min(8).max(64), albumId: z.string().regex(/^[0-9A-Za-z-]{8,64}$/) }
export const AlbumName = z.string().trim().min(1).max(120)
const AlbumAssets = z.array(z.string()).min(1).max(500)

/** A change made on a device or the web, sent once and applied once however often it is retried. */
export const Op = z.discriminatedUnion('type', [
  z.object({ type: z.literal('SetFavorite'), ...OpBase, value: z.boolean() }),
  z.object({ type: z.literal('SetArchived'), ...OpBase, value: z.boolean() }),
  /** Deletes the photo into the library's trash, where it stays 30 days, or puts it back. */
  z.object({ type: z.literal('SetTrashed'), ...OpBase, value: z.boolean() }),
  /** Deletes a photo in the trash for good, before its 30 days are up: its files go, and its
   *  checksum is kept so a phone that still has it doesn't upload it again. */
  z.object({ type: z.literal('DeleteForever'), ...OpBase }),
  /** Takes a photo's edit off it: the edited copy goes to the trash for its 30 days, and the photo is its original again. */
  z.object({ type: z.literal('RevertToOriginal'), ...OpBase }),
  z.object({ type: z.literal('SetRating'), ...OpBase, value: z.number().int().min(0).max(5).nullable() }),
  z.object({ type: z.literal('SetDescription'), ...OpBase, value: z.string().max(4000).nullable() }),
  z.object({
    type: z.literal('SetTakenDate'),
    ...OpBase,
    local: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/),
    offset: z.number().int().min(-14 * 60).max(14 * 60).nullable(),
  }),
  z.object({ type: z.literal('CreateAlbum'), ...AlbumOpBase, name: AlbumName }),
  z.object({ type: z.literal('RenameAlbum'), ...AlbumOpBase, name: AlbumName }),
  /** The album goes; its photos stay in the library. */
  z.object({ type: z.literal('DeleteAlbum'), ...AlbumOpBase }),
  /** Adding and removing are sets, so two devices' edits made apart come together in any order. */
  z.object({ type: z.literal('AddToAlbum'), ...AlbumOpBase, assetIds: AlbumAssets }),
  z.object({ type: z.literal('RemoveFromAlbum'), ...AlbumOpBase, assetIds: AlbumAssets }),
  z.object({ type: z.literal('SetAlbumCover'), ...AlbumOpBase, assetId: z.string().nullable() }),
])
export type Op = z.infer<typeof Op>
export type AlbumOp = Extract<Op, { albumId: string }>
export type AssetOp = Exclude<Op, AlbumOp>

export function isAlbumOp(op: Op): op is AlbumOp {
  return 'albumId' in op
}

/** Every photo the timeline shows that says where it was taken, newest first, as columns: what the
 *  web's map needs to place and draw each one. */
export const MapPoints = z.object({
  ids: z.array(z.string()),
  latitudes: z.array(z.number()),
  longitudes: z.array(z.number()),
  versions: z.array(z.string()),
  ratios: z.array(z.number()),
  thumbhashes: z.array(z.string().nullable()),
  kinds: z.array(AssetKind),
  durations: z.array(z.number().int().nullable()),
  takenLocal: z.array(z.string()),
  favorites: z.array(z.boolean()),
  /** As a timeline month's: whose each photo is where it isn't yours, only when any isn't. */
  sharedBy: z.array(z.string().nullable()).optional(),
})
export type MapPoints = z.infer<typeof MapPoints>

/** Photos the timeline leaves out: those archived, newest first, or those in the trash, the most
 *  recently deleted first. */
export const AssetList = z.object({ assets: z.array(AssetV1) })
export type AssetList = z.infer<typeof AssetList>

/** An album as a list shows it: its name, how many photos, and the one on its card. */
export const AlbumSummary = z.object({
  id: z.string(),
  name: z.string(),
  count: z.number().int(),
  coverId: z.string().nullable(),
  updatedAt: z.number().int(),
  /** Whose it is, on an album shared with you. */
  owner: z.string().optional(),
  /** What you may do in an album shared with you. */
  access: PersonAccess.optional(),
  /** How many people your album is shared with. */
  people: z.number().int().optional(),
})
export type AlbumSummary = z.infer<typeof AlbumSummary>

export const AlbumList = z.object({
  albums: z.array(AlbumSummary),
  /** Albums other accounts have shared with you. Absent from an older server. */
  shared: z.array(AlbumSummary).optional(),
  /** Albums people on other servers want to share with you, waiting for an answer. */
  invites: z.array(InviteV1).optional(),
})
export type AlbumList = z.infer<typeof AlbumList>

/** What a search found: the photos, newest first, and the albums whose names match. */
export const SearchResults = z.object({
  assets: z.array(AssetV1),
  /** How many photos matched, of which `assets` holds the newest. */
  total: z.number().int(),
  albums: z.array(AlbumSummary),
})
export type SearchResults = z.infer<typeof SearchResults>

/** One thing the words typed so far could mean, and the search that opens it. */
export const SearchSuggestion = z.object({
  /** What it reads as: "Lisbon", "Apple iPhone 15 Pro", "June 2024". */
  title: z.string(),
  /** A town's region and country, a region's country. */
  subtitle: z.string().optional(),
  q: z.string(),
  /** How many photos it holds. */
  count: z.number().int(),
})
export type SearchSuggestion = z.infer<typeof SearchSuggestion>

/**
 * What a search box offers for the words typed so far, each with how many photos it holds. Before
 * anything is typed: the places with the most photos, and nothing else.
 */
export const SearchSuggestions = z.object({
  /** How many photos match the words as typed. */
  photos: z.number().int(),
  places: z.array(SearchSuggestion),
  dates: z.array(SearchSuggestion),
  cameras: z.array(SearchSuggestion),
  albums: z.array(AlbumSummary),
})
export type SearchSuggestions = z.infer<typeof SearchSuggestions>

/** An album and its photos, newest first, as the timeline lists them. */
export const AlbumDetail = z.object({ album: AlbumV1, assets: z.array(AssetV1) })
export type AlbumDetail = z.infer<typeof AlbumDetail>

export const ApplyOpsRequest = z.object({ ops: z.array(Op).min(1).max(500) })
export type ApplyOpsRequest = z.infer<typeof ApplyOpsRequest>

/** The request as a server reads it: a change a newer app sends that this server doesn't know is
 *  refused alone, with the others in its request applied. */
export const ApplyOpsRequestRead = z.object({ ops: z.array(z.unknown()).min(1).max(500) })

export const OpStatus = z.enum(['applied', 'duplicate', 'rejected'])
export type OpStatus = z.infer<typeof OpStatus>

export const ApplyOpsResponse = z.object({
  results: z.array(z.object({ opId: z.string(), status: OpStatus, error: z.string().optional() })),
})
export type ApplyOpsResponse = z.infer<typeof ApplyOpsResponse>

export const LibraryState = z.enum(['online', 'offline', 'needs_confirmation'])
export type LibraryState = z.infer<typeof LibraryState>

/** The list of places photos are named by (packages/places): its version, when the server last
 *  looked for a newer one, and why that failed if it did. */
export const PlacesStatus = z.object({
  version: z.string().nullable(),
  checkedAt: z.number().int().nullable(),
  error: z.string().nullable(),
})
export type PlacesStatus = z.infer<typeof PlacesStatus>

export const PlacesCheckResult = z.object({
  /** A newer list was downloaded. */
  newer: z.boolean(),
  version: z.string().nullable(),
  /** How many photos it named differently. */
  renamed: z.number().int(),
})
export type PlacesCheckResult = z.infer<typeof PlacesCheckResult>

export const PersonList = z.object({
  people: z.array(Person),
  /** The account asking, with the address people on other servers share with it at. */
  you: Person.optional(),
})
export type PersonList = z.infer<typeof PersonList>

export const SharePersonRequest = z.object({ access: PersonAccess })
export type SharePersonRequest = z.infer<typeof SharePersonRequest>

/** `name@domain`: an account on this server or on another. */
export const Address = z
  .string()
  .trim()
  .toLowerCase()
  .max(320)
  .regex(/^[^@\s/]+@[a-z0-9.-]+(:\d{1,5})?$/, 'an address looks like name@photos.example.com')
export type Address = z.infer<typeof Address>

/** Shares your album with someone by their address, here or on another server. */
export const ShareAddressRequest = z.object({ address: Address, access: PersonAccess })
export type ShareAddressRequest = z.infer<typeof ShareAddressRequest>

/**
 * Declines an album someone on another server wants to share, and with `block` anything more from
 * them; with `blockServer`, an admin's, anything more from anyone on their server.
 */
export const DeclineInviteRequest = z.object({ block: z.boolean().default(false), blockServer: z.boolean().default(false) })
export type DeclineInviteRequest = z.infer<typeof DeclineInviteRequest>

/** A partner's library as you see it, with what it holds for a card: how many photos, and the newest. */
export const PartnerLibrary = PartnerV1.extend({ count: z.number().int(), coverId: z.string().nullable() })
export type PartnerLibrary = z.infer<typeof PartnerLibrary>

/** Who you share your library with, and who shares theirs with you. */
export const PartnerList = z.object({ yours: z.array(PartnerV1), theirs: z.array(PartnerLibrary) })
export type PartnerList = z.infer<typeof PartnerList>

/** Shares your library with someone, or changes from when. */
export const SharePartnerRequest = z.object({ since: Day.nullable() })
export type SharePartnerRequest = z.infer<typeof SharePartnerRequest>

/** Shares your library with someone by their address, here or on another server. */
export const SharePartnerAddressRequest = z.object({ address: Address, since: Day.nullable() })
export type SharePartnerAddressRequest = z.infer<typeof SharePartnerAddressRequest>

/** Puts a partner's photos in your Photos, or keeps them in their library's view. */
export const PartnerViewRequest = z.object({ inPhotos: z.boolean() })
export type PartnerViewRequest = z.infer<typeof PartnerViewRequest>

/** What an accepted invitation became: an album shared with you, or a partner's library. */
export const AcceptedInvite = z.union([AlbumV1, PartnerV1])
export type AcceptedInvite = z.infer<typeof AcceptedInvite>

/** A photo saved from a shared album into your library: the copy that is yours. */
export const SavedAsset = z.object({ assetId: z.string(), already: z.boolean() })
export type SavedAsset = z.infer<typeof SavedAsset>

/**
 * What an editor's controls are set to (packages/edit, which draws it). A name in `adjust` keeps
 * its meaning for good, and a new adjustment is a new name; the server brings what it is sent
 * into its ranges, and leaves out a name it doesn't know.
 */
export const PhotoEdit = z.object({
  /** Each adjustment by name, -100 to 100; absent at 0. */
  adjust: z.record(z.string(), z.number()),
  /** The crop's centre and size, as fractions of the photo once it is flipped and turned. */
  crop: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }),
  /** Degrees the crop is turned against the photo, clockwise as seen, -45 to 45. */
  straighten: z.number(),
  /** Quarter turns clockwise, after the flip. */
  turns: z.number().int(),
  flip: z.boolean(),
})
export type PhotoEdit = z.infer<typeof PhotoEdit>

/** A photo as its editor opens it. */
export const EditOpened = z.object({
  /** The edit the photo has, where the server drew it and can draw it again from the original; null for a photo to start on. */
  edit: PhotoEdit.nullable(),
  /** The photo has an edit made somewhere else: the editor starts from that picture, and what it saves goes over it. */
  over: z.boolean(),
  /** What the photo is now. Sent back with the edit, which is refused where the photo has changed since. */
  base: z.string(),
  /** The size of the picture the edit is made from, the way up it is seen. */
  width: z.number().int(),
  height: z.number().int(),
  /**
   * The colours the editor shows the edit in: sRGB for a photo whose colours are sRGB's, and
   * Display P3 for any other, which is edited in its own colours.
   */
  space: z.enum(['srgb', 'display-p3']),
  /**
   * The photo's colour profile, as base64, where the picture to edit is in the photo's own colours
   * and those are not `space`'s: the picture then carries no profile, so a browser hands its
   * numbers over as they are, and the editor draws on them by the profile's curves and brings
   * what it shows into `space` (packages/edit). Without it the picture is in `space`.
   */
  own: z.string().optional(),
})
export type EditOpened = z.infer<typeof EditOpened>

export const SaveEditRequest = z.object({ edit: PhotoEdit, base: z.string() })
export type SaveEditRequest = z.infer<typeof SaveEditRequest>

/** An account as an admin sees it on the Settings page. */
export const Account = User.extend({
  createdAt: z.number().int(),
  /** Photos and videos in its folder, not counting the trash. */
  assets: z.number().int(),
  /** Phones and browsers signed in to it. */
  sessions: z.number().int(),
})
export type Account = z.infer<typeof Account>

export const AccountList = z.object({ accounts: z.array(Account) })
export type AccountList = z.infer<typeof AccountList>

export const NewPassword = z.object({ password: z.string().min(8).max(256) })
export type NewPassword = z.infer<typeof NewPassword>

export const ChangePassword = NewPassword.extend({ current: z.string().max(256) })
export type ChangePassword = z.infer<typeof ChangePassword>

/**
 * The protocol an app and a server speak: bumped only by a change no build before it could follow at
 * all, which nothing so far has been. Everything else is an ability.
 */
export const PROTOCOL = 1

/** The oldest and the newest protocol a side speaks. */
export const Speaks = z.object({ min: z.number().int(), max: z.number().int() })
export type Speaks = z.infer<typeof Speaks>

/** The newest protocol two sides both speak, or null when there is none and one of them must be updated. */
export function sharedProtocol(a: Speaks, b: Speaks): number | null {
  const newest = Math.min(a.max, b.max)
  return newest >= Math.max(a.min, b.min) ? newest : null
}

/**
 * What a server can do beyond what every server could when abilities were first named
 * (docs/RELEASES.md → Abilities). An app asks for one by name before it uses it, and never reads the
 * version to decide. A name never changes what it means: a change an older build couldn't follow
 * takes a new name, listed beside the old one for as long as the old way is still served.
 *
 * - `edits`: a photo's edit is kept with it (docs/LIBRARY.md → A photo and its edit). The upload
 *   check says `edited` of every checksum, an upload of a photo the server has brings its edit,
 *   `RevertToOriginal` takes one off, and `GET /api/assets/:id` and `?unedited` answer.
 * - `editor`: the server draws an edit of a photo from what an editor is set to (docs/LIBRARY.md →
 *   Editing and deleting from Imagery): `GET /api/assets/:id/edit` opens one, `…/edit/source` is
 *   the picture to edit, and `PUT …/edit` saves it.
 */
export const ABILITIES = ['edits', 'editor'] as const
export type Ability = (typeof ABILITIES)[number]

/** What a server says of itself to anyone who asks, signed in or not. */
export const About = z.object({
  /** For people, and never compared by code: `0.2.0` is a release, `0.2.0.14` a build since it. */
  version: z.string(),
  /** The commit it was built from, where the build knows. */
  commit: z.string().nullable(),
  protocol: Speaks,
  /** A name this build doesn't know is a newer server's. */
  abilities: z.array(z.string()),
})
export type About = z.infer<typeof About>

/** A phone or a browser signed in to an account, as an admin sees it. */
export const Device = z.object({
  account: z.string(),
  /** The name the device gave as it signed in; a browser gives none. */
  name: z.string().nullable(),
  /** The app it last named in `Imagery-App` (`0.2.0.14 (iOS; 812)`), or null for a browser. */
  app: z.string().nullable(),
  lastSeenAt: z.number().int(),
})
export type Device = z.infer<typeof Device>

export const DeviceList = z.object({ devices: z.array(Device) })
export type DeviceList = z.infer<typeof DeviceList>

/** Where the library is and how much room is left on its disk (admins only). */
export const ServerInfo = z.object({
  libraryRoot: z.string(),
  publicUrl: z.string().nullable(),
  freeBytes: z.number().nullable(),
  totalBytes: z.number().nullable(),
})
export type ServerInfo = z.infer<typeof ServerInfo>

/**
 * What a link lets its holder do (docs/SHARING.md): look, or look and add photos. A guest who adds
 * photos can remove only their own; renaming the album or removing anyone else's is the owner's.
 */
export const LinkAccess = z.enum(['view', 'add'])
export type LinkAccess = z.infer<typeof LinkAccess>

export const LinkOptions = z.object({
  access: LinkAccess,
  /** Whether the page offers the originals to download. Videos stream from the original either way. */
  allowDownload: z.boolean(),
  /** Whether the page says where the photos were taken. */
  showLocation: z.boolean(),
  /** Milliseconds UTC; null for never. */
  expiresAt: z.number().int().nullable(),
  /** A password the page asks for first; null for none. */
  password: z.string().min(1).max(256).nullable(),
})
export type LinkOptions = z.infer<typeof LinkOptions>

/** A link to one of your albums, or to a few photos, which makes an album of its own that only the link shows. */
export const CreateLinkRequest = LinkOptions.partial()
  .extend({ access: LinkAccess, albumId: z.string().optional(), assetIds: z.array(z.string()).min(1).max(5000).optional() })
  .refine((r) => (r.albumId === undefined) !== (r.assetIds === undefined), 'an album or photos, not both')
export type CreateLinkRequest = z.infer<typeof CreateLinkRequest>

export const UpdateLinkRequest = LinkOptions.partial().extend({
  /** Gives a few photos shared by link a name, which makes them one of your albums. */
  albumName: z.string().trim().min(1).max(120).optional(),
})
export type UpdateLinkRequest = z.infer<typeof UpdateLinkRequest>

export const ShareLink = z.object({
  id: z.string(),
  token: z.string(),
  /** The link at the server's public address, or null where none is set (the app's own address then). */
  url: z.string().nullable(),
  albumId: z.string(),
  /** The album's name; for a few photos shared by link, what the page calls them. */
  name: z.string(),
  /** Made for a few photos rather than for one of your albums. */
  selection: z.boolean(),
  count: z.number().int(),
  coverId: z.string().nullable(),
  access: LinkAccess,
  allowDownload: z.boolean(),
  showLocation: z.boolean(),
  hasPassword: z.boolean(),
  expiresAt: z.number().int().nullable(),
  createdAt: z.number().int(),
  /** People who gave a name to add photos. */
  guests: z.number().int(),
})
export type ShareLink = z.infer<typeof ShareLink>

export const ShareLinkList = z.object({ links: z.array(ShareLink) })
export type ShareLinkList = z.infer<typeof ShareLinkList>

/** A photo as a link's page sees it: no path, no checksum, and where it was taken only if the link says. */
export const SharedAsset = z.object({
  id: z.string(),
  version: z.string(),
  kind: AssetKind,
  takenLocal: z.string(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  durationMs: z.number().int().nullable(),
  thumbhash: z.string().nullable(),
  place: PlaceV1.nullable(),
  /** Who added it to the album: the owner's name, or the name a guest gave. */
  addedBy: z.string(),
  /** Added by the guest looking, who may remove it. */
  yours: z.boolean(),
})
export type SharedAsset = z.infer<typeof SharedAsset>

export const ShareGuest = z.object({ id: z.string(), name: z.string() })
export type ShareGuest = z.infer<typeof ShareGuest>

/** A link's page: the album as the link shows it, newest first. */
export const ShareView = z.object({
  name: z.string(),
  owner: z.string(),
  access: LinkAccess,
  allowDownload: z.boolean(),
  expiresAt: z.number().int().nullable(),
  assets: z.array(SharedAsset),
  /** The guest this browser or app is, once they have given a name. */
  guest: ShareGuest.nullable(),
  /** Whether someone with an Imagery account elsewhere can join the album from their own server. */
  joinable: z.boolean().optional(),
})
export type ShareView = z.infer<typeof ShareView>

/** A link someone was sent, to join its album from their own server (docs/SHARING.md → Between servers). */
export const JoinLinkRequest = z.object({
  link: z.string().trim().min(1).max(2000),
  /** The link's password, where it has one. */
  password: z.string().max(256).optional(),
})
export type JoinLinkRequest = z.infer<typeof JoinLinkRequest>

/**
 * What joining a link would bring, before it is joined. A link with a password says nothing but
 * that until it is given, as its page does.
 */
export const JoinPreview = z.object({
  /** The album's server, by host; null for an album on this server. */
  server: z.string().nullable(),
  passwordRequired: z.boolean(),
  name: z.string().nullable(),
  owner: z.object({ name: z.string(), address: z.string().optional() }).nullable(),
  access: LinkAccess.nullable(),
  count: z.number().int().nullable(),
})
export type JoinPreview = z.infer<typeof JoinPreview>

export const UnlockShareRequest = z.object({ password: z.string().max(256) })
export type UnlockShareRequest = z.infer<typeof UnlockShareRequest>

export const JoinShareRequest = z.object({ name: z.string().trim().min(1).max(60) })
export type JoinShareRequest = z.infer<typeof JoinShareRequest>

/** The guest's token goes in an `X-Imagery-Guest` header from an app; a browser keeps it as a cookie. */
export const JoinShareResponse = z.object({ guest: ShareGuest, token: z.string() })
export type JoinShareResponse = z.infer<typeof JoinShareResponse>

/** A guest's upload: parts to send, or the photo the album already holds. Nothing else about the owner's library is said. */
export const GuestUploadResponse = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('upload'),
    uploadId: z.string(),
    partSize: z.number().int(),
    files: z.array(z.object({ index: z.number().int(), parts: z.number().int() })),
  }),
  z.object({ status: z.literal('present'), assetId: z.string() }),
])
export type GuestUploadResponse = z.infer<typeof GuestUploadResponse>

export const GuestCompleteResponse = z.object({ assetId: z.string() })
export type GuestCompleteResponse = z.infer<typeof GuestCompleteResponse>

export const ServerSettings = z.object({
  /** Where people outside reach this server (`https://photos.example.com`), which links are made from. */
  publicUrl: z.string().url().nullable(),
})
export type ServerSettings = z.infer<typeof ServerSettings>

/** Another server, as an admin sees it: what is shared with people on it and from them, or that it is blocked. */
export const FederatedServer = z.object({
  /** Its host name, which is what a block names: a block covers the host's subdomains too. */
  host: z.string(),
  /** Albums here shared with people on it, invitations included. */
  sharedTo: z.number().int(),
  /** Albums from people on it that accounts here hold, invitations included. */
  sharedFrom: z.number().int(),
  /** Libraries here shared with people on it, invitations included. */
  librariesTo: z.number().int().optional(),
  /** Libraries of people on it shared with accounts here, invitations included. */
  librariesFrom: z.number().int().optional(),
  blockedAt: z.number().int().nullable(),
})
export type FederatedServer = z.infer<typeof FederatedServer>

/** Sharing with people on other servers, as an admin sees it (admins only). */
export const FederationSettings = z.object({
  /** Whether this server shares with other servers at all. Off, nothing is sent or taken, and nothing is lost. */
  enabled: z.boolean(),
  /** When the key this server signs with was made: a new one comes every 90 days. None without a public address. */
  keyCreatedAt: z.number().nullable(),
  /** The servers this one shares with or has blocked, by host. */
  servers: z.array(FederatedServer),
})
export type FederationSettings = z.infer<typeof FederationSettings>

/** Turns sharing with other servers on or off. */
export const FederationSwitch = z.object({ enabled: z.boolean() })
export type FederationSwitch = z.infer<typeof FederationSwitch>

/** Blocks a server, named by its host, its address, or anyone's address on it. */
export const BlockServerRequest = z.object({ server: z.string().trim().min(1).max(320) })
export type BlockServerRequest = z.infer<typeof BlockServerRequest>

export const LibraryStatus = z.object({
  state: LibraryState,
  assets: z.number().int(),
  missing: z.number().int(),
  waitingToTrash: z.number().int(),
  pendingJobs: z.number().int(),
  unassignedFiles: z.number().int(),
  lastScanAt: z.number().int().nullable(),
  places: PlacesStatus.optional(),
})
export type LibraryStatus = z.infer<typeof LibraryStatus>

/**
 * Between servers (docs/SHARING.md → Between servers). Every request one server makes of another is
 * signed with the sender's key (RFC 9421); these are the bodies, and what a domain's
 * `/.well-known/imagery` answers.
 */
export const FEDERATION_VERSION = 1

/** As `ABILITIES`, for what one server asks of another beyond the first protocol. None is named yet. */
export const FEDERATION_ABILITIES: readonly string[] = []

/** What a server speaks between servers, from what its domain answered. */
export const federationSpoken = (known: { federation: number; federationMin?: number | undefined }): Speaks => ({
  min: known.federationMin ?? known.federation,
  max: known.federation,
})

/** An Ed25519 public key, as a JWK. Its `kid` is `<server>#<id>`, the key id a signature names. */
export const ServerKey = z.object({
  kid: z.string(),
  kty: z.literal('OKP'),
  crv: z.literal('Ed25519'),
  x: z.string(),
  alg: z.literal('Ed25519').optional(),
  use: z.literal('sig').optional(),
})
export type ServerKey = z.infer<typeof ServerKey>

/** A server's keys as a JWK Set (RFC 7517), as Open Cloud Mesh publishes them. */
export const KeySet = z.object({ keys: z.array(ServerKey) })
export type KeySet = z.infer<typeof KeySet>

export const WellKnown = z.object({
  /** The server's own address, which every request between servers goes to and is signed by. */
  server: z.string().url(),
  /** The library's id: the same server, whatever key it signs with. */
  instance: z.string(),
  /** Where the server's key set is, at the server's own address. */
  jwksUri: z.string().url(),
  /** The newest federation protocol the server speaks, and the oldest where that isn't the same one. */
  federation: z.number().int(),
  federationMin: z.number().int().optional(),
  version: z.string().optional(),
  /** As `About.abilities`: what one server may ask of another beyond the first protocol. */
  abilities: z.array(z.string()).optional(),
  /** The account asked for with `?user=`. */
  user: z.object({ name: z.string(), address: z.string() }).optional(),
})
export type WellKnown = z.infer<typeof WellKnown>

/** An album shared with an account on the receiving server. */
export const FederatedInvite = z.object({
  /** The grant on the album's server, which every later request names. */
  grant: z.string().max(100),
  album: z.object({ id: z.string().max(100), name: z.string().max(500) }),
  from: z.object({ address: Address, name: z.string().max(200) }),
  /** The receiving account, as the part of its address before the @. */
  to: z.string().max(200),
  access: PersonAccess,
})
export type FederatedInvite = z.infer<typeof FederatedInvite>

/**
 * A whole library shared with an account on the receiving server, from a day on or all of it. Its
 * grant is read as an album's is, a feed of the library's photos that opens with a `PartnerV1`.
 */
export const FederatedPartnerInvite = z.object({
  grant: z.string().max(100),
  from: z.object({ address: Address, name: z.string().max(200) }),
  to: z.string().max(200),
  since: Day.nullable(),
})
export type FederatedPartnerInvite = z.infer<typeof FederatedPartnerInvite>

/** The receiving server's account accepts the album, or the library, its grant shares. */
export const FederatedAccept = z.object({ address: Address })
export type FederatedAccept = z.infer<typeof FederatedAccept>

/** These grants' albums or libraries changed: pull their feeds. A ping carries nothing, so a lost or forged one costs nothing. */
export const FederatedPing = z.object({ grants: z.array(z.string().max(100)).min(1).max(1000) })
export type FederatedPing = z.infer<typeof FederatedPing>

/** The album's owner took the receiving server's account out of it, or stopped sharing their library with it. */
export const FederatedRevoked = z.object({ grant: z.string().max(100) })
export type FederatedRevoked = z.infer<typeof FederatedRevoked>

/**
 * A photo the grant's person adds, as their server begins sending it: the parts to send, or the
 * photo the album's server already has, by its id there, which is in the album now.
 */
export const FederatedUpload = z.discriminatedUnion('status', [
  CreateUploadResponse.options[0],
  z.object({ status: z.literal('present'), assetId: z.string() }),
])
export type FederatedUpload = z.infer<typeof FederatedUpload>

export const FederatedUploaded = z.object({ assetId: z.string() })
export type FederatedUploaded = z.infer<typeof FederatedUploaded>

/**
 * A link to an album on the receiving server, which an account on the sending server would join.
 * The secret goes in the body, out of the access logs a path is written to.
 */
export const FederatedLink = z.object({
  token: z.string().max(100),
  password: z.string().max(256).optional(),
})
export type FederatedLink = z.infer<typeof FederatedLink>

export const FederatedRedeem = FederatedLink.extend({
  /** The account joining, which must be on the sending server. */
  address: Address,
})
export type FederatedRedeem = z.infer<typeof FederatedRedeem>

/**
 * Why a link can't be joined: `locked` (401) wants its password, `password` (403) was not it, and
 * `photos` and `downloads` (403) are links to a few photos and links that offer no originals,
 * which are only for looking at.
 */
export const FederatedLinkRefusal = z.object({
  error: z.string(),
  reason: z.enum(['locked', 'password', 'photos', 'downloads']).optional(),
  passwordRequired: z.boolean().optional(),
})
export type FederatedLinkRefusal = z.infer<typeof FederatedLinkRefusal>

/** The grant a link gave, already accepted: what an invitation carries, without the wait for an answer. */
export const FederatedJoined = FederatedInvite.omit({ to: true })
export type FederatedJoined = z.infer<typeof FederatedJoined>

/** What a link's album is, for an account on the sending server to see before it joins. */
export const FederatedLinkPreview = z.object({
  name: z.string().max(500),
  from: z.object({ address: Address, name: z.string().max(200) }),
  access: PersonAccess,
  count: z.number().int(),
})
export type FederatedLinkPreview = z.infer<typeof FederatedLinkPreview>

/**
 * A photo refused for good (413): which of the album's server's limits it would pass, and that
 * limit, so the sender's server can tell its account in its own words.
 */
export const FederatedRefusal = z.object({
  error: z.string(),
  limit: z.enum(['file', 'photos', 'bytes', 'server']).optional(),
  max: z.number().optional(),
})
export type FederatedRefusal = z.infer<typeof FederatedRefusal>

/** Paths between servers, under the server address `.well-known` answers with. */
export const federation = {
  wellKnown: '/.well-known/imagery',
  keys: '/federation/v1/keys',
  invites: '/federation/v1/invites',
  /** A library shared with an account on the receiving server, as `invites` shares an album. */
  partnerInvites: '/federation/v1/partners',
  pings: '/federation/v1/pings',
  revoked: '/federation/v1/revoked',
  linkPreview: '/federation/v1/links/preview',
  linkRedeem: '/federation/v1/links/redeem',
  grant: (id: string) => `/federation/v1/grants/${id}`,
  accept: (id: string) => `/federation/v1/grants/${id}/accept`,
  feed: (id: string) => `/federation/v1/grants/${id}/feed`,
  asset: (id: string, assetId: string, kind: 'thumbnail' | 'preview' | 'original' | 'paired-video') =>
    `/federation/v1/grants/${id}/assets/${assetId}/${kind}`,
  /** A photo the grant's person added, which they take out again with a DELETE. */
  contribution: (id: string, assetId: string) => `/federation/v1/grants/${id}/assets/${assetId}`,
  uploads: (id: string) => `/federation/v1/grants/${id}/uploads`,
  uploadPart: (id: string, uploadId: string, file: number, part: number) =>
    `/federation/v1/grants/${id}/uploads/${uploadId}/files/${file}/parts/${part}`,
  uploadComplete: (id: string, uploadId: string) => `/federation/v1/grants/${id}/uploads/${uploadId}/complete`,
} as const

export const api = {
  authStatus: '/api/auth/status',
  setup: '/api/auth/setup',
  login: '/api/auth/login',
  logout: '/api/auth/logout',
  me: '/api/auth/me',
  users: '/api/users',
  userPassword: (id: string) => `/api/users/${id}/password`,
  myPassword: '/api/auth/me/password',
  /** Open to anyone: what this server is and can do. */
  about: '/api/about',
  serverInfo: '/api/server',
  devices: '/api/server/devices',
  serverSettings: '/api/server/settings',
  federationSettings: '/api/server/federation',
  /** POST: a new key at once, the old one taken out of the key set, for a key that may have been copied. */
  federationKey: '/api/server/federation/key',
  /** POST to block a server; DELETE `/:host` to let it in again. */
  blockedServers: '/api/server/federation/blocked',
  links: '/api/links',
  link: (id: string) => `/api/links/${id}`,
  share: (token: string) => `/api/s/${token}`,
  /** Join the album of a link someone sent, on this server or another. */
  join: '/api/join',
  joinPreview: '/api/join/preview',
  uploadCheck: '/api/uploads/check',
  uploads: '/api/uploads',
  feed: '/api/sync/feed',
  ops: '/api/sync/ops',
  buckets: '/api/timeline/buckets',
  bucket: (month: string) => `/api/timeline/buckets/${month}`,
  /** A part of the timeline, as the timeline's own two routes answer for the whole of it. */
  partBuckets: (part: TimelinePart) => `/api/timeline/${part}/buckets`,
  partBucket: (part: TimelinePart, month: string) => `/api/timeline/${part}/buckets/${month}`,
  asset: (id: string) => `/api/assets/${id}`,
  thumbnail: (id: string) => `/api/assets/${id}/thumbnail`,
  preview: (id: string) => `/api/assets/${id}/preview`,
  original: (id: string) => `/api/assets/${id}/original`,
  /** GET what a photo's editor opens with; PUT what it is set to, which the server draws and files as the photo's edit. */
  edit: (id: string) => `/api/assets/${id}/edit`,
  /** The picture an edit is made from, small enough to work on in a browser. */
  editSource: (id: string) => `/api/assets/${id}/edit/source`,
  libraryStatus: '/api/library/status',
  confirmMissing: '/api/library/confirm-missing',
  scan: '/api/library/scan',
  placesCheck: '/api/library/places/check',
  archive: '/api/library/archive',
  map: '/api/library/map',
  search: '/api/search',
  searchSuggestions: '/api/search/suggestions',
  trash: '/api/library/trash',
  albums: '/api/albums',
  album: (id: string) => `/api/albums/${id}`,
  albumPerson: (id: string, userId: string) => `/api/albums/${id}/people/${userId}`,
  /** POST an address to share with someone, on this server or another. */
  albumPeople: (id: string) => `/api/albums/${id}/people`,
  /** DELETE: the photos an album from another server refused, dismissed. */
  albumRefused: (id: string) => `/api/albums/${id}/refused`,
  /** An album or a library someone on another server wants to share: POST …/accept, or …/decline. */
  invite: (id: string) => `/api/invites/${id}`,
  people: '/api/people',
  saveAsset: (id: string) => `/api/assets/${id}/save`,
  /** GET both sides; POST shares your library with an address, here or on another server. */
  partners: '/api/partners',
  /** Your library shared with someone: PUT to share it, DELETE to stop. */
  partner: (userId: string) => `/api/partners/${userId}`,
  /** Someone's library shared with you: PUT whether it is in your Photos, DELETE to stop seeing it. */
  partnerView: (userId: string) => `/api/partners/${userId}/view`,
  partnerBuckets: (userId: string) => `/api/partners/${userId}/buckets`,
  partnerBucket: (userId: string, month: string) => `/api/partners/${userId}/buckets/${month}`,
} as const
