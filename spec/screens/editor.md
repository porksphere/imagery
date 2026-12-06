# Editor

A photo on the device, changed and saved back to the photo library with its original kept under it.
Apple Photos' editor (iOS 26/27) is the reference: always dark, the photo in the middle, and round
dials with a ruler under them.

## iOS

Opened by the viewer's adjust button, for a photo on this iPhone. It fades in over the viewer and
out again, black behind the photo whatever the phone's appearance is set to. Written, and built in
CI; not yet run on a device.

- **Bar:** native bar items. Leading: cancel (an X, on glass of its own), and in Crop, flip and
  rotate together. Trailing: in Crop, the shape; then More; then done (a checkmark, yellow, on
  glass of its own, dim until something has changed). Cancel with changes asks before it discards
  them. More holds a reset for the mode in use (Reset Adjustments, Reset Filter, Reset Crop), which
  leaves the other two as they are, and Revert to Original for a photo that is already edited.
- **Modes:** Adjust, Filters and Crop, in a glass capsule: along the bottom, each with its name,
  on an upright phone; down the leading side, symbols alone, on one turned over. The one in use is
  white with a small yellow pointer; the others are grey. Photos' Styles, Live, and Clean Up are
  not in Imagery yet.
- **The strip and the ruler:** above the modes (on a phone turned over, down the trailing side,
  the strip beside the ruler). The strip scrolls under a fixed middle, snapping, and what stands in
  the middle is what is chosen, with a tick as each passes; a tap on another brings it there. The
  ruler scrolls under a yellow line, a mark every 8pt, every fifth longer, a dot where nothing is
  set, a tick for each mark. The chosen one's name is over the strip in small capitals (in the
  bar's title on a phone turned over).
- **Adjust:** Photos' sixteen, in its order: Auto, Exposure, Brilliance, Highlights, Shadows,
  Contrast, Brightness, Black Point, Saturation, Vibrance, Warmth, Tint, Sharpness, Definition,
  Noise Reduction, Vignette. Each is a round dial, 50pt: its symbol in a ring that fills with how
  far it is turned, clockwise in yellow for more and the other way in white for less; the one in
  the middle shows its number once it is off zero. The ruler runs from -100 to 100, or 0 to 100 for
  the ones that only add (Auto, Sharpness, Definition, Noise Reduction). A tap on the dial in the
  middle switches it off and keeps what it stood at, and on again; Auto goes on that way, in full.
- **Filters:** Original and Photos' nine (Vivid, Vivid Warm, Vivid Cool, Dramatic, Dramatic Warm,
  Dramatic Cool, Mono, Silvertone, Noir), each a small picture of the photo as it would leave it.
  With one chosen, the ruler sets how much of it shows, 0 to 100.
- **Holding the photo** in Adjust or Filters shows it without its colour edits, marked ORIGINAL,
  for as long as it is held.
- **Crop:** the whole photo under a box: a hairline, a bar at each corner and the middle of each
  edge, and thirds while it is being moved. An edge or a corner is dragged; the photo is dragged
  and pinched underneath. The box stays inside the photo: an edge stops at the photo's, and the
  photo stops at the box's. Let go, the box settles back to fill the room it has. Outside the box
  the photo is dimmed, and less so while it is being moved. Straighten is a dial and a ruler, 45°
  either way in half degrees; the box shrinks about its middle to stay inside the tilted photo and
  takes its size back as the tilt is taken off. Rotate turns the photo a quarter anticlockwise,
  flip mirrors it, and the box keeps the part of the photo it held. The shape menu holds the box
  to Original, Freeform, Square, 16:9, 5:4, 7:5, 4:3, 5:3 or 3:2, with Vertical and Horizontal
  over the list, as Photos'. Photos' vertical and horizontal perspective dials are not in Imagery
  yet.
- **Done** saves the edit as the photo's picture in the photo library, as Photos saves its own:
  the original is kept under it, and the edit beside it, so the editor opens on it again with every
  dial where it was left, and Revert to Original (here, or in Photos) brings the original back.
  iOS asks first, each time ("Allow Imagery to modify this photo?"); on a no the editor stays as it
  was. Done with everything taken back off reverts. The viewer and the grid show the new picture
  as the editor goes, and with backup on, the edit follows to the server as any edit made in
  Photos does (docs/LIBRARY.md → A photo and its edit).
- **A photo another app edited** (Photos included) opens as that edit, since that is all the photo
  library hands over: Imagery's edit goes on top of it, and Revert to Original takes both off.

Limits, for now: an edited Live Photo is saved as a still, until it is reverted; an HDR photo's
extra range is not kept in the edit; the preview is drawn from a copy 2560 pixels long, so a tight
crop looks softer here than the photo saved from the full original will. Videos, and photos only on
the server, are not edited here yet: the button is dim for them.

## States

- **Opening:** a spinner on black until the photo library hands the photo over (one kept in
  iCloud is downloaded first). The controls come with the photo.
- **Couldn't open:** an alert with why, then back to the viewer.
- **Saving:** a spinner over the photo, the controls still, until iOS has asked and the photo is
  written.
- **Couldn't save:** an alert with why; the editor stays, with the edit as it was.

## Differs by platform

- **Web:** no editor yet. A photo edited elsewhere shows as its edit, with Revert to Original and
  the original as a download (spec/screens/viewer.md).
- **Android:** planned with the app.
