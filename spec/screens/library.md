# Library

Everything in the library, newest at the bottom, opening at the newest: Apple Photos' Library tab
(iOS 26/27) is the reference.

## iOS

- **Bar:** the system's, transparent, with photos running up under it. The soft scroll edge (UIKit's
  automatic one is a hard band where the window is regular width), a dark shade over the top of the
  grid under it, and the bar drawn dark over both (a white title, dark glass buttons) whatever the
  phone's appearance. The bar stays put as the grid scrolls, never minimizing as iOS 27 lets a
  transparent bar do. The large title "Library" sits on the bar's own row at the leading edge,
  never collapsing, with a subtitle counting the items ("324 Items"), white and semibold (17pt).
  Scrolled back from the newest photos, the subtitle says when the photos in view were taken
  instead ("July 8, 2023", "Jul 2 – 8, 2023", "Jun 28 – Jul 8, 2023", "Dec 2022 – Jan 2023"), and
  counts again once the newest are back in view. At
  the trailing edge, a filter menu (≡) and a "Select" capsule. On a regular phone the tabs are the
  bottom bar; where UIKit puts them in a side column (a folded Duo, a phone on its side) the bar's
  buttons go with them, and the grid stays beside the column, never under it.
- **Filter menu:** All Items, Favorites, Photos, Videos, Screenshots (one checked), then Aspect
  Ratio Grid, which shows each picture whole in its square. A filter fills the icon in, narrows
  the count, and holds for the viewer the grid opens.
- **What it holds:** the phone's photos and, once signed in to a server, the server's photos that
  aren't on the phone (freed up, or from another device), in one timeline by when they were taken.
  A server photo is matched to the phone's own by its original's checksum, and before the phone
  has hashed it, by when it was taken (to the second) and its shape, so nothing shows twice. Server
  photos come from its thumbnails and previews, each painted first as its ThumbHash, a blurred
  sketch of it that comes with the feed, so a tile is never blank while its thumbnail loads. They can be shared, favorited, added to albums and deleted, on the
  server, from their long press (the preview, Share, Favorite, Download to iPhone, Add to Album and
  Delete) and the viewer; Share fetches the photo first, as the server shows it. Copy and Duplicate
  are the photo library's alone.
- **Delete:** everywhere, as Photos deletes from iCloud. A photo only on the phone goes through
  iOS's prompt alone. One also on the server first asks "Delete from iPhone and Server" or "Delete
  from iPhone Only", then iOS's prompt; one only on the server asks "Delete from Server". The
  server keeps what it deletes in its trash for 30 days. Free Up Space never deletes on the server.
- **Grid:** square crops, edge to edge, five device pixels between columns and between rows alike
  (1.67pt on a 3x screen), each cell barely rounded: seven device pixels, continuous. Three columns
  at rest on a phone. It opens at the newest, the last row resting on the bottom inset with nothing
  under it (no count of photos and videos: the subtitle already counts the items); a library too
  short to fill the screen at a density sits at the bottom, against the newest, with the space
  above it, as in Photos (but on the densest grid, which rests at the top, under the title, with
  the space below), and holds there
  as photos arrive until the reader scrolls away. A tile out of sight when the viewer closes on its
  photo is scrolled into the middle first. Where the tabs are a column beside the grid (the folded
  Duo's control bar), the photos stop at the column and the scroll indicator stands past it, at the
  screen's edge. Nothing scrolls the grid but the reader: a tap on the status bar takes it to the
  top, as in Photos, and nothing else does; not even that through a pinch and for a moment and a
  half after it, since on the folded Duo the status bar is in the control bar beside the grid, where
  a pinch's finger can come down.
- **Pinch:** moves between densities, 3, 5, 9 and 17 across on a phone (counted off Photos), and
  out past three to one photo a row: gaps of five, five, five, three and no device pixels, corners
  of seven, seven, seven, four and none. A grid opens at three across. Server photos a row wide
  are drawn from their previews, the thumbnails being too small for it. Mid-pinch
  the density the pinch is leaving and the one it is reaching are both on screen at the same cell
  size, their cells on the same lines, so the grid reads as one grid whose cells crossfade from one
  photo into another: the sparser density fades out between 20% and 80% of the way over the denser
  one, which is opaque behind it and shows past the sparser one's edges. The grid scales about the
  point the pinch began on (moving the two fingers together scales, never pans, it), or about the
  nearest photo where the pinch began beyond them. Each density lies exactly where it will be laid
  out the moment it alone shows, so nothing jumps into place at the end: the move there, at most
  half a cell sideways and whatever the ends of the photos ask up and down, is shared out across
  the way from one density to the next, by cell size, which keeps the one behind reaching both
  sides of the screen throughout. A last row a density can't fill is left out of it until the
  pinch settles there, as Photos does: at the bottom of the library the row the pinch began with
  fades over the space it leaves, and the new last row appears in it with the grid laid out. Tiles a pinch could reveal around the middle of the screen have
  their thumbnails fetched, small, once the grid holds still, so none shows blank. One pinch carries on through the densities; past the first and last the
  grid gives up to a quarter and springs back. Let go, it settles on the nearest density, or the
  next one in the pinch's direction when flicked. The density holds across grids for the session.
  On the densest grid each month is labelled at the grid's left edge on the row it begins on, the
  month white and the year grey ("Jul 2026"), 17pt semibold on a dark capsule; down the grid, a
  month whose label would run into the last one shown is left unlabelled, as Photos does. Not yet: Years, Months and All at the bottom.
- **Cell badges:** a white filled heart at the bottom-left of a favorite; a video's duration at the
  bottom-right; and at the top-right, while a photo has backing up to do, a cloud: an outlined
  cloud with an arrow while it waits, filled while it goes up, and a cloud with an exclamation mark
  once it has failed for good, in the Library and in an album alike. None on tiles under 60pt, the
  nine and seventeen across.
- **Tap:** the photo alone flies out of its tile onto the screen, the tile's square crop opening
  out into the whole photo, while the viewer's background fades in across the whole screen over a
  grid that holds still (220ms ease-out for the flight; the background over 150ms from 40ms in).
  The tile is empty while its photo is out. Closing, the photo flies back into the current photo's
  tile, or fades where the grid has none on screen.
- **Long press:** the photo lifts into a rounded preview at its own shape, uncropped, over a menu:
  1. a row of three: Copy, Duplicate, Hide;
  2. Share, Favorite (Unfavorite when it is one), and, signed in to a server, what is on this
     iPhone and what is on the server, as Google Photos lets you choose: Back Up for a photo not on
     the server yet, whether backup is on or off ("Waiting to Back Up" or "Backing Up…", greyed,
     while it is on its way); Remove from iPhone for one safely on the server, which leaves its
     copy there and in the grid; and, on a photo only on the server, Download to iPhone, which
     saves its original back into Photos with its date, a Live Photo with its video;
  3. Add to Album ›: signed in, New Album… and then Imagery's albums (a photo not on the server yet
     is backed up and joins the album there once it lands, showing in it meanwhile); signed out, the
     iPhone's own albums. Then Archive, once signed in. Select's More has the same for the selection,
     and signed in, Select's Share is a menu of Share Photo (one photo, fetched first where it is
     only on the server) and Share Link (spec/screens/sharing.md). Select's heart favorites every
     photo picked that is the account's own, on this iPhone or only on the server, and is a struck
     heart that takes it off once every one of them has it;
  4. Delete, in red.

  Apple's "Ask Siri" row has no counterpart.

## States

| State | Shows |
|---|---|
| Loading | The bar, and the grid filling in |
| No access | Why Imagery needs the library, and a button to the Settings app |
| Limited access | The photos it can see, and a way to choose more |
| Empty | "No photos yet" |

## Differs by platform

- **Android:** Material's top app bar and bottom navigation; the same grid.
- **Web:** justified rows by month (Google Photos' web layout), since a desktop window is wide,
  under a header with Select; selecting, a click picks a photo (a check at its corner, the photo
  inset) and the header offers Share, Favorite (Unfavorite when every photo picked has a heart),
  Add to album, Archive and Delete. A month on screen takes in a photo that arrives from
  elsewhere, a phone backing up, within ten seconds, keeping what it showed until then.
  - **Right-click:** a photo's menu where the pointer is, in place of the browser's, as a long
    press opens one on a phone, without the preview: Favorite or Unfavorite, Download and Share;
    Add to album, which lists a new album and then the albums in the menu's place, and Archive;
    and Delete. Someone else's photo has Save to library and Download. An album's page has the
    same (Favorite, Download; Add to album, Use as album cover, Remove from album, each for those
    who may), the Archive (Favorite, Download; Unarchive; Delete), the Trash (Restore; Delete for
    good, which asks first) and a search's results. The photo is outlined while its menu is open.
    The menu goes on a choice, a click anywhere else, Escape or a scroll, opens from the keyboard's
    menu key too, and takes the arrow keys. While selecting, on the map and on a link's page a
    right-click is the browser's own.
