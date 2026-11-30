# Imagery architecture (proposal)

Status: proposal, 2026-11-30. Nothing here is built yet. Sections marked **Decide** need an answer
before the code they shape is written.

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

- **Native UI on each platform.** UIKit and SwiftUI on iOS, Jetpack Compose on Android. The grid,
  the viewer and backup are native code in any design, so the only real choice is the shell around
  them. Here the native shell wins (see [Why not Expo this time](#why-not-expo-this-time)).
- **One shared data core in Kotlin Multiplatform (KMP)**: the local database, the sync client, the
  upload planner, the API client, and a presenter for each screen. It is written once and used by
  both apps, which only render its state. Android needs Kotlin anyway. Shared tokens, strings and
  icons and a spec per screen keep all three clients in step
  (see [Keeping three clients in step](#keeping-three-clients-in-step)).
- **TypeScript for the server and the web app.** One API contract is the source of truth, and the
  web client and the Kotlin client are generated from it.
- **The phone is local-first.** A SQLite database on the device holds the timeline: the device's
  own photos and the server's photos, merged on content hash. Every screen reads that database, so
  the app works the same with or without a server.
- **Sync is a gapless change feed plus an outbox.** The server streams changes as JSON Lines from a
  cursor. The device sends its edits as idempotent operations. Uploads go in parts that map onto
  each OS's background transfer APIs and onto S3 multipart uploads.
- **Originals are immutable.** Edits are non-destructive. Thumbnails, previews and transcodes are
  disposable and can be rebuilt.
- **The server is one image, plus Postgres with pgvector, plus an optional ML service.** There is no
  Redis: jobs run from a queue in Postgres. Media processing uses libvips, ffmpeg and exiftool.
- **Machine learning runs in both places.** The server indexes everything it holds. The phone
  indexes its own photos with the same model, so search works with no server and the vectors match.
- **No end-to-end encryption for the main library** (**Decide**). Features at Google Photos' level
  need the server to see pixels. End-to-end encryption is kept for a Locked Folder and for offsite
  backups, where it costs little.
- **Hosting means one instance per customer**, running the same image as self-hosting, on shared
  Postgres, object storage and ML pools. A separate control plane handles accounts, billing,
  provisioning, the relay and push notifications.

```mermaid
flowchart LR
  subgraph Phone["iOS / Android app"]
    UI["Native UI<br/>UIKit + SwiftUI / Compose"]
    Core["Shared core (KMP)<br/>local DB · sync · upload planner"]
    Media["Platform media layer<br/>PhotoKit / MediaStore<br/>background transfers · on-device ML"]
    UI --> Core
    Core <--> Media
  end
  subgraph Server["Imagery server (one image)"]
    API["API + sync feed<br/>TypeScript"]
    Workers["Workers<br/>metadata · thumbnails · video"]
    Web["Web app<br/>static files"]
  end
  ML["ML service<br/>stateless, optional"]
  PG[("Postgres + pgvector")]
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

1. **End-to-end encryption or not** (**Decide**). This decides where thumbnails, search, faces,
   transcoding and share-link previews can be computed. Retrofitting it means rewriting the server.
   Recommendation: no for the main library; see [Security and privacy](#security-and-privacy).
2. **Asset identity.** A server asset id (UUIDv7) plus a content checksum: SHA-256 of the original
   file's bytes. SHA-256 is built into CryptoKit, `MessageDigest`, Node and WebCrypto, and ARM
   phones accelerate it in hardware. The checksum is how a device photo and a server photo are known
   to be the same photo, so the algorithm can never quietly change.
3. **The sync cursor's meaning.** Clients store it. If it can skip a change, data silently goes
   missing. See [Sync](#sync).
4. **Originals are immutable, and an asset is a set of files.** A Live Photo is a HEIC and a MOV.
   An edited iPhone photo is the original, the rendered version and the adjustment data. A Motion
   Photo is a JPEG with an MP4 inside it. A model of one file per asset breaks on day one.
5. **Each embedding is stored with its `model_id`.** Vectors from different models never mix.
   Changing models means re-indexing, so pick carefully and record which model made what.
6. **Instance identity and tenancy.** Each server has an instance id and a key pair from its first
   start. That is what lets it later register with the relay, the push gateway and offsite backup
   without being reinstalled.
7. **Licence** (**Decide**). Immich and Ente are both AGPL-3.0. AGPL plus a contributor licence
   agreement keeps you able to dual-license and stops a competitor from hosting your code closed.
   MIT or Apache gives that away.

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
  taken_offset  minutes from UTC, from EXIF OffsetTimeOriginal or the GPS position's time zone
  width, height, orientation, duration
  thumbhash     ~25 bytes, so the grid paints before any thumbnail arrives
  favorite, archived, locked, deleted_at (trash), description
  lat, lon, place_id, camera fields …

asset_file                    every file that makes up or derives from an asset
  asset_id
  role          original | rendition | paired_video | sidecar | thumbnail | preview | transcode | motion_video
  storage_key, mime, bytes, checksum, width, height
  generator     which pipeline version made it (null for originals)
```

The timeline groups by the photo's **local** date (`taken_at + taken_offset`), not by UTC. A photo
taken at 11pm in Tokyo belongs to that day in Tokyo.

### Server tables (Postgres)

`user`, `library`, `library_member` (partner sharing), `asset`, `asset_file`, `album`,
`album_asset`, `album_member`, `share_link`, `person`, `face` (bounding box, embedding, person),
`asset_embedding` (model id, vector), `asset_text` (OCR text and `tsvector`), `place` (offline
reverse geocoding from GeoNames), `device`, `upload`, `upload_part`, `tombstone` (checksums the user
deleted), `change_log`, `op_log` (operation ids already applied), and the job queue's tables.

### Device tables (SQLite, owned by the core)

- `local_asset`: platform id (`PHAsset.localIdentifier` or MediaStore id), modification date, size,
  checksum (empty until hashed), backup state.
- `remote_asset`: a copy of the server's asset metadata, written only by the sync client.
- `timeline`: a view over both, joined on checksum. Each row is local-only, remote-only, or both.
  That is the cloud badge.
- `album`, `album_item`: Imagery's own albums. They live on the device and sync when there is a
  server, so they work in device-only mode too.
- `asset_scope`: which scopes (your library, a partner's, a shared album) each remote asset is
  visible through. Leaving an album then removes only what that album alone showed.
- `outbox`, `upload_task`, `sync_cursor`, `local_embedding`.

---

## Sync

### The change feed (server to device)

Every write to a synced table adds a row to `change_log` in the same transaction:

```
change_log(seq bigserial, txid xid8 default pg_current_xact_id(), scope_id, entity, entity_id, op)
```

The trap: a sequence number or a timestamp taken *inside* a transaction is not commit order. A
transaction that takes seq 41 can commit after one that took seq 42. A reader that has passed 42
then never sees 41. Immich's `clock_timestamp()` UUIDv7 ids have the same shape. (Whether that
bites them in practice is my inference, not something their post discusses.)

The fix needs no lock. Order the feed by `(txid, seq)`, and serve only rows with
`txid < pg_snapshot_xmin(pg_current_snapshot())`. That is everything written by transactions that
have finished, with no older transaction still open. Any transaction older than the cursor had
already finished when the cursor was served, so nothing can appear behind it later. The cost is
that a long transaction holds the feed back, so writes stay short. Bulk jobs commit in batches.

- `GET /sync/feed?cursor=…` streams `application/jsonl`, one event per line:
  `{"type":"AssetV1","data":{…}}`, `{"type":"AssetDeleteV1","data":{"id":…}}`,
  `{"type":"ScopeAddedV1",…}`, and a final `{"type":"CursorV1","cursor":…}`. Event types are
  versioned. The server keeps writing old versions for older app builds, so an app and a server can
  be upgraded independently.
- The device writes events in batches and moves its cursor only after the batch is saved. There is
  no separate ack call, because the next request carries the cursor.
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

1. **Detect** new and changed device assets (per platform, below).
2. **Hash** the original's bytes with streaming SHA-256. Cache the result by
   (platform id, modification date, size).
3. **Check.** `POST /uploads/check {checksums}` reports each one as present, trashed,
   tombstoned (you deleted it) or missing.
4. **Create.** `POST /uploads` names the asset's files (original, paired video, rendition) and
   metadata, and returns an upload id and a plan of parts.
5. **Transfer.** Each part is its own upload from a file on disk, which is the only kind of upload a
   background session runs. Most photos fit in one part, and create, transfer and complete then
   happen in one request.
6. **Complete.** The server checks sizes and checksums, creates the asset with all its files at
   once (never half a Live Photo), and queues processing.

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
│  Native UI                                  │  per platform
│  grid · viewer · editor · screens · bars    │
├─────────────────────────────────────────────┤
│  Platform media layer                       │  per platform
│  PhotoKit / MediaStore · hashing · export   │
│  background transfers · thumbnail loading   │
│  on-device ML (Core ML / LiteRT)            │
├─────────────────────────────────────────────┤
│  Shared core (Kotlin Multiplatform)         │  once
│  SQLDelight schema + migrations             │
│  timeline queries · sync client · outbox    │
│  upload planner · API client (Ktor)         │
│  screen presenters: state, rules, wording   │
└─────────────────────────────────────────────┘
```

The core decides **what** happens: which assets to hash, which to upload, what the timeline is.
The platform layer does what only the OS can do: read the photo library, run transfers in the
background, decode images, run models. On iOS the core is an XCFramework, and the UIKit grid reads
timeline buckets through its generated queries. If KMP on iOS gets in the way, the core is small
enough (a few thousand lines) to write twice against the [conformance suite](#contracts-and-the-conformance-suite).

The pattern is proven. Element X (Matrix) puts one shared sync core under a SwiftUI app and a
Compose app.

### Why not Expo this time

Comical chose React Native because its core is TypeScript bridges that have to run in a JS engine
(`docs/ARCHITECTURE.md` there: "the single biggest reason RN wins"). Imagery's core is the opposite
kind of thing: PhotoKit, MediaStore, background transfer, and a grid of 100k thumbnails. Those are
native APIs. The same argument gives the opposite answer.

What stays native in an Expo version anyway: the timeline grid (pinch between densities over a
whole library is not a JS-virtualized list), the viewer, the editor, the backup engine (it must run
with no JS booted), the share extension and widgets. What Expo would add is a seam between those
native surfaces and React Native navigation. Comical's `docs/NATIVE-HACKS.md` lists 27 items it
took to make React Native's iOS bars behave like the system's. A photos app crosses that seam more
than a comic reader does: grid to viewer zoom, selection toolbars, bars that hide with the viewer's
chrome.

**If you'd rather stay in Expo,** the rest of this document holds. The core and the media kit
become local Expo modules, the screens are React Native with `@expo/ui` (stable since SDK 56), and
the web app could share TypeScript with the phone. The cost is the seam, and a third language at
it.

### iOS (target iOS 18+, designed for 26/27 and Liquid Glass)

- **Tabs:** Library, Collections, Search (the system search tab), as Photos has had again since
  iOS 26. `UITabBarController` or `TabView(.sidebarAdaptable)`, so iPad gets the sidebar for free.
- **Timeline grid:** a `UICollectionView` with a custom layout. Pinch moves between column counts
  with an interactive layout transition, then to Months and Years. Date scrubber, drag-to-select,
  and context menus with previews. Device thumbnails come from `PHCachingImageManager`. Remote
  thumbnails come from an image pipeline with a disk cache (Nuke), and thumbhash paints first.
  SwiftUI's `LazyVGrid` can't do the pinch transitions or control prefetching at this size.
- **Viewer:** a paging collection with one zooming scroll view per page, `AVPlayer` for video, and
  `PHLivePhotoView`. The iOS 18 zoom transition (`preferredTransition = .zoom`) runs grid to viewer
  and back, with the system's interactive swipe-down dismiss. There is a filmstrip, and an info
  sheet with a map and EXIF.
- **Screens** such as albums, sharing, people and settings are SwiftUI, hosted in the UIKit
  navigation.
- **Extensions:** a share extension ("Save to Imagery"), WidgetKit widgets (memories, a featured
  photo), and App Intents.

### Android (target API 29+, designed for 36 and Material 3 Expressive)

- **Shell:** Compose with `NavigationSuiteScaffold`, a bottom bar on phones and a rail on foldables
  and tablets. Edge to edge, with predictive back.
- **Timeline grid:** `LazyVerticalGrid` with pinch between densities (`animateItem` placement), a
  fast-scroll date scrubber, and drag-to-select. Thumbnails come from Coil 3:
  `ContentResolver.loadThumbnail` for device items, and HTTP with a disk cache for remote ones.
- **Viewer:** `HorizontalPager` with a zoomable, subsampling image view for huge photos (for
  example, saket's telephoto), Media3 ExoPlayer, and Motion Photo playback. A shared-element
  transition (`SharedTransitionLayout`) runs grid to viewer.
- **Glance widgets**, and a share target.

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

- **React + Vite + TanStack Router and Query**, built as static files and served by the server
  itself. Same origin, so no CORS, and no separate container and server-URL injection the way
  comical needs.
- **The timeline is a justified layout over month buckets.** `GET /timeline/buckets` returns each
  month's count and aspect ratios. The scroll height is exact before any photo loads, and the
  scrubber can jump to any year at once. Each bucket loads as compact columnar JSON (ids, ratios,
  thumbhashes, flags). This is the approach the Google Photos team described in "Building the Google
  Photos Web UI", and Immich's web app works the same way.
- **Uploads:** drag and drop, hashed in a Web Worker, sent with the same part protocol.
- **Share pages:** the server renders a light HTML page with OpenGraph tags for each public link,
  so links preview in messengers.
- A viewer with keyboard shortcuts, a map (MapLibre GL), and an installable PWA. The web app is
  online-only, like Google Photos on the web.

---

## Server

### Stack

- **TypeScript on Node 24 LTS**, with **Hono** and **zod** (`@hono/zod-openapi`, which turns the
  contract into OpenAPI 3.1). Comical's server already uses Hono and zod.
- **Postgres 17+ with pgvector**, through **Kysely** for typed SQL and streaming reads. The stock
  `pgvector/pgvector` image works, so no custom database image. HNSW indexes are plenty at one
  household's scale (up to a few million vectors).
- **Jobs in Postgres** (graphile-worker or pg-boss). One less service to run, and jobs commit in the
  same transaction as the rows that need them.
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
3. **Place:** offline reverse geocoding from GeoNames, with no third-party calls.
4. **ML**, when the ML service is configured: an image embedding, faces, and OCR.

**Toolchain trap:** sharp's prebuilt libvips can't decode HEVC-encoded HEIC, which is what iPhones
shoot. Build a base image with libvips compiled against libheif and libde265, plus libraw, ffmpeg
and exiftool. Immich keeps a base-images repo for the same reason.

Optional and later: accept derivatives the phone made at upload time (it decodes HEIC in hardware
for free), tagged with their generator, which the server can rebuild. This matters on Raspberry Pi
servers and for hosting costs.

### Storage

A storage driver interface with two implementations: local filesystem and S3-compatible.

- **Self-hosted originals use a readable layout**, from a template
  (`library/<user>/<yyyy>/<mm>/<filename>`), with metadata edits written to XMP sidecars. A
  self-hoster's files stay useful outside Imagery. That is a selling point.
- **Hosted originals use opaque keys** under each instance's prefix.
- **Derivatives live apart from originals**, can sit on faster or cheaper storage, and are never
  backed up, since they can be rebuilt.
- **External libraries:** read-only folders (an existing NAS photo share), scanned periodically,
  since inotify is unreliable on network shares.
- **Importers:** Google Takeout first (its JSON sidecars carry the real dates and places). The
  biggest wall around switching is getting out of Google.
- **Export:** everything, with metadata, at any time.

### Search

One query planner over three indexes: metadata filters (date, place, camera, type, person), Postgres
full-text (filenames, descriptions, OCR text, place names), and pgvector similarity over the CLIP
embedding. Results are ranked together, so "beach Lisbon 2023" works.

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
- **Check model licences before choosing** (**Decide**). SigLIP 2 is Apache-2.0 and multilingual.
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
  imagery:            # API + workers + web app
    image: ghcr.io/porksphere/imagery:latest
    volumes: [./library:/library, ./data:/data]
    environment: [DATABASE_URL=postgres://imagery@postgres/imagery]
  postgres:
    image: pgvector/pgvector:pg17
  imagery-ml:         # optional
    image: ghcr.io/porksphere/imagery-ml:latest
```

- That is three containers, one of them optional. Immich's default setup runs four, including
  Redis/Valkey.
- **Getting to the server:** the app stores a home URL and an away URL and switches by network.
  Tailscale works without setup. **Connect** (paid, below) works with no port forwarding.
- **Finding the server:** Bonjour/mDNS (`_imagery._tcp`) on the LAN, or scanning a QR code from the
  web app's settings.
- **Upgrades:** migrations run at start. The API and feed keep older event versions, so an
  un-updated phone keeps working.
- **No outbound calls by default:** no telemetry, offline geocoding, and map tiles from a configured
  source.

---

## Hosted service

### What gets sold

1. **Managed instance:** your own Imagery, run for you. Sign in with an email; the app looks up your
   instance, so nobody types a URL.
2. **Connect** for self-hosters: `you.imagery.<domain>`, TLS, and a relay for networks that can't
   port-forward. The home server holds an outbound tunnel and the relay routes by SNI without ending
   TLS, so it can't read traffic. The home server gets its certificate through ACME DNS-01, with
   the control plane writing the DNS record.
3. **Offsite backup** for self-hosters: an encrypted, incremental copy of the originals and a
   database dump, with the key held only by the owner. Originals are immutable and content-hashed,
   so it is incremental by construction.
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
    I1["instance A"]
    I2["instance B"]
    PGc[("Postgres cluster<br/>one database per instance")]
    MLp["shared ML + transcode pool"]
  end
  S3[("Object storage<br/>prefix + key per instance")]
  Home["Self-hosted server at home"]
  CP --> Cell
  I1 --> PGc
  I2 --> PGc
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
  rollouts and rollback; and "take it home" in either direction, since a pg_dump plus a storage
  copy moves a library between hosted and self-hosted.
- **Instances are stateless** (all state is in Postgres and object storage), so they can be
  scheduled anywhere and stop when idle (Fly Machines autostop, or Kubernetes with KEDA). Phones
  upload at random times, and a cold start of a second or two is fine for a background upload.
- **Shared pools for expensive things:** ML and transcoding are stateless HTTP services. The
  instance-per-customer model only works because they are.
- **Encryption at rest per instance** (a separate key for each instance's storage prefix and
  database).
- **The control plane is its own service and database.** Instances never talk to each other.
- **Billing on the web** (Stripe). The rules for in-app purchase and for linking out to a web
  checkout differ by store and storefront, and changed through 2025's US court rulings. Build sign-in
  into the apps, sell on the web, and check the current rules before adding any purchase UI to the
  apps.
- A single pooled multi-tenant database is possible later, for a cheap tier, because the server is
  multi-user from the start. Don't build it before it's needed.

---

## Security and privacy

- **The main library is not end-to-end encrypted** (**Decide**). On your own server it guards you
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
- Rate limits on auth and share links. An audit log for sharing and deletes.

---

## Contracts and the conformance suite

- **`contracts/`** holds the API and the sync event types as zod schemas. It generates OpenAPI 3.1,
  a TypeScript client for the web, and Kotlin models for the core (openapi-generator, kotlinx
  serialization, multiplatform).
- **The conformance suite** is a set of scripted scenarios run against a real server in Docker:
  the same hash uploaded twice; a delete made while offline; joining a shared album mid-sync; a
  cursor past the compaction window; a Live Photo arriving in parts; a long transaction holding the
  feed. The core's tests run every scenario in CI. The sync contract is the part of this system most
  likely to break silently, and this is what catches it.

---

## Keeping three clients in step

Going native on each platform means writing the **views** three times, not the app. The goal is the
same product everywhere, not the same pixels. Apple Photos and Google Photos look different on
purpose, and each Imagery app should look like its platform.

| Must match everywhere | Should differ by platform |
|---|---|
| Features, and what each one does | Controls, bars, sheets, menus |
| Names and wording ("Free up space", "Locked Folder") | Navigation idioms (edge swipe, predictive back, sidebar) |
| Where things live (the tabs, what is in Collections) | Typeface and type scale |
| Rules: what delete does, what "backed up" means, how days are grouped and titled | Motion (UIKit's zoom transition, Compose's shared element) |
| Brand: accent colour, app icon, illustrations, empty-state copy | Glyphs (SF Symbols, Material Symbols, lucide), mapped one to one |
| Grid densities, thumbnail sizes, the order of things | |

Five mechanisms keep the left column true. Each one is small.

### 1. The UI decides nothing

This is comical's widget rule ("The widget decides nothing") applied to whole apps. Every rule,
every bit of state and every word a user reads lives in the core, as a **presenter** per screen.
A presenter takes events and returns one state object: the sections and their titles already
formatted, the backup status line already worded, the actions the selection bar offers. UIKit and
SwiftUI on iOS and Compose on Android render that state and send events back. The ViewModel is
shared through KMP (androidx's ViewModel is multiplatform), and SKIE turns its flows and sealed
classes into Swift async sequences and enums.

Two renderers of one state object can't disagree about behaviour, only about looks, and looks are
the column that should differ.

### 2. One source for tokens, strings, icons and test ids

All four live in `design/`, and CI regenerates their outputs and fails if the committed copies are
stale.

- **`tokens.json`** (W3C design-tokens format): brand colours with light and dark values, semantic
  roles, the spacing scale, radii, grid densities, thumbnail sizes. Style Dictionary generates a
  Swift asset catalog and constants, a Compose theme, and CSS variables. The platforms' type scales
  are not tokens.
- **`strings/<locale>.json`**: every user-facing string by key, plurals included. It generates
  `Localizable.xcstrings`, `strings.xml` and the web's message catalogue, so the wording is written
  once and translated once. A key used on one platform shows up in the parity report as missing on
  the others.
- **`icons.yaml`**: one concept, three glyphs
  (`favorite: {sf: heart, material: favorite, lucide: heart}`), the way comical's
  `material-symbols.ts` pairs SF and Material symbols. Each platform gets a generated enum, so a
  screen names a concept, never a glyph.
- **`test-ids.yaml`**: accessibility identifiers, generated for all three. One Maestro flow then
  runs on iOS and Android, and the web flow uses the same names.

### 3. A spec per screen, and a parity list

- **`spec/screens/<screen>.md`**: the screen's purpose, its states (loading, empty, error,
  offline, selecting), its actions, its string keys, and a short "differs by platform" list. It is
  the contract the renderers draw to, as comical's `docs/WIDGETS.md` is for its two widget
  implementations. A change to a screen changes its spec in the same PR.
- **`spec/parity.yaml`**: every feature and screen, with a status per platform: `done`, `planned`,
  or `never` with a reason. CI fails when a feature has a spec but a platform has no line for it.
  Every gap is written down in one place, which is comical's `platform-contracts.ts` idea at the
  scale of the product. A gap is allowed. An unrecorded one is not.

### 4. Shared test vectors, and the server doing more

The web is TypeScript and can't use the KMP core. What it would duplicate is small: date-section
titles, relative dates, sizes and counts, grouping. That small part is exactly where drift shows.
`spec/vectors/*.json` holds input and expected output ("taken 2026-11-29T23:30+09:00, viewed on
2026-11-30 → `Yesterday`"), and both the Kotlin tests and the TypeScript tests run them. If drift
persists anyway, the core's pure formatting module can later be compiled to JavaScript.

Anything not tied to a device is computed on the server, so all three clients only render it:
search ranking, memories, people, the content of share pages.

### 5. See the three side by side

- Snapshot tests on each platform (swift-snapshot-testing, Roborazzi, Playwright) render every
  screen state from one fixture library: a seeded demo server with a known set of photos, like
  comical's demo mode.
- CI collects them into one page per PR, each state in three columns, so drift that can be seen
  gets caught in review.
- The shared Maestro flows run on iOS and Android every night.

### How the work goes

- **A feature lands on every platform in one PR**, or one series merged together, or it gets a
  `planned` line in `parity.yaml`.
- **Build it first where it is hardest**, usually iOS for the bars and transitions, then port it.
  With the presenter, strings and spec done, the port is a renderer, which is the mechanical part
  and the part an agent is good at.
- **The web is not a third copy of the phone app.** It is a desktop surface: bulk management,
  uploads from a computer, server admin, sharing. It shares the product's names, rules and brand,
  but its screens are its own, and backup and on-device features have no web version. So "three
  times" is really two renderers of one phone app, plus a web app with a different scope.

Considered and rejected: Compose Multiplatform on iOS. It would make the Android and iOS UI one
codebase, but on iOS it draws its own controls instead of the system's, which is the same reason
Flutter is out.

---

## Repo layout

```
imagery/
├── contracts/        zod schemas → OpenAPI, TS client, Kotlin models
├── design/           tokens, strings, icon map, test ids → generated per platform
├── spec/             a spec per screen, parity.yaml, shared test vectors
├── server/           TypeScript: API, sync feed, workers; serves web/
├── web/              React + Vite
├── ml/               Python + ONNX Runtime, stateless inference service
├── mobile/           one Gradle build
│   ├── core/         Kotlin Multiplatform: DB, sync, upload planner, API client
│   └── android/      Compose app, Glance widgets
├── ios/              Xcode project: app, share extension, widgets; links the core XCFramework
├── cloud/            later: control plane, relay, push gateway
├── deploy/           Dockerfiles, base image, compose, hosting manifests
└── docs/
```

Bun for the workspace's scripts and tests, as in comical. Node for the server process, since sharp
and other native addons are most at home there.

---

## Roadmap

Each phase ends with something usable. The core targets both platforms from the first commit, and
both apps build in CI, even while one leads.

1. **Foundations.** Contracts, data model, the server's upload, processing, buckets and feed, a
   read-only web timeline, and the conformance suite skeleton.
2. **Backup.** The lead app: device timeline, viewer, background backup, merged remote timeline,
   free up space. Then the second app on the same core.
3. **Library.** Albums, favorites, archive, trash, partner sharing, shared albums and links, web
   upload and management, the map, metadata search, the push gateway (shared albums need it).
4. **Intelligence.** The ML service, CLIP search, people, OCR, memories, on-device indexing.
5. **Breadth.** Editing, external libraries, the Google Takeout importer, a desktop folder backup,
   Locked Folder.
6. **Hosted.** The control plane, cells, billing, Connect, offsite backup.

---

## Open questions

1. **Shell:** native (recommended) or Expo with native modules?
2. **End-to-end encryption:** server-side processing with a Locked Folder (recommended), or full
   end-to-end encryption like Ente?
3. **Licence:** AGPL-3.0 with a CLA (recommended for a hosting business), or permissive?
4. **Which app leads** in phase 2? iOS, given comical's SideStore audience, or Android, where
   background backup is less constrained?
5. **The first hosted product:** managed instances, or Connect and offsite backup for self-hosters?
   The second needs much less infrastructure and doesn't compete with the free product.
6. **Models:** SigLIP 2, or MobileCLIP2 once its licence is checked; and which face models.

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
