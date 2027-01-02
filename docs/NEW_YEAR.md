# The new school year in six steps: the plan

Status: **built, pending review and merge** on 01/01/2027 (branch `new-school-year`). The panel page was not yet seen by you. It extends the year flow
of phase 2 (add the next year, move every section up, start). You said yes on 31/12/2026: "dont wait for my approval after plan
pick them", for the plan of wave 3 and its defaults.

## What was decided for you (each can change on your word)

| # | Step | Default |
| --- | --- | --- |
| 0 | Add the next year | As before: the year after the current one, April to March, with the same weekly days off |
| 1 | Dates and holidays | The dates of the new year are shown. "Do this step" moves last year's holidays one year on (same day and month) while the new year has none; a holiday that would fall outside the new year, or on 29 February, is left out. Copying needs Calendar enabled and “Change the school calendar” for the whole school. The 300-entry limit still applies. Change their days in the calendar afterwards, as Diwali moves |
| 2 | Move students up | As before, section by section. Done when nobody is left to decide; a child admitted for the next year counts as decided |
| 3 | Students who leave | The list of those marked as leaving or passed out, with a TC where one was issued. They come off the lists at the start; their records stay |
| 4 | Sections and class teachers | Sections belong to the class, not the year, and stay. Each class teacher who is still teaching goes on in the new year. Change them under Classes before the start if they differ |
| 5 | Subjects, teachers and timetable | "Do this step" copies the subjects of each class and the syllabus (a list for an exam only where the new year's gradebook has an exam of that name). Copying the syllabus needs Study enabled and “Change the syllabus” for the whole school. Optional subject choices, subject teachers and the lessons of the timetable are copied when the year starts |
| 6 | Fees | "Do this step" copies each fee of each class with its cycle, amount, last day and late fee, where the new year has none of that head. Choose who takes optional fees and press “Make dues” after the new year starts. Copying fees needs “Manage fees” for the whole school. A school that does not keep fees in Vidya only marks it done |
| 7 | Start | Locked until all six are done. Cannot be undone. Last year's attendance, homework and marks stay to read |

If you set up an exam after copying subjects, run step 5 again. It adds missing chapter lists for subjects the class offers in the new year. It keeps any list already present for that class, subject and exam, including whole-year lists.

Each step copies only into the new year and only what is not there yet, so the current year stays as it was, and a step can be
done again after a change. A step can be completed while its module is off and leaves that module’s records alone. Who did each step and when is kept, and the log says what was copied.

## Data

`year_steps` in migration `0034_year_steps.sql`: one row for each step done for a year. Moving up has no row.

## Screens

- Panel: School set-up, School year: "Add the next year", then "Move to 2027-28" with the six steps, each with "Do this step",
  then "Done", and "Start 2027-28".

## Not built

- Changing the dates of the new year: they are April to March.
- Setting subject teachers and the timetable of the new year before it starts.
- Copying the gradebook of a class into the new year.
