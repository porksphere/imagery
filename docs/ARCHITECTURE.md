# Imagery architecture (proposal)

Status: written as a proposal, 2026-11-30, and built from since. How far along it is, phase by
phase, is in [ROADMAP.md](ROADMAP.md). What is decided and what is still open is collected in
[Open decisions](#open-decisions).

Imagery is a self-hosted photo library: what Google Photos and Apple Photos do, run on a server you
own, with the clutter left out. It has three parts:

1. **iOS and Android apps** that use each platform's own look and components, work on the device
   with no server, and can back up to a server and sync with it.
2. **A web app.**
3. **A server** that stores the library, processes it, runs the sync, and serves the web app.

Later, a **paid hosted service** runs that same server for people who don't want to run it
themselves, and sells a few extras to people who do.

---

## The short version

- **An Expo app built from native components.** The screens are TypeScript, composed from real
  SwiftUI and Compose components (`@expo/ui`) inside the system's tabs and stacks, and they
  hot-reload on the phone with no Mac. The grid, the viewer and backup are a small native media kit
  in Swift and Kotlin (see [Why Expo and TypeScript: there is no Mac](#why-expo-and-typescript-there-is-no-mac)).
- **One TypeScript core shared by the phone, the web app and the server:** the contract types, the
  local database, the sync client, the upload planner, and a presenter for each screen. The clients
  only render its state, and shared tokens, strings and icons plus a spec per screen keep them in
  step (see [Keeping three clients in step](#keeping-three-clients-in-step)).
- **The server and the web app are TypeScript too.** One API contract, in zod, is the source of
  truth for all of them.
- **The phone is local-first.** A SQLite database on the device holds the timeline: the device's
  own photos and the server's photos, merged on content hash. Every screen reads that database, so
  the app works the same with or without a server.
- **Sync is a gapless change feed plus an outbox.** The server streams changes as JSON Lines from a
  cursor. The device sends its edits as idempotent operations. Uploads go in parts that map onto
  each OS's background transfer APIs and onto S3 multipart uploads.
- **Self-hosted, the library is a folder of ordinary files.** Browse it in Explorer, edit photos in
  any program, drop files in, and Imagery follows. It never rewrites a photo, writes what it knows to
  XMP sidecars, and could rebuild itself from the folder alone (see [LIBRARY.md](LIBRARY.md)).
  Thumbnails, previews and transcodes are disposable and live elsewhere.
- **The server is one image with SQLite inside it, plus an optional ML service.** There is no
  database container and no Redis: jobs run from a queue in the same database. Media processing uses
  libvips, ffmpeg and exiftool.
- **Machine learning runs in both places.** The server indexes everything it holds. The phone
  indexes its own photos with the same model, so search works with no server and the vectors match.
- **Everything travels over TLS, and the main library is not end-to-end encrypted.** Features at
  Google Photos' level need the server to see pixels, and a self-hosted server is the owner's own.
  End-to-end encryption is kept for a Locked Folder and for offsite backups, where it costs little.
- **Sharing is one grant model** for people on the same server, on other servers, and with no
  account at all, including collect links that let guests upload
  (see [SHARING.md](SHARING.md)).
- **Hosting means one instance per customer**, running the same image as self-hosting. Each instance
  has its own SQLite file, streamed to object storage, and shares the ML pools with the others. A separate control plane handles accounts, billing,
  provisioning, the relay and push notifications.

```mermaid
flowchart LR
  subgraph Phone["iOS / Android app"]
    UI["Screens (TypeScript)<br/>@expo/ui SwiftUI / Compose"]
    Core["Shared core (TypeScript)<br/>local DB · sync · presenters"]
    Media["Media kit (Swift / Kotlin)<br/>grid · viewer · PhotoKit / MediaStore<br/>background transfers · on-device ML"]
    UI --> Core
    Core <--> Media
  end
  subgraph Server["Imagery server (one image)"]
    API["API + sync feed<br/>TypeScript"]
    Workers["Workers<br/>metadata · thumbnails · video"]
    Web["Web app<br/>static files"]
  end
  ML["ML service<br/>stateless, optional"]
  PG[("SQLite<br/>+ sqlite-vec, FTS5")]
  Store[("Storage<br/>disk or S3")]
  Browser["Browser"]
  Core <-->|"change feed, REST"| API
  Media -->|"part uploads"| API
  API --> PG
  API --> Store
  Workers --> PG
  Workers --> Store
  Workers --> ML
  Browser --> Web
  Browser --> API
```

---

## What "Google Photos without the junk" means

**Keep:** the timeline grid with pinch-to-zoom densities and a date scrubber; a fast viewer with
zoom, video, and Live and Motion Photos; backup that goes on in the background without being asked;
free up space; albums, favorites, archive, trash; shared albums and links; partner sharing; people;
places on a map; search by what is in the photo, by text in it, by place and by date; memories
("on this day", trips); basic editing; a good web app.

**Leave out:** generated "creations" pushed into the feed; print shop and other upsells; storage
nagging; a social feed; ads; any feature that only works in someone else's cloud. Memories are
quiet and can be switched off.

Take the interaction model and the system components. Don't copy their icons, names or branding.

---

## Prior art

| | Immich | Ente | What Imagery takes from it |
|---|---|---|---|
| Server | NestJS (TypeScript), Kysely, Postgres + VectorChord, Valkey queue, Python ML container | Go ("museum"), Postgres, S3-compatible storage | Immich's server shape, without Redis and with fewer containers |
| Mobile | Flutter, local SQLite, Riverpod | Flutter | Local SQLite as the timeline's source of truth. Not Flutter, because its widgets are not the platform's own |
| Sync | "Sync v2": UUIDv7 `updateId` columns set by triggers, delete audit tables, JSON Lines streaming, checkpoints acked per entity type | Encrypted metadata diff | JSON Lines streaming, versioned event types, acknowledging only once the data is saved. A different cursor (below) |
| Privacy | Server-side processing | End-to-end encrypted; all ML on the device; embeddings encrypted and synced; no ML on the web | On-device ML for local photos. End-to-end encryption only where it is cheap |
| Business | Self-host only | Self-host, plus a paid cloud (AGPL) | Self-host, plus paid hosting and extras |

Lessons from Immich's history worth keeping: whole-library JSON responses failed on libraries of
100k+ assets, which is why their v2 streams. `updatedAt` collided inside one millisecond, so use an
ordered unique id. Background backup has been their most persistent source of bug reports on both
platforms. Plan the backup engine as the hardest part of the product, because it is.

---

## Decisions that are expensive to change later

These get settled first. Everything else can move.

1. **End-to-end encryption or not.** Decided: no for the main library, with TLS on every
   connection. This decides where thumbnails, search, faces, transcoding and share-link previews can
   be computed, and retrofitting it would mean rewriting the server. See
   [Security and privacy](#security-and-privacy).
2. **Asset identity.** A server asset id (UUIDv7) plus a content checksum: SHA-256 of the original
   file's bytes. SHA-256 is built into CryptoKit, `MessageDigest`, Node and WebCrypto, and ARM
   phones accelerate it in hardware. The checksum is how a device photo and a server photo are known
   to be the same photo, so the algorithm can never quietly change. An asset keeps every checksum it
   has had, so a phone's copy still matches after the file is edited on the PC, and counts its
   edit's among them, so an edited copy held somewhere is the same photo too.
3. **The sync cursor's meaning.** Clients store it. If it can skip a change, data silently goes
   missing. See [Sync](#sync).
4. **Imagery never rewrites a photo, and an asset is a set of files.** Other programs may change a
   file, and Imagery follows ([LIBRARY.md](LIBRARY.md)). Its own edits are new files beside the
   original. A Live Photo is a HEIC and a MOV.
   An edited iPhone photo is the original, the rendered version and the adjustment data. A Motion
   Photo is a JPEG with an MP4 inside it. A model of one file per asset breaks on day one.
5. **Each embedding is stored with its `model_id`.** Vectors from different models never mix.
   Changing models means re-indexing, so pick carefully and record which model made what.
6. **Instance identity and tenancy.** Each server has an instance id and a key pair from its first
   start. That is what lets it later register with the relay, the push gateway and offsite backup
   without being reinstalled.
7. **Licence.** Deferred, which is fine while all the code is yours: an unlicensed public repo can be
   read but not legally used. Choose before the first outside contribution (afterwards, relicensing
   needs every contributor's agreement) and before the first release people are meant to install.
   Immich and Ente are both AGPL-3.0. AGPL with a contributor licence agreement keeps dual licensing
   open and stops a competitor hosting the code closed; MIT or Apache gives that away.
8. **Grants and identities.** Sharing with a local user, a user on another server, and a guest with
   a link are one model (see [SHARING.md](SHARING.md)). It goes in the first schema, even though
   sharing between servers ships later.

---

## Data model

### An asset and its files

```
asset                         one thing in the timeline
  id            uuid v7
  library_id                  whose library
  kind          photo | video | live | burst-stack-cover | …
  checksum      sha-256 of the primary original
  taken_at      instant (UTC)
  taken_precision  exact | day | month | year (a scan dated only by its folder is "month")
  taken_offset  minutes from UTC, from EXIF OffsetTimeOriginal or the GPS position's time zone
  width, height, orientation, duration
  thumbhash     ~25 bytes, so the grid paints before any thumbnail arrives
  favorite, archived, locked, deleted_at (trash), description
  lat, lon, place_id, camera fields …

asset_file                    every file that makes up or derives from an asset
  asset_id
  role          original | rendition | paired_video | sidecar | thumbnail | preview | transcode | motion_video
  path          from the library root (an object key on the hosted service)
  file_id       the inode or NTFS file id, to follow renames
  mime, bytes, checksum, width, height
  generator     which pipeline version made it (null for originals)

asset_version                 every checksum an asset's original has had
  asset_id, checksum, seen_at
```

The timeline groups by the photo's **local** date (`taken_at + taken_offset`), not by UTC. A photo
taken at 11pm in Tokyo belongs to that day in Tokyo.

### Server tables (SQLite)

`user`, `library`, `asset`, `asset_file`, `album`, `album_asset` (with `added_by`,
`added_by_guest` and `added_by_name`), `guest` (someone with no account, by the name they gave a link), `share_grant`
(who may do what to an album: a link's holder now, a person on the server or another server later,
partner sharing included; see [SHARING.md](SHARING.md)), `identity` (remote, later), `remote_server`, `remote_scope`, `person`, `face` (bounding box, embedding, person),
`asset_embedding` (model id, vector, in a `sqlite-vec` table), `asset_text` (OCR text, in an FTS5 index), `search_text` (what
a metadata search reads of each photo, here or from another server: its file's name, description, camera and place, in an
FTS5 trigram index), `month_count` (how many photos the timeline shows of each month, by library or share; it and
`search_text` are kept by triggers, whichever write changes a photo), `place` (offline
reverse geocoding from GeoNames), `device`, `upload`, `upload_part`, `tombstone` (checksums the user
deleted), `asset_version`, `change_log`, `op_log` (operation ids already applied), and the job queue's tables.

### Device tables (SQLite, owned by the core)

- `local_asset`: platform id (`PHAsset.localIdentifier` or MediaStore id), modification date, size,
  checksum (empty until hashed), backup state, whether it is edited, and which edit of it the
  server was last sent ([LIBRARY.md](LIBRARY.md) → A photo and its edit).
- `remote_asset`: a copy of the server's asset metadata, written only by the sync client.
- `timeline`: a view over both, joined on checksum. Each row is local-only, remote-only, or both.
  That is the cloud badge. It also says which photos are archived (left out of the Library, kept in
  albums) and where each was taken, PhotoKit's place for a phone photo and the feed's for the
  server's, which the map reads.
- `album`, `album_item`: Imagery's own albums. They live on the device and sync when there is a
  server, so they work in device-only mode too. (Built so far: the server's albums, kept from its
  feed as `album` and `album_asset`, with `album_pending` holding photos added before their backup
  landed, which join the album on the server once it has. An album still needs a server.)
- `asset_scope`: which scopes (your library, a partner's, a shared album) each remote asset is
  visible through. Leaving an album then removes only what that album alone showed.
- `outbox`, `upload_task`, `sync_cursor`, `local_embedding`.

Its migrations are a list only ever added to at the end, held by a test, and an app that finds a
newer build's database opens nothing ([RELEASES.md](RELEASES.md) → What a newer build wrote).

---

## Sync

### The change feed (server to device)

Every write to a synced table adds a row to `change_log` in the same transaction:

```
change_log(seq integer primary key, scope_id, entity, entity_id, op)
```

The trap this avoids: in a database with concurrent writers, a sequence number or timestamp taken
*inside* a transaction is not commit order. A transaction that takes seq 41 can commit after one
that took seq 42, and a reader that has passed 42 then never sees 41. Immich's `clock_timestamp()`
UUIDv7 ids have that shape (whether it bites them in practice is my inference; their post doesn't
discuss it). SQLite commits one write transaction at a time, and every server write goes through
one writer connection, so the seq a transaction takes is its commit order and the feed is gapless
as written. Moving to a database with concurrent writers would bring the trap back. The fix there
is to record each row's transaction id and serve only rows from transactions older than every one
still open (Postgres: `pg_snapshot_xmin(pg_current_snapshot())`).

- `GET /sync/feed?cursor=…` streams `application/jsonl`, one event per line:
  `{"type":"AssetV1","data":{…}}`, `{"type":"AssetDeleteV1","data":{"id":…}}`,
  `{"type":"AlbumV1","data":{…}}` (an album with all its photo ids), `{"type":"AlbumDeleteV1",…}`,
  `{"type":"PartnerV1","data":{…}}` and `{"type":"PartnerDeleteV1",…}` (a library shared whole,
  docs/SHARING.md → Partners), `{"type":"InviteV1","data":{…}}` and `{"type":"InviteDeleteV1",…}`
  (an album someone on another server wants to share, until it is answered; accepted, it arrives as
  an `AlbumV1` like any other, docs/SHARING.md → Between servers), `{"type":"ScopeAddedV1",…}`, and a final `{"type":"CursorV1","cursor":…}`. Event types are
  versioned. The server keeps writing old versions for older app builds, so an app and a server can
  be upgraded independently. An app skips an event it can't read, of a kind it doesn't know or
  carrying a value added since, and reads the feed again from the start once it is updated
  ([RELEASES.md](RELEASES.md) → What a newer build wrote).
- The device writes events in batches and moves its cursor only after the batch is saved. There is
  no separate ack call, because the next request carries the cursor.
- The server reads the change log a hundred changes at a time, renders each page whole (its photos
  in two statements) before sending any of it, and serves other requests between pages: a phone's
  first sync of 100,000 photos takes about two seconds, and thumbnails keep coming meanwhile.
- **Waiting reads.** `&wait=N` (up to 30 seconds) holds the request while nothing past the cursor
  has changed in the scopes the user can see, and answers at the first change: each recorded change
  wakes the waiting reads once its transaction has committed. While the app is on screen it always
  has one waiting, so a change made elsewhere shows on the phone in about a second, as a push would
  bring it, with no push service involved; off screen, iOS stops it, and background refresh is all
  there is until the push gateway (Hosted, below). A run of answers (a backup landing photo by
  photo, then the server processing each) is taken together on the phone: it reads its timeline
  again at most once in a second and a half.
- **Scopes.** The feed is filtered to the scopes the user can see. When one is added (they joined an
  album, or a partner shared their library), the device gets `ScopeAddedV1`, fetches a paged
  snapshot of that scope, then carries on with the feed. Overlaps are harmless because events are
  upserts.
- **Compaction.** `change_log` keeps the latest row per entity and drops older ones after a
  retention window. A cursor older than the window gets `ResetRequiredV1`, and the device does a
  full re-sync, streamed the same way.
- **First sync** of a 200k-asset library is a few hundred bytes per asset, or tens of MB
  compressed. It streams, so it never sits in memory on either side.

### The outbox (device to server)

Favoriting, album edits, deletes and descriptions are applied to the local database at once, and
an operation (UUIDv7 op id) goes into `outbox`. `POST /sync/ops` takes a batch. The server applies
each op idempotently, records its id in `op_log`, and the result comes back through the feed like
any other change. Conflicts are mild: last writer wins for each field, and album membership is
add and remove sets, which commute. No CRDTs.

### Uploads

1. **Detect** new and changed device assets (per platform, below). A backed-up asset that changed
   is sent again only for another edit than the server was given, told by its adjustments' checksum
   before the photo is read.
2. **Hash** the original's bytes with streaming SHA-256. Cache the result by
   (platform id, modification date, size).
3. **Check.** `POST /uploads/check {checksums}` reports each one as present, trashed,
   tombstoned (you deleted it) or missing, and for one that is present whether the photo has an
   edit.
4. **Create.** `POST /uploads` names the asset's files (original, paired video, rendition,
   adjustments) and metadata, and returns an upload id and a plan of parts for the files the
   server wants: all of them, or for a photo it already has only the edit it lacks
   ([LIBRARY.md](LIBRARY.md) → A photo and its edit). A phone sends its capture time, used
   when the file carries no date; a browser sends the file's modified time, used only when neither
   the file nor its name carries one.
5. **Transfer.** Each part is its own upload from a file on disk, which is the only kind of upload a
   background session runs. Most photos fit in one part, and create, transfer and complete then
   happen in one request.
6. **Complete.** The server checks sizes and checksums, creates the asset with all its files at
   once (never half a Live Photo), each named so that the folder groups them, and queues
   processing.

An upload begun more than a week ago and never completed (a tab closed, a phone gone) is given up
and its parts deleted.

**Why parts, and not tus or the IETF resumable-upload draft:** URLSession has spoken the IETF draft
natively since iOS 17, but the draft is still moving and needs a matching server. tus clients
don't sit well on background sessions. Independent parts map directly onto background
`URLSession` upload tasks, onto WorkManager, and onto S3 multipart uploads. On the hosted service
the server hands out presigned part URLs and the bytes go straight to object storage without
passing through the app servers.

### Safety rules

- **"Backed up" means the server has verified the stored bytes' checksum** and the asset has come
  back through the feed. A 200 response to an upload is not enough. Free up space removes only
  verified items, and goes through the system's trash.
- **Tombstones stop re-upload loops.** When a user deletes an asset on the server (and empties the
  trash), its checksum is kept. Devices that still hold the photo mark it "deleted in your library"
  and don't upload it again. They can offer to delete it from the device too.
- **Nothing is deleted without the system's prompt** unless the platform grants it
  (Android's `MANAGE_MEDIA`).

### Device-only mode

The same core runs with no remote rows. The timeline is the device's library. Albums live in the
local database. Search uses on-device embeddings. Connecting a server later turns on backup and
pushes the local albums up. Nothing is migrated, because nothing changes shape.

---

## Mobile apps

### Shape

```
┌─────────────────────────────────────────────┐
│  Screens (TypeScript, hot-reloaded)         │  per platform where the components differ
│  expo-router native tabs and stacks         │
│  @expo/ui: SwiftUI on iOS, Compose on       │
│  Android, composed from TypeScript          │
├─────────────────────────────────────────────┤
│  Shared core (TypeScript)                   │  once, shared with the web and the server
│  SQLite schema + migrations · sync client   │
│  outbox · upload planner · API client       │
│  presenters: state, rules, wording          │
├─────────────────────────────────────────────┤
│  Media kit (local Expo modules)             │  Swift + Kotlin, small, rarely rebuilt
│  timeline grid + viewer · library access    │
│  hashing · export · background runner      │
│  on-device ML (Core ML / LiteRT)            │
└─────────────────────────────────────────────┘
```

### Why Expo and TypeScript: there is no Mac

The first draft of this proposal chose native shells over a Kotlin Multiplatform core. Both depend on
Xcode. Without a Mac there is no simulator, no SwiftUI preview and no local iOS build. Every change
to Swift is a CI build on a macOS runner followed by a SideStore install, and a native iOS app
would make every UI tweak that round trip.

Expo's dev client turns that around, as comical already does (`dev-device.ts`,
`build-ios-devclient.yml`). CI builds the native shell once, SideStore installs it, and everything
written in TypeScript hot-reloads on the phone from Windows. `@expo/ui` brings real SwiftUI and
Compose components into that loop. The components are compiled into the shell, but the screens
built from them are TypeScript, so a native look no longer costs a rebuild per change.

With an Expo shell, the core is TypeScript too. KMP only made sense under native shells: a Kotlin
core needs no JavaScript engine, and Android needs Kotlin anyway. Under Expo the engine is already
running, and a TypeScript core is shared with the web app and the server. Presenters, wording and
formatting are then one implementation used by every client, not three kept in step.

What carries over from the native plan is the media kit. The grid, the viewer, library access and
the headless backup runner are Swift and Kotlin in either design.

### The media kit: native, small, rarely rebuilt

Every change to it is a CI round trip on iOS, so it is designed to change rarely.

- **Native only where nothing else works:** the grid (pinch between densities across 100k items is
  not a JS-virtualized list), the viewer, library access, hashing and export, the background
  runner, on-device inference, the share extension and the widgets.
- **Configured from TypeScript.** Column counts, spacing, radii, badge styles and colours arrive as
  props, and section titles arrive through the database, so restyling the grid is a hot reload, not
  a build.
- **It reads a narrow, versioned slice of the database.** TypeScript owns the schema and the
  migrations. The grid reads a SQL view (`timeline_v1`) and a bucket table whose section titles
  TypeScript has already worded. A migration can change anything behind the view, but the view
  itself changes only by getting a new version, so native code compiled last week keeps working
  against today's database.
- **The grid presents the viewer itself, natively, over everything.** Grid to viewer and back is
  the interaction that defines a photos app, and it never crosses into React Native navigation. On
  iOS the viewer is presented over the grid with no system animation and draws the move itself, as
  Photos does: only the photo flies between its cell and the screen, while the viewer's background
  fades across the whole screen. UIKit's zoom transition (`preferredTransition = .zoom`) is not
  that: it moves the whole page through a growing window. On Android it is a full-screen overlay
  with a shared-element transition. Its actions (share, delete, add to album,
  info) are callbacks into TypeScript. This keeps the bars-and-navigation seam behind comical's
  `docs/NATIVE-HACKS.md` away from the place it would hurt most.
- **Try ideas where the loop is fast.** iOS ships first, but a module's shape (its props, its
  events, its slice of the database) can be tried out in Kotlin first. Android Studio runs on
  Windows with an emulator, a phone over USB and Compose previews, so iterating there is quick.
- **The background runner is native and dumb.** It is woken with no JavaScript running, by a
  `URLSession` event, a WorkManager job or a `BGProcessingTask`, and it does one thing: hash what
  the scan found, ask the server what is missing, queue the parts, and record the results in
  SQLite. Everything clever is TypeScript and runs while the app is open: the merged timeline, the
  retries a user can see, the status wording. Immich's history says background work in a
  non-native runtime is the fragile part, and this keeps it out.

### Where the app is now

The first cut (phase 2's start) is TypeScript over Expo's own modules: the system tab bar and
stacks, expo-media-library for the device's photos, expo-image, expo-video and Liquid Glass through
expo-glass-effect. The move between grid and viewer is its own, on Reanimated and Gesture Handler,
in the viewer, which a tab presents as a transparent modal over its grid. Each screen's spec, after
Apple Photos, is in `spec/screens/`.

The grid is the media kit's (`PhotoGridView` in `modules/imagery-media`): a `UICollectionView`
with its own layout, thumbnails from `PHCachingImageManager` with each asset's sharpest picture so
far kept by id, the long-press menu and preview, and the pinch. A React Native list tried first
could not pinch: the other densities had to be drawn by image views that only started loading as
the pinch began, so the screen went blank mid-pinch, and handing back to the list was an
asynchronous scroll that never landed cleanly. Natively the pinch draws every density, the one it
began on included, as tile layers that take their pictures from the same cache, over the
collection view, and on release lays the collection view out at the chosen density and scroll
offset in the same transaction as the layers go. The collection view itself is never transformed:
a transformed view loses its safe area, so UIKit moved the list to fit insets of zero, sliding the
grid mid-pinch at the ends of the library, and the bar following the list threw it to the top once
the pinch let go. TypeScript still owns the list (ids and badges as props), the
densities, the menu's actions and opening the viewer, which asks the grid where a tile is
(`tileRect`) to fly the photo home.

Nothing about the library is worked out again whole. The phone's photos are kept in the device
database from PhotoKit's persistent change history (`LibraryChanges.swift`, `src/core/device.ts`):
each look asks for what changed since a stored token, and reads the whole library only the first
time or when PhotoKit has let the token go. The server's copy arrives through the feed, a page at a
time from a cursor. The timeline is a versioned view over the two (`timeline_v1`, in `src/core/db.ts`):
the phone's photos and the server's that aren't on the phone, matched on the original's checksum
and, before a photo is hashed, on its capture second and shape, with indexes for both. The native
grid reads it itself, read-only beside the app's connection (`TimelineReader.swift`), with a query
TypeScript writes per scope and filter (`timelineQuery`), whenever a generation number says a table
changed; the list never crosses to JavaScript and back, and the grid keeps the photo at the top
where it was. Only an album, the photo library's own, is still read from PhotoKit and handed over.

The editor (`spec/screens/editor.md`) is split the same way. The photo is the media kit's
(`EditCanvas` in `modules/imagery-media`): it is drawn with the edit as the controls move, from
copies sized for the screen (a smaller one while a control moves, the larger once it rests) and on
a queue of its own, only the newest edit drawn when they come faster than it draws; in Crop it
owns the box and the gestures, since the box has to stay inside a photo that is turned and tilted
under it, at the finger's own pace. It saves through PhotoKit as Photos does, the original kept
and the edit written beside it as adjustment data (`EditSource.swift`), so backup sees it as it
sees an edit made in Photos. Everything around the
photo is TypeScript (`src/components/Editor.tsx`): the bar, the modes, the dials, the rulers, and
the edit itself (`src/core/edit.ts`), which is handed to the canvas as a prop. The strip of dials
and the ruler go only where a finger takes them: each reads its value when it is made and never
follows it after, since a render still on its way with an older value scrolled them back under the
finger. An edit's names, of its adjustments, are kept with the photo for good, so they are added to
and never changed (`PhotoEdit.swift`). The Swift that knows nothing of Expo is typechecked on its own in CI
in a couple of minutes (`.github/workflows/swift.yml`), ahead of the app's build.

What an edit draws is one arithmetic, on every platform: the same edit of the same pixels is the
same picture, byte for byte. `packages/edit` is its definition, plain TypeScript over a photo's
bytes, which the browser runs on a small copy as the sliders move and the server runs on the
original when the edit is saved ([LIBRARY.md](LIBRARY.md) → Editing and deleting from Imagery).
The iPhone's is the package again in Swift, line for line (`EditMath.swift`), and nothing of Apple's:
Core Image drew the first editor, and its filters are nobody else's to reproduce. Two things
keep them alike:

- **Nothing is left to a library that rounds its own way.** A power, a logarithm, a sine and a
  rounding differ in their last digit between JavaScript engines, and between those and Swift, so
  both sides work them from sums and products in a set order (`maths.ts`); everything else is
  doubles, square roots and whole numbers, which every processor works alike.
- **A file of pictures holds both to it** (`packages/edit/vectors.json`): small pictures, edits of
  them through every adjustment, turn, crop and tilt, and the picture each makes; and one large
  enough that the Swift, which shares a picture out among the cores, cuts it into pieces. The
  package's test makes the file again and compares; CI builds `EditMath` on a Mac and draws
  every one (`modules/imagery-media/vectors`, `.github/workflows/swift.yml`). A byte apart
  fails either.

Which colours the bytes are in is the photo's to say, and every renderer reads it alike
(`profile.ts`, and `colours(of:)` in the Swift, held by the same file): sRGB for a photo whose
colour profile gives sRGB's red, green and blue, that has no profile, or whose profile is not
three colours and a curve for each; and the photo's own for any other (Display P3, which is
what a phone takes, Adobe RGB, ProPhoto, Rec. 2020, a screen's own). Such a photo is edited on
its own numbers and its edit saved with the profile it came with, byte for byte on the server,
so nothing of its colour is lost and no colour management stands between the photo and its
edit. The arithmetic is sRGB's sums whatever the three colours are; what it must know is the
curve, since its sums are of light. Where the profile's curve is sRGB's, as Display P3's is,
nothing changes. Where it is not (Adobe RGB's plain power, ProPhoto's 1.8, Rec. 2020's, a table)
the profile's curve is read into two tables (`tones.ts`): the light each of a colour's 256 bytes
stands for, which the arithmetic starts from, and the byte nearest each of sRGB's tones in 64ths,
which it ends on. They are part of the one arithmetic, made from sums in a set order on both
sides, and the file of pictures holds each profile's tables and edits drawn through them.

Only a screen is given other colours than the photo's. The iPhone labels what it draws with the
photo's own colour space and ColorSync shows it. A browser's canvas works in sRGB or Display P3
and nothing else, so for a photo in neither the server hands the editor the photo's own numbers
as a picture with no profile, which a browser passes through untouched, and the profile beside
it (`own` of `EditOpened`); the editor draws the edit on those numbers and then brings what it
shows, and only that, into the canvas's colours (`screen.ts`: off the photo's curve, across by
its three colours and the screen's, onto sRGB's curve, cut off where the screen has no such
colour). A photo in Display P3 is drawn on a Display P3 canvas as it is. A photo edited in sRGB
is brought there by the platform's colour management, as it always was: LittleCMS inside libvips
on the server, ColorSync on the iPhone.

Nothing an edit draws is read off the picture, so an edit is all there is to keep of it. An Auto
that set the photo's black, white and middle from its tones was built on this and taken out: it
was not worth having, and Apple's is only Apple's to draw. An edit that sets something a build
doesn't draw, as one saved while there was an Auto does, is not taken up again by it: it is a
picture to edit over.

What is not shared is on either side of the arithmetic: reading the photo's file into pixels and
writing the JPEG are each platform's own (ImageIO on the iPhone, libvips on the server), and two
decoders can differ by a level in a pixel. And each editor still opens only its own edits with
their controls: the iPhone's is kept in the photo library's adjustment data, which the server
doesn't read yet. On the iPhone, drawing this way gave up the graphics chip, which Core Image
drew on. All of it is listed with the editor (`spec/screens/editor.md` → Limits, for now).

A server photo's grid id is `imagery://<asset id>?v=<version>`. Its ThumbHash, about 25 bytes,
comes with the feed and is painted at once (`ThumbHash.swift`, the reference decoder ported and
checked byte for byte against it); the grid fetches the ~400px thumbnail with the session's token
when the tile comes into view, through a disk cache, and the viewer the preview, or streams a
video's original. Nothing else of a server photo is stored on the phone.

Backup runs in the media kit's background runner (`BackupEngine` in `modules/imagery-media`), as
the media kit section above has it. TypeScript (`src/core/backup.ts`) reads the feed, scans the
library, and hands the runner every item the server doesn't have, newest first, with the server's
address, the session token (which the runner keeps in its own Keychain item, readable after first
unlock) and the switch. The runner keeps its queue in a SQLite file of its own, not the app's
database: each item is exported and hashed, checked, created, and its parts handed to a background
`URLSession`, one file per part. When the last part lands, even with the app suspended or
relaunched for it, the runner completes the upload. Assets already exported and waiting on
uploads are capped at two, so the library is never copied out whole. A `BGProcessingTask` (on a
network) and a `BGAppRefreshTask` wake it to queue photos taken since the newest one TypeScript
queued, and carry on. TypeScript takes back what finished (`takeBackupResults`) and calls an item
backed up only once it has come through the feed. The core (`src/core`) holds the device database
on expo-sqlite, the server client checked against the contracts, the account (its token in the
Keychain) and the feed sync.

### Iterating without a Mac

| Change | Loop |
|---|---|
| Screens, presenters, sync, styling: anything TypeScript | Hot reload on the phone from Windows (`bun run dev:device`, as in comical) |
| The server | A watch-mode server locally, with its SQLite file in a local folder. The phone reaches it on the LAN address, the same preset comical makes for `EXPO_PUBLIC_COMICAL_SERVER` |
| The web app | The Vite dev server |
| Kotlin in the media kit | Android Studio locally |
| Swift in the media kit | Push. The dev-client workflow builds on a macOS runner (or EAS Build), and SideStore installs it |

The Swift loop is the slow one, and the media kit's rules exist to make it rare. macOS runner
minutes are free on a public repository and billed at a premium on a private one. If the Swift work
grows anyway, a used Apple-silicon Mac mini is the cheapest real fix. Rented cloud Macs work, but
some bill by the day, and none can reach a phone on your desk over USB.

### Distribution: sideloading for now

The iOS app ships through SideStore and AltStore, as comical does, and the Android APK directly.
What that costs:

- **No push on iOS.** A free Apple ID can't be given the push entitlement. Shared-album activity and
  "backup paused" come from a background refresh that checks the server and posts a local
  notification. Android's sideloaded APK can still use FCM. The push gateway waits for the App
  Store.
- **Slots and app ids.** A free account runs three sideloaded apps, SideStore included, so Imagery
  and comical together fill it. Each app extension uses another of the account's ten app ids a week.
  Keep extensions to the share extension and one widget extension.
- **The signature expires every seven days.** A backup app that silently stops is the worst
  failure there is. The app reads its provisioning profile's expiry date (comical's widget code
  already reads the embedded profile) and warns ahead of time. The server flags a device that
  stopped checking in, on the web and in the other apps. (Built so far: the web's Settings lists
  each signed-in device with its app's version and when it last asked; nothing flags one yet.)
- **Channels.** Each release's build is the `ios-release` source; main's nightly and each push's
  build have their own ([RELEASES.md](RELEASES.md) → Cutting a release).
- Nothing else in the design changes when the app moves to the stores.

### iOS (target iOS 26+, Liquid Glass throughout)

- **Tabs:** Library, Collections and Search (the system search tab), as Photos has had again since
  iOS 26, through expo-router's native tabs over the real `UITabBarController`.
- **Timeline grid (media kit):** a `UICollectionView` with a custom layout. Pinch moves between
  column counts with an interactive layout transition, then to Months and Years. Date scrubber,
  drag-to-select, and context menus with previews. Device thumbnails come from
  `PHCachingImageManager`. Remote thumbnails come from an image pipeline with a disk cache (Nuke),
  and thumbhash paints first.
- **Viewer (media kit):** a paging collection with one zooming scroll view per page, `AVPlayer` for
  video, and `PHLivePhotoView`. The photo flies from its cell and back, the background fading
  under it, with an interactive swipe-down dismiss. There is a filmstrip,
  and an info sheet with a map and EXIF.
- **Screens** such as albums, sharing, people and settings are `@expo/ui` SwiftUI (`List`, `Form`,
  pickers, menus), composed in TypeScript.
- **Extensions:** a share extension ("Save to Imagery"), WidgetKit widgets (memories, a featured
  photo) and App Intents, in Swift through `@bacons/apple-targets`, as comical's widgets are.

### Android (target API 34+, Android 14; designed for 36 and Material 3 Expressive)

- **Shell:** expo-router's native tabs (Material bottom navigation), edge to edge, with predictive
  back. A rail on wide screens may need a custom bar, as comical has.
- **Timeline grid (media kit):** Compose `LazyVerticalGrid` with pinch between densities
  (`animateItem` placement), a fast-scroll date scrubber, and drag-to-select. Thumbnails come from
  Coil 3: `ContentResolver.loadThumbnail` for device items, and HTTP with a disk cache for remote
  ones.
- **Viewer (media kit):** `HorizontalPager` with a zoomable, subsampling image view for huge photos
  (for example, saket's telephoto), Media3 ExoPlayer, and Motion Photo playback, entered with a
  shared-element transition.
- **Screens** are `@expo/ui` Jetpack Compose, composed in TypeScript. Glance widgets and a share
  target are Kotlin.

### Background backup on iOS

There is no "always running" on iOS. The engine is built from what the system offers:

- **Detection:** PhotoKit's persistent change history (`fetchPersistentChanges(since:)`, iOS 16+),
  read on every launch and every background wake. When the token has expired, it falls back to a
  full fetch.
- **Moving the bytes:** a background `URLSession`. Uploads continue while the app is suspended or
  terminated by the system, though not after the user force-quits it. iOS schedules these
  transfers to its own budget.
- **Time to prepare work:** `BGAppRefreshTask` for short checks. `BGProcessingTask`
  (requires power and network) for overnight export, hashing and queueing.
  `BGContinuedProcessingTask` (iOS 26) for a user-initiated "Back up now" with the system's own
  progress. Treat that last one as best effort: developers report it expiring early when the screen
  locks.
- **iCloud "Optimize Storage":** the original may not be on the device. Exporting it
  (`PHAssetResourceManager` with network access) downloads it from iCloud first, which is slow.
  Show that state rather than looking stuck.
- **Honest status in the UI**, as Google Photos does: "Waiting for Wi-Fi", "Waiting to charge",
  "iOS will continue this in the background".

### Background backup on Android

- **Detection:** MediaStore's `GENERATION_ADDED` and `GENERATION_MODIFIED` (Android 11+) give an
  incremental scan. A WorkManager content-URI trigger runs the scan when MediaStore changes.
- **Steady state:** WorkManager with the user's constraints (Wi-Fi only, charging). Long batches
  run as a `dataSync` foreground service. Android 15 caps that type at 6 hours a day, so keep batches
  small.
- **Initial backup and "Back up now":** a user-initiated data transfer job (Android 14+,
  `setUserInitiated`, `RUN_USER_INITIATED_JOBS`, with a notification), which is meant for exactly
  this.
- **Permissions:** `READ_MEDIA_IMAGES` and `READ_MEDIA_VIDEO`, handling partial access
  (`READ_MEDIA_VISUAL_USER_SELECTED`). **`ACCESS_MEDIA_LOCATION` together with
  `MediaStore.setRequireOriginal()` is required, or the system strips GPS from the bytes you read,
  and every backup loses its location.** `MANAGE_MEDIA` (Android 12+) lets free up space trash
  items without a prompt each time. Play's photo-permissions policy allows broad access for gallery
  and backup apps.

### Device-specific formats

Live Photos (HEIC plus MOV), edited iPhone photos (original, rendition and `.AAE` adjustments),
bursts, ProRAW DNG, spatial photos and videos, Android Motion Photos (MP4 inside JPEG or HEIC,
marked in XMP), and HDR gain maps (iPhone HEIC, Android Ultra HDR JPEG). Upload every original
resource. The server pairs and extracts them. Previews are SDR at first; HDR previews come later.

---

## Web app

- **React + Vite + TanStack Router and Query**, importing the core's presenters, formatting,
  strings and API client, so it says and does what the phone does. The local database and the sync
  client stay on the phone, since the web is online-only. It is built as static files and served by
  the server itself. Same origin, so no CORS, and no separate container and server-URL injection the way
  comical needs.
- **The timeline is a justified layout over month buckets.** `GET /timeline/buckets` returns each
  month's count, from counts the database keeps as photos come and go, so it costs as little at
  100,000 photos as at 100. A part of it, the favorites or the videos
  (`GET /timeline/{part}/buckets`), answers in the same shape and is counted as it is asked for,
  since it is small. The scroll height is exact before any photo loads, and the
  scrubber can jump to any year at once. Each bucket loads as compact columnar JSON (ids, ratios,
  thumbhashes, flags). This is the approach the Google Photos team described in "Building the Google
  Photos Web UI", and Immich's web app works the same way.
- **Uploads:** files or whole folders, picked or dropped anywhere on the page, into the album
  being looked at if there is one. They are grouped by the scanner's own rules
  (`@imagery/contracts/files`), so a Live Photo's still and video, or a RAW and its JPEG, go up as
  one asset. They are hashed in a Web Worker with WebAssembly SHA-256, since `crypto.subtle` exists
  only in a secure context and Imagery is as often opened over plain http at home. Then they are
  checked and sent with the same part protocol. A photo already there is skipped, one in the trash
  comes back out of it, a part lost to a dropped connection is sent again, and Retry sends only
  the parts the server lacks.
- **Settings:** your account and password for everyone. An admin also sees the library's health
  (Scan Now, the missing to confirm), the disk, the list places are named by (Check for Update),
  and the accounts (add one, set a password, which signs out its devices).
- **Share links:** Share on an album, or on photos selected in Photos, makes a link that lets
  people view the photos, or also add their own, with downloads, places, an end and a password
  chosen per link. Sharing lists every link, to copy again, change, turn off, or (for a few
  photos) make into an album. A link's page, `/s/<token>`, is the same app with no account: the
  album in the same grid and viewer, a download where allowed, and Add Photos for a guest who gives
  a name, through the same uploads. The server writes each link page's OpenGraph tags, so a link
  previews in messengers with the album's name and cover (none for a link with a password).
- A viewer with keyboard shortcuts, a map (MapLibre GL), and an installable PWA. The web app is
  online-only, like Google Photos on the web.

---

## Server

### Stack

- **TypeScript on Node 24 LTS**, with **Hono** and **zod** (`@hono/zod-openapi`, which turns the
  contract into OpenAPI 3.1). Comical's server already uses Hono and zod.
- **SQLite in WAL mode** through `better-sqlite3`, used directly: its transactions are synchronous,
  which is exactly the one-writer rule below, and a query builder's async transactions would blur it.
  Why SQLite and not
  Postgres: [LIBRARY.md → The database on a PC](LIBRARY.md#the-database-on-a-pc).
  - **One writer connection** takes every write, which is what keeps the feed in commit order. Reads
    use their own connections, and many can run at once.
  - **Heavy queries run in worker threads,** because the driver is synchronous and a long query on
    the main thread would stall every request.
  - **Bulk work commits in batches,** such as a first import or a re-index, so uploads are never
    stuck behind the writer for long.
- **Vectors in `sqlite-vec`,** searched by brute force. That is fast enough for one household: about
  40 ms over 100k vectors in one third-party benchmark, and about 2 ms with 1-bit vectors re-ranked
  at full precision. Measure it at 500k before relying on it there.
- **Full-text search in FTS5,** and map bounds in an R*Tree index, both built into SQLite.
- **Jobs in a table in the same database.** No queue service, and a job commits in the same
  transaction as the rows that need it.
- **One image, several roles:** `IMAGERY_ROLES=api,worker` by default. The hosted service splits
  them.

### Media pipeline

One job per step per asset. Each is idempotent and keyed by (asset, step, version), so bumping a
version re-runs that step across the library.

1. **Metadata:** exiftool (via exiftool-vendored) and ffprobe; time zone resolution; pairing Live
   Photos and Motion Photos.
2. **Derivatives:** a grid thumbnail (~400px), a viewer preview (~2048px), WebP or AVIF, and a
   thumbhash; a video poster; a transcode only when the original won't play in a browser or its
   bitrate is extreme (H.264 or HEVC MP4 with faststart; HLS later), with VAAPI, QSV or NVENC when
   present.
3. **Place:** offline reverse geocoding from GeoNames, with no third-party calls, the same on the
   server, the phones and the web (`packages/places`). The list is GeoNames' populated places of
   500 people or more (about 237,000, 4 MB), built monthly by `.github/workflows/places.yml`
   (`apps/server/scripts/build-places.ts`) and published to the `places` release beside a
   `places.json` naming the current file. A server downloads it (the image builds the month's in),
   looks for a newer one weekly, and names every photo again in seconds when the version changes,
   from the coordinates in its database, without touching a photo's version. The apps download the
   same file, with or without a server, and name the phone's own photos with it; a photo the server
   has keeps the server's name. GeoNames is asked once a month, not once per install, and a new
   month never waits on an app release. A place is the town whose reach a point falls in, weighing
   the distance to each centre against the town's size (so a point in Los Angeles is Los Angeles,
   not the suburb whose centre is nearer), the district of a city close by as its area, and the
   region and country of a place within 50 km. Later: Overture's division outlines for regions and
   countries, so a border or a strait can't lend a neighbour's.
4. **ML**, when the ML service is configured: an image embedding, faces, and OCR.

**Toolchain trap:** sharp's prebuilt libvips can't decode HEVC-encoded HEIC, which is what iPhones
shoot. Build a base image with libvips compiled against libheif and libde265, plus libraw, ffmpeg
and exiftool. Immich keeps a base-images repo for the same reason.

Optional and later: accept derivatives the phone made at upload time (it decodes HEIC in hardware
for free), tagged with their generator, which the server can rebuild. This matters on Raspberry Pi
servers and for hosting costs.

### Storage

Two modes behind one storage driver interface:

- **Self-hosted, the library is a folder of ordinary files** ([LIBRARY.md](LIBRARY.md)). It can be
  browsed and edited in any program. Imagery places what it receives by a readable template, never
  moves what you put there yourself, and writes what it knows to XMP sidecars. It follows edits,
  moves and new files made by anything else, and the folder alone can rebuild the library. An
  account can be pointed at an existing folder, a NAS share included, which network shares get by
  periodic scans.
- **Hosted, storage is managed:** opaque keys under each instance's prefix in object storage, with
  the database as the source of truth. Its export writes the folder layout.
- **Derivatives live apart from the photos,** in the app's data folder or a storage prefix of their
  own. They can sit on faster or cheaper storage and are never backed up, since they can be rebuilt.
- **Importers:** Google Takeout first, since its JSON sidecars carry the real dates and places.
  The biggest wall around switching is getting out of Google. An importer is a package over the
  public API, the calls a phone backs up with, run where the files are: the server has no importer
  code. The Takeout importer is built, in the web app ([IMPORTING.md](IMPORTING.md)).
- **Export:** everything, with metadata, at any time. A folder library is its own export.

### Search

One query planner over three indexes: metadata filters (date, place, camera, type, person),
full-text in FTS5 (filenames, descriptions, OCR text, place names), and `sqlite-vec` similarity over
the CLIP embedding. Results are ranked together, so "beach Lisbon 2023" works.

What is built is the first two. A word is looked up in `search_text`'s trigram index, so it is found
anywhere in a name as it is typed ("lis" finds Lisbon, "paulo" São Paulo, whatever the case or
accents), and only the photos holding it are read; a word of one or two letters, too short for the
index, is matched in the text itself. Years, months, kinds and favorites are filters beside it.

---

## Machine learning and search

- **The ML service is separate, stateless and optional:** Python with ONNX Runtime (CPU, CUDA,
  OpenVINO). Its HTTP API has four calls: embed image, embed text, faces, OCR. Self-hosters can skip
  it or put it on a GPU machine. The hosted service runs one shared pool for every instance.
- **The same model runs on the phone.** Exported to Core ML (iOS) and LiteRT (Android), it indexes
  device photos, so search works in device-only mode and offline. When a device's `model_id`
  matches the server's, it uploads its vectors with the asset and the server skips that work.
  Brute-force search over 100k int8 vectors on a phone takes milliseconds, so no ANN index is needed
  there. Ente runs CLIP on phones already, so this is proven.
- **Face clustering runs on the server**, over the whole library. Device-only mode clusters on the
  phone over the device's photos.
- **Check model licences before choosing** (still open). SigLIP 2 is Apache-2.0 and multilingual.
  MobileCLIP2 is small and fast but ships under Apple's ML research licence (`apple-amlr`); read it
  before using it in a paid service. InsightFace's pretrained face models, the common default, are
  licensed for non-commercial research only. Use permissively licensed detection and recognition
  models, or buy a licence. For OCR, PaddleOCR / RapidOCR (ONNX) are Apache-2.0. Apple's Vision
  framework OCR is also fine on iOS, because OCR output is just text and doesn't need to match the
  server's.

---

## Self-hosting

```yaml
services:
  imagery:            # API + workers + web app, on Node 24 and Debian trixie
    image: ghcr.io/porksphere/imagery:latest
    ports: [4100:4100]
    volumes: [./library:/library, ./data:/data]   # data/ holds the database and the caches
```

- That is one container (`docker-compose.yml` at the root). The ML service joins it as a second,
  optional one when machine learning comes. Immich's default setup runs four, including Postgres
  and Redis/Valkey.
- **On a PC, use the desktop host** ([LIBRARY.md](LIBRARY.md) → Where the server runs): a tray app
  that runs the server natively against a folder. Docker Desktop on Windows and macOS gets no
  file-change events from a mounted host folder, so Docker is for NAS boxes and Linux servers.
- **Getting to the server:** the app stores a home URL and an away URL and switches by network.
  Tailscale works without setup. **Connect** (paid, below) works with no port forwarding.
- **Finding the server:** Bonjour/mDNS (`_imagery._tcp`) on the LAN, or scanning a QR code from the
  web app's settings.
- **Upgrades:** migrations run at start, and a server opens neither a database nor a folder that a
  newer build wrote. A phone that isn't updated keeps working: the server lists what it can do,
  an app asks before relying on any of it, and each reads past what it doesn't know of the other's
  ([RELEASES.md](RELEASES.md)). `:latest` is the newest release, `:X.Y` stays within one, and
  `:nightly` is main.
- **No outbound calls by default:** no telemetry, offline geocoding, and map tiles from a configured
  source.

---

## Hosted service

### What gets sold

1. **Managed instance:** your own Imagery, run for you, one per family, each person an account on
   it. Sign in with an email; the app looks up your instance, so nobody types a URL. Its people are
   `sam@<family>.imagery.<domain>` ([SHARING.md](SHARING.md) → Between servers).
2. **Connect** for self-hosters: `<family>.imagery.<domain>`, the same family name a hosted plan
   has, so a family moves between the two keeping its addresses; TLS, and a relay for networks that can't
   port-forward. The home server holds an outbound tunnel and the relay routes by SNI without ending
   TLS, so it can't read traffic. The home server gets its certificate through ACME DNS-01, with
   the control plane writing the DNS record.
3. **Offsite backup** for self-hosters: an encrypted, incremental copy of the originals and a
   database dump, with the key held only by the owner. Files are content-hashed and their versions
   kept, so it is incremental by construction.
4. **Push gateway**, free: a self-hosted server can't hold the app's APNs and FCM credentials, so
   notifications (shared album activity, "backup paused") go through a relay. Payloads are encrypted
   to the device, as Matrix push gateways do it.

### Shape

```mermaid
flowchart TB
  CP["Control plane<br/>accounts · billing · provisioning · DNS · catalog"]
  Relay["Connect relay<br/>SNI passthrough"]
  Push["Push gateway<br/>APNs / FCM"]
  subgraph Cell["Cell (one per region)"]
    I1["instance A<br/>own SQLite on a volume"]
    I2["instance B<br/>own SQLite on a volume"]
    MLp["shared ML + transcode pool"]
  end
  S3[("Object storage<br/>photos + Litestream copies<br/>prefix + key per instance")]
  Home["Self-hosted server at home"]
  CP --> Cell
  I1 --> S3
  I2 --> S3
  I1 --> MLp
  I2 --> MLp
  Home -->|"outbound tunnel"| Relay
  Home -->|"encrypted offsite backup"| S3
  Home -->|"notifications"| Push
  I1 -->|"notifications"| Push
```

- **One instance per customer, running the self-host image.** One code path; per-customer
  rollouts and rollback; and "take it home" in either direction. The export writes the folder
  layout with its sidecars, which a self-hosted server reads as it is, and a folder library imports
  into a hosted instance the same way.
- **Two customers sharing an album is sharing between servers**, between two instances in the same
  cell, over the same protocol a self-hosted server uses ([SHARING.md](SHARING.md)).
- **Each instance owns a small volume for its database file,** and Litestream streams every change
  to object storage. A lost machine is restored from there, and an instance moves to another
  machine the same way. Instances still stop when idle (Fly Machines autostop keeps the volume).
  Phones upload at random times, and a cold start of a second or two is fine for a background
  upload.
- **Shared pools for expensive things:** ML and transcoding are stateless HTTP services. The
  instance-per-customer model only works because they are.
- **Encryption at rest per instance** (a separate key for each instance's storage prefix and
  database).
- **The control plane is its own service and database.** Instances talk to each other only through
  the sharing protocol, exactly as two self-hosted servers would.
- **Billing on the web** (Stripe). The rules for in-app purchase and for linking out to a web
  checkout differ by store and storefront, and changed through 2025's US court rulings. Build sign-in
  into the apps, sell on the web, and check the current rules before adding any purchase UI to the
  apps.
- **No database pooling many customers.** SQLite rules it out, and one instance per customer is the
  model anyway. A cheap tier would run small instances, not share one database.

---

## Security and privacy

- **Every connection is encrypted in transit,** whether or not the library is end-to-end encrypted.
  The two are different things. TLS stops anyone between a phone and the server from reading or
  changing anything, and that is what remote access to a home server needs. End-to-end encryption
  would also hide the photos from the server itself, which on your own server guards you from
  yourself. Off the LAN the app speaks only HTTPS, and plain HTTP is allowed only to local and
  private addresses. A server gets its certificate in one of four ways: a reverse proxy with Let's
  Encrypt (Caddy does it unattended), Tailscale's certificates, Connect, or a self-signed one whose
  fingerprint the pairing QR code carries, so the app pins it and nothing else.
- **The main library is not end-to-end encrypted.** On your own server it guards you
  from yourself. Hosted, it would cost server-side search, faces, transcoding, share-link previews
  and ML on the web, which is the feature set this product is copying. Ente shows full end-to-end
  encryption can be built, and also that every feature then costs more and some go away (no ML on
  their web app). Be plain in the hosted service's privacy page that the operator could technically
  read the data.
- **End-to-end encryption where it is cheap:**
  - **Locked Folder:** items encrypted on the device with a key from a passphrase. The server stores
    ciphertext, with no thumbnails and no ML. Google Photos has the same feature.
  - **Offsite backup:** the server encrypts with the owner's key before upload.
- **Auth:** passwords with 2FA, passkeys, and OIDC for self-hosters (Authelia, Authentik). Each
  device has a revocable session. API keys for scripts. Mobile sign-in through
  `ASWebAuthenticationSession` or Custom Tabs.
- **Media URLs:** a same-origin cookie on the web, a header on mobile, and short-lived signed URLs
  for share links and presigned storage.
- Rate limits on auth and share links: ten failures from an address in a quarter of an hour, and
  it waits (`apps/server/src/limits.ts`; a reverse proxy on the same machine or network is believed
  about whom it forwards for). An audit log for sharing and deletes.

---

## Contracts and the conformance suite

- **`packages/contracts`** holds the API and the sync event types as zod schemas. The server, the
  core and the web app import them directly. They also generate OpenAPI 3.1, for other people's
  clients and scripts. It holds the protocol number and the list of abilities too, and the one
  reader of a feed's lines that every side uses ([RELEASES.md](RELEASES.md)).
- **The conformance suite** is a set of scripted scenarios run against a real server in Docker:
  the same hash uploaded twice; a delete made while offline; joining a shared album mid-sync; a
  cursor past the compaction window; a Live Photo arriving in parts; a long transaction holding the
  feed. The core's tests run every scenario in CI. The sync contract is the part of this system most
  likely to break silently, and this is what catches it.

---

## Keeping three clients in step

With a TypeScript core, behaviour and wording are one implementation, used by the phone and the
web app alike. What gets written more than once is the view: `@expo/ui` SwiftUI on iOS, `@expo/ui`
Compose on Android, the DOM on the web, and the media kit in Swift and Kotlin. The goal is the same
product everywhere, not the same pixels. Apple Photos and Google Photos look different on purpose,
and each Imagery app should look like its platform.

| Must match everywhere | Should differ by platform |
|---|---|
| Features, and what each one does | Controls, bars, sheets, menus |
| Names and wording ("Free up space", "Locked Folder") | Navigation idioms (edge swipe, predictive back, sidebar) |
| Where things live (the tabs, what is in Collections) | Typeface and type scale |
| Rules: what delete does, what "backed up" means, how days are grouped and titled | Motion (Photos' flight of the photo alone, Compose's shared element) |
| Brand: accent colour, app icon, illustrations, empty-state copy | Glyphs (SF Symbols, Material Symbols, lucide), mapped one to one |
| Grid densities, thumbnail sizes, the order of things | |

### 1. The UI decides nothing

This is comical's widget rule ("The widget decides nothing") applied to whole apps. Every rule,
every bit of state and every word a user reads lives in `packages/core`, as a **presenter** per
screen: plain TypeScript, events in, one state object out. The sections and their titles arrive
already formatted, the backup status line already worded, and the selection bar's actions already
chosen. The phone and the web reach a presenter through the same hook. The media kit follows the
same rule: it reads section titles and badges from the database or from props, already worded, and
formats nothing itself.

### 2. One model, one renderer per platform

This is the pattern comical's settings already use. `settings-form.ts` holds a screen's fields and
is the only place a row is added. `settings-list.tsx` and `settings-list.ios.tsx` draw them, and
each renderer's switch over the field kinds must be complete or the typecheck fails. Imagery uses
it for every screen whose components differ by platform: `album-screen.ts` is the model, with
`album-screen.ios.tsx`, `.android.tsx` and `.web.tsx` as renderers. A new field or action reaches
every platform at once, or the typecheck stops it. Comical's `platform-contracts.ts`, which checks
each platform file against its base, comes along from the first commit.

### 3. One source for tokens, strings, icons and test ids

All four live in `design/`, and CI regenerates their outputs and fails if the committed copies are
stale.

- **`tokens.json`** (W3C design-tokens format): brand colours with light and dark values, semantic
  roles, the spacing scale, radii, grid densities, thumbnail sizes. It generates a TypeScript theme
  for the screens, CSS variables for the web, and Swift and Kotlin constants for the media kit and
  the extensions. The platforms' type scales are not tokens.
- **`strings/<locale>.json`**: every user-facing string by key, plurals included, written and
  translated once. Screens on the phone and the web read the TypeScript catalogue. Native catalogues
  (`.xcstrings`, `strings.xml`) are generated only for what native code shows on its own: widgets,
  the share extension, the background runner's notifications.
- **`icons.yaml`**: one concept, three glyphs
  (`favorite: {sf: heart, material: favorite, lucide: heart}`), the way comical's
  `material-symbols.ts` pairs SF and Material symbols. A screen names a concept, never a glyph.
- **`test-ids.yaml`**: accessibility identifiers shared by every platform, so one Maestro flow runs
  on iOS and Android and the web flow uses the same names.

### 4. A spec per screen, and a parity list

- **`spec/screens/<screen>.md`**: the screen's purpose, its states (loading, empty, error,
  offline, selecting), its actions, its string keys, and a short "differs by platform" list. It is
  the contract the renderers draw to, as comical's `docs/WIDGETS.md` is for its two widget
  implementations. A change to a screen changes its spec in the same PR.
- **`spec/parity.yaml`**: every feature and screen, with a status per platform: `done`, `planned`,
  or `never` with a reason. CI fails when a feature has a spec but a platform has no line for it. A
  gap is allowed. An unrecorded one is not. This matters most for the media kit, which really is
  written twice, and for the screens only one surface has.

### 5. See them side by side

- Maestro flows screenshot each screen state on the iOS simulator (on CI's macOS runner) and the
  Android emulator, and Playwright does the same on the web, all from one seeded demo library, like
  comical's demo mode.
- CI collects them into one page per PR, each state in three columns, so drift that can be seen
  gets caught in review.

### How the work goes

- **A feature lands on every platform in one PR**, or one series merged together, or it gets a
  `planned` line in `parity.yaml`.
- **Most features are TypeScript only:** a model, a presenter, and a renderer per platform. The
  renderers are the mechanical part, and the part an agent is good at.
- **Media kit changes ship on iOS first.** They can be tried out in Kotlin first, where the loop is
  fast.
- **The web is not a third copy of the phone app.** It is a desktop surface: bulk management,
  uploads from a computer, server admin, sharing. It shares the core, so it uses the same names,
  rules and wording, but its screens are its own, and backup and on-device features have no web
  version.

Considered and set aside:

- **Native shells over a Kotlin Multiplatform core**, this proposal's first draft. It fits the media
  APIs best, but without a Mac every iOS UI change would be a CI build. Worth reopening only if a
  Mac joins the setup and React Native's navigation seam turns out to hurt.
- **Compose Multiplatform on iOS.** On iOS it draws its own controls instead of the system's, which
  is the same reason Flutter is out.

---

## Repo layout

```
imagery/
├── apps/
│   ├── mobile/       Expo app: screens and renderers. modules/ is the media kit (Swift + Kotlin),
│   │                 targets/ the share extension and the widgets
│   ├── web/          React + Vite
│   └── server/       TypeScript: API, sync feed, workers; serves the web app
├── packages/
│   ├── contracts/    zod schemas for the API and the sync events → OpenAPI
│   └── core/         presenters, formatting, API client; and, for the phone only,
│                     the SQLite schema and migrations, sync client, outbox, upload planner
├── design/           tokens, strings, icon map, test ids → generated per platform
├── spec/             a spec per screen, parity.yaml
├── ml/               Python + ONNX Runtime, stateless inference service
├── cloud/            later: control plane, relay, push gateway
├── deploy/           Dockerfiles, base image, compose, hosting manifests
└── docs/
```

A Bun workspace, as in comical. Node runs the server process, since sharp and other native addons
are most at home there.

---

## Roadmap

The phases, what is built of each and what comes next are in [ROADMAP.md](ROADMAP.md).

---

## Open decisions

### Decided

- **End-to-end encryption:** none for the main library; TLS on every connection; a Locked Folder
  and offsite backups are end-to-end encrypted.
- **Licence:** deferred until the first outside contribution or the first release meant to be
  installed, whichever comes first.
- **Name, bundle id and domain:** "Imagery" and `com.porksphere.imagery` for now. With
  sideloading, a later rename costs a sign-in and a re-scan, since the phone's database is rebuilt
  from the photo library and the server.
- **Distribution:** sideloading for now (see [Distribution](#distribution-sideloading-for-now)).
- **Delete:** delete means everywhere, to a 30-day trash, with undo. Free up space is the
  separate "this device only" action. A delete made on another device asks before removing the
  local copy.
- **Albums:** Imagery keeps its own. The iPhone's albums show read-only under "On this device".
- **What backs up:** the whole library by default, as Google Photos does on iOS.
- **Minimum versions:** iOS 26 and Android 14 (API 34). That means no fallbacks for Liquid Glass,
  `BGContinuedProcessingTask`, user-initiated data transfer jobs or partial photo access.
- **The lead app:** iOS.
- **Machine learning:** held off entirely until after phase 5. When it comes, every embedding is
  stored with its `model_id`, and the choice of models (and their licences) is made then.
- **Selling:** nothing yet. The first goal is proving the app and the local server.
- **A Mac:** none now, but supported eventually. The media kit's Swift is built in CI until then,
  and nothing else in the design depends on having one.
- **The database:** SQLite everywhere: on the desktop, in Docker, and one file per hosted instance.
- **The library folder:** month folders by default, filed by the local date taken; writing changes
  into photos off by default (see [LIBRARY.md](LIBRARY.md) → Decided).
- **Sharing:** see [SHARING.md](SHARING.md) → Decided.
- **Accounts:** a server has many accounts (a family, friends), each with its own library. The app
  signs in to one at a time, with its database kept per server and account so an account switcher
  can come later.

### Defaults taken unless you say otherwise

- Originals only. No "storage saver" recompression.
- Crash reports opt-in, no analytics. A self-hosted server makes no outbound calls unless its admin
  turns them on.
- Maps: MapKit on iOS. MapLibre with OpenFreeMap tiles on Android and the web, with the tile source
  configurable.
- Self-hosted servers have local accounts and OIDC. Hosted instances sign in through the control
  plane, which acts as their OIDC provider.
- Stable Expo and React Native releases. A beta only where comical has already proven it.

---

## Sources

- Immich: [technology stack](https://docs.immich.app/overview/technology-stack),
  [sync v2](https://immich.app/blog/sync-v2), [mobile backup](https://docs.immich.app/features/mobile-backup)
- Ente: [self-hosting](https://help.ente.io/self-hosting/installation/manual),
  [machine learning](https://help.ente.io/photos/features/search-and-discovery/machine-learning),
  [ML overview](https://ente.com/ml/)
- Apple: [pausing and resuming uploads](https://developer.apple.com/documentation/foundation/pausing-and-resuming-uploads),
  [WWDC23: Build robust and resumable file transfers](https://developer.apple.com/videos/play/wwdc2023/10006),
  [WWDC22: Discover PhotoKit change history](https://developer.apple.com/videos/play/wwdc2022/10132),
  [BGContinuedProcessingTask expiry reports](https://developer.apple.com/forums/thread/805554)
- Android: [user-initiated data transfer](https://developer.android.com/develop/background-work/background-tasks/uidt),
  [MediaProvider generations](https://source.android.com/docs/core/media/media-provider)
- [tus and the IETF resumable uploads draft](https://tus.io/blog/2023/08/09/resumable-uploads-ietf)
- Expo: [SDK 58](https://expo.dev/changelog/sdk-58), [@expo/ui](https://docs.expo.dev/versions/v58.0.0/sdk/ui/)
- Models: [MobileCLIP2 model card and licence](https://huggingface.co/apple/MobileCLIP2-B)
