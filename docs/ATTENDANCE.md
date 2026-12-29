# Attendance: how it works

Chosen by you on 28/12/2026, before the gradebook. It is the first part of phase 4 in [PLAN.md](PLAN.md) and stands on steps 1 to 4 of [PHASE_1_REDESIGN.md](PHASE_1_REDESIGN.md). **Built in its first version.**

**You decided** the four things under "Who does what". Everything else here is my choice, and you can change it. The choices you will notice most are in one list [near the end](#what-i-chose-for-you).

## Who does what

| Who | What they do |
| --- | --- |
| Class teacher | In the app: opens the own section. Everybody stands on present, the teacher taps who is not, and sends. It works without internet too: the phone keeps it and sends it when it is online again. The same on the panel, in the browser |
| Parent, student | In the app: a month at a time, every day that was marked, and the totals of the month |
| School office | On the panel: a day at a time, first the sections that have not marked, then the others with who marked and how many are absent. Corrects a day with a reason |
| Parents of an absent child | Get a message in the app as soon as the attendance reaches the server. When it is corrected, they get a second message |

There are five marks: present, absent, late, half day, on leave. Only **absent** sends a message. "On leave" means that the school knows about it.

## The rules of a day

A **register** is one section on one day.

1. **Which day.** The server says what day it is, in Indian time. A day ahead is refused, and so is a day outside the current school year.
2. **How late.** A teacher can mark a day up to 7 days later, when nobody has marked it yet. So a phone that was offline for some days loses nothing. Older days: only the office.
3. **Changing.** On the same day the teacher can change the own register as often as needed, such as absent to late when a child comes at ten. From the next day on only the office can, with a reason. A change that was made on the day itself, and reaches the server later because the phone was offline, still counts.
4. **After the office.** When the office has corrected a register, the teacher cannot change it any more.
5. **Taking back.** The office can take back a whole day that was marked by mistake, such as a holiday, with a reason.
6. Every register, every change with before and after, and every reason stands in the activity log. What reaches the server on a later day also shows when it was marked. For that there is only the word of the phone: whoever sets its clock back can say "I marked it that day". The log shows both times, so the office can see it.

## Without internet

- Before that, the phone must have shown the class online once. It then keeps the names, sealed, until somebody logs out.
- What the teacher marks is kept on the phone first and sent after that, also when there is internet. So nothing is lost when the connection breaks in the middle.
- Whoever corrects a mark while the phone is still offline sends only the corrected register. No parent hears of the mistake.
- It is sent when the app is open, when it is opened again, and about every 15 minutes while it is closed. The page says "sent" only after the server has answered.
- Without internet only today can be marked. The day stands large on the page. The phone knows how wrong its clock is from the last time it reached the server.
- **Logging out** with something not sent yet asks first. It stays on the phone, without names, and goes out when the same teacher logs in again. Nobody else on that phone sees or sends it.

**What if**

| Case | What happens |
| --- | --- |
| Two people mark the same section | The first one counts. The second is told, sees what is different, and decides: keep that, or send the own one |
| The office corrected a day, and then an old register arrives from a phone | It does not undo the correction. The teacher sees why |
| The answer of the server is lost and the phone sends again | Counts once |
| The teacher is no longer class teacher when it arrives | Refused. The teacher sees it and can tell the office |
| The server refuses a register, for whatever reason | It stays on the phone until the teacher has seen it, with the children who were not marked present, so that the office can be told. Nothing is deleted silently |
| A child has changed the section in between | A day that was marked stays with the old section. An open day is marked in the new one |
| A child has left or moved, and the phone still has the old list | The others are saved, and the teacher is told whose mark was not |
| A child is new and not on the list of the phone | The register shows "without a mark" until somebody marks it |
| A new school year has started | Days of the old one can no longer be marked or corrected |

## Sundays and holidays

They come from the school calendar, see [CALENDAR.md](CALENDAR.md).

- **A day counts when it was marked.** Totals for a child count only those days. A day without a mark is empty, and nobody is absent on it.
- On a day without school a teacher cannot mark. The office can, with a reason. A day that was marked before still counts.
- The office sees "not marked" only for sections that have school on this day, and "no school" with the reason for the others.
- When the school does not have the calendar, no day is closed.

## The messages to parents

- One message for each child and day, to every parent linked to the child, in Hindi and English: name, date, and to call the school if they did not know.
- They come also when the school has switched off sending notifications: receiving belongs to the base.
- A register that arrives days later still tells the parents, with its date. A correction of a day more than 7 days ago tells them nothing new, but takes back what they were told.
- When a parent is separated from a child, these messages go with the link, as those about a new phone.
- Messages reach a phone within 30 seconds when the app is open, and about every 15 minutes when it is closed. At once needs Firebase, which is not built.

## Rights and module

| Permission | School admin | Principal | Accountant | Teacher |
| --- | --- | --- | --- | --- |
| See attendance | all | all | | own section, as class teacher |
| Mark attendance | all | | | own section, as class teacher |
| Correct attendance | yes | | | |

- The first two can be given for the own class, for all classes somebody teaches, or for the whole school. They work only where the person may also see the students.
- "Correct attendance" needs the other two for the whole school. Whoever may change classes and teachers, or give new passwords, needs both too, because naming a class teacher or opening a teacher's login gives them. Whoever may change students, move them up, or link parents and children needs "See attendance".
- **Rights you have changed before:** a right does nothing while one that it needs is missing. A person or role that has one of these rights without the new ones needs them too, on the page Rights. The start values of all roles are right already.
- Whoever may look up student codes can log in as that child, and then sees the days of the child too. That is so for everything a student sees.
- **Module "Attendance":** a part of the group Everyday, which is in every plan. Switched off, the server refuses it. Nobody marks, families see nothing, and the office can still look at what is there. Nothing is deleted.
- **A student login** shows the own days and totals: no names of others, no teacher, no reason.

## Where it stands

- **Data:** the tables `attendance` and `attendance_syncs` were there from the start. Migration 0009 gives each save a number that only goes up. The phone says which number it has seen, and so the server notices when somebody else was faster.
- **Server:** `attendance.rs`.
- **App:** the page `attendance`. What waits on the phone is in `src/attendance.ts`, its rules with their tests in `packages/shared/src/attendance.ts`.
- **Panel:** the page "Attendance".

## What I chose for you

1. A day counts when it was marked, whatever the calendar says.
2. A teacher has 7 days for a day that nobody has marked, and only the same day for changes.
3. Only "absent" sends a message, at once and not after a waiting time. A tap by mistake is followed by a second message.
4. The principal sees attendance and cannot change it. The accountant does not see it.

Not in this version: asking for leave for a student (the tile still says "Soon"), a monthly list of a whole class to print, attendance for each subject. The attendance of staff is a part of its own, see [STAFF_ATTENDANCE.md](STAFF_ATTENDANCE.md).

**Done when** (each has a test)

- A class teacher marks 5-A and is refused for 5-B.
- The same register sent twice counts once, and an old one does not undo a correction.
- A register of three days ago is taken, one of eight days ago is not.
- Father and mother each get one message about an absent child, and a second one when it is corrected.
- A parent sees only the own children, a student only themself, a school only its own.
- Two people who mark the same section at the same moment do not mix.
- With the module off every route is refused, and switched on again everything is there.
