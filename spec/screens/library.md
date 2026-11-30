# Library

Everything in the library, newest at the bottom, opening at the newest: Apple Photos' Library tab
(iOS 26/27) is the reference.

## iOS

- **Bar:** the system's, transparent, with photos running up under it. The soft scroll edge (UIKit's
  automatic one is a hard band where the window is regular width), a dark shade over the top of the
  grid under it, and the bar drawn dark over both (a white title, dark glass buttons) whatever the
  phone's appearance. The large title "Library" sits on the bar's own row at the leading edge,
  never collapsing, with a subtitle counting the items ("324 Items"), white and semibold (17pt). At
  the trailing edge, a filter menu (≡) and a "Select" capsule. On a regular phone the tabs are the
  bottom bar; where UIKit puts them in a side column (a folded Duo, a phone on its side) the bar's
  buttons go with them, and the grid stays beside the column, never under it.
- **Filter menu:** All Items, Favorites, Photos, Videos, Screenshots (one checked), then Aspect
  Ratio Grid, which shows each picture whole in its square. A filter fills the icon in, narrows
  the count, and holds for the viewer the grid opens.
- **Grid:** square crops, edge to edge, five device pixels between columns and between rows alike
  (1.67pt on a 3x screen), each cell barely rounded: seven device pixels, continuous. Three columns
  at rest on a phone. It opens at the newest, the last row resting on the bottom inset with nothing
  under it (no count of photos and videos: the subtitle already counts the items), and holds there
  as photos arrive until the reader scrolls away. A tile out of sight when the viewer closes on its
  photo is scrolled into the middle first.
- **Pinch:** moves between densities, 3, 5, 9 and 17 across on a phone (counted off Photos):
  gaps of five, five, three and no device pixels, corners of seven, seven, four and none. Mid-pinch
  the density under the fingers and the next one are both on screen, each scaled about the point
  the pinch began on, so the photo there stays put and its tiles are the same size in both; moving
  the two fingers together scales, never pans, the grid. The sparser density is in front, fading
  out between 20% and 80% of the way over the denser one, which is opaque behind it, so the page
  never shows through; tiles that sit elsewhere in the other density show double for a moment, as
  in Photos. Neither density pulls away from the top or the bottom of its content: at the newest
  photos the last row stays on the bottom however the grid scales. One pinch carries on through
  the densities; past the first and last the grid gives up to a quarter and springs back. Let go,
  it settles on the nearest density, or the next one in the pinch's direction when flicked. The
  density holds across grids for the session. Not yet: the month label over the densest grid and
  the date under the title at three across, with Years, Months and All at the bottom.
- **Cell badges:** a white filled heart at the bottom-left of a favorite; a video's duration at the
  bottom-right. Neither on tiles under 60pt, the nine and seventeen across.
- **Tap:** the photo alone flies out of its tile onto the screen, the tile's square crop opening
  out into the whole photo, while the viewer's background fades in across the whole screen over a
  grid that holds still (220ms ease-out for the flight; the background over 150ms from 40ms in).
  The tile is empty while its photo is out. Closing, the photo flies back into the current photo's
  tile, or fades where the grid has none on screen.
- **Long press:** the photo lifts into a rounded preview at its own shape, uncropped, over a menu:
  1. a row of three: Copy, Duplicate, Hide;
  2. Share, Favorite (Unfavorite when it is one);
  3. Add To ›, Adjust Info ›;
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
- **Web:** justified rows by month (Google Photos' web layout), since a desktop window is wide.
