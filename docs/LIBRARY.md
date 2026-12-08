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
│   ├── albums\Alice\Lisbon 2026.json
│   └── trash\
├── Alice\
│   ├── 2026\2026-11\
│   │   ├── IMG_1234.HEIC
│   │   ├── IMG_1234.MOV             its Live Photo video, under the same name
│   │   ├── IMG_1234 (edited).jpg    its edit, shown in its place
│   │   ├── IMG_1234.AAE             the iPhone's adjustments, which made the edit
│   │   └── IMG_1234.HEIC.xmp        what was changed in Imagery
│   ├── Contributions\Lisbon 2026\Sam\   what Sam added to Alice's shared album by its link
│   └── Old camera\                  anything dropped in stays where it was put
├── Bob\…
└── Shared\…                         everyone on the server sees this
```

- **The root holds a hidden `.imagery` folder.** It marks the folder as a library and holds the
  library's id, settings, album files and trash. A lock file in it stops a second server from
  managing the same library at once. Nothing else of Imagery's goes in the folder: thumbnails,
  previews and transcodes live in the app's data folder, which can be on another disk.
  `library.json` also names the format of what Imagery keeps here, and each file under `.imagery`
  its own: a server leaves alone what a newer build wrote in a form it doesn't read, a single file
  or the whole folder ([RELEASES.md](RELEASES.md) → The folder).
- **Each account has a top-level folder,** and a file belongs to the account whose folder it is
  under. `Shared/` belongs to everyone: every account sees it, and until each person has favorites
  of their own, nobody changes its photos from Imagery. Someone with an existing collection can instead point an
  account at any folder (`D:\Photos` for Alice).
- **`Contributions/` holds what others added to an account's shared albums** by a link, a folder
  per album and in it a folder per guest. Those photos are the account's, but show in their albums
  and not in its Photos, map or search, as Google Photos keeps them. It is the folder that says so,
  so it holds after a rebuild, and moving a file out of `Contributions/` by hand brings it into
  Photos. A guest is known by a token, never by a name, so two who give the same name get one each,
  numbered as files are (`Sam`, `Sam (2)`), and a rebuilt library says who added each photo from
  its guest's folder.
- **Imagery places only files it receives:** phone uploads, web uploads, and photos others add
  to a shared album. They follow a template (see [Where received files go](#where-received-files-go)).
  Imagery never moves a file you put somewhere yourself.
- **Original filenames are kept.** A clash gets a suffix: `IMG_1234 (2).HEIC`.
- **Files that belong together sit together under one name:**
  - a Live Photo's HEIC and MOV;
  - a photo's or a video's edit as `IMG_1234 (edited).jpg` beside its original, with an iPhone's
    adjustments as `IMG_1234.AAE`. Every edit Imagery files is named so, whatever it arrived as:
    one made on an iPhone, which sends it as `FullSizeRender.jpg` and `Adjustments.plist`, names
    that say nothing of the photo; one made elsewhere (Google Photos' edits, by the
    [importer](IMPORTING.md)); and its own editor's. A clash's number stays last:
    `IMG_1234 (2).HEIC` has `IMG_1234 (edited) (2).jpg`;
  - an iPhone edit as `IMG_E1234.HEIC`, which is how Apple's own exports name one, where a folder
    already holds it;
  - a RAW and JPEG pair (`DSC_0001.NEF` and `DSC_0001.JPG`), shown in the app as one photo. The
    JPEG is the camera's, not an edit.

  The server names an upload's files itself (`filedNames` in `packages/contracts`, `files.ts`),
  after the original wherever the names sent wouldn't group, so that the folder alone puts every
  photo back together. See [A photo and its edit](#a-photo-and-its-edit).

  Pairing goes by folder and base name, plus the content identifiers the formats carry. Apple's
  content identifier links a Live Photo's two halves.
- **Names are safe on every filesystem.** An album or guest name used in a path has Windows'
  reserved characters (`: * ? " < > |`), trailing dots and spaces, and reserved names (`CON`, `NUL`)
  removed. Paths stay under Windows' length limit. Names are compared case-insensitively and in one
  Unicode form, since macOS and Windows differ on both.

## The timeline doesn't read folders

The app shows photos by each photo's own date and never by the folder it is in. Moving a file from
`2026-11` to `Holiday/` changes nothing in the timeline. A folder named for the wrong month doesn't
put its photos there either. Folders appear in the app only in their own section, as a tree to
browse, the way Google Photos on Android shows device folders.

A folder name is used for one thing: dating a file that carries no date of its own. A scanned print
in `Scans/1998-07/` has no EXIF, and its file date is the day it was scanned, so the folder's
`1998-07` is the better guess. Such a date is marked approximate and shown as "July 1998", not as a
made-up day.

## Where received files go

- **One template per library,** which each account can override. There are presets, or you can
  write your own from tokens (`{account}`, `{yyyy}`, `{mm}`, `{dd}`, `{device}`,
  `{original filename}`):

  | Preset | Example |
  |---|---|
  | By month (default) | `Alice/2026/2026-11/IMG_1234.HEIC` |
  | By day | `Alice/2026/2026-11/2026-11-28/IMG_1234.HEIC` |
  | By year | `Alice/2026/IMG_1234.HEIC` |
  | One folder | `Alice/Uploads/IMG_1234.HEIC` |

  Month is the default because day folders mostly hold a handful of files each, and that means a
  lot of clicking in a file browser. Folders carry the whole date (`2026-11`, not `11`), so a folder
  still makes sense on its own, in a search result or a zip, and folders sort in date order.
- **Only facts fixed at arrival go into a path:** the account, the date taken, the device and the
  original filename. Albums, places and people change later, so they never go into a path.
- **The date is the local date where the photo was taken.** It is never the server's time zone and
  never UTC.
  - EXIF's `DateTimeOriginal` is the camera's own wall clock.
  - With `OffsetTimeOriginal`, which iPhones and current Android cameras write, the zone is exact.
    Without it, the wall-clock date is still the local date.
  - A photo taken at 1am on 1 December in Tokyo is still 30 November in UTC. It belongs in December,
    the same day the timeline shows it on.
- **Videos are the hard case.** MP4 stores its creation time in UTC with no zone, while iPhone MOV
  files carry theirs. For an MP4 the zone comes from its GPS position, else from its paired photo,
  else from the phone's zone at upload.
- **A file is placed once, when it arrives.**
  - Fixing a date in Imagery writes the sidecar. It does not move the file.
  - A Re-file action can move the files Imagery placed so they match corrected dates. It only runs
    when asked, never on its own.
- **It is a starting point, not a rule.** You can move anything anywhere afterwards, and Imagery
  follows.

## Metadata: XMP sidecars

- **A change made in Imagery is written to a sidecar beside the photo,** such as a date, a place, a
  description, a favorite, a rating or a person's name. The sidecar is `IMG_1234.HEIC.xmp`, and the
  photo itself is not touched. Lightroom, darktable, digiKam, Capture One and exiftool all read XMP.
- **A sidecar appears only when you change something,** or when an upload brings a date the photo
  doesn't carry: a phone's or a browser's date for a file with none of its own is written there as
  the photo's date, since it would otherwise be only in the database and a rebuild would lose it.
  Indexing writes nothing, and ML results aren't written out. A person's name is written only once
  you have named or confirmed them, not for every face detected.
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
- **Reading order for the date:**
  1. the sidecar;
  2. the file's embedded metadata;
  3. for a phone's upload, the time the phone says it was taken;
  4. the filename;
  5. for a browser's upload, the file's modified time on the computer it came from;
  6. a date in the folder's name, as an approximate month or year;
  7. the file's own date. Filenames carry dates often enough to be worth reading: `IMG_20261128_…`,
  `PXL_20261128…`, `Screenshot 2026-11-28 at …`. An upload's date comes before the folder's,
  because the folder is chosen from that date. The phone's or the browser's date (3 and 5) is
  then written to the sidecar, so a rebuilt library reads it there first.
- **Writing changes into the photos themselves** is an opt-in setting per library, off by default
  (see [below](#writing-changes-into-the-photos-off-by-default)).
- **Albums are not folders,** because a photo can be in many albums. Each album is a readable file,
  `.imagery/albums/Alice/Lisbon 2026.json`, in a folder per account, listing its photos by path from
  the root in the order they were added:

  ```json
  { "imagery": "album", "version": 1, "id": "0190a1b2-…", "name": "Lisbon 2026",
    "created": "2026-11-28T10:00:00.000Z", "cover": "Alice/2026/2026-11/IMG_1234.HEIC",
    "photos": ["Alice/2026/2026-11/IMG_1234.HEIC", "Alice/2026/2026-11/IMG_1240.HEIC"] }
  ```

  An album shared with other accounts on the server also names them by folder, `"people":
  [{ "account": "Bob", "access": "add" }]`, and lists what they added by its path in their own
  folder, where it stays (docs/SHARING.md → On one server). Someone on another server is named by
  address, with their server, its library's id and the grant they hold, `"remote": [{ "address":
  "bob@b.example", "name": "Bob", "server": "https://b.example", "instance": "0190…", "access":
  "add", "grant": "0190…", "accepted": "2026-11-28T10:00:00.000Z" }]` (`accepted` is `null` while
  invited), so a rebuilt database keeps the grant that server already holds (docs/SHARING.md →
  Between servers).

  Imagery rewrites it when the album changes and when a photo in it moves, renames it with the
  album, and removes it when the album is deleted. A photo in the trash is left out of the file
  until it comes back. A database rebuilt from the folder takes its albums back from these files,
  and their people with them (someone whose account isn't made yet is kept in the file, with what
  they added, until it is);
  an album the database already has is the database's, and a file nobody's album claims is never
  written over. Two albums with one name get `Lisbon 2026 (2).json`. Folders appear in the app as
  their own section, and any folder can become an album.
- **Partner sharing** (a whole library shared with someone on the server or another,
  docs/SHARING.md → Partners) is a file per account, `.imagery/partners/Alice.json`, naming
  accounts by folder:

  ```json
  { "imagery": "partners", "version": 1,
    "sharedWith": [{ "account": "Bob", "since": "2024-01-01" }], "inPhotos": ["Bob"],
    "remote": [{ "address": "gus@b.example", "name": "Gus", "server": "https://b.example",
      "instance": "0190…", "since": null, "grant": "0190…", "accepted": "2026-12-04T10:00:00.000Z" }] }
  ```

  `sharedWith` is who here sees Alice's library, from a day on or (`null`) all of it; `remote` is
  who elsewhere does, by the grant their server holds (`accepted` null while invited); `inPhotos`
  is whose libraries here Alice has in her own Photos. Imagery rewrites it when any of them changes
  and removes it when all are empty. A rebuilt database takes the sharing back from it, keeping an
  account not made yet in the file until it is, and the same grant for each person elsewhere.
- **Albums from other servers** (docs/SHARING.md → Between servers) are a file per account,
  `.imagery/remote/Bob.json`: each album shared with Bob from elsewhere, by its owner and the grant
  they gave, whether Bob accepted, and the photos of Bob's own he added to it, by path, with the id
  the album's server gave each; and the people elsewhere Bob has accepted or blocked.

  ```json
  { "imagery": "remote", "version": 1,
    "shares": [{ "owner": { "address": "alice@a.example", "name": "Alice", "server": "https://a.example",
      "instance": "0190…" }, "grant": "0190…", "name": "Porto", "access": "add",
      "accepted": "2026-11-28T10:00:00.000Z",
      "added": [{ "photo": "Bob/2026/2026-11/IMG_2001.HEIC", "origin": "0190…" }] }],
    "contacts": [{ "address": "spam@c.example", "name": "Spam", "server": "https://c.example",
      "instance": "0190…", "state": "blocked" }] }
  ```

  A whole library shared with Bob from elsewhere (docs/SHARING.md → Partners between servers) is
  one of the shares too, with `"kind": "library"`, its owner's name, the day it starts from
  (`since`) and whether Bob has it in his Photos (`inPhotos`).

  Imagery rewrites it when any of that changes and removes it when it is empty. A rebuilt database
  takes it back and reads each accepted album and library again from the start; their photos
  themselves are the other server's, and only the small copies kept of them are lost.

## Writing changes into the photos (off by default)

Most photo formats have a metadata block inside the file. With this setting on, a change made in
Imagery goes there as well as into the sidecar:

| A change in Imagery | Where it goes inside the file | Who reads it there |
|---|---|---|
| A corrected date | EXIF `DateTimeOriginal` with `OffsetTimeOriginal` | Explorer's "Date taken", Finder, every photo app |
| A location | EXIF GPS | File browsers, and the maps in other apps |
| A description or title | XMP `dc:description` and `dc:title` | File browsers' details panes, other photo apps |
| A star rating | XMP `xmp:Rating` | Explorer's stars, Lightroom, Bridge |
| Keywords | XMP `dc:subject` (IPTC keywords) | Explorer's tags, Lightroom |
| People's names | XMP MWG face regions | digiKam, Lightroom |
| A rotation | EXIF `Orientation` | Everything |

Favorites, archived, hidden, albums and comments have no standard home inside a file, so they only
ever go in the sidecar or in `.imagery/`.

**Why you might want it:** the change travels with the photo. Copy it to a USB stick or email it,
and the corrected date and place go with it. A sidecar stays behind, and most programs ignore
sidecars anyway. Explorer then sorts by the corrected date too.

**Why it is off by default:** it rewrites your file. exiftool changes only the metadata block and
never recompresses the image. Still, the file's bytes and modified time change, so backup and sync
tools copy it again, and it becomes a new version in Imagery. Many photographers want their
originals untouched.

**When it is on,** it covers JPEG, HEIC, PNG and TIFF only. It never touches RAW files or video:
writing into those is where corruption risk is highest, which is why RAW tools use sidecars in the
first place. The sidecar is written either way.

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
  - anything a `.imageryignore` file at the root names, in gitignore syntax (`#` comments, `!` to
    re-include, a trailing `/` for folders only, `**`, case-insensitive). A rule added later takes
    the photos it names out of the library without trashing them or touching their files, and
    removing the rule brings them back, with whatever their sidecars hold.
- **Cloud placeholders are left alone** (with the desktop host, not yet built). OneDrive, iCloud
  for Windows and Dropbox leave files on disk that only download when read, so hashing one
  downloads it. Imagery recognises placeholders by their file attributes and skips them until they
  are local, and says so. Otherwise it would pull down a whole OneDrive. Node can't read those
  attributes, so this waits for the desktop host's native helper.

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

## A photo and its edit

A photo is its original and at most one edit of it, as in Apple Photos and Google Photos: the edit
is what is shown, and the original stays beside it to go back to. Built on the server, 2026-12-06.

- **The edit is a file beside the original** (`IMG_1234 (edited).jpg`), so the folder alone says
  which photos are edited, and Explorer shows both. A video's edit is a video beside it.
- **What is shown is the edit:** its thumbnail and preview, its size and its length. When and
  where it was taken, and with what, are the original's. The photo's file, where one is asked
  for (a download, a video playing), is the edit; its owner alone can ask for the original
  (`GET /api/assets/:id/original?unedited`).
- **An edit made after the photo was backed up is taken on its own.** An upload that names a
  photo already in the library and brings an edit is asked for the edit alone, which is put
  beside the original. A later edit replaces the one before.
- **Revert to Original takes the edit off** (the `RevertToOriginal` change). The original was
  never touched, so nothing is restored: the edit and its adjustments leave the folder.
- **An edit taken off, by a later one or by reverting, waits in `.imagery/trash/edits/`** for the
  trash's 30 days, in a folder named for when and for which photo, and is then removed. Apple and
  Google keep nothing of an edit that was replaced; this is a net under a mistake and has no
  screen of its own. It is put back by hand, by moving the file beside its original again.
- **Pictures are addressed by what they were drawn from** (`version` on a photo: the start of the
  edit's checksum, or the original's), so an edit made or reverted shows at once instead of the
  cached thumbnail.
- **Anyone but its owner is given the edit alone** ([SHARING.md](SHARING.md) → An edited photo).
- **The viewer says a photo is edited, and only its owner is told.** A list carries no word of an
  edit, so the viewer asks about the photo it is on (`GET /api/assets/:id`). On the web it writes
  Edited under the date and offers Revert, a download of the original, and a download of the
  photo as it is shown, which every photo has, beside Edit, which opens the editor (below). On the iPhone a photo only on the server says
  Edited in its info, and More holds Revert to Original and Download Original beside Download to
  iPhone, which brings the photo as it is shown (an edited Live Photo as a still).
- **The iPhone's edits follow by themselves, with backup on** (written, not yet run on a device).
  The phone knows an edit by the checksum of its adjustments, a few kilobytes that every edit
  writes anew, and remembers which one the server was given with each photo. A backed-up photo
  that changes is looked at again: the same adjustments, a favorite or an album having moved its
  date, and nothing is read or sent; other ones, and the photo is offered to the server with its
  edit, which takes the edit alone. An edit taken off in Photos is taken off on the server, but
  only one this iPhone had sent. A photo reverted on the web keeps its edit on the phone, and the
  phone doesn't send it back. On the first run after this, every edited photo already backed up is
  read once, which is what puts right the edits filed as photos of their own. A server from before
  edits were kept is sent none and counted as given none (it says nothing of edits when asked
  about a photo, `POST /api/uploads/check`), so they go once it is updated.
- **An edit filed as a photo of its own is put right.** Before uploads were named, an iPhone's
  edit was filed as `FullSizeRender.jpg` beside its original, and the folder read it as another
  photo. When the phone next offers that edit, the server finds the stray by its bytes and makes
  it the photo's edit, with `Adjustments.plist` if it is the one sent. Only a stray nobody has
  done anything with: one that is a favorite, archived, rated, described or in an album stays a
  photo, and the edit is sent as any other.
- **The adjustments file says what made the edit, to the editor that made it.** It is the `.AAE`
  beside the photo (`IMG_1234.AAE`), in Apple's form: a property list that names an editor and
  holds that editor's own data. An iPhone's is stored as it was sent and read by nothing here.
  The web's editor writes its own, under its own name, and reads only that (below).

## Editing and deleting from Imagery

- **Imagery's editor never overwrites the photo.** Saving writes a new file beside it
  (`IMG_1234 (edited).jpg`), which the app shows in the original's place, the original kept with
  it, as it shows an iPhone edit. What Explorer shows is what Imagery shows.
- **The server draws what the web's editor saves** (built 2026-12-06; `Edits` in
  `apps/server/src/edits.ts`). The editor sends what its controls are set to
  (`PUT /api/assets/:id/edit`), and the server draws that from the original at its full size, the
  way up it is seen, and files the JPEG as the photo's edit just as an uploaded edit is filed: a
  later one replaces the one before, which waits in the trash. The original's date, camera and
  place are copied onto it. Its colours are the photo's: sRGB where the photo's are, and
  otherwise the photo's own numbers under the colour profile the photo came with, whichever
  space that is. One photo is drawn at a time, since a photo is held whole in memory while it is.
- **What the controls were set to is kept in the adjustments file** (`IMG_1234.AAE`), in Apple's
  form under a name of Imagery's own (`com.porksphere.imagery.edit.server`). So the editor opens
  on an edit as it was left and draws from the original again, even after the database is
  rebuilt: the scan files the `.AAE` with its photo as it does an iPhone's. The names in it keep
  their meaning for good (`packages/edit`).
- **Only an edit drawn here is taken up again.** The iPhone's editor has the same controls and
  draws them with the same arithmetic (ARCHITECTURE.md → Where the app is now), but keeps its edit
  in the photo library's adjustment data, which nothing here reads yet. An edit from
  an iPhone, or from any other program, is a picture to start from: the web's editor opens that
  picture, what is changed is drawn over it, and the file says so (`over`), which makes the
  result a picture to start from in its turn. So is an edit of the server's own that sets
  something this build doesn't draw (one saved in the day the editor had an Auto): drawn again
  it would be another picture. Revert takes everything off, as ever.
- **An edit is saved only over the photo it was made of.** The editor is told what the photo is as
  it opens (`base`: the edit's checksum, or the original's) and sends that back. If another edit
  or a revert arrived in between, the server refuses, says so, and files nothing.
- **The picture in the editor is the same arithmetic.** The browser draws with the code the server
  saves with (`packages/edit`), on a copy 2048 pixels long that the server hands it
  (`GET /api/assets/:id/edit/source`). The crop and the tilt are cut by the browser's drawing
  there and by the package's on the server, so an edge can differ by a pixel; the colours don't.
  For a photo in a colour space a browser's canvas doesn't work in, that copy is the photo's own
  numbers with no profile and the profile comes beside it, so the browser edits the numbers the
  server will and converts only what it shows.
- **Not edited here yet:** a video, a RAW (its own data is not what is shown of it), and someone
  else's photo, which is theirs to edit. A phone that holds the photo keeps showing its own copy:
  the web's edit isn't written into its photo library, as a revert on the web isn't, and the phone
  doesn't take it off the server either (it reverts only what it sent). An edit made on that phone
  later replaces it, as any later edit does.
- **Delete moves the file into `.imagery/trash/`,** together with its sidecar and its paired files,
  under its original path inside a folder named for the asset (`.imagery/trash/<asset id>/Alice/2026/
  IMG_1234.HEIC`), so two deleted photos of the same name never collide and a Live Photo's halves
  keep their shared name. It stays there for 30 days. It can be restored from the app, or by moving
  it back by hand. After 30 days the files are removed and each version's checksum is kept as a
  tombstone, so a phone that still has the photo doesn't upload it again. Scans never look in the
  trash. The OS recycle bin was considered: Windows and macOS have one, a Docker container doesn't,
  and Imagery couldn't restore from it.

## Where the server runs

- **On a PC: the desktop host.** A tray app runs the server natively against a chosen folder.
  Windows comes first, since that is where development happens; macOS and Linux use the same code.
  - It is Electron with the server in its main process, the way comical's `apps/desktop` runs
    comical's host server in-process.
  - It bundles Node, the media toolchain (libvips with HEIC decoding, ffmpeg and exiftool) and the
    database (see [The database on a PC](#the-database-on-a-pc)).
  - It starts at login, shows the pairing QR code, and can keep the PC awake while phones back up.
- **On a NAS or a Linux server: Docker,** as in ARCHITECTURE.md, with the folder bind-mounted.
  Native watching works on a Linux host.
- **Not Docker Desktop on Windows or macOS for a folder library.** Docker's own documentation says
  Linux containers only get file-change events for files stored in the Linux filesystem. A mounted
  Windows folder is never watched, and it is slow to read. It still works, on periodic scans alone.
  The desktop host is the supported way to run on a PC.
- **A PC is a server that is sometimes away.** Phones queue their backups and catch up when it
  wakes, which the sync design already tolerates. Remote access and share links go dark while it
  sleeps, and the app says so plainly.

## The database on a PC

The server was planned on Postgres, which Docker runs as its own container. A PC has no Postgres,
and the person installing the desktop app shouldn't have to know what one is. There are three ways
to deal with that.

| | Embedded Postgres | PGlite | SQLite everywhere |
|---|---|---|---|
| What it is | Real Postgres binaries shipped with the app, run as a child process | Postgres compiled to WebAssembly, running inside the server process | A file the server process opens |
| Changes to the server | None | Small. It has one connection, so the job queue can't use a pool or listen across connections | Medium. Schema, queries, feed, search and job queue are written for SQLite instead |
| Packaging | Binaries for each OS and CPU, plus pgvector built for each. `embedded-postgres` wraps zonky's builds but documents no pgvector; `@boomship/postgres-vector-embedded` bundles it, but it is a small third-party project | One npm package, plus `@electric-sql/pglite-pgvector` | `better-sqlite3` and `sqlite-vec`, both with prebuilt binaries |
| Running it | A child process, a port or socket, crash and orphan handling. The app must run major-version upgrades itself, and `pg_upgrade` needs the old and new binaries side by side | In-process, but one connection on one thread: a long query stalls uploads, the feed and the workers all at once. Durability depends on settings | In-process. Many readers and one writer at a time (WAL mode) |
| Speed | Native | Slower than native, and pgvector "slightly lower" | Native. Vector search is brute force: about 40 ms over 100k vectors in one third-party benchmark, about 2 ms with 1-bit vectors |
| Maturity | Postgres itself is mature; the packaging is the young part | Young. Check it before trusting a library to it | The most widely deployed database there is |
| Docker and hosting | The same everywhere | Desktop only, with Postgres elsewhere: two engines to test | Also removes the Postgres container. Hosted: one file per instance, streamed to object storage by Litestream |

**Decided: SQLite everywhere.** The two new requirements shifted the balance.

- The desktop host is now a main way to run Imagery. A database that is just a file is the
  difference between an installer and a service manager.
- The folder is the source of truth, so the database is mostly an index that can be rebuilt.
  Postgres's strengths, concurrency at scale and one server shared by many apps, are worth less
  here.
- One household's library fits SQLite comfortably. One writer at a time is fine when writes are
  small, and brute-force vector search is fast enough at 100k photos. Check it at 500k before
  relying on it.
- Self-hosting drops to one container, plus the optional ML one.
- The change feed gets simpler. SQLite commits one write at a time, so a sequence number assigned
  inside the write transaction is commit order, and the transaction-id trick in ARCHITECTURE.md
  isn't needed.
- The phone already uses SQLite.

What it costs:

- **Re-planning server pieces:** pgvector becomes `sqlite-vec`, `tsvector` becomes FTS5, the
  Postgres job queue becomes a table-based queue, and the feed cursor becomes a plain sequence.
- **Hosted instances own a volume instead of being stateless.** Litestream streams each instance's
  file to object storage, and moving an instance means restoring it. A single database pooling many
  customers, which ARCHITECTURE.md already said not to build, would be ruled out.
- **Node's SQLite drivers are synchronous.** Heavy queries run in worker threads so the HTTP server
  never stalls, and every write goes through one writer connection.
- **A big first import competes for the single writer,** so its writes are batched.

PGlite is the weakest of the three for this workload. Its one connection serializes exactly what a
photo server does at once: phones uploading, the feed streaming, thumbnails being made, the scanner
walking the folder. Embedded Postgres works, at the price of shipping and upgrading a database
server inside a desktop app.

## The hosted service is the other mode

The hosted service keeps photos under opaque keys in object storage, because nobody opens a file
browser on it, so there the database is the source of truth. Its export ("take it home") writes
exactly this folder layout with its sidecars, so moving to a PC means pointing the desktop host at
the export.

That gives two storage modes behind the storage driver:

- **The folder library**, used by every self-hosted server, in Docker or on the desktop. The files
  are the source of truth.
- **Managed storage**, used by the hosted service. The database is the source of truth.

## Decided

- **The database:** SQLite everywhere: on the desktop host, in Docker, and one file per hosted
  instance.
- **Received files go by month by default,** with presets and custom templates, using the local
  date the photo was taken.
- **Writing changes into the photos is off by default.** When on, it covers JPEG, HEIC, PNG and TIFF,
  never RAW or video.

## Sources

- [PhotoPrism: folders](https://docs.photoprism.app/user-guide/backups/folders),
  [PhotoPrism: metadata](https://docs.photoprism.app/user-guide/library/metadata/)
- [Immich: libraries](https://docs.immich.app/features/libraries/),
  [Immich: XMP sidecars](https://docs.immich.app/features/xmp-sidecars)
- [darktable: sidecar files](https://docs.darktable.org/usermanual/stable/en/overview/sidecar-files/sidecar/)
- [Docker Desktop: WSL 2 best practices](https://docs.docker.com/desktop/features/wsl/best-practices/)
- [PGlite](https://github.com/electric-sql/pglite), [PGlite socket](https://pglite.dev/docs/pglite-socket)
- [embedded-postgres](https://npmjs.com/package/embedded-postgres),
  [postgres-vector-embedded](https://github.com/boomship/postgres-vector-embedded)
- [sqlite-vec benchmarks (SimpleVecDB)](https://coderdayton.github.io/SimpleVecDB/benchmarks),
  [The state of vector search in SQLite](https://marcobambini.substack.com/p/the-state-of-vector-search-in-sqlite)
