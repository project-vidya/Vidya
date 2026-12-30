# Subjects of a class

Status: **built, in review** as a pull request from the branch `class-subjects`, 31/12/2026. The panel screens were not yet seen in a browser. This is the part of phase 2 that comes before the gradebook (step 6 of [PHASE_1_REDESIGN.md](PHASE_1_REDESIGN.md)). Whoever works on this repo: look at that branch before touching subjects, teacher assignments, the timetable or homework.

## What you decided, 30/12/2026

| Question | Decision |
| --- | --- |
| For each year or once? | For each class **and school year**. Starting a new year copies them |
| Optional subjects | Built now. A subject of a class can be optional; the office says which students take it, such as Maths or Biology in classes 11 and 12 in one section |
| Refuse other subjects? | Yes. Teacher assignments, timetable lessons and homework accept only a subject of that class in that year. The migration first fills in what exists today, so nothing breaks |

Added on 30/12/2026:

| Question | Decision |
| --- | --- |
| Homework of an optional subject | Only the students who take that subject see it, count for it and get its message |
| Past school years | Their class subjects and optional choices can no longer be changed |
| After the review, 30/12/2026 | Choices of students are set only for the current year. A subject that becomes optional stays ticked for every student of the class until the office unticks them. At the new year a student keeps every subject they took, compulsory or optional |

## How it works

- `subjects` stays the list of the whole school. `class_subjects` (year, class, subject, `optional`) says which of them a class has in a year.
- A student takes every subject of the class that is not optional, plus the optional ones in `student_subjects`. A row there counts only while that subject is optional in the student's class of that year, so a child who changes class keeps the row stored, and it stops counting. One function on the server decides this; nothing else may.
- Migration `0020_class_subjects.sql` creates both tables and fills `class_subjects` from today's teacher assignments, lessons and homework.
- Routes: `GET/PUT /classes/{id}/subjects`, `GET/PUT /sections/{id}/student-subjects`. Removing a subject that a teacher, a lesson or homework still uses in that class and year is refused.
- New year: class subjects are copied when the new year has none for that class, before the teachers. The optional choice of a student goes along when the next class has the same subject as optional.
- Panel: the subjects of each class in Setup, and which students take each optional subject. The app shows nothing new yet.

## Order of work

1. Server, migration, tests (builder, then `npm run types`).
2. Panel screens.
3. Review of the whole change, then `npm test`, then a pull request for the owner.

## Done when

- Classes 5 and 6 have different subjects, 5-A and 5-B the same.
- A teacher, a lesson or homework in a subject that is not in the class is refused.
- An optional subject counts only for the students who take it, and stops counting after a move to another class.
- The new year copies the subjects of each class.
