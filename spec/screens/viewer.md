# Viewer

One photo or video, full screen on the system's background (white in light mode, black in dark),
and on black once the controls are hidden. Apple Photos' viewer (iOS 26/27) is the reference.

## iOS

- **Title:** in the bar's glass capsule at the top: where the photo says it was taken, the town
  ("Eugene") over the date and time ("July 8, 2023  2:45 PM"); otherwise the day it was taken
  ("Thursday", or the date when it was more than a week ago) over the time ("10:00 PM"), in the
  local time where it was taken. The capsule is wide, about 46pt either side of the text, and
  follows the appearance (light glass and black text in light mode).
- **Pills** under the title, on glass: LIVE on a Live Photo, which plays it, and PORTRAIT on a
  photo with a depth effect. Photos' small pill with a picture and a chevron isn't in Imagery yet.
- **Bar items:** back; share and more together; then favorite, info and adjust; delete on its own.
  They are native bar items (share and more trailing in the top bar, the rest in the bottom
  toolbar), so UIKit lays them along the top and bottom on a phone and in the side column where
  the tabs are. Share hands the photo to the system's sheet; one only on the server is fetched
  first, as the server shows it (its edit where it has one, a Live Photo as its still), and the
  button is dim while it comes. More holds Copy and Duplicate, then Add to Album (as the grid's
  long press lists it), Make Key Photo and Remove from Album when the viewer was opened from one
  of Imagery's albums (the key photo is the album's card in Collections, and its owner's to
  choose; a photo still going up to the server can't be it yet), and Archive
  (Unarchive in the Archive) once signed in, with Share Link beside Back Up or Download, for a link
  to the photo that works with no account (spec/screens/sharing.md). A photo only on the server
  that is shown as an edit has Download Original and Revert to Original there too: Download brings
  the photo as it is shown, Download Original as it was taken, and Revert asks first, since the
  edit then waits in the server's trash with no screen to bring it back from. A photo on this
  iPhone is edited with the adjust button, which opens the editor (spec/screens/editor.md), or in
  Photos, and the server follows either; the button is dim for a video and for a photo only on
  the server, which the editor doesn't take yet. Opened from Recently Deleted, the bottom bar is Delete,
  for good after asking, and Recover. Someone else's photo in a shared album has Save to Library in
  place of the favorite and in More, and Remove from Album in place of delete where the account may
  take it out (spec/screens/sharing.md).
- **Tab bar:** covered by the viewer, whose background fades in over it as the viewer's own buttons
  come up in its place, never hidden: hiding it would re-lay the grid out underneath where the tabs
  are a side column.
- **Gestures:** swipe sideways for the neighbours, which pass with 40pt of the background between
  them, pinch or double-tap to zoom, tap to hide and show the chrome; the status bar goes and comes
  back with it (on the folded Duo, the control bar's clock and signal). Drag down and the photo alone follows the finger, a little smaller the further
  it goes (about 5% at 12% of the screen), the background fading with it (a third gone at 16%) to
  the grid underneath; let go past 8% of the screen, or flicked, it flies into its tile, and
  otherwise springs back. The bars go as the drag starts.
- **Filmstrip** along the bottom, over the photo and above the toolbar, with the controls: narrow
  crops 20 by 30pt, 3pt apart, rounded 3.5pt, and the photo in focus opened out to its own shape
  (square at least, up to twice as wide as tall) with 12pt either side, in the middle of the strip.
  Dragged, it closes up to a row of equal crops and the viewer follows the photo passing the middle,
  with a light tick for each, every one, struck from the UI thread; let go, the photo in the middle opens out and pushes the others
  aside over a quarter of a second, staying exactly in the middle. A tap goes to a photo, and a photo
  reached by swiping hands the opening over to it as the strip moves along. Not yet: Photos' fade at
  the strip's ends.
- **Live Photos:** play while held, as Photos', and a moment of one plays as the viewer comes to it.
- **Info:** a swipe up brings the info up from the bottom into the lower half, following the
  finger, as the photo grows to the screen's width and settles centred in the top half (a tall
  screenshot shows its middle); let go past a third of the way, or flicked up, it opens, and
  otherwise goes back. Open, the photo and the info are one page: scrolling the info carries the
  photo up off the top, it coasts when flicked, as a scroll view does, and a flick that reaches the
  top or the end runs past it and springs back, the photo keeping its full width; pulling it down
  past its start, or flicking it down there, puts the photo back. It moves on springs throughout:
  a release carries its speed into the settle, and opening lands with a little give. The info button does the same and, filled while the info is up,
  takes it away again, as does a tap on the photo. The title goes while it is up; the filmstrip
  and the pills stay where they are and fade as the panel slides up over them, and come back as it
  slides down off them.
  On a card: signed in, the caption first, as Photos has it: "Add a Caption" on a photo of the
  account's own that the server has, typed in place and kept as the field is left (Return leaves
  it) or the panel goes, the panel rising with the keyboard where that would cover the field; someone else's photo shows its caption and no field; a photo not on the
  server yet has neither, since the server is what keeps a caption (as the photo's description,
  which search reads) and Photos' own captions aren't PhotoKit's to give. Then the day, date and
  time over the file's name; signed in, where the photo is kept, with
  what can be done about it: backed up (Remove from iPhone), not backed up (Back Up), waiting,
  backing up, couldn't back up (Try Again), or only on the server (Download; "Edited" beside it
  where the server shows an edit of the photo), kept
  current as the backup runs and the server's feed arrives; the camera ("Apple iPhone 13") with the file's format and a mark for a portrait; the lens ("Wide
  Camera — 26 mm ƒ1.6") over megapixels, pixel size and file size; and a row of ISO, focal length,
  exposure compensation, aperture and shutter speed. Then a map of where it was taken, with the
  place under it ("Shibuya, Tokyo, Japan"), which opens Maps. All of it is read from the photo on
  the iPhone; a photo only on the server has its date, size, camera and place, from the server's
  feed. Places are named offline, here and in the title, from Imagery's published list (the
  server's name for a photo it has, the phone's own otherwise): a photo's coordinates are never
  sent anywhere to be named. Photos' Ask Siri and Image Search
  have no counterpart yet.
- **Video:** plays as the viewer comes to it, as Photos' does, and stops when the viewer moves on;
  its still shows until the video has a picture. A video only in iCloud streams from it rather
  than downloading first.
  - **Framed while the bars are up:** as large as fits in the space the title, the filmstrip and the
    side column or bottom toolbar leave it, 14pt in from them, with 24pt continuous corners. A tap
    takes the bars away and the video grows to fill the screen; another brings them back and it
    shrinks into its frame again, over a quarter of a second. Opened from the grid, it flies into
    its frame.
  - **Photos' controls, not the system's:** one glass bar over the foot of the framed video:
    play or pause, the scrubber (a drag along it seeks, never turning the page), captions where
    the video has a track of them, and sound on or off (muted once, the next video starts muted
    until the app closes). No dimming, no skip buttons, nothing over the title. The bar comes and
    goes with the viewer's bars; it is Liquid Glass, as Photos' is, drawn over the pager like the
    title and the pills and sliding with it as a swipe carries the video (glass inside the page
    never rendered); each time it shows it is a new glass view, glass from its creation, and
    hiding takes the effect away in place, only what is on it fading. Played to its end, Play
    starts it again from the beginning.

## Differs by platform

- **Android:** a Compose pager with a shared-element transition from the grid.
- **Web:** arrow keys step, `f` favorites, `i` shows the info, Escape closes (none of them while a
  name is being typed or a dialog is open). Add to album, Archive and Delete in the bar; in an
  album, Use as album cover and Remove from album; in the Archive, Unarchive and Delete; in the
  Trash, Restore and Delete for good. The town the photo was taken in is under the date in the bar.
  Edit, for one of your own photos (not a video or a RAW), opens the editor
  (spec/screens/editor.md); an edited photo says Edited under the date, with Revert and Original,
  a download of it as it was taken, beside Edit.
  - **Live Photos:** a LIVE pill beside the date plays the photo's video over it, in its place
    and at its size, zoomed as the photo is, and puts the still back at its end or on a second
    click; going to another photo stops it. On a link's page too. A browser that can't play the
    video (HEVC, on some) says so.
  - **Filmstrip:** the photos either side of the one shown, as small tiles along the bottom, the
    one shown in the middle, outlined and set a little apart. A click on one goes to it, and the
    wheel over the strip steps through them. Not in a window too short for it (520pt), nor where
    there is only one photo. On a link's page too.
  - **Zoom:** the wheel, or a pinch on a trackpad or a touch screen, about the pointer; a double
    click in to 2.5x and back; a drag moves a photo larger than its space, and stops at its edges;
    `+`, `-` and `0` from the keyboard. At rest a photo is its preview, never enlarged; past it the
    photo's own file takes the preview's place where a browser can draw it (JPEG, PNG, WebP, GIF,
    AVIF) and is larger, and the zoom goes on to two screen points a pixel, 4x at least. Each
    photo starts at rest. A link's page zooms its preview, to 4x.
  - **Info:** a panel beside the photo, 360pt wide, and over it in a window too narrow for both
    (760pt); it stays up from one photo to the next and the next time the viewer opens. The
    caption first, a field to type in ("Add a caption"), kept on leaving it or with Ctrl or ⌘ and
    Enter, and put back by Escape; someone else's photo, or one in the trash, shows its caption
    as text. Then the day and the time it was taken, with the zone its clock was in where the
    photo says (as much of the date as is known: a month, a year); the file's name over its
    megapixels, pixel size, length for a video, format and file size; the folder it is in, in the
    library folder; the camera; and the place over a still map of it, with a link that opens
    OpenStreetMap there. Not on a link's page. The lens and the exposure, which the iPhone reads
    off its own copy, aren't the server's to give yet.
