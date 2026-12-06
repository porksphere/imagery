# Changelog

Every release, newest first. `.github/scripts/prepare-release.sh` starts a section from the commits
since the last release; it is put into words for people before it is committed.

## 0.2.0 — 2026-12-06

The first release with a number of its own. Until now every build was a nightly.

- The server, the web app and the iPhone app are built from one commit under one version. The web's Settings shows the server's and each signed-in device's; the app's server sheet shows its own and the server's.
- The server says what it can do, so an older app keeps working with a newer server, and a newer app with an older one, each going without what the other doesn't have yet.
- An app or a server that finds a database or a library folder written by a newer Imagery says so and changes nothing.
- A photo keeps its edits: the original and the edited version are both kept, either can be downloaded, and an edit can be taken off again.
- A Google Takeout can be imported from the web's Import page.
- Albums and whole libraries can be shared with people on your server or on someone else's.
