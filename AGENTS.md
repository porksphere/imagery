# Imagery

A self-hosted photo library. The design lives in `docs/`: `ARCHITECTURE.md` (the whole system),
`LIBRARY.md` (the folder is the library), `SHARING.md` (grants, links, federation), `RELEASES.md`
(versions, and what an app and a server of different ages owe each other). Read the relevant one
before changing what it describes, and change it in the same commit when the code moves away from
it. `docs/ROADMAP.md` says what is built and what comes next: bring it up to date in the commit
that builds something on it, or takes something off.

# Layout

- `apps/server`: the server. TypeScript that Node runs as written (type stripping), so only
  erasable syntax: no enums, no namespaces, no parameter properties, and relative imports name
  their `.ts` file. SQLite through `better-sqlite3`.
- `apps/web`: the web app, React and Vite, served by the server in production.
- `apps/mobile`: the iOS and Android app, Expo SDK 58 with expo-router. Built in CI on macOS; it
  hot-reloads from any OS through the dev client (docs/ARCHITECTURE.md → Iterating without a Mac).
- `packages/contracts`: the API and sync event types as zod schemas, and the folder's file rules
  (`files.ts`: which files are media, which belong together), imported by all of them.
- `packages/places`: names places offline from the GeoNames list Imagery publishes monthly.
- `packages/takeout`: reads a Google Takeout, its zips or the folder they were extracted to, and
  imports it through the server's public API, which is all it uses (docs/IMPORTING.md). The web's
  Import page runs it in a worker.
- `packages/edit`: the photo editor without its screens: what an edit is set to, the crop's
  geometry, and every adjustment drawn pixel by pixel. The server saves with it, the browser
  previews with it, and the iPhone draws with the same again in Swift
  (`apps/mobile/modules/imagery-media/ios/EditMath.swift`). The server imports it, so erasable
  syntax only.
- `spec/`: a spec per screen, and the parity list.

# Rules the code depends on

- **Every server write goes through the one database connection, synchronously.** That is what
  keeps the change feed's sequence in commit order (no gaps), and what lets an upload's rename and
  its insert happen with no scanner run in between. Never hold an `await` inside a transaction.
- **Decide with fresh reads.** The scanner hashes outside the transaction and decides inside it,
  reading the database again; anything read before an `await` may be stale.
- **Imagery never rewrites a photo.** It writes sidecars and new files beside originals.
- **Nothing is trashed while the library is offline or when much of it vanishes at once.**
  `Library.sweepMissing` is the only place an asset goes to the trash from outside.
- **A name on the wire never changes what it means.** Phones and other servers are updated later
  than this one, or never. A new field, event or op is safe to add; a new value in a field that
  readers already know is not, and neither is a call an app must know of before it acts: those
  take a new event version or an ability (`ABILITIES` in `packages/contracts`), and an app asks
  for an ability by name, never by reading a version (docs/RELEASES.md → Abilities).
- **Migrations are only ever added at the end,** the server's and the phone's alike: every database
  out there has run the ones before. A test holds each list by its hashes; a new migration adds
  its own to it.
- **An edit is drawn by one arithmetic, written twice.** `packages/edit` and `EditMath.swift` make
  the same bytes of the same pixels and the same edit, and `packages/edit/vectors.json` holds both
  to it: a change to what is drawn is made in both, in the same order of sums, and the file made
  again (`bun run --filter @imagery/edit vectors`). Neither calls its language's own `pow`, `exp`,
  `log`, `sin`, `cos` or `round`, which differ in their last digit from one engine to the next
  (`maths.ts`). Which colours the bytes are in is part of it, read off the photo's colour profile
  by one rule (`profile.ts`): sRGB for a photo whose colours are sRGB's, and the photo's own for
  any other, on its own numbers and on its own curve (`tones.ts`), so the edit is saved with the
  profile the photo came with; only the picture on a screen is brought into the screen's colours
  (`screen.ts`). The Swift is only compiled and run in CI (`swift.yml`), on a push that touches
  it.

# Comments

The code is the documentation. Comment only what the code cannot say: a non-obvious constraint, a
bug the shape is defending against, a decision that looks wrong until you know why.

# Icons

lucide on the web (`lucide-react`). On iOS, SF Symbols: the system bars and menus draw only SF
Symbols, and the app's own badges match them, as Apple Photos does.

# The iOS app looks like Apple Photos

Apple Photos (iOS 26/27) is the reference for the iOS app's tabs, bars, menus, card corners, the
long-press preview and the viewer. Each screen's spec is in `spec/screens/`, and `spec/parity.yaml`
says what each platform has.

# Testing

`bun run test` runs the server's unit tests (`src/**/*.test.ts`) and its scenario tests
(`test/**/*.test.ts`), which run a real server on temporary folders with real JPEGs and videos, and
need `ffmpeg` on the PATH. A change to how the folder is followed gets a scenario test.
