# Library

Everything in the library, newest at the bottom, opening at the newest: Apple Photos' Library tab
(iOS 26/27) is the reference.

## iOS

- **Bar:** the system's, transparent over the grid with its soft scroll edge, so photos scroll under
  it. A large title "Library" with a subtitle counting the items ("324 Items"), and a "Select"
  capsule at the trailing edge. On a regular phone the tabs are the bottom bar; where UIKit puts
  them in a side column (a folded Duo, a phone on its side) the bar's buttons go with them.
- **Grid:** square crops, edge to edge, a 2pt gap, no rounding on cells. Three columns at rest on a
  phone; pinching moves between densities (later, with the native grid).
- **Cell badges:** a white filled heart at the bottom-left of a favorite; a video's duration at the
  bottom-right.
- **Tap:** the cell zooms into the viewer and the viewer collapses back into it (UIKit's zoom
  transition).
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
