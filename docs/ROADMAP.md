# Roadmap

What Imagery sets out to be, in the order it is being built, and how far along each part is. The
design behind it is [ARCHITECTURE.md](ARCHITECTURE.md). This page is brought up to date in the
commit that moves it. Last brought up to date: 2026-12-06.

For one feature on one platform, look in [`spec/parity.yaml`](../spec/parity.yaml): every screen
and feature is there as done, building (written, not yet checked on a device), planned or never.

## Where it stands

| Phase | What | State |
|---|---|---|
| 1 | Foundations: the folder library, the server, the feed, a web timeline | Built |
| 2 | Backup, iOS first | Built on iOS; background backup with the app closed is not yet checked on a device. Android not started |
| 3 | Library, and sharing on one server | Built, but for notifications and the desktop host |
| 4 | Sharing between servers | Built |
| 5 | Breadth | The Takeout importer, edits and the editors, the iPhone's and the web's, are built; Locked Folder and backup from other computers are not |

The server and the web app are run and tested here. The iPhone app is built in CI and much of it
has been used on a phone, but a good part is written and not yet checked on one: `building` in the
parity list says which.

## Next

In no fixed order: these are what is left of the phases below.

- **The editor's rest** ([spec/screens/editor.md](../spec/screens/editor.md)): getting it right
  on a phone, where its first build was rough (the list is that page's *Still rough*); then
  perspective, videos, and from the iPhone a photo only on the server, which the web's editor
  already takes. Filters and an Auto are left out until there are ones worth having. The two
  editors draw an edit alike, byte for byte; what that leaves is that page's *Limits, for now*,
  the largest of them: an iPhone's edit opened on the web with its controls, and the other way
  (the server reading the phone's adjustment data, the phone writing the server's edit into its
  photo library); and the iPhone drawing on its graphics chip again, with the same numbers, if
  the processor proves too slow on a phone. A photo keeps its own colour space through an edit
  on both, Display P3 or any other wide one: it is edited on its own numbers and saved with the
  profile it came with (built 2026-12-08).
- **The web and the iPhone doing the same things:** nearly so. Neither sets a wrong date right,
  though the server can. The rows are at the end of [`spec/parity.yaml`](../spec/parity.yaml).
- **Stacks:** shots that belong together shown as one tile with a count, the best on top and the
  rest a swipe away inside it, as Google Photos stacks look-alike photos and Apple Photos keeps a
  burst. A Live Photo and a RAW with its JPEG are one photo already; not yet a burst (PhotoKit
  says which frames are one, and which the camera chose), nor photos taken seconds apart that look
  alike, which needs no ML: the same camera, a few seconds, and thumbnails that nearly match. The
  server decides and the feed says, so every app shows the same stacks; choosing the top one,
  taking a photo out, and keeping one and deleting the rest are written down like any other change.
- **Locked Folder:** photos kept out of the library and its lists, end-to-end encrypted.
- **Backup from computers that aren't the server:** a folder on a laptop followed and sent, as
  the phone's library is.
- **The desktop host, Windows first:** the server as an app with a tray icon. Held for now, with
  **notifications**; nothing else waits on either.
- **Android:** the app, on the same core and specs as the iPhone's.
- **A first release:** versions, the changelog and the release workflow are in place
  ([RELEASES.md](RELEASES.md)); none has been cut.

## The phases

Each phase ends with something usable. The core targets both platforms from the first commit, and
both apps build in CI, even while one leads.

1. **Foundations.** Contracts, the data model, the folder library (layout, sidecars, the scanner and
   watcher), the server's upload, processing, buckets and feed, a read-only web timeline, and the
   conformance suite skeleton.

   Built, with scenario tests on real folders: all of that, plus favorites, archiving, ratings,
   descriptions and corrected dates written to sidecars (and a test that rebuilds the database
   from the folder alone), `Shared/`, `.imageryignore`, feed compaction, OpenAPI generated from the
   contracts, HEIC through libheif, and a Docker image, published nightly
   ([README](../README.md) → Docker). Moved to the desktop host (phase 3): recognising cloud
   placeholder files, which needs Windows file attributes Node can't read without a native helper.
2. **Backup, iOS first.** The media kit, the device timeline, the viewer, background backup, the
   merged remote timeline, and free up space. Then Android.

   Built on iOS: the native grid with its pinch, the viewer with its filmstrip, info and Live
   Photos, the timeline merged from the phone and the server, backup of the whole library or of
   chosen photos, Remove from iPhone and Download to iPhone. Not yet: Android.
3. **Library.** Albums, favorites, archive, trash, the map, metadata search, web upload and
   management. Sharing on grants: same-server albums and partner sharing, view links, collect links,
   and the app joining by link. Notifications from background refresh while iOS is sideloaded. The
   desktop host, Windows first.

   Built, on the server, the web and the iPhone: all of it but notifications and the desktop host
   ([SHARING.md](SHARING.md) for the sharing).
4. **Sharing between servers** ([SHARING.md](SHARING.md) → Phasing, step 5).

   Built: albums and partner libraries shared by address, joining from a link on another server,
   and an admin's switch, blocks and limits.
5. **Breadth.** Editing, the Google Takeout importer, folder backup from computers that aren't the
   server, Locked Folder.

   Built: the Google Takeout importer, on the web ([IMPORTING.md](IMPORTING.md)); a photo kept as
   its original and one edit, on the server, the web and the iPhone
   ([LIBRARY.md](LIBRARY.md) → A photo and its edit); and the editors, Adjust and Crop: the
   iPhone's for a photo on the phone, the web's for one in the library, which the server draws
   ([spec/screens/editor.md](../spec/screens/editor.md)), both with one arithmetic, so the same
   edit is the same picture on either.

Beside the phases: versions, and what an app and a server of different ages owe each other
([RELEASES.md](RELEASES.md)); and the server measured and tuned at 100,000 photos.

## Later, and not planned yet

- **Intelligence:** the ML service, CLIP search, people, OCR, memories, on-device indexing.
- **Hosted:** the control plane, cells, billing, Connect, offsite backup, and the push gateway once
  the iOS app is in the App Store.

The first goal is to prove the app and the local server. Nothing in phases 1 to 5 depends on either
of these.
