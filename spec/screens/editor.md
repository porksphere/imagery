# Editor

A photo changed and saved with its original kept under it. On the iPhone it is a photo on the
device, saved back to the photo library; on the web, a photo in the library, drawn by the server
and filed beside its original (Web, under *Differs by platform*). Apple Photos' editor (iOS 26/27)
is the iPhone's reference: always dark, the photo in the middle, and round dials with a ruler under
them.

## iOS

Opened by the viewer's adjust button, for a photo on this iPhone. It fades in over the viewer and
out again, black behind the photo whatever the phone's appearance is set to. Used on a phone once,
and reworked from that (the crop's gestures, the strip, the ruler and their ticks); the rework is
built in CI and not yet checked on one.

- **Bar:** native bar items. Leading: cancel (an X, on glass of its own), and in Crop, flip and
  rotate together. Trailing: in Crop, the shape; then More; then done (a checkmark, yellow, on
  glass of its own, dim until something has changed). Cancel with changes asks before it discards
  them. More holds a reset for the mode in use (Reset Adjustments, Reset Crop), which leaves the
  other as it is, and Revert to Original for a photo that is already edited.
- **Modes:** Adjust and Crop, in a glass capsule: along the bottom, each with its name, on an
  upright phone; down the leading side, symbols alone, on one turned over. The one in use is
  white with a small yellow pointer; the other is grey. Photos' Filters, Styles, Live and Clean Up
  are not in Imagery: its filters are left out on purpose, until there are ones worth having, and
  so is its Auto (*Limits, for now*).
- **The strip and the ruler:** above the modes (on a phone turned over, down the trailing side,
  the strip beside the ruler). The strip scrolls under a fixed middle, snapping, and what stands in
  the middle is what is chosen, with a tick as the choice moves on; a tap on another brings it
  there. The ruler scrolls under a yellow line, a mark every 8pt, every fifth longer, a dot where
  nothing is set, and a tick as each mark goes under the line (one for a mark, however the finger
  rests across it). Both go where the finger takes them and nowhere else. The chosen one's name is
  over the strip in small capitals (at the top, between the bar's items, on a phone turned over).
- **Adjust:** Photos' adjustments but its Auto, fifteen, in its order: Exposure, Brilliance,
  Highlights, Shadows, Contrast, Brightness, Black Point, Saturation, Vibrance, Warmth, Tint,
  Sharpness, Definition, Noise Reduction, Vignette. Each is a round dial, 50pt: its symbol in a
  ring that fills with how far it is turned, clockwise in yellow for more and the other way in
  white for less; the one in the middle shows its number once it is off zero. The ruler runs from
  -100 to 100, or 0 to 100 for the ones that only add (Sharpness, Definition, Noise Reduction). A
  tap on the dial in the middle switches it off and keeps what it stood at, and on again.
- **Holding the photo** in Adjust shows it without its adjustments, marked ORIGINAL, for as long
  as it is held.
- **Crop:** the whole photo under a box: a hairline, a bar at each corner and the middle of each
  edge, and thirds while it is being moved. Outside the box the photo is dimmed, and less so while
  it is being moved. Let go, the box settles back to fill the room it has.
  - **The photo** goes with the fingers: one drags it, two drag and pinch it at once, and it grows
    and shrinks about the point between them. It stops where its edge meets the box's, and
    shrinking, it is moved over as its edges meet the box, down to the whole photo. A drag begun
    with one finger carries on when a second lands.
  - **An edge or a corner** is dragged by one finger that lands within 30pt outside it or 20pt
    inside. It stops at the photo's edge. Held past the room the box has on screen, the photo
    draws back from under it, faster the further past, so the box takes in more along the way it
    is dragged, as far as the photo goes. A second finger landing lets the edge go where it is,
    and the two move the photo.
  - Straighten is a dial and a ruler, 45° either way in half degrees; the box shrinks about its
    middle to stay inside the tilted photo and takes its size back as the tilt is taken off.
  - Rotate turns the photo a quarter anticlockwise, flip mirrors it, and the box keeps the part
    of the photo it held.
  - The shape menu holds the box to Original, Freeform, Square, 16:9, 5:4, 7:5, 4:3, 5:3 or 3:2,
    with Vertical and Horizontal over the list, as Photos'. Photos' vertical and horizontal
    perspective dials are not in Imagery yet.
- **Done** saves the edit as the photo's picture in the photo library, as Photos saves its own:
  the original is kept under it, and the edit beside it, so the editor opens on it again with every
  dial where it was left, and Revert to Original (here, or in Photos) brings the original back.
  iOS asks first, each time ("Allow Imagery to modify this photo?"); on a no the editor stays as it
  was. Done with everything taken back off reverts. The viewer and the grid show the new picture
  as the editor goes, and with backup on, the edit follows to the server as any edit made in
  Photos does (docs/LIBRARY.md → A photo and its edit).
- **A photo another app edited** (Photos included) opens as that edit, since that is all the photo
  library hands over: Imagery's edit goes on top of it, and Revert to Original takes both off.

Videos, and photos only on the server, are not edited here yet: the button is dim for them. The
rest of what it doesn't do is under *Limits, for now*.

## Drawn alike

The same edit of the same photo is the same picture on the iPhone and on the web: every
adjustment, the crop, the tilt, the turns and the flip are one arithmetic, written twice
(`packages/edit`, and `EditMath.swift` on the iPhone) and held together by a file of pictures both
must make byte for byte (docs/ARCHITECTURE.md → Where the app is now). It is the same pixels in
that are the same pixels out; where the two still part is the first group under *Limits, for now*.

An edit is worked in sRGB where the photo's colours are sRGB's, and in Display P3 where they are
anything else, on both. A photo in Display P3, which is what an iPhone takes, is edited on its own
numbers and saved with its own colour profile: its reds and greens more vivid than sRGB holds come
through the edit as they were taken. A photo in any other space (Adobe RGB from a camera, ProPhoto
from a raw converter, a scanner's or a screen's own) is brought into Display P3 first and its edit
saved in Display P3. No space is supported one at a time: a photo's profile describes its own
colours, and the colour management each platform already has reads every kind there is (LittleCMS
on the server, ColorSync on the iPhone). Display P3 has sRGB's curve, so the arithmetic is the same
on either. Which of the three a photo is is read off its profile by one rule, of its three colours
and its curve, written twice as the arithmetic is and held by the same file.

## Limits, for now

What the editors don't do, or do less well than Photos does. Each stays here until it is lifted.

Where the same edit is not yet the same photo:

- **Two saved files of one edit are not the same file.** Each platform reads the photo's file
  into pixels and writes the JPEG itself (ImageIO on the iPhone, libvips on the server). Two
  decoders can differ by a level in a pixel, and two encoders by more than that, at different
  qualities (0.93 of Apple's scale on the iPhone, 92 of libjpeg's on the server). To the eye they
  are one picture; to a checksum they are not.
- **The picture while editing is not the photo saved.** Both draw a copy 2048 pixels long (the
  iPhone one half that while a control moves), as the photo will look at that size, so a tight
  crop looks softer than the photo saved from the full original will. On the web the crop and the
  tilt of that copy are cut by the browser's own drawing, and an edge can sit a pixel from where
  the saved photo has it; the colours are the arithmetic's on both. A browser whose canvas is
  only ever sRGB shows a photo edited in Display P3 duller while it is edited than the photo
  saved is.
- **A photo brought into Display P3 is brought there by each platform's own colour management.**
  For a photo in Adobe RGB, ProPhoto or any space but sRGB and Display P3, the numbers the
  arithmetic starts from are LittleCMS's on the server and ColorSync's on the iPhone. The two can
  differ by a level, and by more in a colour Display P3 has no room for, which each cuts down in
  its own way.
- **Each editor opens only its own edits with their controls.** An edit made on the iPhone opens
  on the web as a picture to edit over, and the other way: the iPhone keeps its edit in the photo
  library's adjustment data, which the server doesn't read, and the web's edit isn't written into
  a phone's photo library. A phone that holds the photo keeps showing its own copy, unedited.
- **An edit from an earlier build** opens as another app's does, a picture to edit over: one
  saved before the editors drew alike, and one that set the Auto they had for a day.

What drawing alike cost the iPhone, where Core Image drew the first editor:

- **The processor draws every pixel, not the graphics chip.** How far the photo trails a dial,
  and how long a save takes, are timed only on CI's Mac and never on a phone (*Still rough*).
- **A photo is held several times over while it is saved:** some 700 MB for one of 48
  megapixels that is turned, tilted and sharpened. Not tried on a phone.
- **No Auto.** Apple's auto-enhance is only Apple's to draw, so it can't be one of the dials
  that draw alike. One of Imagery's own was built (the photo's black, white and middle set from
  its tones) and taken out again: it was not good enough to keep.

What is not built:

- **Filters**, left out on purpose until there are ones worth having; Photos' Styles and Clean
  Up; and its vertical and horizontal **perspective** dials.
- **A Live Photo's video.** Edited on the iPhone, a Live Photo is saved as a still until it is
  reverted; on the web its video is left as it was taken.
- **An HDR photo's extra range**, which is not kept in the edit.
- **Colour past Display P3.** An edit is worked in Display P3 at the widest, which is the widest
  a browser's canvas offers: the most vivid colours of a photo in ProPhoto or Rec. 2020, and a
  few of Adobe RGB's greens, are cut down to the nearest Display P3 holds; the original keeps
  them. Such a photo is also slower on the server, which brings its colours over at full
  precision: some three seconds more to save one of 24 megapixels.
- **Wide colour on a phone.** Editing in Display P3 was tried on the server and in Chromium, with
  photos made in Display P3, Adobe RGB and ProPhoto, and the numbers checked against the sums
  done by hand; on the iPhone it is compiled and has not been on a phone.
- **Videos**, on both. **A RAW**, on the web. **A photo only on the server**, from the iPhone.
  Someone else's photo, and one in the trash, are not the editor's to change.

## Still rough

The backlog for this screen. Its first build was tried on a phone on 2026-12-06 and found
"generally kinda buggy", Crop's zoom and pan and the haptics most of all; those were reworked the
same day from reading the code, and nothing of the rework has been on a phone since. Take a line
out when it has been checked there and holds.

Reworked, to check:

- Crop with two fingers: moving and sizing the photo at once, about the point between them, and
  shrinking back out against the photo's edge.
- An edge held past its room: that the photo draws back at a pace that can be followed (the rate
  is a guess, `pushRate` in `EditCanvas.swift`), and stops at the photo's own edge.
- Taking hold: 30pt outside the box and 20pt inside for an edge, the photo everywhere else. Whether
  a drag meant for the photo still picks up an edge, or the other way round.
- The strip of dials and the ruler staying under the finger, through a fling, a tap on another
  dial, a reset, and a dial switched off and on.
- Ticks: one a mark on the ruler, one a dial on the strip, none lost on the first after a rest.

Not looked at since that first try, so still suspect:

- How far the photo trails the ruler. Every step is drawn by the processor now, not the graphics
  chip: a copy 1024 pixels long while the ruler moves and the 2048 one once it has rested for an
  eighth of a second. Timed only on CI's Mac, three cores of Apple silicon: 14ms for colour and
  55ms with the detail adjustments on the small copy, 72ms and 159ms on the large. If it lags on
  a phone: a smaller copy still, or the colour tables drawn by Metal with the same numbers.
- Saving a large photo: how long it takes (a quarter of a second to a second for 12 megapixels
  on that Mac), and that a 48 megapixel one fits in memory.
- The step from the small copy to the large one when a control rests: whether it shows.
- A fling along the dials makes a new ruler (a hundred marks) for each dial it passes. If the
  strip hitches: one ruler kept and moved, not a new one.
- The bar swaps all its items the first time anything changes (Done lights up, Reset comes on):
  one flicker, at the first step of the first ruler.
- Opening and closing: the fade over the viewer, and the viewer showing the new picture at once.
- Holding the photo for the original: the 200ms hold, and that it lets go every time.
- Rotate and flip: the box and the photo arriving together (the turned picture is drawn first).
- The shape menu, with Vertical and Horizontal, and what the box does as one is picked.
- Saving: the system's question, the spinner, a no leaving the editor as it was.
- A phone turned over while an edge is held; a finger left down after a pinch taking an edge.

## States

- **Opening:** a spinner on black until the photo library hands the photo over (one kept in
  iCloud is downloaded first). The controls come with the photo.
- **Couldn't open:** an alert with why, then back to the viewer.
- **Saving:** a spinner over the photo, the controls still, until iOS has asked and the photo is
  written.
- **Couldn't save:** an alert with why; the editor stays, with the edit as it was.

## Differs by platform

- **Web:** an editor of its own, for a photo in the library, where the iPhone's is for one on the
  phone. Edit in the viewer's bar opens it, for your own photos: not someone else's, one in the
  trash, a video, or a RAW. It is dark over the viewer, the photo on the left and the controls in
  a panel on the right, 320pt wide, as Google Photos lays its editor out on the web; in a window
  narrower than 760pt the panel is under the photo. Run in Chromium on a sample library.
  - **Bar:** Cancel; Adjust and Crop; Reset, for the mode in use, which leaves the other as it is;
    Done, dim until something has changed. Cancel with changes, or Escape, asks before it
    discards them.
  - **Adjust:** the same fifteen, in the same order and over the same ranges, each a slider under
    its name and number, lit from nothing to where it is set. A double-click puts one back to
    nothing, and the arrow keys step it. Holding the photo shows it without its adjustments,
    marked Before.
  - **Crop:** the whole photo, dimmed outside a box that stays upright, with a mark at each corner
    and the middle of each edge, and thirds while it is being moved. A drag inside the box moves
    it and a corner or an edge sizes it, the opposite one holding still; it stops at the photo's
    edge, and at 44pt a side. The photo is not zoomed or moved: the box is.
    - Straighten is a slider, 45° either way in half degrees. The photo turns under the box, which
      shrinks about its middle to stay inside and takes its size back as the tilt is taken off.
    - Rotate turns the photo a quarter anticlockwise, Flip mirrors it, and the box keeps the part
      of the photo it held.
    - Shape holds the box to Original, Freeform, Square, 16:9, 5:4, 7:5, 4:3, 5:3 or 3:2, the
      largest of that shape inside the box as it was; two buttons over the list stand a shape up
      or lay it down.
  - **Done:** the server draws the edit from the original at its full size and files it beside
    the original as the photo's edit, with what every control was set to (docs/LIBRARY.md →
    Editing and deleting from Imagery), so the editor opens on it again as it was left, the whole
    photo there to crop again. Done with everything taken back off reverts. The viewer shows the
    new picture once the server has drawn its previews (a few seconds for a large photo) and says
    Edit saved.
  - **The picture while editing** is drawn in the browser by the code the server saves with
    (`packages/edit`), on a copy 2048 pixels long. A moving slider is drawn small at once and in
    full when it rests.
  - **A photo edited somewhere else** (on an iPhone, in another program) opens as that edit, with
    a line saying so; what is changed is drawn over it, and Revert takes both off.
  - **States:** a spinner on black until the photo is in; couldn't open says why and goes back to
    the viewer; Saving… over the photo with the controls still; couldn't save says why and the
    editor stays as it was (one reason: the photo was changed somewhere else while it was being
    edited).
  - **Limits:** with the iPhone's, under *Limits, for now*.
- **Android:** planned with the app.
