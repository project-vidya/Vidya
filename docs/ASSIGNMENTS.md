# Assignments: how they work

You asked for them on 28/12/2026: "First we will build the calendar, holidays, timetable, assignments". The plan calls the same thing **homework**, and so does the code, because "teacher assignments" are something else there. It is part of phase 4 in [PLAN.md](PLAN.md). **Built in its first version, without files.** What you can change is in one list [at the end](#what-i-chose-for-you).

## Who does what

| Who | What they do |
| --- | --- |
| Subject teacher | In the app: sets assignments for the own subject in the own sections, changes them, takes them back, and notes for each child: done, do again, not done, with a remark |
| Class teacher | The same for every subject of the own section |
| School admin | The same for every section and subject, on the panel and in the app |
| Principal | Sees all of them, with the checks |
| Parent, student | See in the app what is to do and until when, and what the teacher noted about the own child. Nothing about other children |

## An assignment

- Subject, one or more sections, a title, a text if wanted, and the last day. A link in the text that starts with https:// can be pressed.
- The last day is filled in with the next school day from the [calendar](CALENDAR.md). It can be changed, and a day without school shows a note.
- A new teacher of the subject goes on with what the teacher before has set.
- Taken back, it is gone for everybody. In the database it stays, with its checks.

## Messages

"Also send a message" is off until the teacher ticks it. It goes to the students of these sections and their parents. A class gets up to eight assignments a day: if each of them sent a message, the one about an absent child would be lost among them.

## When something goes wrong

- **The answer is lost** because of bad internet: the app says that nobody knows whether it was saved, and to press once more. The same assignment twice is refused, so nobody gets it or its message a second time.
- **Two people change the same assignment:** the second one is told, sees how it is now, and decides.
- **Two people check at the same time:** each child keeps what was noted last, and children only one of them checked stay as they are.
- A child who changes the section keeps the check that was made, and its family sees the assignments of the new section.
- Without internet assignments cannot be set or checked. Only attendance can wait on the phone.

## Rights and module

| Permission | School admin | Principal | Accountant | Teacher |
| --- | --- | --- | --- | --- |
| See assignments | all | all | | own sections |
| Set and check assignments | all | | | own subjects, as class teacher every subject |

- Names of children show only where the person may also see the students.
- Whoever may change classes and teachers, or give new passwords, needs both for the whole school, because naming a teacher or opening a teacher's login gives them. Whoever may change students, move them up, or link parents and children needs "See assignments".
- **Rights you have changed before:** a right does nothing while one that it needs is missing. A person or role that has one of these rights without the new ones needs them too, on the page Rights. The start values of all roles are right already.
- The message about an assignment belongs to this part, not to Notifications, like the one about an absent child belongs to attendance. So it still goes out at a school without Notifications.
- It is the part **Assignments** in the group LMS. Switched off, nobody sets any and families see none. The office can still look at what is there. Nothing is deleted.

## Where it stands

- **Data:** the tables `homework` and `homework_submissions` were there from the start. Migration 0012 only makes their lists quick.
- **Server:** `homework.rs`. **App:** the page `homework`. **Panel:** the page "Assignments".

## What I chose for you

1. "Assignments" are the homework of the plan. Students do not hand anything in inside the app.
2. A message only when the teacher ticks it.
3. Three checks: done, do again, not done. No marks: those belong to the gradebook.
4. The class teacher may set and check every subject of the own section.
5. A new school year begins empty. The old assignments stay in the database.

Not in this version: photos and PDFs (the file storage on the branch `photos-in-s3` is not finished), handing in by the student, a reminder before the last day, and who has read it.

**Done when** (each has a test)

- A teacher sets work only for the own subject in the own sections, and loses it at once when somebody else is named.
- A family sees only the section and the check of its own child, a school only its own.
- A message reaches exactly the students of the section and their parents, once.
- A text that somebody else changed meanwhile is not overwritten.
- With the module off the office can look, and nobody can change anything.
