# Viewer

One photo or video, full screen on the system's background (white in light mode, black in dark),
and on black once the controls are hidden. Apple Photos' viewer (iOS 26/27) is the reference.

## iOS

- **Title:** in the bar's glass capsule at the top, the day it was taken ("Thursday", or the date
  when it was more than a week ago) over the time ("10:00 PM"), in the local time where it was taken.
  The capsule is wide, about 46pt either side of the text, and follows the appearance (light glass
  and black text in light mode). Under it in Photos, a small pill with a picture and a chevron, which
  Imagery doesn't have yet.
- **Bar items:** back; share and more together; then favorite, info and adjust; delete on its own.
  They are native bar items (share and more trailing in the top bar, the rest in the bottom
  toolbar), so UIKit lays them along the top and bottom on a phone and in the side column where
  the tabs are. More holds Copy and Duplicate, then Add to Album.
- **Tab bar:** covered by the viewer, whose background fades in over it as the viewer's own buttons
  come up in its place, never hidden: hiding it would re-lay the grid out underneath where the tabs
  are a side column.
- **Gestures:** swipe sideways for the neighbours, which pass with 40pt of the background between
  them, pinch or double-tap to zoom, tap to hide and show the chrome; the status bar goes and comes
  back with it (on the folded Duo, the control bar's clock and signal). Drag down and the photo alone follows the finger, a little smaller the further
  it goes (about 5% at 12% of the screen), the background fading with it (a third gone at 16%) to
  the grid underneath; let go past 8% of the screen, or flicked, it flies into its tile, and
  otherwise springs back. The bars go as the drag starts.
- **Filmstrip** along the bottom, the current photo wider than its neighbours (later).
- **Video:** plays inline with the system's controls.

## Differs by platform

- **Android:** a Compose pager with a shared-element transition from the grid.
- **Web:** arrow keys step, `f` favorites, Escape closes.
