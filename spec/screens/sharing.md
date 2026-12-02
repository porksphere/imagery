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
  off or unknown link says so in words, with nothing of the album.

## iOS (planned)

- Share in an album's bar and in Select's toolbar offers Share Link, which opens the same choices
  as a sheet and then the system share sheet with the link.
- Sharing lists the links under Collections, with the same actions as swipe and context menu rows.
- Opening a link in the app with no server shows the album beside the device's photos, and adds
  from the camera roll where the link allows it.

## States

| State | Shows |
|---|---|
| Link has a password | "This album asks for a password." and a field; a wrong one says so |
| Link expired | "This link has expired", ask for a new one |
| Link turned off or unknown | "This link doesn't work", ask for a new one |
| Too many tries | "Too many tries", wait a few minutes |
| A guest's upload refused | The tray's row says why: not a photo or a video, past what the link takes |
