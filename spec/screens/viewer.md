# Viewer

One photo or video, full screen on black. Apple Photos' viewer (iOS 26/27) is the reference.

## iOS

- **Title:** in the bar's glass capsule at the top, the day it was taken ("Thursday", or the date
  when it was more than a week ago) over the time ("10:00 PM"), in the local time where it was taken.
- **Bar items:** back; share and more together; then favorite, info and adjust; delete on its own.
  They are native toolbar items, so UIKit lays them along the top and bottom on a phone and in the
  side column where the tabs are.
- **Gestures:** swipe sideways for the neighbours, pinch or double-tap to zoom, swipe down to
  collapse back into the grid cell it came from, tap to hide and show the chrome.
- **Filmstrip** along the bottom, the current photo wider than its neighbours (later).
- **Video:** plays inline with the system's controls.

## Differs by platform

- **Android:** a Compose pager with a shared-element transition from the grid.
- **Web:** arrow keys step, `f` favorites, Escape closes.
