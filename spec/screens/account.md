# Server and backup

The server this phone backs up to, and backup itself. Apple Photos keeps the account at the top of
Collections; Imagery puts its own server there, the way Google Photos puts backup behind the
profile picture.

## iOS

- **Opens from** the profile button (`person.crop.circle`) at the trailing end of Collections' bar,
  as a sheet titled "Imagery Server" with Done.
- **Signed out:** one group of Address, Name and Password fields, and a button that reads "Sign In",
  or "Create Account" when the server at that address has no accounts yet (it makes the first, an
  admin). An address without a scheme is http when it is a server at home (an IP address, a bare
  host name, `.local` or `localhost`) and https otherwise. Errors show in red under the fields, in
  the server's words.
- **Signed in:** Server (Address, the server's Version as it last said, Signed in as), then Backup:
  a "Back Up This iPhone" switch and a status line, then Free Up Space where anything can be freed,
  then Partner Sharing and the libraries shared with you (spec/screens/sharing.md → Partners), then
  Change Password, then Sign Out in red on its own. Change Password opens into three fields
  (Current Password, New Password, New Password Again) over its button, which is dim until the new
  one has eight characters and the two match; the line under them says which of those is missing.
  A wrong current password is an alert in the server's words. Changed, the group folds back under
  "Password changed. Your other devices are signed out.": this iPhone stays signed in, with backup
  running as before. It signs this iPhone out at once and tells the server after, so a
  server that has gone is left as quickly as one that answers. A button darkens under the finger.
- **Place Names:** in its own group, signed in or not: "GeoNames" with the date of the list this
  iPhone names places by ("Downloading…" or "Not downloaded yet" before it has one), "Last
  checked", and "Check for Update", which looks for a newer list now (the phone also looks once a
  week by itself). The footer says why the last look failed, or what the look found, or that a
  photo's location is never sent anywhere to be named.
- **Copy Diagnostics:** in its own group at the bottom, signed in or not, under a row with the
  app's own version and build ("Imagery · 0.2.0.14 (812)"): copies a report of what a recording
  can't show (each grid's bounds, insets, content size and offset as UIKit has them, the last
  pinch's plan and a trace of its frames, each layer's scale, offset and opacity and the fingers',
  the app's version and the server's with what it can do, where backup stands), with no photos,
  names or addresses in it.
- **Free Up Space:** "Remove 120 Items From This iPhone", offered only for items whose originals
  the server has verified, that have come back through the feed and aren't in the server's trash.
  iOS's own prompt asks first, and the items go to Recently Deleted for 30 days.
- **Status line:** "Backup is off." · "Getting ready…" · "Backing up · 120 of 340" · "Waiting for
  the server · 120 of 340 backed up" · "Backed up · all 340 items" · "330 of 340 backed up · 2
  couldn't be backed up", with a spinner while getting ready or backing up. Under it, "Try Again"
  when items have run out of attempts.
- **Backup:** newest first. Every file of an item goes up together: the original, a Live Photo's
  video, an edit's rendition and its adjustments. An item is backed up when the server has its
  original's checksum and it has come back through the feed; one the server has deleted is not
  sent again. Uploads go on after the app is left (a background URLSession), and iOS wakes the app
  now and then (a processing task when on a network, a refresh task) to queue photos taken since
  and carry on (docs/ARCHITECTURE.md → Background backup on iOS).
- **What is on the server** shows in the grid whether backup is on or off: while the app is on
  screen it keeps a read of the server's changes waiting, which the server answers the moment
  anything changes, so a photo added on the computer shows on the phone in about a second; it
  starts as the app opens, signs in and comes back to the front.
- **Choosing what backs up:** with the switch off, nothing goes up by itself, but a photo chosen
  with Back Up (in its long press, in Select's toolbar, or in the viewer's More menu) still does,
  before anything else when the switch is on; iOS carries on with those after the app is left too,
  and finds no new photos by itself while the switch is off. The status line then says "Backing up
  3 chosen items". A photo already on the server says so instead. Select's toolbar holds the same
  choices for many photos at once, in one menu: Back Up, Remove from iPhone (a photo not backed up
  yet stays, and says so) and Download to iPhone. Not yet: "Waiting for Wi-Fi" and
  "Waiting to charge", which need those settings first; a force-quit app stops until it is opened.

## States

| State | Shows |
|---|---|
| Server unreachable | "Waiting for the server", and backup carries on when the app comes back |
| Signed out by the server | "The server signed this iPhone out. Sign in again to carry on." |
| Signed in to another server, or as someone else on the same one | The library from the last one goes at once and this one's comes in. With the switch on, this iPhone backs up to it from the start. With it off nothing goes up: a photo chosen by hand was chosen for the last one, and is chosen again to send it here |
| Signed in again as the same account | What the phone knew of it is still there, and what was backed up still counts |
| An item refused | Retried three times, then counted as couldn't be backed up |
| The server and the app too far apart to talk (docs/RELEASES.md → The protocol number) | Signing in fails with which of the two to update; signed in, the status line says it and backup waits |
| An older server, or an older app | Nothing. Each goes without what the other doesn't have yet |
| This iPhone's data is from a newer Imagery than the one installed | One screen in place of the app, "Update Imagery", with "Start Over on This iPhone…" (confirmed: the sign-in, what was backed up and anything waiting to be sent are forgotten; no photo is deleted) |

## Differs by platform

- **Android:** the same model, Material's components.
- **Web:** the web app is the server's own; it signs in there and uploads instead (the bar's
  Upload, or a drop anywhere on the page). Its Settings page has the account and its password,
  the server's list of places with Check for Update, and for an admin the library's health, the
  disk, the accounts, Server (its version and commit, and each phone and browser signed in with
  the app it last asked with and when), the public address, and once there is one, Other servers: Share with Other
  Servers, a switch (off, nothing goes to other servers or is taken from them, and nothing is lost);
  the server's key, when it was made, and Replace… (confirmed) for a key that may have been copied;
  each server it shares with, with how many albums go each way and Block… (confirmed, saying what
  the block ends), or when it was blocked and Unblock; and a field to block a server by name.
