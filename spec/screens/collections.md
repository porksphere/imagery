# Collections

Everything grouped: Apple Photos' Collections tab (iOS 26/27) is the reference.

## iOS

- **Bar:** the large title "Collections"; trailing, New Album ("+", once signed in to a server) and
  the account.
- **Sections**, each a heading with a chevron that opens its whole list, and a button that folds it:
  - **Memories** (later, once there is something to make them from);
  - **Pinned:** Favorites (with a heart at the top-right), Videos, Screenshots, Recently Saved, and
    whatever the person pins; an Edit button. **Map**, as Photos' Places, once any photo says where
    it was taken: its card a map around the newest one's place, and it opens the system's map with
    every photo there, each a rounded thumbnail on a white mount, gathered into the newest of each
    cluster with a count as the map zooms out, opening on the newest photos' part of the world. A
    photo opens in the viewer among those taken at the same spot; a cluster opens the photos in
    the area it covers, titled with the place's name. Phone photos' places are PhotoKit's; the
    server's come with its feed;
  - **Albums:** Imagery's own albums, kept on the server, the most recently changed first, each
    card the album's key photo: the one chosen for it (Make Key Photo in the viewer's More, here
    or as Use as album cover on the web), else its newest. New
    Album asks for a name and opens the new album. An album's bar menu renames it or deletes it
    (its photos stay in the library); in Select, its trash button offers Remove from Album or
    Delete, as Photos' does;
  - **Shared With You:** invitations from people on other servers first (an album, or someone's
    whole library), then libraries partners on the server or another share with this account
    ("Alice’s Library"), then albums people share with it, with the owner's name on each card, then
    albums other people shared by link and opened here, with or without a server of this iPhone's
    own (spec/screens/sharing.md), each read from its link's server;
  - **On This iPhone:** the iPhone's own albums, from the photo library, to look at only;
  - **Media types** and **Utilities**. Utilities holds, once signed in to a server:
    - **Archive:** photos archived, as Google Photos archives them: out of the Library and every
      list but their albums. A photo's long press, the viewer's More and Select's More archive it,
      and in the Archive the same three unarchive it. A photo only on this iPhone is backed up and
      archived on the server once it lands, and leaves the Library at once;
    - **Recently Deleted:** the server's trash, its photos deleted in the last 30 days, in the
      order they were deleted: the latest at the bottom, where the grid opens, and photos
      deleted together in the order they were taken. Each tile says along its foot how long it
      has left ("12 days"), as Photos' does, with no heart or video length beside it; in Select,
      on a tile too narrow for both, the words give way to the circle. The title keeps the
      count under it where another grid's says the dates in view, and the densest grid has no
      month labels: both are of when photos were taken, which isn't the order here. A photo's
      long press offers Recover and Delete Permanently; the viewer, Delete and Recover at the
      ends of its bottom bar, and Select the same, as Photos' Recently Deleted does; the bar's
      menu, Recover All and Delete All. Deleting for good asks first and can't be undone; the server
      keeps the photo's checksum so a phone that still has it doesn't upload it again.
    - **Shared Links:** every link to an album or to a few photos (spec/screens/sharing.md), its
      card showing the newest link's cover. A row's action sheet shares the link again, copies it,
      or turns it off.
    (Later: Hidden, Duplicates. The phone's own Recently Deleted is Apple's and isn't open to apps.)
- **Cards:** square, rounded with continuous corners (about 14pt; 26pt on the large memory cards),
  three across a phone and more as the window widens, each about the size Photos draws them, with
  the next card peeking in past the edge. A card's title, an album's included, sits at its
  bottom-left in small white type (13pt, semibold) over a shade that darkens the lower part of the
  picture, so it reads on a white screenshot as on a dark photo; albums show no count here, as in
  Photos.
- **Tap a card:** its photos in the same grid as Library, under the card's title.

## Differs by platform

- **Android:** Material cards, the same sections.
- **Web:** a sidebar beside the grid, as Google Photos' web has it (a drawer on a narrow window):
  Photos, Albums, Favorites, Videos, Sharing, Map, Archive, Trash, and the account's albums by name
  with their counts and a button for a new one. Favorites and Videos are Photos' own page holding
  only those, by month, with everything Photos does: the hearts are the account's own, and the
  videos include a partner's whose photos are in Photos. A heart taken off in the viewer leaves
  the photo there until the viewer closes.
  Albums is a page of cards, a new album's first. An album's page shows its photos in the
  timeline's justified rows, newest first, with Select, rename and delete in its header; selecting,
  Add to album and Remove from album; in its viewer, Add to album, Use as album cover and Remove
  from album. In Photos, Select picks photos and Add to album puts them in an album or a new one,
  as the viewer does for one photo. Each says what it did in a note at the bottom of the window.
  Archive and Trash are pages of their own in the same rows: Select unarchives or restores, and in
  the Trash deletes for good; each photo there shows its days left, Restore all puts the whole
  trash back, and Empty trash asks first. A change to many photos says how many it changed, and
  how many were left as they were and why (a photo whose file was deleted outside Imagery has
  nothing to restore).
  The Map is OpenStreetMap's, with each photo a thumbnail pin, gathered into the newest of each
  cluster with a count; a cluster zooms in. Beside it (under it on a narrow window), the photos in
  the part of the world on screen, newest first, each opening in the viewer among them.
