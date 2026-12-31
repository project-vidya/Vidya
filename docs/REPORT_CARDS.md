# Report cards

Status: **built** on 31/12/2026 (branch `results`). This is step 6 of [PHASE_1_REDESIGN.md](PHASE_1_REDESIGN.md) (section 7, "A report card for each student"), on the gradebook of [GRADEBOOK.md](GRADEBOOK.md). The app and panel screens and the Hindi texts were not yet checked by the owner.

## What you decided

| Question | Decision |
| --- | --- |
| What is a report card? | Made from the gradebook of the class, for each student and year, with the terms and the final result. It stays for good |
| Who sees it? | The student and linked parents only what is published, of every year. The class teacher the cards of the own section, before and after publishing. The admin and principal all, and they publish |
| What is published? | A copy. A later mark, class name or logo changes nothing until it is published again |
| A mistake | Corrected with a reason and published again: the new card says it was corrected, the old version stays for the office |
| PDF | First a page that prints well. A PDF waits for the file storage of `photos-in-s3` |

## How it works

- A card is for one exam of the gradebook, or for the whole year (`exam_id` 0), where each exam counts as much as its weight. Until it is published it is worked out fresh from the marks each time (`report_cards::work_out`, with tests).
- What a subject comes to: the parts are added; absent counts as nothing, excused not at all. A subject with grades only shows its grade. The grade comes from the scale of the gradebook by the percentage. A subject is passed when each part reaches its passing marks; for the year, when the weighted percentage reaches the weighted passing percentage.
- `report_remarks`: the class teacher's remark for a child and card, only in the current year (`WRITE_REMARKS`, the class teacher by start).
- `report_cards`: one row per version. `card` holds the copy with every name as printed (school, year, class as it was called that year, section, student, roll number, subjects, marks, grades, remark) and a fingerprint of it.
- Publishing (`PUBLISH_REPORT_CARDS`, the admin and principal by start) is for a section and a card. It needs every sheet of the section in the exams of the card locked (`sheets_not_locked`) and something in each part of every student (`marks_missing`). A card whose fingerprint is the same as the latest version stays as it is; a new one gets version 1; a changed one the next version and needs a reason (`reason_needed`), which the log keeps. Each family whose card is new or corrected gets one message, without marks.
- Families: `GET /me/report-cards` lists the latest version of every card of the child, the newest year first; `GET /me/report-cards/{id}` opens only the latest version of an own child's card. A parent who is separated from the child loses them at once. `GET /me/date-sheet` has the days of the term exams of the subjects the child takes.
- The office: `GET /gradebooks/{id}/sections/{section}/report-cards?exam=` shows every card as it would be published now, what is still missing and every published version; `GET /report-cards/{id}` opens any version.

## The panel

"Report cards" in the menu, for the class teacher and those who publish. The school year on top, then a class, the card (an exam or the whole year) and a section: every student with the state (not published, published, changed since), grade, remark (the class teacher types it there) and the card itself. "Publish" asks for a reason when a card was published before. "Print every card" prints one card a page.

## The app

The tile "Report card" for parents and students has three tabs: the published cards (each opens the card), the date sheet, and the class tests ([CLASS_TESTS.md](CLASS_TESTS.md)). The page of a class has "Term exam marks" for teachers: the same sheets and rules as the panel.

## Left for later

- A PDF of each card, and the logo on it: they need `photos-in-s3`.
- Attendance on the card, rank in class, signatures as pictures.
- Publishing a whole class in one step: the panel publishes one section at a time.
- `published_results` from 0001 was never used and stays empty; it can be dropped with a later migration.
