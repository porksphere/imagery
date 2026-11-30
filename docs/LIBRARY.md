# The library folder

Status: proposal, 2026-11-30. It extends [ARCHITECTURE.md](ARCHITECTURE.md). Nothing here is
built.

Someone runs Imagery on their own PC and points it at a folder. From then on they can:

- **browse** the photos in Explorer, Finder or a file manager, as ordinary files in ordinary folders;
- **edit** them in any program (Photoshop, GIMP, Lightroom, darktable), and Imagery picks up the
  change;
- **drop files in** from a camera card, a download or another app, and Imagery finds them where they
  land;
- **move, rename and reorganise** folders, and Imagery follows without losing favorites, albums,
  people or comments;
- **read and edit** what Imagery knows about a photo, in a plain file beside it.

## The rule: the folder is the library

Anything that has a place in a file lives in a file. The database is an index and a cache, plus the
few things that only make sense on a server.

The test: delete the database, point a fresh server at the folder, and you get back the photos,
their dates, places, descriptions, favorites and ratings, the albums, and the names of people.
What you lose is what was never the folder's: sessions and devices, share links and grants,
comments, and ML results, which re-indexing rebuilds.

How this compares with prior art:

- **PhotoPrism** never moves or renames files in its originals folder, which can be mounted
  read-only. It keeps its own YAML sidecars in a separate storage folder, doesn't read back
  hand-edited ones, and doesn't write metadata into originals.
- **Immich** puts uploads under a storage template and reads external libraries without writing to
  them. Its watching is marked experimental, and a file edited outside Immich needs a rescan before
  the change shows. It reads `photo.jpg.xmp` and `photo.xmp` sidecars.
- **Imagery** goes further: two-way, and on by default.

## Layout

```
D:\Pictures\Imagery\                 the root: you choose it
├── .imagery\                        hidden: library id, settings, albums, trash. Never photos
│   ├── library.json
│   ├── albums\Lisbon 2026.json
│   └── trash\
├── Alice\
│   ├── 2026\2026-11\
│   │   ├── IMG_1234.HEIC
│   │   ├── IMG_1234.MOV             its Live Photo video, under the same name
│   │   ├── IMG_E1234.HEIC           the iPhone's edited version, beside the original
│   │   ├── IMG_1234.AAE             the iPhone's adjustments
│   │   └── IMG_1234.HEIC.xmp        what was changed in Imagery
│   ├── Contributions\Lisbon 2026\   photos others added to Alice's shared album
│   └── Old camera\                  anything dropped in stays where it was put
├── Bob\…
└── Shared\…                         everyone on the server sees this
```

- **The root holds a hidden `.imagery` folder.** It marks the folder as a library and holds the
  library's id, settings, album files and trash. A lock file in it stops a second server from
  managing the same library at once. Nothing else of Imagery's goes in the folder: thumbnails,
  previews and transcodes live in the app's data folder, which can be on another disk.
- **Each account has a top-level folder,** and a file belongs to the account whose folder it is
  under. `Shared/` belongs to everyone. Someone with an existing collection can instead point an
  account at any folder (`D:\Photos` for Alice).
- **Imagery places only files it receives:** phone uploads, web uploads, and photos others add
  to a shared album. Those follow a template, by default
  `{account}/{yyyy}/{yyyy}-{mm}/{original filename}`. Imagery never moves a file you put somewhere
  yourself.
- **Original filenames are kept.** A clash gets a suffix: `IMG_1234 (2).HEIC`.
- **Files that belong together sit together under one name:**
  - a Live Photo's HEIC and MOV;
  - an iPhone edit as `IMG_E1234.HEIC` beside its original, with the `.AAE` file, which is how
    Apple's own exports name them;
  - a RAW and JPEG pair (`DSC_0001.NEF` and `DSC_0001.JPG`), shown in the app as one photo.

  Pairing goes by folder and base name, plus the content identifiers the formats carry. Apple's
  content identifier links a Live Photo's two halves.
- **Names are safe on every filesystem.** An album or guest name used in a path has Windows'
  reserved characters (`: * ? " < > |`), trailing dots and spaces, and reserved names (`CON`, `NUL`)
  removed. Paths stay under Windows' length limit. Names are compared case-insensitively and in one
  Unicode form, since macOS and Windows differ on both.

## Metadata: XMP sidecars

- **A change made in Imagery is written to a sidecar beside the photo,** such as a date, a place, a
  description, a favorite, a rating or a person's name. The sidecar is `IMG_1234.HEIC.xmp`, and the
  photo itself is not touched. Lightroom, darktable, digiKam, Capture One and exiftool all read XMP.
- **A sidecar appears only when you change something.** Indexing writes nothing, and ML results
  aren't written out. A person's name is written only once you have named or confirmed them, not
  for every face detected.
- **Sidecar names:** `photo.ext.xmp` (darktable, digiKam) by default. `photo.xmp` (Adobe) is read
  too, and if one exists Imagery writes into it instead. Immich reads both and prefers the first.
- **Fields are the standard ones wherever a standard exists:**
  - `exif:DateTimeOriginal` with its offset;
  - GPS;
  - `dc:description`;
  - `xmp:Rating`;
  - keywords (`dc:subject`, `lr:hierarchicalSubject`);
  - people as MWG face regions (`mwg-rs:Regions`, which digiKam and Lightroom use).

  Fields only Imagery has (favorite, archived, hidden, its own edit recipe) go in an `imagery:`
  namespace in the same file.
- **A sidecar another program wrote keeps everything Imagery doesn't own.** darktable keeps its
  edit history in its sidecar, for example. Imagery edits sidecars with exiftool, which preserves
  the rest.
- **Reading order:** the sidecar, then the file's embedded metadata, then the filename, then the
  file's date. Filenames carry dates often enough to be worth reading: `IMG_20261128_…`,
  `PXL_20261128…`, `Screenshot 2026-11-28 at …`.
- **Writing into the files themselves** is an opt-in setting per library, for people whose file
  browser shows embedded tags and ignores sidecars (Windows Explorer shows embedded ratings and
  tags). It is off by default, because it rewrites the user's file.
- **Albums are not folders,** because a photo can be in many albums. Each album is a readable file,
  `.imagery/albums/Lisbon 2026.json`, listing its photos by path from the root. Imagery rewrites it
  when the album changes and when a photo in it moves. Folders appear in the app as their own
  section, and any folder can become an album.

## Noticing changes

- **Watching:** `@parcel/watcher`, which uses each OS's native watcher (Windows, macOS, Linux). There
  is also a scan at startup, for changes made while the server was off, and a scan every so often
  as a backstop. Watchers drop events, Linux runs out of watches on big trees (Immich's watcher hits
  `ENOSPC`), and network shares send no events at all.
- **A scan is cheap:** one `stat` per file (size, modified time, file id). Only a file that changed
  is hashed again.
- **Files have to settle first.** A file is read once its size and modified time hold still for a
  few seconds, so a 4 GB video still being copied in isn't read half-written.
- **Not everything is a photo.** Skipped:
  - temporary and partial files (`.tmp`, `.part`, `.crdownload`, `~$…`);
  - system clutter (`Thumbs.db`, `desktop.ini`, `.DS_Store`, `._…`);
  - NAS thumbnail folders (`@eaDir`, `.@__thumb`);
  - anything listed in a `.imageryignore` file, in gitignore syntax.
- **Cloud placeholders are left alone.** OneDrive, iCloud for Windows and Dropbox leave files on
  disk that only download when read, so hashing one downloads it. Imagery recognises placeholders by
  their file attributes and skips them until they are local, and says so. Otherwise it would pull
  down a whole OneDrive.

## What a change means

| On disk | What Imagery does |
|---|---|
| A new file | A new photo, owned by the account whose folder it is in |
| Same path, new content: edited elsewhere and saved, often by writing a temporary file and renaming it over the old one | The same photo, a new version. Metadata is re-read, previews rebuilt, ML re-run. Favorites, albums, people and comments stay |
| A file gone, and one with the same content appeared elsewhere | The same photo, moved or renamed. Albums follow it, and so does its sidecar if it was left behind |
| A sidecar changed | It is re-read. The file wins over the database |
| A file gone, with nothing like it anywhere | After a grace period it goes to Imagery's trash as "deleted outside Imagery", and its metadata is kept for 30 days. The bytes are gone unless a phone still has them |
| Many files gone at once, or the root gone | Nothing is deleted. The library shows as offline, or the admin is asked ("12,400 photos are missing. Was a drive unplugged?"). An unplugged USB disk or a dropped network share must never read as the user deleting everything |

**An asset keeps its id through all of these.** It is matched by path first, then by file id
(the inode on Linux and macOS, the NTFS file id on Windows, which survives a rename on the same
drive), then by content. Path comes first because a temp-and-rename save changes the file id but
not the path.

**Every checksum an asset has had is kept** (`asset_version`). Suppose a phone backed up
`IMG_1234.HEIC` and the photo was then edited on the PC. The phone still has the old bytes. Matching
against the history keeps the phone's copy marked as backed up, rather than uploading it again as a
new photo, and the phone's timeline shows the newer version.

## Editing and deleting from Imagery

- **Imagery's editor never overwrites the photo.** Saving writes a new file beside it
  (`IMG_1234 (edited).jpg`), shown stacked with the original in the app. The recipe goes in the
  sidecar so the edit can be reopened, even after the database is rebuilt. What Explorer shows is
  what Imagery shows.
- **Delete moves the file into `.imagery/trash/`,** together with its sidecar and its paired files,
  under its original path. It stays there for 30 days. It can be restored from the app, or by
  moving it back by hand. The OS recycle bin was considered: Windows and macOS have one, a Docker
  container doesn't, and Imagery couldn't restore from it.

## Where the server runs

- **On a PC: the desktop host.** A tray app runs the server natively against a chosen folder.
  Windows comes first, since that is where development happens; macOS and Linux use the same code.
  - It is Electron with the server in its main process, the way comical's `apps/desktop` runs
    comical's host server in-process.
  - It bundles Node, the media toolchain (libvips with HEIC decoding, ffmpeg, exiftool) and an
    embedded Postgres with pgvector, run as a child process with its data in the app data folder.
  - It starts at login, shows the pairing QR code, and can keep the PC awake while phones back up.
  - PGlite (Postgres compiled to WebAssembly, with pgvector) would be easier to package. Benchmark
    it on a 200k-photo library before choosing it.
- **On a NAS or a Linux server: Docker,** as in ARCHITECTURE.md, with the folder bind-mounted.
  Native watching works on a Linux host.
- **Not Docker Desktop on Windows or macOS for a folder library.** Docker's own documentation says
  Linux containers only get file-change events for files stored in the Linux filesystem. A mounted
  Windows folder is never watched, and it is slow to read. It still works, on periodic scans alone.
  The desktop host is the supported way to run on a PC.
- **A PC is a server that is sometimes away.** Phones queue their backups and catch up when it
  wakes, which the sync design already tolerates. Remote access and share links go dark while it
  sleeps, and the app says so plainly.

## The hosted service is the other mode

The hosted service keeps photos under opaque keys in object storage, because nobody opens a file
browser on it, so there the database is the source of truth. Its export ("take it home") writes
exactly this folder layout with its sidecars, so moving to a PC means pointing the desktop host at
the export.

That gives two storage modes behind the storage driver:

- **The folder library**, used by every self-hosted server, in Docker or on the desktop. The files
  are the source of truth.
- **Managed storage**, used by the hosted service. The database is the source of truth.

## Open decisions

1. **The template's default:** month folders (`2026/2026-11/`) or day folders
   (`2026/2026-11-28/`)? Recommended: months, which means fewer folders and is still easy to browse.
2. **Writing metadata into the files:** recommended off by default, as an opt-in per library.
3. **Embedded Postgres or PGlite** on the desktop host: decide after a benchmark.

## Sources

- [PhotoPrism: folders](https://docs.photoprism.app/user-guide/backups/folders),
  [PhotoPrism: metadata](https://docs.photoprism.app/user-guide/library/metadata/)
- [Immich: libraries](https://docs.immich.app/features/libraries/),
  [Immich: XMP sidecars](https://docs.immich.app/features/xmp-sidecars)
- [darktable: sidecar files](https://docs.darktable.org/usermanual/stable/en/overview/sidecar-files/sidecar/)
- [Docker Desktop: WSL 2 best practices](https://docs.docker.com/desktop/features/wsl/best-practices/)
