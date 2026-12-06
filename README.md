# imagery

A self-hosted photo library: native iOS and Android apps that work on the device and back up to
your own server, a web app, and the server that runs it all. Your library is a folder of ordinary
files you can browse, edit and add to with anything.

What is built and what comes next is in [docs/ROADMAP.md](docs/ROADMAP.md).

The design is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md),
[docs/LIBRARY.md](docs/LIBRARY.md), [docs/SHARING.md](docs/SHARING.md),
[docs/IMPORTING.md](docs/IMPORTING.md) and [docs/RELEASES.md](docs/RELEASES.md) (versions, and how
a release is made). What each release brought is in [CHANGELOG.md](CHANGELOG.md).

## Running it

Needs Node 22.18 or later, [Bun](https://bun.sh), and `ffmpeg` on the PATH. For iPhone photos
(HEIC), libheif's `heif-dec` (or `heif-convert`) on the PATH, or ffmpeg 7.1 or later.

```bash
bun install
bun run dev        # the server on :4100 against ./dev-library, and the web app on :5173
```

Open <http://localhost:5173> and create the first account. Its photos live in a folder named after
it inside the library: drop photos in and they appear.

Coming from Google Photos: Upload → From Google Photos in the web app takes a Google Takeout's zips
as they are, with dates, descriptions, favorites, the archive and albums.

To serve a real library:

```bash
bun run build
IMAGERY_LIBRARY=/path/to/photos IMAGERY_WEB_DIST=apps/web/dist bun run start
```

| Variable | What it does |
|---|---|
| `IMAGERY_LIBRARY` | The library folder. Required. |
| `IMAGERY_DATA` | The database and caches. Defaults to the OS's app data folder. |
| `IMAGERY_PORT` | Defaults to 4100. |
| `IMAGERY_WEB_DIST` | The built web app to serve at `/`. |
| `IMAGERY_FFMPEG` | ffmpeg's path, when it isn't on the PATH. |
| `IMAGERY_HEIF_DEC` | libheif's decoder, when it isn't on the PATH. |
| `IMAGERY_WORKERS` | How many photos are read and drawn at once. Defaults to the number of cores, up to 4. |
| `IMAGERY_KEEP_FREE_BYTES` | The disk room uploads from guests and other servers leave free. Defaults to 10 GiB or 5% of the disk, whichever is less. |

## The iOS app

CI builds it on macOS and publishes SideStore/AltStore sources (add one under **Sources → +**):

- **Release:** `https://github.com/porksphere/imagery/releases/download/ios-release/apps.json`.
  Each release's build (`0.2.0`), with the changelog as its notes. The one to live on, once there
  has been a release.
- **Nightly:** `https://github.com/porksphere/imagery/releases/download/ios-nightly/apps.json`.
  Built from `main` every night that something the app is built from changed (`0.2.0.14`: the
  fourteenth commit since 0.2.0 was named).
- **Newest push:** `https://github.com/porksphere/imagery/releases/download/ios-app/apps.json`,
  built from every push that touches the app, on any branch.
- **The dev client:** `https://github.com/porksphere/imagery/releases/download/ios-devclient/apps.json`.
  Install it once, run `bun run dev:mobile` on your computer, and open the server it prints from
  the dev client on a phone on the same Wi-Fi. TypeScript changes then reload on the phone; only
  native changes need a new build.

All of them use the same bundle id, so installing one replaces the others.

## Docker

On a NAS or a Linux server. Nothing to check out: save this as `compose.yaml` in a folder of its
own and run `docker compose up -d` there.

```yaml
services:
  imagery:
    image: ghcr.io/porksphere/imagery:nightly
    ports:
      - 4100:4100
    volumes:
      - ./library:/library   # your photos, as ordinary files
      - ./data:/data         # the database and thumbnails; rebuildable from the library
    restart: unless-stopped
```

Open `http://<the server>:4100` and create the first account. To update, `docker compose pull`
and `docker compose up -d` again.

`./library` is your photos, as ordinary files; `./data` is the database and thumbnails, which can
be rebuilt from the library. On a Windows or macOS PC, run it natively instead: Docker Desktop
doesn't pass file changes in a mounted folder through to the container.

The image is for amd64 and arm64. `:nightly` is `main` as it is, published on every push to it,
and the only tag until there has been a release; `:sha-<commit>` names one of those builds, to
stay on or go back to. From the first release, `:latest` is the newest, `:0.2` stays within 0.2
and `:0.2.0` is one release. The [docker-compose.yml](docker-compose.yml) here is the same file
with `build: .`, so `docker compose up -d --build` in a checkout runs the image built from it. An
app and a server of different versions keep working together, and neither opens what a newer one
wrote ([docs/RELEASES.md](docs/RELEASES.md)).

## Checks

```bash
bun run typecheck
bun run test
```

## Credits

Place names come from [GeoNames](https://www.geonames.org/) (CC BY 4.0), built monthly into the
`places` release, which servers and the apps download and name photos with offline. The web map's tiles are © [OpenStreetMap](https://www.openstreetmap.org/copyright)
contributors.
