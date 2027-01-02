# PTM (parent-teacher meetings): the plan

Status: **in review** on 02/01/2027, PR #49 (branch `ptm`). The screens on the phone and the panel were not yet seen by you. It is part of
phase 7 "Support" in [PLAN.md](PLAN.md), stream S4 of the wave 3 plan. You said yes on 31/12/2026: "dont wait for my approval after
plan pick them", for the plan of wave 3 and its defaults, and on 01/01/2027 "Start both now". Module: `PTM`, a part of the group
Family desk (`SUPPORT`), with `REQUESTS` ([REQUESTS.md](REQUESTS.md)) and `CERTIFICATES` ([CERTIFICATES.md](CERTIFICATES.md)).

## What was decided for you (each can change on your word)

| # | Question | Default |
| --- | --- | --- |
| 1 | Who sets the day? | "One day for the whole school, set by the office" at the start. The office can switch to "Each class teacher sets their own" on the panel page PTM. PTMs set up before stay, readable with their bookings |
| 2 | Who may set one up? | The right "Set up a PTM": admin and principal for the whole school, teachers for their own class ("Class teacher can set up PTM" on the page Rights). A class teacher sets one only for the own section, and only while each class teacher sets their own |
| 3 | Booking | Off unless the form ticks "Let parents book a time" (10 minutes each, 5 to 30 to choose). One time for each child in a PTM. The times are those of the class teacher of the child's section, so the same time can be booked once in each section |
| 4 | Taking back | A parent takes a time back until the PTM starts; booking ends then too. Either parent of the child can |
| 5 | Circular and calendar | Setting one up puts an event in the calendar ("PTM", or "PTM 5-A") and sends a circular to the parents of the children it is for, in the same save. For the whole school the class teachers get it too. The note goes on the PTM page only, not into the circular or the log |
| 6 | Changing one | Not possible: cancel it and set up a new one. Cancelling takes it out of the calendar and tells its parents |
| 7 | One a day | One PTM for the whole school a day, and one for each section a day |
| 8 | Who sees bookings? | The right "See PTMs": the principal for the whole school, a class teacher for the own class. Whoever may set one up sees it too. A family sees of other families only that a time is taken |

## Data

Migration `0030_ptm.sql`: `ptm_settings` (the school's way, no row means the whole school), `ptm_events` (no section means the
whole school; times in India; no `slot_minutes` means no booking; never deleted, only cancelled) and `ptm_bookings` (unique for a
section's time, and for a child, in each PTM). Bookings and withdrawals hold a shared lock on the current school year before checking the family and section. A booking then locks the PTM row, so two parents who press the same time at once get
one each: the first has it, the second hears `slot_taken`. The migration also gives "See PTMs" (and for who names class teachers "Set
up a PTM") to whoever gives new passwords, links parents or changes classes, as 0029 did for requests, because their rights include
what a login shows.

## Screens

- Panel: "PTM" in the menu: how PTM works in this school (two choices), "Set the PTM day" (day, from, to, "Let parents book a time
  with the class teacher", minutes, room, note, "Send as circular and add to calendar"), in the other way the table "PTM of each
  class" (class, class teacher, next PTM or "Not set yet", a button to set one up), the list of PTMs, and for each the booked times
  (time, class, student, parent) with Cancel. A to-do line "PTM bookings for <date>: n".
- Phone, class teacher: on the page of the class "PTM", with day, from and to, minutes for each parent, room, note and "Send to
  parents of 5-A", and the booked times. While the office sets one day it says so.
- Phone, parents: "PTM" (tile and side menu): for the chosen child "PTM for the whole school" or "PTM set up by the class teacher",
  with day, times, room, class teacher, and the times (Book, Taken, Your time) or "Come any time in these hours. No booking needed."
  The circular opens this page.

## Not built

- A reminder on the day, or to parents who have not booked (no job runner yet).
- Changing a PTM that was sent; a PTM of subject teachers besides the class teacher; a waiting list; a PDF of the booked times.
- Teachers who are absent that day: the PTM stays, the office cancels it if needed.
- The calendar links an entry to a whole class, so a PTM of one section shows in the calendar of its class, with the section in its
  name ("PTM 5-A"). The calendar page does not know that an entry came from a PTM: moving it there does not move the PTM, so cancel
  the PTM and set up a new one instead.
- A teacher who taps the circular of a whole-school PTM sees the message only; the booked times are on the page of the class.
