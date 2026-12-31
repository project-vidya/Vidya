# Leave of a student: the plan

Status: **built** on 31/12/2026 (in work on the branch `student-leave` from 30/12/2026). The screens on the phone and the panel were not yet seen by you. It is part of phase 4 in [PLAN.md](PLAN.md) and builds on [ATTENDANCE.md](ATTENDANCE.md). You said yes to the plan on 30/12/2026.

A parent asks for leave in the app, the class teacher or the office answers, and the attendance knows it by itself. Leave of the staff is something else and is built: [STAFF_LEAVE.md](STAFF_LEAVE.md).

## What you decided, 30/12/2026

| # | Question | Decision |
| --- | --- | --- |
| 1 | Who answers? | The class teacher for the own section, and the office for every section. The office is asked only when a section has no class teacher, or it would get every request of the school |
| 2 | May a parent ask for days that have passed? | Yes, up to 7 days back, because a child is often ill before anybody writes. After a yes, "absent" on these days becomes "on leave". No other mark changes |
| 3 | May students ask themselves? | No, only parents. The student sees the days and the answer, but not the reason |
| 4 | Is there a longest leave? | 30 days in one request from the app. The office can enter a longer one |

## Who does what

| Who | What they do |
| --- | --- |
| Parent | In the app: chooses the child, the days and writes a reason. Sees the answer, and can take the request back |
| Student | Sees the own leave, without the reason |
| Class teacher | In the app: sees the requests of the own section and answers |
| School admin | The same for every section, on the panel and in the app. Also enters leave for a family without the app, and cancels approved leave with a reason |
| Principal | Sees all requests and changes nothing |
| Accountant, driver, other staff | See nothing of it |

## The rules

1. **Whole days only**, inside the current school year. For half a day there is the mark "half day".
2. Days without school, says the [calendar](CALENDAR.md), do not count. A request with no school day in it is refused.
3. Two requests of one child that wait or are approved cannot share a day. When father and mother ask for the same day, the second one is told.
4. A refusal needs a note, an approval can have one. A request is answered once: whoever comes second sees the answer that is there.
5. A parent can take back a request that waits, and approved leave until the day before it begins. Later only the office cancels.
6. **Nobody answers for the own child** while somebody else can. A class teacher can be a parent in the same class.
7. A child who changes the section takes the requests along: the new class teacher answers. When a child leaves the school, what still waits is closed.
8. A parent who is separated from a child sees its requests no longer.

## What the attendance does with it

This is the difficult part, because teachers also mark without internet.

| Case | What happens |
| --- | --- |
| The teacher opens a day with approved leave | The child stands on "on leave" from the start, not on "present" |
| The child comes anyway | The teacher marks present, late or half day. **The mark wins.** So nobody has to end a leave early |
| The phone was offline, did not know of the leave and sends "absent" | The server writes "on leave", sends the parents no message about absence, and tells the teacher |
| The phone was offline and sends "present" | It stays present, also when that was only the start value. The page shows the teacher that leave was approved, and the teacher can correct it the same day |
| Leave is approved after the child was marked absent | The mark becomes "on leave", and the parents hear that the message about absence no longer holds. This is a new version of the register, but does not lock it for the teacher |
| Approved leave is cancelled later | Marks that are there stay. The office corrects them if needed |

A leave without a mark is no day in the totals: a day still counts only when it was marked.

## Messages

- To the class teacher at a new request, or to the office when there is none: name and days.
- To every linked parent at an answer, with the note, and when the office cancels.
- They lead to the page of the leave. The reason is never in a message and never in the activity log: it can be about health.

## Rights and module

| Permission | School admin | Principal | Teacher |
| --- | --- | --- | --- |
| See student leave, with the reason | all | all | own section, as class teacher |
| Decide about student leave | all | | own section, as class teacher |

- Both work only where the person may also see the students. Deciding needs seeing.
- Rights that give out logins, name teachers, or link parents and children need them too, as they need "See attendance" today. Whoever has such a right already gets the new one in the migration.
- No new module: it belongs to **Attendance**, which is in every plan. Switched off, nobody asks or answers, and the office can still look.

## What has to be built

- **Data:** the table `leave_requests` is there since the first migration, and no code uses it yet. A migration adds who cancelled, when and why, and an ID from the phone, so that a request that is sent twice counts once. Number 0021, because `class-subjects` takes 0020.
- **Server:** a new file `student_leave.rs`, and changes in `attendance.rs`. One function there says which children are on approved leave on a day, and nothing else may.
- **App:** the tile "Leave" gets its page, with asking, the list and answering. The register shows who is on leave, also from what the phone has kept.
- **Panel:** the page "Student leave" with the number that waits in the menu, and the leave of one child on the page "Students".
- **Class page:** a tile and a button "Leave". The activity of a class names no child, so leave does not stand there.
- **Law:** how long reasons may be kept, and who may read them, goes into [LEGAL_TO_CONFIRM.md](LEGAL_TO_CONFIRM.md).

**Beside the branch `class-subjects`:** it changes subjects, teachers, timetable and homework, this one does not. Both touch `lib.rs`, `models.rs`, `rights.rs`, `tests/api.rs`, the texts and the generated types, so whoever merges second has small conflicts there.

**Order:** server with migration and tests, then app, then panel, then a review of the whole, `npm test`, and one pull request for you.

Not in this version: a photo of a doctor's note (it needs the file storage, which is not finished), half days, a limit of days in a year, leave for a whole class.

## Done when

- A parent asks only for the own child, and a class teacher answers only for the own section.
- Two answers at the same moment count once, and a request sent twice is there once.
- Approved leave stands in the register, and "absent" from an offline phone becomes "on leave" without a message.
- A child who comes anyway is present.
- After approval of a past day only "absent" has changed, and the parents were told once.
- The reason stands in no log, in no message, and not in the login of the student.
- With the module off the office can look, and nobody can change anything.
