# Sharing: on one server, between servers, and with people who have no account

Status: links are built (2026-12-02): view links and links that let people add photos, with
passwords, expiry and links to a few photos, on the server, the web and the app, which also joins
by link. Sharing an album between accounts on one server is built on the server, the web and the
app (2026-12-03). Partner sharing on one server is built on the server, the web and the app
(2026-12-03). Sharing an album with someone on another server is built on the server, adding photos
and Save to Library included (2026-12-03), and so is joining an album from its link, on this
server or another, from the web and the app (2026-12-04), and so is partner sharing with someone
on another server (2026-12-04). It extends [ARCHITECTURE.md](ARCHITECTURE.md).

## What people want to do

1. **Share an album with someone on the same server**, such as family, so they can view it or add
   to it.
2. **Share with someone on another Imagery server.** Hosting runs one instance per customer, so any
   two hosted customers are on different servers. This is the common case, not an edge case.
3. **Share with someone who has no Imagery at all**, who views it in a browser.
4. **Collect photos from people who have no Imagery,** such as wedding guests uploading from a
   browser. Immich has this ("Allow public user to upload" on a shared link), and so does Ente
   ("Collect photos").
5. **Join from the app with no server:** someone using the app in device-only mode opens a link,
   sees the album in the app, and adds photos from their camera roll.
6. **Partner sharing,** where a whole library is shared. Same server only at first. Across servers
   it uses the same machinery with a library in place of an album.

## The model: an album lives on its owner's server, and everyone else holds a grant

One concept covers all six cases. A **grant** gives an identity some permissions on a scope (an
album, or a library for partner sharing):

```
grant
  scope_id         album or library
  grantee          local user | remote user (bob@photos.bob.net) | guest | anyone with the link
  can              view, or add (view and add photos); editing stays with the owner
  token_hash       for link grants and guests
  password_hash, expires_at, upload_cap, needs_approval
  revoked_at

identity
  kind             local | remote | guest
  handle           alice, or bob@photos.bob.net
  server_id        for remote identities
  display_name, email (verified or not)
```

Every request that touches a shared album resolves to an identity and a grant, and is checked
against `can`. Sharing on one server is the same code with no network hop, so there is one path to
build and test. The sync feed already filters by scope, and a grant is what puts a scope in front of
someone.

Every album item records `added_by`, an identity. The UI shows it ("Added by Bob"), and it is what
lets a contributor remove their own items.

### What a link allows

A link either lets people **view** the album, or lets them **add photos** too. Someone who adds
photos can remove, and later caption, only what they added. Renaming the album, removing anyone
else's photos, changing its cover and inviting others stay with the owner alone. Named people (an
account on the server, someone on another server) get the same two choices as a link, view or add
(decided 2026-12-03).

Each link also says whether the page offers the originals to download (videos stream from their
original either way, so this is no lock on a video), whether it says where the photos were taken
(off by default; a downloaded original still carries its own GPS), when it ends, and whether it
asks for a password. A link that lets people add photos ends after 30 days unless its owner says
otherwise; a view link never does. A link is turned off at once, and is kept, revoked, so what
guests added still says who added it.

**A few photos, not an album.** Select photos and share them, and they become an album that only
the link shows, as Google Photos does: not among your albums, not in the feed, not written to the
folder (without its link it is nothing). The Sharing page lists it, with every other link, and
naming it makes it one of your albums. Turning off its last link removes it; the photos stay.

### Links, as built

- **Tables:** `share_grant` (a link's `token`, kept as it is so its owner can copy the link again,
  or a `user_id` for sharing on one server (below); `access` `view` or `add`; download, location,
  password hash, expiry, `revoked_at`) and `guest` (a name and a token hash, per link).
  `album.hidden` marks an album made for a link. `album_asset.added_by_guest` says which guest
  added a photo.
- **The owner:** `GET/POST /api/links`, `PATCH` and `DELETE /api/links/:id`. Each link carries its
  `url` at the server's public address (Settings → Sharing) where one is set.
- **A link's page:** `/s/<token>` in the web app, which asks `/api/s/<token>` for the album and
  serves each photo's thumbnail, preview and original under it, only for the album's photos that
  are processed and not in the trash. A password, once given, is kept as a cookie (or an
  `X-Imagery-Unlock` header from an app) that a new password makes worthless. A guest gives a name
  to add photos and is known after by a cookie (or `X-Imagery-Guest`).
- **Guests' photos** go through the same part uploads as the apps, into
  `<owner>/Contributions/<album>/<guest>/` (`Shared <date>` for a few photos' link), and join the
  album. A guest is their token, not their name: a name another guest of the album has already
  given gets a number (`Sam (2)`), on the page, in "Added by" and in the folder, and the same person
  on a second device is a second guest until verified email can say otherwise. Who added a photo is
  also kept by name (`album_asset.added_by_name`), which a rebuild reads from the guest's folder.
  They are the owner's, in the owner's folder, but stay out of the owner's Photos, map and search,
  as Google Photos keeps them: they show in their album. Moving a file out of Contributions by hand
  brings it into Photos (decided 2026-12-02). A guest is never told whether the owner already has a
  photo: the upload answers only for the album. A guest removing a photo takes it out of the album and puts it in the owner's trash, unless
  the owner has since put it in an album of their own.
- **Previews in messengers:** the server writes a link page's tags (OpenGraph) itself, so Messages,
  WhatsApp and the like show the album's name, how many photos and whose, and its cover, as a JPEG
  of at most 1200 pixels (`/api/s/<token>/cover.jpg`). A link with a password previews as "Shared
  album" with no picture; an ended one says it has ended. Link pages ask not to be indexed.
- **The phone has what the web has:** Share Link on an album, a selection or a photo; an album's
  links listed in its sheet; and each link's actions: share, copy, open its page, change what it
  allows (the same sheet), make a few photos an album, turn it off.
- **The app opens links,** with or without a server of its own (Open in the Imagery app on the
  link's page), and keeps them under Shared With You (`joined_link`, on the
  phone). It reads the album as any guest does, sends its guest token and a password's unlock in
  headers, and the unlock in its photos' addresses (`?unlock=`) since an image view sends none.
  Photos added from the camera roll go up through the same part uploads, one at a time, hashed by
  the platform (`File.digest`), a Live Photo with its video under its still's name.
- **Not yet:** approval before guests' photos appear, a verified email, and notifying the owner.

### On one server, as built

- **A grant per person:** a `share_grant` row with a `user_id`, at most one per album and person,
  with `access` `view` or `add`. It is deleted when it ends, not revoked: what they added leaves
  with them, so nothing is left for it to name.
- **The owner:** `GET /api/people` lists the other accounts (each with its address,
  `name@<public host>`, where the server has a public address); `PUT
  /api/albums/:id/people/:userId` shares the album or changes what someone may do; `DELETE` takes
  them out. The same `DELETE` with your own id leaves an album shared with you.
- **What they may do:** look, and download originals. With `add`, also add photos they see as their
  own (their library, `Shared/`) and take out the ones they added. Renaming, deleting, the cover,
  taking out someone else's photos and sharing stay with the owner (decided 9).
- **Their photos stay theirs.** A photo someone adds stays in their own folder; the album lists it
  by path. It leaves the album when they leave it or are taken out, and stays in their library.
- **The feed carries a shared album to everyone it is shared with.** A change is recorded for every
  library that sees the entity (`audienceOf` in `db.ts`: an album's owner and people, and for a
  photo everyone who sees it through an album), and each reader's feed sends the entity as that
  reader is shown it (`people.ts`). An album shared with you has `owner` and `access`; your own
  has `sharedWith`; both have `addedBy` for photos someone other than the owner added. Someone
  else's photo comes `shared` and `albumOnly`, so it stays out of Photos, the map and search
  (decided 10), and a phone never counts it as backed up or shows a photo of its own in its place,
  even one with the same original; it carries none of its owner's own marks
  (favorite, archive, rating) and only its file name, not its folder. Its date, place and
  description come with it: the person is on your own server, trusted from the start (decided 11).
  A photo in its owner's trash is gone from everyone else's view until it comes back.
- **Lists:** `GET /api/albums` adds `shared`, the albums shared with you with their owner's name
  and what you may do, and a count of `people` on each of yours. `GET /api/albums/:id` answers
  for both.
- **Save to Library:** `POST /api/assets/:id/save` copies a photo you see through an album, with a
  Live Photo's video, into your own library, filed by the date it was taken as an upload is. A
  photo you already have answers with yours (`already`).
- **In the folder:** the album file names its people by folder (`"people"`, docs/LIBRARY.md), so a
  rebuilt database shares the album again. Someone whose account isn't made yet when the album is
  read back is kept, with the photos they had added, until it is (`album_person_pending`).

### Partners, as built

Google Photos' partner sharing and Immich's, put together: a whole library shared view-only with
someone on the same server, as a family shares one between two phones. With someone on another
server it is the same, asked about first (Partners between servers, below).

- **A grant per partner:** a `partner` row, the library shared and the account it is shared with,
  with an optional `since` day (photos taken on it or after, by `taken_local`). One account can
  share with several people, and several can share with one. They are trusted from the start, as
  album sharing is (decided 11), so there is nothing to accept.
- **What a partner sees:** the library's own photos from that day on. Never its archive, its trash,
  or what guests added to its albums through a link (`album_only`): those stay the owner's. A photo
  comes `shared` and `partner`, without its owner's marks and with only its file name, as a photo
  in a shared album does; the map, the timeline and search mask a favorite that isn't the
  viewer's own.
- **In their library's view, or in Photos, as the partner chooses** (decided 10). Off by default:
  the photos come `albumOnly` and are listed by `GET /api/partners/:userId/buckets` and
  `…/buckets/:month`, the timeline's shape for one partner's library. With `inPhotos` on they join
  the partner's own timeline, map and search (`photosOf` in `partners.ts` is the one place that
  scope is written). A month or the map holding a partner's photo says whose each is
  (`sharedBy`), so a client offers Save to Library there instead of what only an owner can do. A
  phone never counts one as backed up.
- **The sharer:** `PUT /api/partners/:userId` shares the library or changes the day, `DELETE` stops.
  **The partner:** `PUT /api/partners/:userId/view` with `inPhotos`, `DELETE` to stop seeing it.
  `GET /api/partners` lists both sides, a library shared with you with its count and newest photo
  for a card.
- **The feed:** a change to a photo is recorded for every partner of its library as well
  (`partnersOf` in `db.ts`), and each partner is sent a `PartnerV1` for the grant (`library`
  `yours` or `theirs`). A grant made, ended, or changed in its day or its view tells the partner's
  feed about every photo it might bring in or take out, so a device follows without asking.
- **Save to Library** works on a partner's photo as on one in a shared album.
- **In the folder:** `.imagery/partners/<account>.json` names who the account shares with and from
  when, and whose libraries it has in its Photos (docs/LIBRARY.md), so a rebuilt database shares
  again. A file naming an account not made yet keeps it until it is.

### An edited photo

Whoever a photo is shared with is given it as it is now and nothing of what it was edited from,
since an edit often cuts out the very thing that wasn't to be shared. It holds for a link, an
account on the server, a partner and another server alike (built 2026-12-06;
[LIBRARY.md](LIBRARY.md) → A photo and its edit).

- **The file is the edit,** under the photo's own name with the edit's ending (`IMG_1234.jpg` for
  an `IMG_1234.HEIC` edited to a JPEG): to download, to play, and to Save to Library, which copies
  the edit alone, as the saver's original. A photo of yours added to an album on another server
  is sent the same way.
- **What it was before is its owner's alone:** `GET /api/assets/:id/original?unedited` answers 403
  to anyone else, and no link or other server has such a route.
- **An edited Live Photo is a still to anyone else.** Its video is of what the edit may have cut
  away, so it isn't served, and the photo's `kind` is `photo`. Its owner still has the Live Photo.
- **Nothing says it was edited:** `edited` is its owner's to see.

## Five ways in

| Who | What holds the grant | What they get |
|---|---|---|
| A user on the same server | Their session | Whatever the grant allows, in the app and on the web |
| A browser with no account | The link's secret. For contributing, a name and a guest token kept in the browser | View; add photos if the link allows; remove what they added, for as long as their token lasts |
| The app with no server | The app redeems the link and keeps a guest token for that album | The album in the app beside their device photos; add from the camera roll with the same part uploads |
| A user on another server | Their server redeems the link or accepts an invite, and holds a grant bound to its key | The album in Collections like a local one, on all their devices and their web app |
| A guest who verifies an email (later) | A magic link that proves the address | Uploads attributed across devices and browsers |

## Collect links: uploads from people with no account

**How it behaves**

- The link has an "Allow adding photos" switch. A visitor sees the album, taps Add, enters a name
  once, and uploads from the browser. Files are hashed in a Web Worker and sent with the same
  resumable part uploads the apps use.
- Contributions belong to the album owner's library and count against the owner's storage, as with
  Immich and Ente. They are attributed to the name the guest gave, or their email once verified, and
  stored under the owner's folder (`Alice/Contributions/Lisbon 2026/`, see
  [LIBRARY.md](LIBRARY.md)).
- A guest can remove their own uploads for as long as their token lasts. Immich's links don't allow
  this, and it is worth doing.
- Per link, the owner sets an expiry, a password, caps per guest and in total, and whether items
  need approval before they appear. The owner is notified of new uploads.

**Keeping it safe.** This is a public upload endpoint, often on someone's home server.

- **Only photos and videos are accepted,** checked by their content, not their filename
  (`library/sniff.ts`). SVG and HTML are never accepted.
- **Nothing a guest uploads is shown before it is processed.** Viewers see the re-encoded preview.
  Originals download as attachments, with `X-Content-Type-Options: nosniff` and a sandboxing CSP.
- **Caps and expiry are on by default,** set in one place in code. A server setting overrides them,
  and each link can override the server:

  ```ts
  // apps/server/src/sharing.ts
  export const COLLECT_LINK_DEFAULTS = {
    expiresAfterDays: 30,
    maxItemsPerGuest: 500,
    maxBytesPerGuest: 10 * GiB,
    maxBytesPerLink: 50 * GiB,
    maxFileBytes: 4 * GiB,
  } as const
  ```

  Approval before photos appear and a verified email join it when they are built. A server
  setting and a link's own override come later too.
- **Rate limits** per address: ten wrong link passwords in a quarter of an hour, or thirty secrets
  that open nothing, and that address waits (`limits.ts`; signing in has the same limit). Uploads
  stop before the owner's storage runs out: a guest's, or one from another server, that would leave
  the library's disk with less than 10 GB or a twentieth of it free, whichever is less, is refused
  until there is room (507, `checkDiskRoom`; `IMAGERY_KEEP_FREE_BYTES` sets the room kept).
- **Hosted:** anonymous uploads would make the hosted service a host of content from unknown
  people, with the legal duties that brings (takedowns, reporting obligations). So collect links on
  hosted instances require a verified email. Self-hosters choose for themselves.

## Between servers

### Why not ActivityPub

ActivityPub is built for public posts sent to followers. Private collections and per-person access
are bolted on, deletes are best-effort, and it has no notion of syncing large originals. JSON-LD,
inboxes and actor documents are a lot of machinery for a private family album. Pixelfed builds a
photo social network on it, which is a different product. Imagery borrows the parts that fit:
`name@domain` addresses, well-known discovery, and signed HTTP requests. Publishing a public album
to the fediverse could come later as an export.

Also considered: replicating the album onto every member's server, as Matrix replicates rooms. That
needs a conflict-resolution layer (an event graph or CRDTs) for little gain over one home for each
album.

### The shape

The album stays on its owner's server. A member's server is one more subscriber to that album's
scope. It uses the same change feed and the same part uploads that phones use, over a signed
channel between servers.

```mermaid
sequenceDiagram
  participant Bob as Bob's app
  participant B as Bob's server
  participant A as Alice's server
  Note over A: Alice shares "Lisbon 2026" with bob@photos.bob.net
  A->>B: AlbumInvite (signed)
  B->>Bob: invitation
  Bob->>B: accept
  B->>A: redeem (signed), grant bound to B's key
  loop whenever the album changes
    A->>B: ScopeChanged ping (signed, no data)
    B->>A: GET the album's feed since the cursor (signed)
    A-->>B: JSON Lines: items, deletes, members, comments
  end
  B-->>Bob: the album, through Bob's own feed
  Bob->>B: add 12 photos
  B->>A: part uploads (signed), added_by bob@photos.bob.net
```

- **Addresses and discovery.** A user is `name@domain`, shaped like an email address on purpose.
  The domain says where to ask, not where the server is:
  `GET https://<domain>/.well-known/imagery?user=<name>` returns the server, its instance id and
  public keys, and the API and federation versions it speaks. Albums are known by their owner's
  address and their id, never by a server's URL, so a library that moves keeps its address and
  its shares: only the answer changes.

  | Where the account lives | Address |
  |---|---|
  | Hosted, a family's plan | `sam@rivera.imagery.<domain>`, one name per family |
  | At home, with Connect | `sam@rivera.imagery.<domain>`, the same family name |
  | At home, the family's own domain | `sam@rivera.family`, which answers with `photos.rivera.family` |
  | At home, the server's own name | `sam@photos.rivera.family` |
  | At home, no public address | None: sharing on the server, and links for everyone else |

  A family's name is the same hosted and with Connect, so a family that moves between the two, in
  either direction, keeps every address. Names are lowercase letters, digits, dots and hyphens,
  compared without case, with names like `admin` kept back. The share field takes an address or an
  email: one whose domain doesn't answer is an email, sent an invitation with a link where the
  server can send mail. An email is never itself an address, since `gmail.com` can't answer for
  Imagery and a central directory of emails could be probed for who uses it.

  A server with no public address can't federate. It can still hand out links to anyone who can
  reach it. Connect gives a home server a public address, which makes federation one of Connect's
  selling points.
- **Server identity.** Every request between servers is signed with the instance's Ed25519 key
  (the key pair every server makes on first start), using HTTP Message Signatures (RFC 9421) as
  Open Cloud Mesh profiles them (decided 12). Keys are published as a key set that `.well-known`
  points to, are cached, and are rotated by listing the old key and the new one together for a
  while.
- **Two ways in, one result.** Alice can invite a handle: her server sends a signed `AlbumInvite`,
  and Bob's server shows it to Bob. Or Alice sends a link, Bob opens it in his browser or app, and
  his server redeems it. Either way Alice's server ends up holding a grant for
  `bob@photos.bob.net`, bound to Bob's server, which she can revoke on its own. The link keeps
  working for everyone else who holds it.
- **Pull, prompted by pings.** Bob's server pulls the album's feed from a cursor, exactly as a phone
  pulls its own. When something changes, Alice's server sends a signed `ScopeChanged` ping, and
  Bob's server pulls on the ping or on a timer. Pings carry no data, so a lost or forged one costs
  nothing. Either server can be offline for days and catch up from the cursor.
- **Media.** Bob's server fetches thumbnails and previews from Alice's server on demand and caches
  them. Bob's phones only ever talk to Bob's server, so Alice's server sees one server, not every
  member's devices and addresses. Originals are fetched only when someone views full resolution,
  downloads, or saves to their library.
- **Contributions are copied in.** When Bob adds photos, Bob's server uploads them to Alice's
  server, signed, with `added_by` set to Bob. All of an album's photos live on the album's server.
  The alternative, leaving them on Bob's server and pointing at them, makes the album depend on every
  contributor's server being up. Home servers sleep, lose power and sit on slow upload links. The
  cost is storage on the owner's side, which the grant's caps bound.
- **Save to my library.** An album shared with Bob stays out of his Photos, map and search, as
  guests' photos stay out of the owner's (decided 2026-12-03); he can copy a photo into his own
  library, as Google Photos' "Save" does. His server fetches the original and adds it like any upload, so it stays his if the
  album goes away.
- **Comments and likes** live on the album's server and arrive through the feed.
- **Revoking and leaving.** A revoked grant stops working at once on Alice's side, and Bob's server
  gets a `GrantRevoked` ping and drops its cached copies. The UI is honest about the limit: a server
  that has received photos can keep them, just as anyone who was sent a photo can. Removal can't be
  enforced on a server you don't run.
- **Deletes.** The owner's deletes flow through the feed. A contributor deleting their own item is a
  signed request.
- **Reachability.** Pulling needs Bob's server to reach Alice's. Pings need the reverse. If Alice's
  pings can't reach Bob's server, it polls instead. If Bob's server can't reach Alice's, nothing
  federates.
- **Versions.** Servers upgrade independently. The federation protocol has its own version,
  advertised in `.well-known`, and two servers use the highest version they share. Feed event types
  are versioned already, for phones. (As built: `federation` is the newest a server speaks and
  `federationMin` the oldest, with its version and its abilities beside them. Two servers whose
  ranges don't meet share nothing, and the one asking is told which of them needs updating. A
  server reads past what a newer one's feed sends that it can't read, and reads that album again
  from the start once it is updated itself: [RELEASES.md](RELEASES.md) → Between servers.)
- **Abuse.** Federation is invite-only. There is no follow and no public directory, so a server
  only hears from servers its own users have shared with. Admins can block a server or turn
  federation off. Requests from each remote server are rate-limited, and contributions are capped
  per person and per server.

### On the subscribing server

Bob's server records a `remote_share` (the album's owner and server, its grant, its cursor) and
keeps the album's items as `remote_asset`s, each keyed by the share and its id on the album's server. To Bob's own
devices it is just another scope in their feed, so the apps need nothing new beyond the "from
alice@…" label.

### Between servers, as built

- **Who a server is:** its public address (Settings → Sharing), its library's id (`library.json`,
  so a rebuilt database is still the same server), and its Ed25519 keys, kept beside the database
  (`federation-key.json`). `GET /.well-known/imagery` answers with the address, the id and where
  the keys are, and with `?user=bob` the account's name and address too. A new key comes every 90
  days, the old one listed a day longer for what it signed just before (`KeyRing`); an admin can
  replace it at once (Settings → Other servers), which takes the old one out of the key set, for a
  key that may have been copied. A grant is bound to the server and its library, not to a key, so
  nothing shared notices. A server with no public address answers nothing and shares
  with no one elsewhere. Addresses take the host of the public address, port included.
- **Signatures:** every request between servers is signed (RFC 9421, `federation/signatures.ts`),
  as Open Cloud Mesh's profile has it: the method, the target URI as the sender addressed it, and
  the body's Content-Digest and length, with a creation time, `alg="ed25519"` and `tag="imagery"`.
  The key id is `<server>#<id>`, the `kid` of a key in that server's key set: a JWK Set at
  `GET /federation/v1/keys`, which its `.well-known` names as `jwksUri`. The receiver fetches both
  (kept an hour, fetched again for a key it hasn't seen), only over https and only at the server's
  own address, and takes the request's target from its own public address, never from a proxy in
  front. A signature more than five minutes off is refused, and an address that keeps sending
  signatures that don't check out waits.
- **Sharing:** the share field takes an address (`POST /api/albums/:id/people`). One on this server
  is an account here. Any other is found through its domain's `.well-known`, kept as a
  `remote_person` (name, server, library id), and given a `remote_grant`, invited until their
  server accepts. The album lists them under `sharedWith` with the other people, `pending` until
  then; `PUT` and `DELETE /api/albums/:id/people/:id` change what they may do or take them out.
  `GET /api/people` gives the account its own address (`you`), to hand to people elsewhere.
- **Requests that must arrive** (an invitation, an answer, a leave, a revocation) go through an
  `outbox`, sent by the `deliver` job and tried again for two weeks, since a home server may be
  asleep or away for a holiday.
- **A refusal is Imagery's only if Imagery says so.** An answer that would drop something for good
  (a grant's feed that is gone, a request refused, a photo refused) is taken once the server's
  `.well-known` still answers for it; a page a proxy puts up in its place, or one put up while it is
  away, leaves the album and the request as they were, to be tried again.
- **The invitation** (`POST /federation/v1/invites`) must come from the server the sender's own
  domain names, from the same library. It becomes a `remote_share`, and the account's devices get an
  `InviteV1`; `GET /api/albums` lists them under `invites`. **Accept**, **Decline** and
  **Decline and Block** (`POST /api/invites/:id/accept`, `…/decline` with `block`), decided 11:
  someone accepted once is accepted again at once, and someone blocked is never heard from.
- **Reading the album:** accepted, the grant has a feed of its own on the album's server, kept in
  the change log as `fed:<grant>` beside the libraries (`audienceOf` puts it in an album's and its
  photos' audience), and `GET /federation/v1/grants/:id/feed` reads it as a phone reads its own,
  only by the server it was given to. A change there queues a `ping` job, which tells that server
  (`POST /federation/v1/pings`); it pulls on the ping, on start and every fifteen minutes.
- **On the account's devices** the album is an `AlbumV1` with its `owner` and `access`, and each
  photo an `AssetV1` as someone else's photo in a shared album is (`shared`, `albumOnly`, its file
  name only, none of its owner's marks), each under an id of this server's own (`remote_asset`):
  another server never picks ids here. They stay out of Photos, the map and search (decided 10).
- **Photos** come through the account's own server, so the album's server sees one server and not
  every device: small copies are fetched once and kept (`<data>/remote/<share>/`), originals are
  handed on as they come, in the ranges a player asks for, and only as a photo or a video, never a
  page. A server sends at most 256 MB of feed at once.
- **Adding photos** (Can Add Photos): the account adds a photo of its own to the album with the
  same `AddToAlbum` op as any album, and it shows there at once as its own photo, by its own id. A
  `contribute` job sends it, original and a Live Photo's video, as an upload in parts
  (`POST /federation/v1/grants/:id/uploads`, each part a signed `PUT` of raw bytes, then
  `…/complete`), and keeps the id the album's server gave it (`remote_contribution`). There it is
  an upload like a guest's: taken only as a photo or a video, filed under
  `<owner>/Contributions/<album>/<address>/`, out of the owner's Photos, and in the album with
  `added_by_remote` and the person's name. A photo the owner already has joins the album as it is.
  Once its server has it, the album still lists the account's own photo in its place, so it reads
  "Added by you" and stays the account's own to take out. A photo the album's server refuses for
  good (the access changed, not a photo) leaves the album here too; one that couldn't be sent is
  sent again on the fifteen-minute timer.
- **Taking out** what the account added is `RemoveFromAlbum` as anywhere, sent as a signed `DELETE`
  of the photo (`/federation/v1/grants/:id/assets/:id`); anything else (renaming, the cover, others'
  photos) stays the owner's. On the album's server a copy kept only for the album goes to the trash
  once it is in no album; a photo the owner already had stays theirs. The same holds for a guest
  taking out what they added through a link.
- **Save to Library** on a photo from afar (`POST /api/assets/:id/save`) fetches its original, and a
  Live Photo's video, from the album's server, takes it only as a photo or a video, and files it in
  the account's library by the date it was taken, as an upload is; one the account already has is
  theirs already.
- **Leaving, revoking, deleting:** leaving tells the album's server, which ends the grant; the owner
  taking someone out tells their server (`POST /federation/v1/revoked`); an album deleted reaches
  them through its feed. Each takes the album, its photos and what was kept of them off this server,
  and on the album's server what that person added leaves the album, as on one server, and goes to
  the trash where it was kept only for the album.
- **Limits:** someone on another server adds at most 5,000 photos and 50 GB to each album, and
  everyone on one server 250 GB across every album here, 4 GB a file (`REMOTE_CONTRIBUTION_LIMITS`
  in `federation/home.ts`): more than a link's guest, since each was invited by name. Past them a
  photo is refused for good (413), naming the limit (`FederatedRefusal`), and the sender's server
  says so on the album in its own words ("Alice’s server takes up to 5,000 photos from each person
  in an album"), as it does a photo still on its way when its account is made view only, until the
  account dismisses it (`remote_refusal`, a notice and so not in the folder; the photo leaves the
  album and stays in their library). One that would leave the library's disk nearly full is refused
  for now (507), as a guest's is, and sent again. A server sending more than sixty invitations in an
  hour is asked to wait (429), which its outbox does: each is a row here and a line on someone's
  screen.
- **Turning it off** (Settings → Other servers, `PUT /api/server/federation`, on by default): the
  server answers no other server, as one with no public address doesn't (`.well-known`, its keys
  and every signed request are 404), sends and reads nothing, and shares with no address elsewhere.
  Nothing is dropped on either side: other servers keep what they have, since Imagery isn't what
  answers there, and keep trying; turned on again, what waited is sent and every album read.
- **Blocking a server** (Settings → Other servers, or Decline and Block on an invitation, where an
  admin can block its server too; `POST /api/server/federation/blocked`), by host, its subdomains
  with it. What is shared with people there ends as if each were taken out, what they added leaving
  with them; the albums and invitations from there leave every account; what waited to be sent there
  is not sent. It is told nothing: what it asks from then on is answered as if nothing were here,
  before its keys are fetched, so its server drops the albums as it would albums gone and stops
  asking. It can't be shared with or looked up. Let in again, nothing comes back by itself. The list
  is a setting the database holds, as the public address is.
- **The folder keeps it all,** so either database can be rebuilt (docs/LIBRARY.md): an album file
  names the people elsewhere it is shared with, by the grant they hold, and
  `.imagery/remote/<account>.json` the albums from elsewhere an account holds, what it added to
  them, and who it has accepted or blocked. The album's server rebuilt keeps the same grants, and
  what was added from afar is matched to the person again by the name it was added under; its photos
  get new ids, so a grant's feed carries an epoch of its own (`<epoch>:<seq>`) and a server reading
  with a cursor from before the rebuild is told to start over, and matches what it added by checksum.
  The account's server rebuilt reads each album again from the start, under ids of its own. A key
  lost with the database is a new one, which the album's server finds within a minute, and the
  public address is entered again, since it is a setting the database holds.

### Partners between servers

A whole library shared with someone on another server, as Partners above has it on one: the same
photos from the same day on, in their library's view or in their Photos as they choose, read the way
an album from afar is read. Everything an album between servers does that isn't about adding photos
holds here too, by the same requests: the outbox, pings and pulls, the media through the partner's
own server, Save to Library, the off switch, blocking, and the folder.

- **Sharing:** Partner sharing takes an address as well as someone here
  (`POST /api/partners` with `address` and `since`). One here is an account here, shared at once.
  Any other is found as an album's person is and given a `remote_partner` grant, invited until their
  server accepts (`POST /federation/v1/partners`, a `FederatedPartnerInvite`), and listed under
  `yours` as `pending` until then. `PUT` and `DELETE /api/partners/:id` change the day or stop, by
  the person's id here, as for an account here.
- **Their invitation** is a `remote_share` of kind `library`, and their devices get an `InviteV1`
  with `kind: 'library'`, named for its owner; Accept, Decline and Decline and Block are the album's
  (decided 11), and Accept answers with a `PartnerV1` rather than an album. Someone accepted before
  is accepted again at once. **One library a person:** a newer grant from the same person replaces
  the share this server had of their library, and what was kept of it.
- **Reading it:** accepted, the grant has a feed of its own on the sharer's server (`fed:<grant>`),
  which starts with a `PartnerV1` for the library and then every photo it shows, and from then on
  follows the library as a partner's feed on one server does (`partnersOf` names the grant's feed
  beside the partners here): a photo archived, trashed or before the day leaves, one taken after it
  arrives, the day changed sends the library again. The feed is pinged and pulled as an album's,
  and the pull applies it a page at a time, so a library larger than one request's 256 MB comes in
  over several requests, each picking up from the last page kept.
- **On the partner's devices** it is a `PartnerV1` (`library: 'theirs'`, the grant's share as its
  `libraryId`) and its photos `AssetV1`s that are `shared` and `partner`, under ids of this server's
  own, as an album's from afar are. With `inPhotos` off they are `albumOnly` and listed by
  `GET /api/partners/:id/buckets` as a partner's library here is; on, they join the partner's
  timeline, map and search (`PhotoScope.remote`), and each says whose it is (`sharedBy`).
- **Stopping:** the sharer stops (told as a revocation), the partner stops seeing it (told as
  leaving), or either server blocks the other: the photos and what was kept of them leave the
  partner's server, as an album from afar does.
- **In the folder:** the sharer's `.imagery/partners/<account>.json` lists the people elsewhere
  under `remote`, each with the grant they hold, and the partner's `.imagery/remote/<account>.json`
  lists the library among its shares, with its day and whether it is in their Photos
  (docs/LIBRARY.md). Either database rebuilt keeps the same grant; the partner's server reads the
  library again from the start.

### Joining from a link

Someone sent a link joins its album from their own Imagery, as someone it is shared with, rather
than looking at it as a guest: it is then among their albums on every device, follows the album,
and lets them add photos where the link does.

- **Which links:** a link to an album that offers the originals. A member's server fetches
  originals, which carry where each photo was taken, so joining gives nothing such a link hasn't
  already given; a link that holds them back, or a few photos' link, is only for looking at
  (`joinable` on the link's page).
- **Where it starts:** the link's page offers Join album, which asks for the visitor's address,
  finds their server through its domain's `.well-known` (which answers any page, as WebFinger
  does) and sends the browser to `/join?link=…` there, to sign in and join. The app, signed in to a
  server, offers Join Album as a link opens, beside Look Without Joining.
- **On the account's server:** `POST /api/join/preview` says what the link's album is (its password
  first, where it has one), and `POST /api/join` joins it. A link whose secret this server holds,
  or one at its own address, is this server's: the account is shared the album as an owner shares
  it with an account here. Any other is asked of the server at the link's address, which must
  answer `.well-known` for that very address, and then signed: `POST /federation/v1/links/preview`
  and `…/redeem`, the secret and password in the body, out of access logs.
- **On the album's server:** the redeeming account must be on the server that signed, as its
  domain answers. It is given a grant as an invitation gives one, already accepted, so the album
  and its photos go into the grant's feed at once and nothing more is sent; a grant it had keeps
  the more it allows. Wrong passwords and unknown links count against the asking server, as a
  browser's count against its address. Refusals carry a reason (`FederatedLinkRefusal`) the
  joining server words for its account.
- **On the joining server:** the share is recorded accepted, the person is someone the account has
  accepted from then on, and the album is read at once.
- **Afterwards** the link and the membership are apart: turning the link off lets no one else in
  and takes no one out; the owner takes people out under People, as anyone they shared with.

## "Some other kind of account"

| Identity for a guest | Cost | Verdict |
|---|---|---|
| A name, as Immich and Ente do | None. Attribution is whatever name they type | Yes, first |
| A verified email (magic link) | The server must send mail: SMTP settings when self-hosted, or a mail relay run by the cloud service, like the push gateway | Yes, when the server can send mail |
| Their own Imagery server | Covered by federation | Yes |
| Sign in with Google or Apple | Every self-hosted server would have to register as a Google and an Apple OAuth client. Almost nobody would. It only works through a broker you run ("Imagery ID", an OIDC provider every server trusts), which puts a central service in a self-hosted product | Not unless names and emails prove too open |

## The hosted service

With one instance per customer, two hosted customers sharing an album is federation between two
instances in the same cell. It uses the same protocol. The cell can shorten the network path, and
nothing else changes. That is why grants and identities belong in the first schema, even though
federation ships later.

## Phasing

1. **Grants and identities in the first schema.** Same-server sharing and partner sharing are built
   on them. (Built: sharing an album between accounts, and partner sharing, on the server, the web
   and the app.)
2. **View links** in the browser. (Built.)
3. **Collect links:** uploads from a browser, with caps, approval, and removal of your own uploads.
   (Built, but approval.)
4. **The app joins by link** with no server (guests in device-only mode). (Built.)
5. **Between servers:** discovery, signatures, invites and link redemption, pull with pings, the
   media cache, contributions copied in. (Built on the server: discovery, signatures, invitations,
   pull with pings, the media cache, contributions, Save to Library, leaving and revoking, and the
   folder's record of all of it; on the web and the app, sharing by address, invitations and
   albums from elsewhere; joining an album from its link, on this server or another; and partner
   sharing with someone on another server.)
6. **Later:** verified-email guests, publishing public albums to the fediverse.

Steps 1 to 4 need no trust between servers and cover most real use. Step 5 is the large one. The
conformance suite gets a second server in Docker to test it: an invite, a contribution while one
server is offline, a revocation, a version mismatch.

## Decided

1. **Guest identity:** a name, plus an optional verified email wherever the server can send mail.
2. **Collect links on the hosted service:** verified email only. Self-hosters choose.
3. **Default caps:** the values in `COLLECT_LINK_DEFAULTS` above for now, kept in one place so they
   are easy to change.
4. **When federation ships:** after links (phasing step 5).
5. **What a link allows (2026-12-02):** view, or view and add photos. Adding lets a guest change
   only what they added; editing the album stays with its owner.
6. **A few photos are shared as an album only the link shows** (2026-12-02), listed on Sharing and
   made a real album by naming it.
7. **Links are made from the server's public address,** set in Settings by an admin, so a link
   made at home works outside it.
8. **Addresses are per family on the hosted service (2026-12-03):** `sam@rivera.imagery.<domain>`,
   the same family name Connect gives a home server, rather than one global namespace where common
   names go fast. An address is found through its domain's `.well-known`, so it outlives a move.
9. **Named people get view or add, as links do (2026-12-03).** Editing an album (renaming it,
   removing others' photos, its cover, inviting others) stays with its owner alone.
10. **Albums shared with you stay out of your Photos (2026-12-03),** with Save to Library to copy a
    photo into your own. Partner sharing may put a partner's photos in your timeline, by choice.
11. **Trust is per person (2026-12-03).** Accounts on your own server are trusted from the start: what
    they share appears in Shared With You. Someone on another server is asked about once (Accept,
    Decline, Block); accepted, their later shares appear without asking. A person or a whole server
    can be blocked.
12. **Imagery keeps its own protocol between servers, signed as Open Cloud Mesh signs
    (2026-12-03).** OCM, the IETF draft Nextcloud and ownCloud's servers share files by, hands a
    share off to a WebDAV folder; an album's feed, the copies kept while its server sleeps, and who
    added each photo are past that hand-off, and no photo app shares albums over it. Its signing
    profile is close to ours, though, so ours follows it: a key set at `jwksUri`, a key id that is
    the key's `kid`, the body's length signed, and a tag. A bridge to OCM later then costs little.
13. **A link is a way in, not the membership (2026-12-04).** Joining from a link makes someone a
    member as an invitation accepted does, and turning the link off later keeps them. Only a link
    that already gives the originals can be joined.
14. **A partner elsewhere is asked first, and holds one library of each person (2026-12-04).** A
    whole library is more than an album, so it follows decided 11 as an album does, rather than
    the trust an account on your own server gets. A person shares one library, so a second grant
    from them is their library shared again, and replaces the first.

## Sources

- Immich: [sharing](https://docs.immich.app/features/sharing/),
  [shared albums (v1.106 docs, on who can delete uploads)](https://v1.106.1.archive.immich.app/docs/features/shared-albums)
- Ente: [public links](https://help.ente.io/photos/features/sharing-and-collaboration/public-links),
  [collect photos](https://help.ente.io/photos/features/collect)
- Open Cloud Mesh: [the draft (signatures, discovery, `jwksUri`)](https://github.com/cs3org/OCM-API/blob/develop/IETF-OCM.md)
