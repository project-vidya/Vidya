# Parents' requests: the plan

Status: **built** on 01/01/2027 (branch `family-desk`). The screens on the phone and the panel were not yet seen by you. It is
part of phase 7 "Support" in [PLAN.md](PLAN.md). You said yes on 31/12/2026: "dont wait for my approval after plan pick them", for
the plan of wave 3 and its defaults. Module: `REQUESTS`, a part of the new group Family desk (`SUPPORT`), with `CERTIFICATES`
([CERTIFICATES.md](CERTIFICATES.md)) and `PTM` (not built yet).

## What was decided for you (each can change on your word)

| # | Question | Default |
| --- | --- | --- |
| 1 | What can a parent write? | A complaint, a request or a suggestion, about one of their children or about nothing in particular, up to 1000 letters. At most 10 new ones a day |
| 2 | Who reads it? | The parent who wrote it, and the office: those with "See parents' requests" (admin and principal at the start). Not the other parent of the child, not a teacher, not a student |
| 3 | Who answers? | Those with "Answer parents' requests" (admin and principal). An answer goes to the parent in the app, and the parent gets a message that there is one, without its words |
| 4 | Notes of the office | A note is written like an answer but stays in the office. The family never sees it and hears nothing |
| 5 | Where does it stand? | Waiting for the school (new, or the parent wrote again), Answered, Closed. The office closes it, or opens it again; the parent can close it or write again, which makes it wait again |
| 6 | Who gets a message when a parent writes? | Nobody: it waits on the panel's "To do today" and in the principal's "Waiting for you" on the phone |

## Data

The `complaints` and `complaint_replies` tables of 0001, unused until now. Migration `0029_family_desk.sql` adds `client_id` (the
same request sent twice counts once) and two indexes. The kind is in `category`. Of `status` only OPEN (waiting), RESOLVED (answered)
and CLOSED are used. A parent who is separated from the child no longer sees the requests about it.

## What never goes anywhere else

What was written goes into no message and not into the log: the log says which request, of which kind, about which child, and what
happened to it.

## Screens

- Phone, parents: "Write to the school" (tile and side menu): what was written, with the answers, and Write.
- Phone, principal: "Waiting for you: Requests from parents" on home, which opens the same page with the requests of all parents.
- Panel: "Parents' requests" in the menu, a to-do line "Parents' requests waiting: n".
