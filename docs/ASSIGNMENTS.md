# Homework: how it works

You asked for it on 28/12/2026 as "assignments": "First we will build the calendar, holidays, timetable, assignments". On 31/12/2026, with the new design, everybody sees it as **Homework** (होमवर्क), as the plan and the code always called it. Only the module keeps its key `ASSIGNMENTS`: renaming a module needs a migration of three tables. It is part of phase 4 in [PLAN.md](PLAN.md). **Built in its first version, without files, and with a daily diary for families.** What you can change is in one list [at the end](#what-i-chose-for-you).

## Who does what

| Who | What they do |
| --- | --- |
| Subject teacher | In the app: gives homework for the own subject in the own sections, changes them, takes them back, and notes for each child: done, do again, not done, with a remark |
| Class teacher | The same for every subject of the own section |
| School admin | The same for every section and subject, on the panel and in the app |
| Principal | Sees all of them, with the checks |
| Parent | Reads the diary of the own child: what was given on each day, until when, and what the teacher noted. Marks a day as seen. Nothing about other children |
| Student | Reads the same diary and says "I've done it" about homework the teacher has not checked yet |

## A homework

- Subject, one or more sections, a title, a text if wanted, and the last day. A link in the text that starts with https:// can be pressed.
- The last day is filled in with the next school day from the [calendar](CALENDAR.md). It can be changed, and a day without school shows a note.
- A new teacher of the subject goes on with what the teacher before has given.
- Taken back, it is gone for everybody. In the database it stays, with its checks.

## The diary of a family

The prototype's change 3 and 40: families read homework as a daily diary.

- Grouped by the day it was given (in India), the newest day first. Each homework shows subject, teacher, title, text, the last day and what the teacher noted.
- A parent taps **Mark as seen** under a day. It then reads "Seen by parent" for both parents and the child. If another assignment for this child arrives later that day, **Mark as seen** comes back. The whole day counts, even when its homework spans two pages. Work in other sections, subjects the child does not take and withdrawn assignments do not count.
- Each parent has one acknowledgement per child and day. A second tap updates it only when there is newer homework. The day is seen if any current parent acknowledged it at or after the latest assignment was created. Editing an existing assignment leaves the acknowledgement unchanged. A day without homework for this child cannot be marked.
- A student taps **I've done it** on homework the teacher has not checked yet. It reads "Done. Your teacher still checks it.", and "Not done yet" takes it back. The parent reads "Your child says it is done". Once the teacher has noted anything, that counts and the child's word cannot be changed any more (`homework_checked`).
- The teacher sees "Says done" beside the child on the check page, in the app and on the panel. It is only a sign: the check is still the teacher's.

## Messages

"Also send a message" is off until the teacher ticks it. It goes to the students of these sections and their parents. A class gets up to eight homework a day: if each of them sent a message, the one about an absent child would be lost among them.

## When something goes wrong

- **The answer is lost** because of bad internet: the app says that nobody knows whether it was saved, and to press once more. The same homework twice is refused, so nobody gets it or its message a second time.
- **Two people change the same homework:** the second one is told, sees how it is now, and decides.
- **Two people check at the same time:** each child keeps what was noted last, and children only one of them checked stay as they are.
- A child who changes the section keeps the check that was made, and its family sees the homework of the new section.
- Without internet homework cannot be given or checked. Only attendance can wait on the phone.

## Rights and module

| Permission | School admin | Principal | Accountant | Teacher |
| --- | --- | --- | --- | --- |
| See homework | all | all | | own sections |
| Give and check homework | all | | | own subjects, as class teacher every subject |

- Names of children show only where the person may also see the students.
- Whoever may change classes and teachers, or give new passwords, needs both for the whole school, because naming a teacher or opening a teacher's login gives them. Whoever may change students, move them up, or link parents and children needs "See homework".
- **Rights you have changed before:** a right does nothing while one that it needs is missing. A person or role that has one of these rights without the new ones needs them too, on the page Rights. The start values of all roles are right already.
- The message about homework belongs to this part, not to Notifications, like the one about an absent child belongs to attendance. So it still goes out at a school without Notifications.
- It is the part **Homework** (key `ASSIGNMENTS`) in the group LMS. Switched off, nobody gives any and families see none. The office can still look at what is there. Nothing is deleted.

## Where it stands

- **Data:** the tables `homework` and `homework_submissions` were there from the start. Migration 0012 only makes their lists quick. Migration 0022 adds `homework_seen` and `homework_said_done` for the diary.
- **Server:** `homework.rs`. **App:** the page `homework`, for families a diary. **Panel:** the page "Homework". The page of a class has one Homework entry, with "Give homework" on top of its list.

## What I chose for you

1. Students do not hand anything in inside the app. They can only say "I've done it", and the teacher's check counts.
2. A message only when the teacher ticks it.
3. Three checks: done, do again, not done. No marks: those belong to the gradebook.
4. The class teacher may set and check every subject of the own section.
5. A new school year begins empty. The old homework stays in the database.

Homework photos are being added on `homework-photos`. A teacher can attach up to three JPEG, PNG or WebP photos when giving or editing homework. The combined multipart request has a 5 MiB limit. The private storage removes image metadata and converts the whole page to WebP, preserving its proportions. Families and students view photos only for their own assigned homework. Staff access follows the existing class and subject permissions.

The existing JSON routes keep photos unless an edit explicitly removes them. Photos shared by homework in several sections keep their remaining links when removed from one section. A withdrawn assignment hides its photos. The phone uses the gallery picker and requires a rebuilt Android development client. The development setup uses the same local private storage as the existing photo feature.

PDF attachments, student hand-ins and reminders before the due date remain pending.

**Done when** (each has a test)

- A teacher gives work only for the own subject in the own sections, and loses it at once when somebody else is named.
- A family sees only the section and the check of its own child, a school only its own.
- A message reaches exactly the students of the section and their parents, once.
- A text that somebody else changed meanwhile is not overwritten.
- With the module off the office can look, and nobody can change anything.
- A parent cannot mark a day of another child, a student cannot say done for homework of a subject they do not take or of another section, and the teacher sees the sign.
