# Sharing by link

Links to an album, or to a few photos, that anyone can open, with or without an account
(docs/SHARING.md). Google Photos is the reference for what a link can do; on iOS, Apple Photos'
Share button and share sheet are where it starts.

## A link

- **What it lets people do:** View (look at the photos, play the videos), or Add Photos (also add
  their own, and remove only what they added).
- **Per link:** whether the originals can be downloaded (on by default), whether it says where the
  photos were taken (off), when it ends (Never, a day, a week, 30 days; a link that lets people add
  photos starts at 30 days), and an optional password.
- **A few photos** shared together become an album only the link shows, called "12 photos" on its
  page, listed under Sharing, and made one of your albums by giving it a name.
- A link made where the server has no public address, at a home address, says it works only on the
  home network, and how to fix that.
- **Pasted into a messenger,** a link shows the album's name, "12 items shared by Alice" and its
  cover; with a password, only "Shared album".
- The web and the phone do the same things to links: anything one can change, the other can.

## Web

- **Share** in an album's bar, and in Photos' selection bar for the photos picked. The dialog shows
  the album's links (what each allows, Copy Link, Turn Off) and New Link; a new link is copied as
  it is made and shown to copy again.
- **Sharing** in the sidebar: every link, newest first, with its cover, name, a padlock when it has
  a password, and a line saying what it allows and when it ends; Copy Link, open its page, change
  what it allows, make a few photos an album, Turn Off (with a confirmation that says what stays).
- **Settings → Sharing** (admins): the public address links are made from.
- **A link's page** (`/s/<token>`): the album's name, "Shared by Alice · 12 items", and the photos
  in the timeline's grid and viewer. The viewer says who added each photo ("Added by Sam", "Added
  by you") and, where the link says, where it was taken; Download where the link allows it, and
  Remove on what you added. Add Photos asks for a name once, then works as the app's Upload does,
  with a drop anywhere on the page. A password comes first where there is one. An expired, turned
  off or unknown link says so in words, with nothing of the album. On an iPhone or iPad, Open in the
  Imagery app sits under the title.

## iOS

- **Share Link** is in an album's ⋯ menu (Imagery's albums), in Select's Share menu for the photos
  picked, and in the viewer's More. Photos only on this iPhone aren't in a link: the sheet says how
  many are left out, and with none on the server it asks to back up first.
- **The sheet** ("Share Link", Cancel and Create in its bar) is a grouped form: the album's name or
  "12 Photos"; People With the Link Can, View or Add Photos, a checkmark on the chosen one; Allow
  Downloads and Show Locations switches; Link Ends, a row whose action sheet offers Never, In a
  Day, In a Week, In 30 Days (Add Photos starts at 30 days); Require Password, a switch with a
  secure field under it. Create makes the link and opens the system share sheet with it, then the
  sheet closes. Made at a home address with no public address set, it says the link works at home
  only first, with Share Anyway.
- **An album's sheet** lists its links first, under Links to This Album, a padlock on one with a
  password, and the choices for a new one under New Link, as the web's dialog does.
- **Shared Links** (Collections → Utilities) lists every link with its cover, its name (a padlock
  when it has a password) and a line saying what it allows. A row's action sheet: Share Link, Copy
  Link, Open Link Page, Edit Link… (the same sheet, filled in, Save in its bar; a password left
  empty keeps the one it has, and an end the web set that is none of the presets shows as its
  date until another is chosen), Make Album… on a few photos' link, and Turn Off Link (red,
  confirmed).
- **Opening someone's link in the app,** with or without a server of this iPhone's own: a link's
  page in Safari offers Open in the Imagery app (`imagery://link?url=…`): a sideloaded app can't
  claim web links, so a tapped link always opens in Safari first. The album then stays under Shared
  With You in Collections, read from its link's server each time it opens or is pulled down. A
  link the signed-in account made itself opens the album it shares instead (Shared Links, for a few
  photos), and is never kept under Shared With You.
  - Its page: the album's name as the large title, "Shared by Alice · 12 items" (and "You're
    adding as Sam" once named), and its photos as a square grid, thumbhashes until they load.
    A password is asked for first (Enter Password); an expired or turned-off link says so.
  - Its viewer: the photos swiped between, videos playing, the date and who added each (and where,
    if the link says); Save to Photos where the link allows downloads, a Live Photo with its video;
    and Remove on what you added, confirmed.
  - Add Photos (+, where the link lets people add them) asks for a name the first time (a name
    another guest has comes back numbered, and says so), then opens the system's photo picker,
    many at once, Live Photos with their videos, originals as they are. They go up one at a time
    through the same part uploads as backup, with "Adding 3 of 10…" under the title.
  - Its ⋯ menu: Copy Link, Open in Safari, Remove from Collections.

## States

| State | Shows |
|---|---|
| Link has a password | "This album asks for a password." and a field; a wrong one says so |
| Link expired | "This link has expired", ask for a new one |
| Link turned off or unknown | "This link doesn't work", ask for a new one |
| Too many tries | "Too many tries", wait a few minutes |
| A guest's upload refused | The tray's row says why: not a photo or a video, past what the link takes |
