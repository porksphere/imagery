# imagery

A self-hosted photo library: native iOS and Android apps that work on the device and back up to
your own server, a web app, and the server that runs it all. Your library is a folder of ordinary
files you can browse, edit and add to with anything.

The design is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md),
[docs/LIBRARY.md](docs/LIBRARY.md) and [docs/SHARING.md](docs/SHARING.md).

## Running it

Needs Node 22.18 or later, [Bun](https://bun.sh), and `ffmpeg` on the PATH.

```bash
bun install
bun run dev        # the server on :4100 against ./dev-library, and the web app on :5173
```

Open <http://localhost:5173> and create the first account. Its photos live in a folder named after
it inside the library: drop photos in and they appear.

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

## Checks

```bash
bun run typecheck
bun run test
```
