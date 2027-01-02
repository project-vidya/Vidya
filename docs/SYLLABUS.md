# The syllabus: the plan

Status: **built** on 01/01/2027 (branch `syllabus`). The screens on the phone and the panel were not yet seen by you. It is part of
wave 3, stream S3 "Family desk". You said yes on 31/12/2026: "dont wait for my approval after plan pick them", for the plan of wave 3
and its defaults. Module: `STUDY`, now called Syllabus, a part of the group Learning.

## What was decided for you (each can change on your word)

| # | Question | Default |
| --- | --- | --- |
| 1 | What is it? | For each class, each subject of the class and each exam of its gradebook: a list of chapters in their order, with an optional Hindi name. A list can also be for the whole year |
| 2 | Who keeps it? | Those with "Change the syllabus" (admin and principal at the start), on the panel. A whole list is saved at once; a list someone else changed in the meantime is refused |
| 3 | Who reads it? | Staff who see the school, teachers of a section of the class, and families: a parent for each own child, a student the own one, and only the subjects the child takes |
| 4 | Limits | Up to 60 chapters in a list, each up to 200 letters. Only subjects of the class and exams of its gradebook |
| 5 | A new year | Step 5 of [the new year](NEW_YEAR.md) copies missing lists for subjects offered in the new year. Exams match by name within a class. Repeat the step after adding an exam to fill its lists without replacing any existing list. |
| 6 | Progress | Not built: no ticking of chapters as done, and no messages when a syllabus changes |

## Data

`syllabus_chapters` in migration `0029_family_desk.sql`: year, class, subject, exam (empty for the whole year), position, title, Hindi
title. The log keeps how many chapters were saved, never their names.

## Screens

- Panel: "Syllabus" in the menu. Choose a class, then each subject shows its lists by exam, and "Change chapters" opens one list: one
  chapter on each line, and the Hindi names on the same lines below.
- Phone, families and students: "Syllabus" tile and menu line. Child switch, exam chips, the numbered chapters of each subject.

## Routes

- `GET /classes/{id}/syllabus`, `PUT /classes/{id}/syllabus` (one list, with `version`)
- `GET /me/syllabus` (`?student_id=`)
