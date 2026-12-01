# Search

## iOS

- The system's search tab (`role="search"`), apart from the other tabs, with the field at the top.
- Before anything is typed: the places with the most photos, the albums (Imagery's and the
  iPhone's) and the media types to jump to.
- As it is typed, in sections, each row with how many photos it holds and opening them in the
  Library's grid under its name: **Photos** ("See All N Results", every photo matching every word),
  **Places** (towns, regions and countries, a town's region and country under it), **Dates** (a
  month or a year typed, "June 2024"), **Cameras**, **Albums** and **Media Types**. Search on the
  keyboard opens all the results.
- A word is read as Google Photos reads one: a year or a month the photo was taken in, "videos",
  "photos", "favorites", "screenshots", "live", or otherwise a piece of the photo's place, camera,
  file name or description, accents aside ("sao paulo" finds São Paulo). Places, cameras and file
  names are the server's, so a photo only on the iPhone is found by when it was taken and what it
  is. Archived photos aren't found.
- Later: people and the words in photos, once the server indexes them.

## Differs by platform

- **Web:** the field in the top bar, searching the server the same way: the albums whose names
  match as cards, then the matching photos in the timeline's rows, newest first (the newest 1,000,
  with how many matched), the place most of them share under the heading. Each search is a page of
  its own (`/search?q=…`), so Back returns to the last one.
