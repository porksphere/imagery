# Versions and releases

A server, its web app and the phones that back up to it are updated at different times, by
different people, and a library folder outlives all of them. This says what has a version, how an
app and a server of different ages keep working together, what a build does with something a newer
build wrote, and how a release is made.

## What has a version

| What | Its version | Read by |
|---|---|---|
| A build of the server, the web app or a phone's app | `0.2.0`, or `0.2.0.14` between releases | People. Code never compares it |
| The API and the change feed | The protocol number, and the server's abilities | An app, before it relies on either |
| An event in the feed, an op | Its own name: `AssetV1`, `SetFavorite` | Whoever reads it |
| What servers say to each other | `federation` and `federationMin` in `.well-known/imagery` | The other server |
| The server's database, and the phone's | How many migrations it has run (`user_version`) | The build opening it |
| The library folder | `version` in `.imagery/library.json`, and in each file under `.imagery/` | The server opening it |

Thumbnails, previews and the rest of what is made from a photo carry the version of the step that
made them, and are made again when it moves ([ARCHITECTURE.md](ARCHITECTURE.md) → Media pipeline).
They are not part of this: nothing outside the server reads them.

## Numbers

One number is written down, once: `version` in the root `package.json`. It is the release the tree
is, or is building on.

- **A release** carries it bare: `0.2.0`.
- **Every other build** is that base and how many commits it is past the commit that set it,
  counting that one: `0.2.0.1`, `0.2.0.2`, … (`.github/scripts/build-version.sh`). A new base starts
  over at `.1`, and still sorts above every build of the one before, since SideStore and people
  alike compare the parts from the left.
- **A checkout run by hand** says `0.2.0-dev`.

A build is told its number as it is made, since neither an image nor an app has the history to
count: the image as `IMAGERY_VERSION` and `IMAGERY_COMMIT`, an iPhone build in its Info.plist
(with the count of every commit there has been as its build number, which iOS wants to only rise).
`apps/mobile/app.config.js` gives a development run of the app the base.

It shows wherever someone would look for it: `GET /api/about` (open to anyone, like a login page),
`.well-known/imagery`, the line the server logs as it starts, Settings → Server on the web, and the
app's server sheet, which has the app's and the server's and puts both in Copy Diagnostics.

The numbers are `0.x` until the app is in the stores. A middle number is a release with something
new in it, a last number one that only fixes. Nothing in the code depends on which.

## Who is asking

An app names itself with every request, in a header of its own: `Imagery-App: 0.2.0.14 (iOS; 812)`.
The server keeps the last one each sign-in sent, with when it last asked (written at most every five
minutes), and Settings → Server lists them for an admin, so it is plain which phone is still on an
old build. It is not the User-Agent because a phone sends three of those by turns: the app's own
requests, the system's uploader's and the image loader's.

## The protocol number

`PROTOCOL` in `packages/contracts` is 1 and has never moved. A server says the range it serves,
`protocol: { min, max }`, and an app built for one number works with a server whose range holds it.

It moves only for a change with no way round it: one where an older app would do the wrong thing
rather than go without. Then the server serves both for a time, `min` staying where it was, and
later raises `min`. An app outside the range says which of the two needs updating, where signing in
fails and on backup's status line, and does nothing else. A server from before `/api/about` is
taken as protocol 1 with no abilities.

Everything else is an ability.

## Abilities

A server lists what it can do beyond what every server could when the list began (`ABILITIES` in
`packages/contracts`, each with what it promises written beside it). An app asks for one by name
before it uses it (`can('edits')`), and without it goes without: the feature is not there, as on a
server that never had it. This is how IMAP's `CAPABILITY` and SMTP's `EHLO` have let old and new
software meet for decades.

- **A name never changes what it means.** A change an older app couldn't follow takes a new name,
  listed beside the old one for as long as the old way is still served.
- **Taking one away is not listing it.** Apps fall back to the server not having it.
- **Nothing reads the version to decide.** Two builds with the same number can differ (a branch),
  and a number says nothing of what was turned off.

`edits` is the first: a photo keeps its edit ([LIBRARY.md](LIBRARY.md) → A photo and its edit). The
iPhone's background uploader, which runs with no JavaScript, tells it from the upload check, which
says `edited` of each photo only on a server with the ability; that is part of what the name
promises.

`editor` is the second: the server draws an edit itself, from what an editor's controls are set to
(`GET` and `PUT /api/assets/:id/edit`; [LIBRARY.md](LIBRARY.md) → Editing and deleting from
Imagery). The web comes with its server and needn't ask; an app that comes to edit photos it holds
no copy of will.

Most changes need none. What needs what:

| Change | What it needs |
|---|---|
| A new field in an answer or an event, that a reader may ignore | Nothing. Readers drop what they don't know |
| A new kind of event in the feed | Nothing. A reader skips it, and reads the feed again once it is updated (below) |
| A new op | Nothing on the server's side. A server that doesn't know it refuses that op alone ("this server doesn't know that change") and applies the rest |
| A new call, or a new way an existing one behaves, that the app must know of before it acts | An ability |
| A new value in a field readers already know (another `kind` of asset) | A new version of the event, written beside the old one, or an ability. An older reader can't read the event at all, and loses the whole photo, not the one field |
| A field removed, or meaning something else | Never. A new name, the old one served beside it |
| No way to serve both | The protocol number |

## What a newer build wrote

Going back a version happens: a bad update is undone, a phone is restored, a folder is opened by
the copy of Imagery on another computer. The rule is the same everywhere: what this build can't
read it leaves exactly as it is, and says so.

### The feed

A feed is read one line at a time by `readFeedLine` in `packages/contracts`. An event of a kind the
reader doesn't know, or one it knows carrying a value added since, is skipped, and the reader
writes down that it skipped something and which build it was. The first read by another build
starts the feed from the beginning, once. Nothing is cleared first: every event read again replaces
what is there, and a phone emptied would show its photos as not backed up until they had all come
back. The phone keeps this in `feed.unread`, a server reading another server's album in
`remote_share.unread`.

### Databases

A database's `user_version` is how many migrations it has run, and the migrations are a list that
is only ever added to at its end. One put in ahead of another that had shipped is skipped on every
phone that ran the old list, while the shipped one runs twice: that crashed every phone at launch
once. So each list is held by a test with the hash of every migration in it (`db.test.ts` on the
server, `migrations.test.ts` on the phone), which fails on one that changed or moved; the phone's
also runs them all against an empty database.

- **The server** refuses to start on a database a newer build wrote, with the two numbers and what
  to do: update, or run the build that last used it. The folder is the library, so the other way
  out is a database rebuilt from it, which keeps what [LIBRARY.md](LIBRARY.md) → The rule says it
  keeps.
- **The phone** shows one screen in place of the app, Update Imagery, since an older build would
  write around what the newer one made and the newer one would trust it. For someone who can't
  update there is Start Over on This iPhone, which forgets the sign-in, which photos were backed
  up and anything still waiting to be sent, and deletes no photo.

### The folder

`.imagery/library.json` names the format of what Imagery keeps in the folder (`LIBRARY_FORMAT`, 1).
A server that finds a higher one doesn't open the folder: it won't start on it, and a library that
turns up that way while it runs is offline to it, where nothing is changed and nothing goes to the
trash ([LIBRARY.md](LIBRARY.md)). The number goes up only when an older build writing to the folder
would damage what a newer one keeps there.

Each file under `.imagery/` (an album, a partner, another server's grant) has a `version` of its
own. One this build doesn't read is skipped and never rewritten, so an album a newer build made is
missing from an older one and whole again after the update.

## Between servers

`.well-known/imagery` says the newest protocol a server speaks to others (`federation`), the oldest
where that is another (`federationMin`), its version, and its abilities towards other servers, of
which there are none yet. Two servers share when their ranges meet. Otherwise an invitation is
refused with which of the two needs updating, and the other's keys are not taken. An album from
another server is read by the same reader as a phone's feed, and read again after an update the
same way ([SHARING.md](SHARING.md) → Between servers).

## Cutting a release

1. **Name it.** Actions → `prepare-release` with patch, minor or major, or
   `bash .github/scripts/prepare-release.sh minor` and a commit. Either raises the version in
   `package.json` and starts the release's section of `CHANGELOG.md` from the commits since the
   last one. Put that section into words for people; it is what the release and the app's update
   say. Get it onto main.
2. **Run it.** Actions → `release`, on main. It checks that main names a version not yet released
   with a section in the changelog, runs the checks once more, builds everything from that one
   commit, and only then makes the `vX.Y.Z` tag and its GitHub release. A run that fails has
   released nothing and is run again.

It is run by hand and not by pushing a tag because the tag is made last, by the workflow, and
GitHub starts no workflow for a tag a workflow made.

What is published, and when:

| What | Where | When |
|---|---|---|
| The server and web image, `:X.Y.Z`, `:X.Y`, `:latest` | `ghcr.io/porksphere/imagery` | A release |
| The same, `:nightly` and `:sha-<commit>` | `ghcr.io/porksphere/imagery` | Each push to main |
| The iPhone app, `ios-release` | Its SideStore source | A release |
| The iPhone app, `ios-nightly` | Its SideStore source | Nightly, from main, when the app changed |
| The iPhone app, `ios-app` and `ios-devclient` | Their SideStore sources | Each push that touches the app, from any branch |
| The `vX.Y.Z` tag and release, with the changelog's section and the app's IPA | GitHub | A release, last |

The image is built for amd64 and arm64 on every push, and published only from main and from a
release. A release's notes are its section of the changelog; any other build lists the commits
since its channel's last one.

Not built yet: an Android build, the desktop host's installers, and anything that tells someone an
update is waiting (SideStore does for the app; nothing does for the server).
