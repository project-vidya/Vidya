# School calendar and holidays: how it works

You asked for it on 28/12/2026: "First we will build the calendar, holidays, timetable, assignments". It is part of phase 4 in [PLAN.md](PLAN.md). **Built in its first version.** What you can change is in one list [at the end](#what-i-chose-for-you).

## Who does what

| Who | What they do |
| --- | --- |
| School admin | On the panel: weekly days off, holidays, extra school days, events. For the whole school or only for some classes. Can send a message about it at the same time |
| Principal, accountant | See the whole calendar on the panel |
| Teacher, driver, other staff | See the whole calendar in the app |
| Parent, student | See in the app what is for the whole school and for the own class |

## What can stand in it

| Kind | What it does |
| --- | --- |
| **Weekly day off** | For each weekday: never, every week, the 2nd of the month, the 2nd and 4th, or the 1st and 3rd. At the start only Sunday is off. It holds for one school year, and the next year begins with the same |
| **Holiday** | No school, one day or many. Also for a day that is closed suddenly, such as for cold |
| **Extra school day** | School on a day that would be off, such as a working Sunday, or class 10 in the winter break |
| **Event** | Says what and when, such as a sports day. Closes nothing |

When several hold for one day, an extra school day goes first, then a holiday, then the weekly days off.

## What it changes in attendance

- On a day without school the class does not stand under "Not marked" but under "No school", with the name of the holiday.
- A teacher cannot mark such a day. The school admin still can, with a reason.
- **Marks win.** A day that was marked counts, whatever the calendar says. When the office enters a holiday for days that are marked already, the panel says how many registers that are, and leads to them. If there was no school, the office takes them back there, and parents who were told "absent" hear that it no longer holds.
- Families see days without school in the month of their child, also those ahead. The totals count marked days only, as before.
- A phone without internet may not know a new holiday. What the teacher marks is then refused later, stays on the phone, and the teacher is told.

## Messages

- "Send a message" is off until somebody ticks it. It goes to everybody, or for some classes to their students, the parents and all who work here. It needs the right "Send notifications" too.
- When an entry is changed with a message, those who heard the old one get it too, and it says what stood there before.
- The same entry twice is refused, so a lost connection never sends a message twice.
- Taking an entry out tells nobody. The panel says so.
- One message goes without a tick: when a day closes, or an extra school day is taken out, [substitute teachers](STAFF_LEAVE.md#the-rules-of-substitutes) who do not have to come any more hear of it.

## Rights and module

- **"Change the school calendar"** is a right of its own. At the start only the school admin has it. Looking needs no right.
- It is a part of its own, **Calendar and holidays**, in the group Everyday, so every plan has it. Switched off, nobody sees the calendar and no day is closed: attendance then works as if there were none. Nothing is deleted.
- The message about an entry is a notification. With the part Notifications off, the tick for it is not there.
- Years that are over can be looked at by the office, and not changed.

## Where it stands

- **Data:** migration 0010. The table `holidays`, which nothing used, is now `calendar_entries`, with `calendar_entry_classes` for the classes. The weekly days off are in `academic_years`.
- **Server:** `calendar.rs`. One function there says whether a class has school on a day.
- **Panel:** the page "Calendar". **App:** the page `calendar`.

## What I chose for you

1. Only the school admin changes the calendar.
2. Sunday is off at the start, no other day. No list of public holidays is filled in: the dates of many change every year and differ by state.
3. A teacher cannot mark a day without school, the office can.
4. A message only when somebody ticks it.
5. Holidays are for classes. A day on which only the staff comes is an event. Whoever works on a holiday can still be marked, see [STAFF_ATTENDANCE.md](STAFF_ATTENDANCE.md).

Not in this version: holidays from an Excel file, a reminder the day before, times of an event, and buses, which still go by their own weekdays.

**Done when** (each has a test)

- A holiday for class 5 closes 5-A for its teacher and leaves 6-C open.
- A day that was marked still counts after a holiday was entered for it.
- A family sees only what is for its own classes, a school only its own calendar.
- A message reaches exactly those it is for, once.
- With the module off no day is closed, and switched on again everything is there.
