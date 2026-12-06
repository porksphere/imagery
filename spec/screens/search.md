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
  file name or description, accents aside ("sao paulo" finds São Paulo), and a district finds its
  city's photos taken in it ("shibuya"). Months and years are the wall clock where the photo was
  taken, as on the web. Places are named offline from Imagery's published list, on the phone for
  its own photos, so a phone with no server finds them by place too; cameras and file names are the
  server's. Archived photos aren't found.
- Later: people and the words in photos, once the server indexes them.

## Differs by platform

- **Web:** the field in the top bar, searching the server the same way: the albums whose names
  match as cards, then the matching photos in the timeline's rows, newest first (the newest 1,000,
  with how many matched), the place most of them share under the heading. Each search is a page of
  its own (`/search?q=…`), so Back returns to the last one.
  - **Suggestions:** a panel under the field while it is in use, asked of the server, which works
    them out as the phone does from its own copy. Before anything is typed, the eight places with
    the most photos. As it is typed: "See all N photos" for the words as they stand, then
    **Places**, **Dates**, **Cameras** and **Albums**, each row with how many photos it holds; a
    row opens its search, an album its page. Enter searches the words as typed; the arrow keys
    walk the rows, and Enter then opens the one they are on; Escape puts the panel away and keeps
    the words. Across the window under the bar where the field is narrow. No media types: Videos
    and Favorites are in the sidebar.
