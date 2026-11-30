# Imagery

A self-hosted photo library. The design lives in `docs/`: `ARCHITECTURE.md` (the whole system),
`LIBRARY.md` (the folder is the library), `SHARING.md` (grants, links, federation). Read the
relevant one before changing what it describes, and change it in the same commit when the code
moves away from it.

# Layout

- `apps/server`: the server. TypeScript that Node runs as written (type stripping), so only
  erasable syntax: no enums, no namespaces, no parameter properties, and relative imports name
  their `.ts` file. SQLite through `better-sqlite3`.
- `apps/web`: the web app, React and Vite, served by the server in production.
- `packages/contracts`: the API and sync event types as zod schemas, imported by both.

# Rules the code depends on

- **Every server write goes through the one database connection, synchronously.** That is what
  keeps the change feed's sequence in commit order (no gaps), and what lets an upload's rename and
  its insert happen with no scanner run in between. Never hold an `await` inside a transaction.
- **Decide with fresh reads.** The scanner hashes outside the transaction and decides inside it,
  reading the database again; anything read before an `await` may be stale.
- **Imagery never rewrites a photo.** It writes sidecars and new files beside originals.
- **Nothing is trashed while the library is offline or when much of it vanishes at once.**
  `Library.sweepMissing` is the only place an asset goes to the trash from outside.

# Comments

The code is the documentation. Comment only what the code cannot say: a non-obvious constraint, a
bug the shape is defending against, a decision that looks wrong until you know why.

# Icons

lucide everywhere (`lucide-react` on the web).

# Testing

`bun run test` runs the server's unit tests (`src/**/*.test.ts`) and its scenario tests
(`test/**/*.test.ts`), which run a real server on temporary folders with real JPEGs and videos, and
need `ffmpeg` on the PATH. A change to how the folder is followed gets a scenario test.
