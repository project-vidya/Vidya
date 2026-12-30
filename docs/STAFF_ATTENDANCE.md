# Staff attendance: how it works

The office marks each day who of the staff is there, and everybody who works here sees the own days. It is the first part of the group Staff. The second one is leave, see [STAFF_LEAVE.md](STAFF_LEAVE.md), and [payroll](PAYROLL.md) counts from both, see phase 8 in [PLAN.md](PLAN.md). **Built in its first version on 29/12/2026, and not yet seen on a screen**, see [below](#not-yet-seen-on-a-screen). What you can change is in one list [near the end](#what-i-chose-for-you).

It is apart from the attendance of students, see [ATTENDANCE.md](ATTENDANCE.md). Only the five marks are the same: present, absent, late, half day, on leave. With the part Staff leave the last one is not marked here: it comes from approved leave.

## Who does what

| Who | What they do |
| --- | --- |
| School admin | On the panel: marks everybody who works here, once a day, and corrects a day with a reason. Says who leaves and who came back |
| Principal, accountant | See each day and each month on the panel, and change nothing |
| Everybody who works here | See the own days in the app under "My attendance", a month at a time, with the totals. Nothing about others |
| Parent, student | See nothing of it |

## The rules of a day

There is one list for the whole school and day.

1. **A new day begins with everybody present** who is not on approved leave. The office changes only who is not, and saves once. Nothing counts before it is saved.
2. **A day the school is closed**, says the [calendar](CALENDAR.md), begins with nobody marked. If somebody worked all the same, the office marks only those people.
3. **How late.** Today can be saved as often as needed. A past day that nobody has saved can be filled in for 7 days without a reason. After that, and for every past day that was saved before, a reason is needed. After 60 days a day can no longer be changed.
4. **Who stands in the list:** whoever worked here on that day, from the joining date to the last working day, and whoever has a mark on it. Somebody with a blocked login stays in the list, with a sign.
5. **Two people save the same day:** the second one is told, sees what is different, and can put the own marks back in and save again.
6. The first save of a day stands in the activity log with its numbers, every change with the marks before and after, and with the reason if there was one.
7. **Approved leave stands there by itself.** A whole day of it takes no mark. With half a day the office marks the other half, as present, late or absent. An absence that was marked before the leave stays stored and does not count, unless the leave is cancelled.
8. Nobody gets a message about a mark. Only when a mark changes who has to take a lesson for a teacher who is away, whoever does not have to come any more gets one.

**The month** shows for each person how many days there are of each mark, and how many are "Not marked": days up to today on which the school was open, the person worked here and was not on leave the whole day, and nobody saved a mark. Leave counts up to today. Beside half a day of leave a mark counts 0.5.

**Once the pay of a month is approved**, its days up to the one of the approval can no longer be changed, also not with a reason. A day that nobody marked is paid. See [PAYROLL.md](PAYROLL.md#when-something-changes-after-the-approval).

## People who work here

- **"Other staff"** is a new kind of login, for helpers, guards, peons and clerks. They log in with a user ID and password like all staff, and have no rights at the start. In the app they see messages, the calendar, their own days and their own leave.
- **Job title and joining date** can now be entered for everybody, by hand and in the Excel file. Before, only teachers had a joining date.
- **Somebody leaves:** under Staff, press the name, then "Leaves the school". Choose the last working day, which may be over already or up to a year ahead, and give a reason. The login works on that day, and from the next one on it is closed by itself.
- **A parent keeps the parent side.** Only the part of the staff closes, as long as a child is at the school.
- **Lessons, subjects and classes** keep the name until the office chooses somebody else. Until then a substitute can take the lessons. The panel says how many there are and leads to them. Whoever has left cannot be chosen for new ones, gets no messages for the staff, and drives no bus.
- **Somebody comes back:** the same login, password and roles work again, unless the office has blocked the login. The days in between do not count as worked.
- Nobody can say this about themselves, about somebody with more rights, or about the last school admin.
- With the part Payroll, whoever leaves gets a final settlement. A last day or a joining date that would change days already paid is refused.

## Rights and module

| Permission | School admin | Principal | Accountant | Teacher |
| --- | --- | --- | --- | --- |
| See staff attendance | yes | yes | yes | |
| Mark staff attendance | yes | | | |

- Both are for the whole school. Marking needs "See staff attendance" and "See staff". The own days need no right.
- Everybody who sees this page sees who is on leave. Which kind and why is only for those who have "See staff leave".
- Whoever may mark also marks themselves. It stands in the log like every other mark.
- Whoever may give new passwords needs "See staff attendance" too. Those who were given that right before have got the new one by themselves.
- Since payroll they need "See salaries" as well, and that one did **not** come by itself, see [PAYROLL.md](PAYROLL.md#rights-and-module).
- Leaving and coming back belong to "Add and change staff", and work also without this module.
- It is the part **Staff attendance** in the group Staff, for higher plans or as an extra. The plan "Everything" has it. Switched off, nobody marks and staff do not see their days. The office can still look at what is there. Nothing is deleted.

## Where it stands

- **Data:** migration 0014. `staff_members` has job title, joining date and last working day of everybody, `staff_breaks` the time between leaving and coming back. `staff_attendance` has the marks, `staff_attendance_saves` one row for each save. The newest row is the version, and so the server notices when somebody else was faster.
- **Server:** `staff_attendance.rs` for the marks, `staff.rs` for who works here today. Nothing runs at night: after the last working day the roles of the staff simply no longer count.
- **Panel:** the page "Staff attendance" with a day and a month. Leaving is on the page "Staff".
- **App:** the page `my-days`, with the same month as the one of a child.
- What a new day begins with stands in `packages/shared/src/staff.ts`, with tests.

## What I chose for you

1. A new kind of login, "Other staff", for helpers, guards, peons and clerks.
2. On a new day everybody begins as present who is not on approved leave, and the office changes who is not.
3. A past day that nobody has saved can be filled in for 7 days freely, and up to 60 days with a reason.
4. A day the school is closed begins without marks.
5. Marking is on the panel only and needs internet.
6. A login closes after the last working day. A parent keeps the parent side.
7. Whoever can give new passwords can also see staff attendance, because that person could log in as others anyway.

Not in this version: marking oneself in the app, times of coming and going, a machine for fingerprints or cards, and a list to print.

## Not yet seen on a screen

The rules on the server have tests. The pages were built without a browser and without a phone, so nobody has looked at them yet: "Staff attendance" with day and month, leaving and coming back on the page "Staff", "My attendance" in the app, and its new picture on the home screen.

To look at them, run `npm run dev`. It adds no demo login to a school that is already there. `npm run dev:fresh` does, but it **deletes the local data first**. All logins are in the [README](../README.md#demo-logins).

1. Panel, as the admin of ABC (`100001`): open Staff attendance, set `H1` to absent and save. Go back one day and save that too, then change it: now it asks for a reason. Look at Month.
2. Do the same on a Sunday: nobody is marked at the start.
3. Panel, Staff: press the name of `H1`, then "Leaves the school" with yesterday as the last day. The login must be closed. Choose "Has left" above the list, open the name again and press "Came back".
4. App, as `H1`: "My attendance" on the home screen and in the side menu. As `T1`: "Attendance" and "My attendance" stand side by side and must not be mixed up.
5. All of it once in Hindi, and the panel once in a narrow window.

**Done when** (each has a test)

- The accountant sees everybody and changes nothing. A helper sees only the own days.
- A past day needs a reason when it should, and one of 61 days ago is refused.
- Two people who save at the same moment do not mix.
- A day lists who worked here then, not who works here now.
- A login works on the last working day and not on the next one, and a teacher who leaves stays a parent.
- With the module off the office can look, and nobody can change anything.
