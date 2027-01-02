# Panel office: to-do home, set-up checklist, code slip

Built on 31/12/2026 on the branch `panel-office`, from changes 12, 13, 35 and 48 of the proposed prototype. The Current
theme and layout of the panel stay as they are. Its screens were not yet checked by the owner.

## To do today (`apps/web/src/admin/Todo.tsx`)

The first page of the panel starts with "To do today": one card for each thing that waits, each with one Open button.
Below it stay the classes and the numbers of the school.

| Card | Shown to | Count from |
|---|---|---|
| Attendance not marked: the sections by name | `SEE_ATTENDANCE`, part Attendance | `GET /attendance` of today: sections without a save, with school today, that this person may mark. None between two school years |
| Leave applications of students | `SEE_STUDENT_LEAVE` and `DECIDE_STUDENT_LEAVE` | `waiting` of `GET /student-leaves`: those this person can answer |
| Staff leave waiting | `SEE_STAFF_LEAVE` and `DECIDE_STAFF_LEAVE`, part Staff leave | `GET /staff-leaves?status=PENDING`, without the person's own |
| Term marks missing: the exam, section and subject of each sheet | `SEE_MARKS`, part Exams | `GET /marks-missing`: sheets of the current year that this person sees, not handed in or locked, of an exam held before today by the date sheet (a subject without a day counts from the last day of its exam; an exam without any day not at all), and only where somebody in the section takes the subject |
| Waiting for a new password | `MANAGE_LOGINS` | `total` of `GET /password-requests` |

Every count comes from the route of the page that the card opens, so each person counts only what their rights reach:
a teacher sees the own sections, and nobody sees a card for a page they cannot open. Only the term marks have a route of
their own (`marks_missing.rs`, 02/01/2027, branch `panel-gaps`), because the gradebook's pages show one section of one exam
at a time; it asks the same rights as those pages and names no student.
A new part adds one hook to `ENTRIES` in `Todo.tsx` (parents' requests,
certificates, fee dues, admission enquiries and PTM bookings), and nothing else. A card shows only while something waits;
with nothing at all the page says so. Whoever has no card at all sees no "To do today".

## Set-up checklist (`GET /setup/checklist`, `apps/api/src/todo.rs`)

On top of School set-up, in the order a school sets up. Each step opens its tab or page; the first that is not done has a
saffron border. Needs `SEE_SCHOOL`, like School set-up. It only counts and names nobody.

1. School year: the current one.
2. Classes: classes with a section.
3. Subjects of the school.
4. Subjects of each class: classes with subjects in the current year, of all classes with a section.
5. Subject teachers: sections where every subject of the class that is not optional has a teacher this year ("2 of 6
   sections"). An optional subject may have nobody in a section.
6. Timetable: sections with at least one lesson this year. Only while the school has the part Timetable.
7. Students and parents: active students in a section this year.

Steps 5 and 6 count every section, also an empty one kept for later: such a section keeps them open. Delete it, or
give it teachers and lessons.

## Code slip (`apps/web/src/admin/CodeSlip.tsx`)

The slip has the school logo and name, the student's name, class, roll and student ID, the code, how to log in and
"keep it like a key". It prints for a whole section or the ticked students (Student codes, Print slips) and for one
student (Students, the student's box, Show code, Print slip). It is drawn only from codes on the screen, never kept or
loaded by itself, and only for those who may see codes, as before.
