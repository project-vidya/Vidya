# Events and photos: the plan

Status: **built** on 02/01/2027 on branch `events` (wave 3, stream S5). The screens on the phone and the panel were not yet seen by you.
You said yes on 31/12/2026: "dont wait for my approval after plan pick them", for the plan of wave 3 and its defaults, and on
02/01/2027 to continue. Module: `EVENTS`, a part of the group Everyday, so every plan has it; a school can still hide it on its page
Plan. Right: "Add and remove event photos" (`CHANGE_EVENTS`).

## What was decided for you (each can change on your word)

| # | Question | Default |
| --- | --- | --- |
| 1 | What is an event? | An event of the calendar ("Event" in the calendar, as today). It is added, changed and deleted there, with "Change the school calendar". There is no second list of events |
| 2 | Who sees the photos? | Who sees the event in the calendar: everybody who works at the school sees all; a family and a student login only events for the whole school or for the class of their child in that year, from the current year on, and nothing in a year without a child in a class. Never anybody outside the school, and no photo has a public address |
| 3 | Who adds them? | The right "Add and remove event photos": the admin and the principal at the start. Only on the panel, one photo at a time (many can be chosen at once and are sent one after the other) |
| 4 | How many? | Up to 100 photos for each event, each up to 5 MB before the panel makes it smaller. The server keeps a copy of at most 1600 pixels and a middle square of 320 for the grid, without the camera's data such as the place |
| 5 | Order | New photos go to the end. The office moves a photo earlier or later; the first photo is the cover |
| 6 | Removing | The office removes a photo in any year, also of an event that is over. It is gone for everybody at once. A parent asks for it from the phone: opening a photo shows "Ask the school to remove this photo", which opens a request to the school (Family desk) with the event, the date and the photo's number already written. The number ("No. 123") stays the same when photos are moved, and the panel shows it under each photo |
| 7 | Earlier years | Photos of an event before the current year can only be removed, not added or moved |
| 8 | Messages | None. Nobody is told when photos are added |
| 9 | An event with photos | It cannot be deleted from the calendar, or made a holiday, until its photos are removed (`event_has_photos`) |
| 10 | PTM events | The event that a PTM puts in the calendar has no album and does not show under Events: the PTM takes it away again when it is cancelled |
| 11 | Switched off | When the school hides "Events and photos", families see no photos. The office still sees them on the panel and can remove them, but adds none |

## Data

Migration `0031_events.sql`: `event_photos` (the event's calendar entry, the file, its place in the album, who added it). The picture
is a row of `files` (purpose `EVENT_PHOTO`) and two objects in storage, big and small, as in [FILES.md](FILES.md). The plan named a
table `event_albums` too: it was left out, because the calendar entry already has the title, the dates and the classes.

## Server

`apps/api/src/events.rs`, routes in `events_routes` and `event_uploads` in `lib.rs`:

| Route | Who |
| --- | --- |
| `GET /events` | everybody of the school; `year`, `student` (a child of mine), pages of up to 100; what is on or coming first, then what is over |
| `GET /events/{id}` | the album: the event and its photos in order, with a `version` |
| `GET /events/{id}/photos/{photo_id}` | the picture, `size=small` for the square; only after the same check as the album |
| `POST /events/{id}/photos` | `CHANGE_EVENTS`: one photo, at the end |
| `PUT /events/{id}/photos` | `CHANGE_EVENTS`: all photos in the new order, with the `version` (409 `album_changed`) |
| `DELETE /events/{id}/photos/{photo_id}` | `CHANGE_EVENTS`: remove one |

Held in this order: the year (shared), then the calendar entry. The picture is made and stored while no connection is held; if the save
fails afterwards, it is taken out of storage again. A removed photo leaves storage only after the commit. The log says which photo was
added, moved or removed, never what it shows.

## Screens

- **Panel, "Events and photos"** (menu, after Calendar): events of the year, coming and past, each with its cover and number of photos.
  "Add an event in the calendar" for whoever changes the calendar. An event opens its album: "Add photos", the grid, "earlier",
  "later" and "remove" under each photo, a photo opens big.
- **Phone, "Events"** (tile and side menu): the child switch as in the calendar, "Coming up" and "Past" with the number of photos; an
  event opens a grid of the small squares; a photo opens big. For a parent: "Ask the school to remove this photo".

## Not built

- A message to families when photos are added.
- Uploading photos from the phone.
- Downloading or sharing a photo from the app.
- Its own drawing for the tile: it uses the calendar's for now.
- Albums without a calendar event, and videos.
- Events in "open as another user": the preview does not open this page yet.
