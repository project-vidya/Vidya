# Staff leave and substitute teachers: how it works

Everybody who works here asks for leave in the app, the office says yes or no, and the days that are left follow by themselves. When a teacher is away, the office chooses who takes the lessons. It is the second part of the group Staff, after [staff attendance](STAFF_ATTENDANCE.md), and [payroll](PAYROLL.md) counts unpaid leave from it, see phase 8 in [PLAN.md](PLAN.md). **Built in its first version on 29/12/2026, and not yet seen on a screen**, see [below](#not-yet-seen-on-a-screen). What you can change is in one list [near the end](#what-i-chose-for-you).

Leave of a student is something else and is not built.

## Who does what

| Who | What they do |
| --- | --- |
| School admin | On the panel: enters the kinds of leave, answers requests, enters leave for somebody without a phone, cancels leave or ends it early, chooses substitute teachers. Can answer in the app too |
| Principal | Sees every request, who is away and who takes which lesson, and changes nothing |
| Everybody who works here | In the app under "My leave": asks, sees the days left and the answers, and takes a request back |
| Teacher | Also sees in the own timetable which lessons to take for others, and who takes the own ones |
| Accountant | Only the own leave |
| Parent, student | See nothing of it, also not that another teacher comes |

## The rules of a leave

1. **The office first enters the kinds of leave**, on the page "Staff leave" under "Kinds of leave": name, paid or not, days in a year or no limit, and whether Sundays and holidays count too. Before that nobody can ask. Once somebody has asked for a kind, "paid" and "which days count" stay as they are. A kind is switched off, never removed.
2. **Which days count:** days on which the whole school is closed, says the [calendar](CALENDAR.md), do not, unless the kind counts every day. A holiday entered later gives the day back. Days before the joining date and after the last working day never count.
3. **Whole days, or half of one single day.** A leave lies in one school year.
4. **How late.** In the app a leave can begin at most 60 days back. The office can enter any day of a school year that is there, also of the next one.
5. **Never more than there is.** Whoever asks can ask only for days that are left, and requests that wait count as taken. An approval looks again, also when two people answer at the same moment.
6. **The answer:** a refusal needs a note, and an approval can have one. The person gets it as a message, and those who decide get one about each request, with the name and the days. If somebody else has answered meanwhile, nothing is saved and the page shows how it is now.
7. **Taking back:** the person can do it until the answer, and an approved leave until the day before it begins. When it was approved, those who decide get a message. Later only the office cancels, with a reason.
8. **Ending early:** when somebody comes back before the leave is over, the office ends the approved leave from a day on, also with a reason. The leave then lasts to the day before. The days before stay exactly as they are, and those after can be marked in the staff attendance and count as left again. The person gets a message with the new last day. At least one day that counts must stay, else the office cancels the whole leave. A longer leave is a second one.
9. **Another number of days for one person** stands on the page "Staff", for the current school year only, such as for somebody who joined in the middle of it. It cannot be less than what is approved already.

**In the staff attendance** approved leave stands by itself, and "on leave" is no mark there any more. A whole day of leave takes no mark. With half a day the mark is about the other half, and each counts 0.5. A day on which somebody was marked as here is never a whole day of leave: an approval is refused until one of the two is corrected.

## The rules of substitutes

The page "Substitute teachers" shows for one day each lesson whose teacher is away: on approved leave, marked absent, or not working here on that day.

1. **The office chooses.** The list has only teachers who are here, have no lesson then and take no other. First those who teach the subject, then those who teach in the section, then those with the fewest lessons on that day.
2. From today up to 60 days ahead, in the current school year. Days that are over can only be looked at.
3. **Half a day:** a period belongs to the first half when it begins before the middle of the school day.
4. Whoever takes a lesson gets a message, and so does whoever does not have to take it any more. The message names the teacher who is away, but not why.
5. **What is not needed any more goes by itself**, from today on: when the leave is cancelled, the teacher is here after all, the day becomes a holiday, the timetable changes, or whoever was chosen is away, blocked or has left. In the last case the lesson is open again. What is over stays.
6. The lesson stands in the own timetable of both teachers for the next 7 days. Teachers who look at the week of the section in the app see there too who takes it. The timetable itself stays as it is.
7. It gives no rights over the class: nobody can mark its attendance or set its assignments because of it.

## Who reads what

- **The reason** is read only by the person and by those who may see staff leave. It is never in a message and never in the activity log. The kind of leave is not there either, because "sick leave" says enough.
- The office reads the note of an answer too, and the person gets it in the message. It is not in the log.
- The log says who asked, for which days, and what became of it. When one person gets another number of days, it says whose, but not of which kind.
- In the staff attendance everybody who may see it sees that somebody is on leave. Kind and reason are only for those who may see staff leave.
- Whoever sees "Substitute teachers" sees who is away, but not why.

## Rights and module

| Permission | School admin | Principal | Accountant | Teacher |
| --- | --- | --- | --- | --- |
| See staff leave | yes | yes | | |
| Decide about staff leave | yes | | | |

- Both are for the whole school. Deciding needs "See staff leave" and "See staff". The own leave needs no right.
- **Nobody decides about the own leave while somebody else can.** This also holds for entering it, cancelling it or ending it early as the office, and the own number of days. Alone in the office it is allowed, and the log shows it.
- Whoever may give new passwords needs "See staff leave" too. Those who were given that right before have got the new one by themselves.
- "Substitute teachers" has no rights of its own: "See the timetable" shows it, "Change the timetable" chooses.
- It is the part **Staff leave** in the group Staff, for higher plans or as an extra. The plan "Everything" has it. Switched off, nobody asks or answers, and the office can still look at what is there. Approved leave stays leave in the staff attendance, but "on leave" is a mark again and the day takes every mark, because nobody could cancel the leave. Nothing is deleted.
- Substitute teachers need both parts, Staff leave and [Timetable](TIMETABLE.md). Without one of them the page is not there and what was chosen rests.

## Where it stands

- **Data:** migration 0015. `leave_types` has the kinds, `leave_entitlements` only another number of days for one person, `staff_leaves` the requests with their answers, `lesson_substitutes` who takes one lesson on one day. How many days a leave takes is worked out each time and never stored.
- **Server:** `staff_leave.rs` and `substitutes.rs`. What a mark is worth beside leave stands in `staff_attendance.rs`.
- **Panel:** the page "Staff leave" with the requests, a month of who is away, and the kinds of leave. The number of requests that wait stands in the menu. The page "Substitute teachers". The days of one person are on the page "Staff".
- **App:** the page `my-leave`, also for the requests of others. Lessons for others are in `timetable`. A message about leave or a lesson leads to its page.
- What the panel and the app work out is in `packages/shared/src/leave.ts`, with tests.

## What I chose for you

1. **No numbers of days are filled in.** I could not confirm the leave rules for private schools in Haryana, see [LEGAL_TO_CONFIRM.md](LEGAL_TO_CONFIRM.md), number 14. The panel offers only usual names. The numbers in the demo schools are invented.
2. The year is the school year. Nothing is carried over by itself; the office can give a person another number.
3. The principal sees the requests, and only the school admin answers.
4. Nobody answers the own request while somebody else can.
5. The reason is never in a message or in the log.
6. The office chooses the substitutes. Nothing is assigned by itself.
7. Families do not see who takes a lesson.
8. A day that was worked is never a day of leave.
9. Whoever can give new passwords can also see staff leave, because that person could log in as others anyway.
10. In Hindi the page "Substitute teachers" is called "पीरियड की व्यवस्था".

Not in this version: a second person who must agree, files with a request such as a doctor's note, days that are carried over, two teachers who exchange lessons, and a list of substitutes to print.

## Not yet seen on a screen

The rules on the server have tests. The pages were built without a browser and without a phone, so nobody has looked at them yet: "Staff leave" with its three views, "Substitute teachers", the days of a person on the page "Staff", leave in "Staff attendance", "My leave" in the app with its new picture, and the lessons for others in the timetable.

To look at them, run `npm run dev`. Demo schools that are there already have no kinds of leave: add one first. `npm run dev:fresh` brings three kinds, but it **deletes the local data first**. All logins are in the [README](../README.md#demo-logins).

1. Panel, as the admin of ABC (`100001`): open Staff leave, "Kinds of leave". Add one and change it.
2. App, as `H1`: "My leave", ask for one school day next week, and for half of another one.
3. Panel: the menu shows how many wait. Approve the first, and try to refuse the second without a note. Look at "Who is away". In the app, `H1` has both answers.
4. Panel, on a school day: enter leave for `H1` for today under Staff leave, then look at the day in Staff attendance and at Month. There is nothing to mark.
5. Panel: add a second teacher under Staff. Under School set-up add a subject and name `T1` for it in 5-A, then set the periods and fill in some lessons of `T1` under Timetable. Enter leave for `T1` on such a day in the next 7 days and press "Pick substitute teachers". Choose the new teacher, who then sees the lesson in the app under Timetable.
6. Cancel this leave: the lesson is gone from the app, and the new teacher has a message.
7. Enter leave for `H1` from yesterday to a day next week, open it and press "Cancel or shorten this leave". Choose "Only from one day on" with today. The leave ends yesterday, and today can be marked in Staff attendance.
8. As `PRIN1`: everything can be looked at and nothing changed.
9. All of it once in Hindi, and the panel once in a narrow window.

**Done when** (each has a test)

- Whoever works here asks and sees only the own leave. The principal looks, and only the admin answers.
- Six requests at the same moment never take more days than there are, and a leave is answered once.
- A holiday entered later gives the day back, and a day that was worked is no leave.
- A leave that ends early keeps the days before, gives back the others, and takes back only their substitutes.
- The month of the office and the own one count the same.
- Reason, kind and note stand in no log and in no message to others.
- Nobody who is away or teaching takes a lesson, whoever saves at the same moment.
- A substitute who is not needed any more hears of it, and a family sees nothing.
- With the module off the office can look, and nobody can change anything.
