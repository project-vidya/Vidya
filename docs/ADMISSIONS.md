# Admissions: the plan

Status: **built** on 01/01/2027 (branch `admissions`). The panel page was not yet seen by you. It is part of phase 8 "admission
form" in [PLAN.md](PLAN.md). You said yes on 31/12/2026: "dont wait for my approval after plan pick them", for the plan of wave 3
and its defaults. Modules: the group `ADMISSIONS` with its parts `ENQUIRIES`, `ADMISSION_FORMS` and `ENROLMENT`.

## What was decided for you (each can change on your word)

| # | Question | Default |
| --- | --- | --- |
| 1 | Stages | New enquiry, Visited the school, Form filled, Admitted. Each step goes one way. "Not coming" closes an open enquiry; "Open again" brings it back where it stood |
| 2 | What the office types | The child's name (and in Hindi), the class wanted, the school year (this one, or the next one once it is added), the parent's name, relation and mobile, how they came (at the school, phone, website, another family, other), notes for the office |
| 3 | The form | "Form filled" keeps the birth date, gender and relation from the paper form. The rest of the form is the student form itself, when the child is admitted |
| 4 | Admitting | The student form as for "Add student", filled from the enquiry, with the admission no. the office types. The page suggests the next free one: the last added student's number one up, with its shape (`2026/045` gives `2026/046`). The same checks as a student typed by hand or a row of the Excel file. A parent who is here already is linked only when the office says so |
| 5 | After admitting | "<name> is added to class X", the student's code (with "Print code slip") and the parent's first password, shown once |
| 6 | Twice | An enquiry is admitted once. A second try, with the same or another number, is refused and makes no second student |
| 7 | Next year | A child admitted for the next school year is enrolled only there. Until that year starts the child has no class in the lists, and "Start" does not wait for it |
| 8 | Who | "Manage admissions": admin and principal at the start. Admitting also needs "Change students" for the whole school, so at the start only the admin admits |
| 9 | Messages | None. The family gets the login on paper from the office |
| 10 | Website | Nothing public yet: an enquiry from the school's website is typed by the office. A form on the website needs a public page without login, which waits for your word |

## Data

`admission_enquiries` in migration `0033_admissions.sql`. The log has the child's name, class, year and stage, never the phone or the
notes.

## Screens

- Panel: "Admissions" in the menu, with the number of new enquiries. Add enquiry; Show open, admitted or not coming; stage filter;
  per row Visited the school, Form filled, Admit, Change, Not coming, Open again.
- Panel, to do today: "New admission enquiries: n".

## Not built

- A public enquiry form on the school's website, and messages to the family.
- Documents of the applicant (birth certificate, photo) before admission: they are added to the student after admitting.
- A fee for the admission form.
