# Timetable: how it works

You asked for it on 28/12/2026: "First we will build the calendar, holidays, timetable, assignments". It is part of phase 4 in [PLAN.md](PLAN.md). **Built in its first version.** What you can change is in one list [at the end](#what-i-chose-for-you).

## Who does what

| Who | What they do |
| --- | --- |
| School admin | On the panel: the times of the periods, and the week of each section. Prints both kinds of week, for a section and for a teacher |
| Principal | Sees every section and every teacher on the panel, and prints. Also sees who takes the lessons of a teacher who is away |
| Teacher | Sees the own week in the app, with the lessons to take for others in the next 7 days, and the whole week of each section where they teach |
| Parent, student | See the week of the own section in the app, with the name of each teacher |

## How the office fills it in

1. **The times of the periods.** The same for every section and every day, up to 20. A break is one of them. The first time the panel shows a usual day: assembly, eight periods of 40 minutes, a break after the fourth. All times can be moved at once, such as for winter.
2. **Who teaches what**, under School set-up. The timetable lets you choose only a teacher who is named for this subject in this section.
3. **The week of each section.** Click a lesson, or several at once, and choose subject, teacher and room. The whole week also works with the keyboard alone.

A lesson can stand without a teacher. It is marked until somebody is chosen.

## What the server makes sure of

- **Nobody is in two rooms.** A teacher who has a lesson in another section at that time cannot be chosen, and the panel says where they are. This holds also when two people save at the same moment.
- **Nobody overwrites the other.** When somebody else changed the week or the times since you opened the page, nothing is saved. You see how it is now, your own changes stay on the page, and you save again.
- **The set-up and the timetable stay the same.** When another teacher is named for a subject, the lessons move to them. Where the new teacher is busy, or there are several to choose from, the lesson stands without a teacher, and the panel says how many those are. When a teacher is named for a subject that had none, they get its waiting lessons.
- **A teacher leaves the school:** the lessons keep the name until the office chooses somebody else. After the last working day this teacher can no longer be chosen, and a substitute can take the lessons day by day.
- A period that has lessons can be neither removed nor made a break. Lessons of an earlier school year hold it too.
- The next school year begins with the same weeks, for the teachers it has.

## When a teacher is away

The office chooses who takes the lessons, on the page "Substitute teachers", from the teachers who are free then. It needs the parts Staff leave and Timetable, and the right "Change the timetable". The person gets a message, and the lesson stands in the own timetable of both. Teachers who look at the week of the section in the app see it there too. The timetable itself stays as it is, and families do not see the change. When the timetable changes, a substitute who is not needed any more goes, and hears of it. More in [STAFF_LEAVE.md](STAFF_LEAVE.md#the-rules-of-substitutes).

## Rights and module

- Two rights: **"See the timetable"**, at the start for school admin and principal, and **"Change the timetable"**, at the start only for the school admin. The own week in the app needs no right.
- It is the part **Timetable** in the group LMS. Switched off, nobody sees it in the app and nobody changes it. The office can still look at what is there. Nothing is deleted.
- The timetable gives no rights by itself: who sees which students comes only from School set-up.

## Where it stands

- **Data:** the tables `timetable_periods` and `timetable_entries`, which were there from the start. Since migration 0011 a lesson can stand without a teacher.
- **Server:** `timetable.rs`, and `substitutes.rs` for the days on which somebody else takes a lesson.
- **Panel:** the page "Timetable". **App:** the page `timetable`. On a day without school it says why, from the [calendar](CALENDAR.md).

## What I chose for you

1. Only the school admin changes the timetable.
2. One set of times for the whole school and for every day. No shorter Saturday, and no other times for small classes.
3. One subject and one teacher in a lesson. No groups, such as Hindi and Sanskrit at the same time.
4. A teacher who is busy elsewhere cannot be chosen at all, not even after a warning.
5. Nobody gets a message when the timetable changes, except a substitute who does not have to come any more.

Not in this version: making a timetable by itself, and printing all sections at once.

**Done when** (each has a test)

- A teacher is never in two rooms, whoever saves at the same moment.
- A week that somebody else changed meanwhile is not overwritten.
- Lessons follow the teachers of the school set-up, and a new year keeps the timetable.
- A family sees only the week of its own child, a teacher only where they teach, a school only its own.
- With the module off it can be looked at and not changed.
