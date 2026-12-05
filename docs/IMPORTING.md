# Importing: Google Takeout first

Status: the Google Takeout importer is built, on the web (2026-12-05). It extends
[ARCHITECTURE.md](ARCHITECTURE.md) (Storage → Importers) and files what it brings as
[LIBRARY.md](LIBRARY.md) says any upload is filed.

The biggest wall around switching is getting out of Google Photos. Takeout is the only way out it
offers, and what it hands over is awkward: zips of up to 50 GB, split with no regard for which files
go together, every photo beside a JSON file whose name Google shortens and numbers in ways of its
own. The importer reads all of that so that a person only has to choose the zips.

## An extension, not part of the server

- **It is a package over the public API,** `packages/takeout`, and the server has no importer code:
  nothing in it knows Google. It uses the calls a phone backs up with: `POST /api/uploads/check`,
  `POST /api/uploads` with its parts and `complete`, `POST /api/sync/ops`, and `GET /api/albums`.
  So it can do nothing a person couldn't do through the API by hand, and it can't leave the library
  in a state the API couldn't. Another importer (iCloud's export, Immich's) is another package of
  the same kind.
- **It runs where the files are.** On the web it is a worker in the browser, reading the zips in
  place a slice at a time; nothing is unpacked, and nothing is copied to the server's disk first.
  The package runs under Node as it is (`fs.openAsBlob` gives it a file), so a command-line
  importer or the desktop host could use it unchanged.
- **The one rule it shares with the core is a name** (`packages/contracts`, `files.ts`):
  `IMG_1234 (edited).jpg` beside `IMG_1234.jpg` is that photo's edited version. That is how the
  importer files Google's edits and how Imagery's own editor will file one
  ([LIBRARY.md](LIBRARY.md) → Files that belong together). It is a folder rule, not an importer's,
  so that the folder alone rebuilds the grouping.

## Using it

Upload → From Google Photos, which opens `/import`:

1. At [takeout.google.com](https://takeout.google.com), deselect everything, choose Google Photos,
   and ask for .zip files of any size.
2. Download every part once Google emails that they are ready.
3. Choose them all at once on the page, or the folder they were extracted to, or drop either on it.

The page reads them and says what it found: how many photos and videos, their size, the albums,
and how many were in Google's trash and are left out. Import sends them. The rest of Imagery can be
used meanwhile; closing the tab stops the import, and importing again carries on where it stopped.

## How a Takeout is read

- **Google Photos' own folder is named in the account's language** ("Google Photos", "Google
  Fotos"), so it is found as the folder above the ones that hold photos' JSON files. Anything else a
  Takeout holds, Drive say, is left alone.
- **Each photo has a JSON file beside it** with what Google knew. It is named after the photo,
  `IMG_1234.jpg.json`, and since 2024 `IMG_1234.jpg.supplemental-metadata.json`. A long name is cut
  short, the JSON's sooner than its photo's, so a JSON name of 40 characters or more is matched by
  its start. A second photo of the same name has its number moved to the end of its JSON's name:
  `IMG_1234.jpg(1).json` describes `IMG_1234(1).jpg`. The JSON's `title` is the name the photo was
  uploaded under, which is the name it is given in Imagery.
- **A file with no JSON is a version of one that has.** A video by a photo's name is its Live
  Photo's half, which the folder rules pair. An image named after a photo with `-` and a word after
  it, `IMG_1234-edited.jpg` (the word in the account's language: `-modifié`, `-bearbeitet`), is
  that photo's edit, renamed `IMG_1234 (edited).jpg`.
- **An album is a folder with a JSON of its own,** also named in the account's language
  (`metadata.json`, `métadonnées.json`), so it is known by what it holds: a `title` and no date
  taken. The title is the album's name; its folder's name can differ. Folders by year ("Photos from
  2019") have none.
- **The same photo sits in its year's folder and in every album's,** as identical copies with
  identical JSON. They are one photo, in every one of those albums: the same title, date taken and
  size.
- **The parts are read together,** since a photo and its JSON often land in different zips. Zip64
  is read (a part over 4 GB has it). A stored file, as most photos are, is read in place a slice at a
  time; a deflated one, as the JSON is, is inflated as a stream.
- **A .tgz export isn't read.** Ask for .zip, or extract it and choose the folder.

## What comes over

| In Google Photos | In Imagery |
|---|---|
| The photo or video, as uploaded | Uploaded as any upload is, byte for byte, filed by its date with `Google Photos` as the device |
| The date taken | The date of a photo with no date of its own. Over a day from the photo's own date, it is one set by hand in Google, and is written as a corrected date, to the sidecar; nearer than that the photo's own is kept, since the two are only readings of one time zone. Google's date is UTC, read in the browser's time zone |
| Favorite | Favorite |
| Archived | Archived |
| Description | Description, unless the photo already has one in Imagery |
| Albums | Albums, matched by name whatever the case, or made |
| An edited copy | The photo's edited version, shown in its place with the original kept |
| In the trash | Left out |

A photo already in the library, found by its checksum, isn't sent again: it is given what Google
knew. One deleted in Imagery, in the trash or for good, is left deleted.

## Running it again

Each change it makes has an id of its own, made from the photo's checksum and the account
(`takeout-fav-<checksum>-<account>`), and the server applies an id once. So a second run sends
nothing already there and undoes nothing changed since in Imagery: a favorite taken off there stays
off. It keeps no record between runs, so it reads and hashes every file again to find that out.

## What isn't kept

- **A place set by hand in Google.** No change sets a place yet. A photo's own location is read as
  any photo's is.
- **People.** Google's face groups aren't in a Takeout at all.
- **Who an album was shared with, its comments and likes, and partner sharing.**
- **An edited video's original.** A version is a photo's, so an edited video comes over as a video
  of its own beside its original.
- **A date set by hand to within a day of the photo's own.**
- **Google's date for a photo with no date of its own, through a rebuild.** It is the date given
  with the upload, and the server keeps that, as it keeps a phone's for such a photo, only in the
  database for now: a database rebuilt from the folder dates the photo by its folder's month.
  Keeping an upload's date in the folder is a change to the server, not to the importer (it would
  write that date to the sidecar, as a corrected date is).

## References

- [Google: Download your data](https://support.google.com/accounts/answer/3024190)
- [Google Photos Takeout Helper](https://github.com/TheLastGimbus/GooglePhotosTakeoutHelper), the
  community tool whose issues track Takeout's naming as it changes.
- [APPNOTE.TXT, the zip format](https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT): zip64
  in 4.3.14 to 4.5.3.
