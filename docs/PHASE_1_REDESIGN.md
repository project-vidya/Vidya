# Phase 1, redesign: the plan

Written on 27/12/2026, changed on 28/12/2026 with your answers. **Built so far: step 1, permissions as switches (change 4), step 2, modules by plan (change 5), step 3, student codes (change 1), and step 4, parent links (change 2).** Everything else is still a plan. Each step is a pull request that you check, and the next one starts after your yes. The whole plan is in [PLAN.md](PLAN.md), questions for a lawyer are in [LEGAL_TO_CONFIRM.md](LEGAL_TO_CONFIRM.md).

How to read it:

- **Decided** means you said it. See the list below.
- **Proposal** means it is my suggestion, and you can change it. Everything under "How it works" and "What has to change" that is not in the list of decisions is a proposal.
- The [answers to the open decisions](#answers-to-the-open-decisions) are one short list near the end.

## What you decided

| Date | Decision |
| --- | --- |
| 27/12/2026 | Students log in with a sign-in code only, about 6 letters and digits, made by us, that nobody can guess. Teachers and support can look it up |
| 27/12/2026 | Admin, staff and parents keep ID and password. A parent is linked to the student |
| 27/12/2026 | A staff member, or any user with the permission, can open the system as another user |
| 27/12/2026 | Permissions are switches, not only fixed roles |
| 27/12/2026 | The plan of a school switches its modules on and off. Some schools get a feature outside their plan |
| 28/12/2026 | Modules have two levels. A plan has a whole group, such as LMS or Transport, or single parts of it. Student attendance and notices are in every plan |
| 27/12/2026 | Each class has its own gradebook, each student their own report card |
| 27/12/2026 | Linking subjects belongs to phase 2. Study content is an extra with its own price |
| 27/12/2026 | You asked that people can go to an earlier school year and see it, read only |
| 28/12/2026 | Start with step 1. My recommendations for the open decisions hold, with the changes in the next lines |
| 28/12/2026 | "Open as another user" comes last, after the six others. It has to be safe on every screen, so the screens come first |
| 28/12/2026 | Ready-made roles first. Schools make their own roles later, and the database is ready for it |
| 28/12/2026 | When a student's code is used on a new phone, the parents get a message |
| 28/12/2026 | New student codes by a button for a class, not automatically every year |

The first line replaces the decision of 25/12/2026, "ID and password for everybody", for students only.

## The short version

| # | Change | Today | Biggest missing piece |
| --- | --- | --- | --- |
| 1 | [Student code](#1-students-log-in-with-a-code) | **Built**: a code only, message to the parents at each new phone | Nothing |
| 2 | [Parents linked to students](#2-parents-and-staff-as-today-parents-linked-to-students) | **Built**: several parents, add, join, separate, remove, a yes or no before each upload | Nothing |
| 3 | [Open as another user](#3-open-as-another-user) | Read-only web and phone previews, session controls, audit and notices on `open-as` | Merge and manual screen review |
| 4 | [Permission switches](#4-permissions-as-switches) | **Built**: switches for each role and person, teachers open only their classes | Own roles of a school, later |
| 5 | [Modules by plan](#5-modules-by-plan) | **Built**: plans, extras for one school, hiding | Names and prices of your plans |
| 6 | [Gradebook per class](#6-a-gradebook-for-each-class) | Empty tables | Subjects per class, screens |
| 7 | [Report card per student](#7-a-report-card-for-each-student) | Empty tables | A card for the whole year, screens |

One question is asked on every request, in this order. Changes 4 and 5 have built the first four, all others use them:

```mermaid
flowchart LR
  A["Is the login valid?"] --> B["Does the school<br/>have this module?<br/>(change 5)"]
  B --> C["May this person<br/>do this?<br/>(change 4)"]
  C --> D["Is it their class<br/>or their child?"]
  D --> E["Is it this year?<br/>Old years: only look"]
  E --> F["Yes"]
```

The server asks. The panel and the app only hide what would be refused.

---

## 1. Students log in with a code

**Built on 28/12/2026.** Since 30/12/2026 the code has 8 signs, such as `K7M4XPA2`, because it is there only once on the whole platform and nobody types a school any more. What stands below about 6 signs and wrong tries at one school is from before.

Each student has a random code such as `K7M4XP` and types only that, in the school's app. No ID, no password. The student ID stays on lists and cards, but nobody can log in with it any more.

**How it works**

| Who | What they do |
| --- | --- |
| Student | Types the code once in the school's app and stays logged in. Lost it: ask the class teacher or the office |
| Class teacher | On the page "Student codes": sees the codes of their own section, prints them as a list or as slips to cut out, and makes new ones |
| School office | The same for every class, and on the page of a student |
| Parent, other staff | See no codes, unless the school admin gives a staff member the right |

- The code uses 30 signs: capital letters without I, L, O and S, and the digits 2 to 9. Small letters, spaces and hyphens are accepted when typing.
- It is unique within the school. The app knows its school. A code that was replaced is never given again in that school, because an old slip would open the wrong account.
- It stays the same from year to year. **New code** makes the old one useless and logs out every phone of that student at once. **New codes for the class** does the same for everybody in it. Nothing changes by itself in April: that would log out every child in the busiest month.
- When a code is used on a phone it was not used on before, the parents get a message in the app, in Hindi and English: which child, when, and what kind of phone. The first phone counts too, because somebody else could have been first. After a new code every phone is new again.
- Students have no first password, no "forgot password" and no two-step login. They cannot log in on the web panel, where there was nothing for them.
- A student who leaves cannot log in. One who comes back has the same code.

**Where it stands**

- **Data:** migration 0007 with `student_codes` and `student_code_phones`. A code is stored encrypted with `DATA_KEY`, so that the school can read it, and a second time as a keyed hash, to find it at login. A plain hash would not be enough: all codes of 6 signs can be tried against it in seconds. Students have no password in the database.
- **Server:** the codes are in `codes.rs`, the login in `auth.rs`. The command `migrate` logs out the students who are there already, takes their passwords away and gives each a code.
- **Right:** "See and renew student codes". Admin for the school, class teacher for the own section. The rights to change students, give passwords, change classes and move students up need it too, because each of them can lead to a code.
- **Excel:** no student password any more. An old file that still has the column is accepted, and the column ignored. The sheet that comes back has the code in its place.
- **App:** on the login page "Student" with one field and "Parent or staff" with two.

**Safety**

1. **Guessing.** A code names nobody, so tries are counted for the whole school and for the address. After 100 wrong codes in an hour at one school, or 20 from one address, the login asks for the **student ID too**. Real children still get in, a guesser starts again from nothing, and the office sees a warning. It ends by itself an hour after the tries stop. A stranger can bring a school into this state, so the slips carry the student ID as well.
2. What is left: somebody who tries 100 wrong codes every hour, all year long, would find about one code of a school with 1,000 students. The parents get a message at the first login.
3. The limit also holds when many tries arrive at the same moment.
4. Whoever sees a code can log in as that child. So a student login shows little: homework, timetable, notices, own marks. It never shows fees, address, details of the parents, the live bus or the driver's phone number. Only parents see those.
5. One code can be used on 5 new phones a day. So nobody who has a code can flood the parents with messages.
6. Every look-up and every new code stands in the activity log, never the code itself.
7. A code never opens a parent's login.

**Done when** (each has a test in `tests/api.rs`)

- A student gets in with the code, and not with ID and password.
- 1,000 wrong codes sent at the same moment do not pass the limit by more than a handful, and a real student still gets in with code and ID.
- A class teacher sees the codes of 5-A and is refused for 5-B. Each look-up stands in the log.
- After "New code", the old code and the old phone are both out.
- The first login on each phone sends the parents one message, the next login on the same phone none.

---

## 2. Parents and staff as today, parents linked to students

**Built on 28/12/2026.** Parents and staff keep ID and password. The office sees which login shows which child, and can add a second parent, join and separate families, remove a parent, and says yes or no to each match before an upload is saved.

**How it works**

| Who | What they do |
| --- | --- |
| Parent | Logs in with an ID and a password. One login shows all linked children. Father and mother can have a login each |
| Student | Is linked to one or more parents. Cannot link anybody |
| School admin | On the page of a student, under "Parents": adds, joins, separates and removes, each with a reason. Chooses the first contact |
| Teacher or driver whose child studies here | One login for work and child |

- **Second parent:** first look whether this person is here already. If not, they get a login of their own, such as `P1001-2`. P + student ID is for the first contact.
- **Join:** one person has two logins. The office picks the one that stays. All children and messages go there, the other is closed for good, and its ID opens the one that stays. A login of somebody who works here is never closed.
- **Separate:** two families were joined by mistake. The office ticks the children who belong to somebody else. They go to a login of their own parent. The old login is logged out at once **and gets a new password**, because until then both families knew the old one.
- **Remove:** the parent stops seeing the child at once and is logged out. Messages about a new phone of that child go too. Messages that the office wrote stay, because nothing in them says which child they are about. The last parent of a child cannot be removed: first add the right one.
- **First contact:** changes who logs in with P + student ID, and nothing about who sees what.
- **Upload:** before saving, the panel shows every match: the same name and phone at more than one child, or at somebody who is here. The office answers each: this person, one new login for all, or different people. Nothing is chosen beforehand, and nothing is saved while an answer is missing.
- **By hand:** the same question when a new student has a parent who is here.
- **The parent asks, the office decides.** Nobody can link themselves to a child.

**Where it stands**

- **Data:** migration 0008. No new table. A message about a child knows which child, and a login knows whether the office blocked it by hand. The reason stands in the activity log.
- **Server:** `parents.rs`, the matches in `import.rs`.
- **IDs:** since 30/12/2026 parents log in with a number that never changes, and this ID is only a name in the lists. A login called P + a student ID always belongs to a parent of that student. When that link ends, the login gets another ID. A school may have student IDs such as `1001-2`; then `P1001-2` is kept for that child's parent.
- **Right:** "Link parents and children", at the start only for the school admin.
- **Excel:** three optional columns for a second parent: name, relation, phone. An old file without them is accepted.
- **App:** nothing new, it already shows several children.

**Safety**

1. A wrong link shows one family another family's child. So every new link names both sides and waits for the office's yes. If the children of a login have changed since the office looked, nothing is saved.
2. Ending a link works on the very next request.
3. One parent never sees the other parent's phone, address or login.
4. A login that the office has blocked stays blocked when a child is linked to it. It opens only by hand.
5. Nobody can link or change the login of somebody with more rights than their own.
6. When parents live apart, the school decides who is linked. What proof it needs is a question for a lawyer, see [LEGAL_TO_CONFIRM.md](LEGAL_TO_CONFIRM.md), number 11.

**Done when** (each has a test in `tests/api.rs`)

- Father and mother of one child both log in, each with their own password.
- Two families joined by mistake are separated, and each sees only its own child, also with the old ID and the old password.
- A staff member sees their work and their child with one login.
- Every change of a link stands in the log with its reason.

---

## 3. Open as another user

**What it does.** Somebody in the office sees the system exactly as a parent, student or colleague sees it, to help them: "my child's marks are missing". Without asking for their password or code.

**Step 7 is implemented on `open-as`.** Merge and manual screen review are pending. The owner approved the four access decisions listed below.

This is the most sensitive part of the redesign, because one person acts under the name of another, with children's data. The feature requires its own permission.

**Who may do it, and as whom**

| Who | May open as |
| --- | --- |
| School admin | Every student, parent, teacher, driver and accountant of the school |
| Staff with the permission "open as", given by the school admin to a person by name | Students and parents, and staff with fewer rights than their own |
| Teacher with the permission | Students of their own section. Not parents, because a parent may have children in other classes |
| Parents, students | Never. You said "any user with permission". I read that as any staff member, because a parent or student has no work that needs it |
| You as Super Admin | Not in the first version, see below |

Nobody can open: a school admin, the principal, themselves, a blocked login, or a user of another school. Nobody can open a second person from inside the first.

**Opening never shows more than the opener's own rights.** An office helper without rights for fees sees no fees when opening a parent.

**How it works**

1. On the person's page press "Open as", write a reason, and type your own password again. Whoever has this permission must have two-step login switched on.
2. A bar stays on top of every page: "You see the school as Asha Kumari (1001). Stop."
3. It ends after 15 minutes, on Stop, or at once when either login is blocked or the permission is taken away. For longer, start again with a new reason.

**Only looking, nothing else.** The first version changes nothing in the other person's name. Later single actions can be opened one by one. These stay closed forever:

- password, student code, two-step login, language and phone of the other person
- seeing any student code
- payments, autopay, refunds
- consent, and requests to export or delete data
- answers in complaints and chats, messages sent in their name
- marking messages as read
- entering, checking or publishing marks, and leave requests
- starting a bus or sending its place

**How it is recorded**

- Start, end, reason, device, each page that was opened and each action that was refused.
- The activity log always names both: "Ravi Sharma (T12), as Asha Kumari (1001)". It never looks as if Asha did it.
- The person is told by a message in the app: who, when, how long and why. For a student the parents are told.
- Admin and principal see a list of all openings. The opener cannot change or delete it.

**Preview coverage.** The school panel opens a staff preview from the staff profile and shows the available classes, calendar and timetable. On the phone, staff can find eligible student, parent and staff logins. The phone preview includes permitted attendance, homework, exam schedules, class tests and report cards, plus classes, calendar and timetable. Staff who still need to set their first password cannot be previewed. A student must have a parent login that can receive the notice.

The server allows only the listed GET routes, with both users' access checked on every request. The preview keeps its own in-memory token and clears the view at Stop or expiry. The school admin and principal can see preview history in the school panel, and the activity log records both people.

**What has to change**

- **Data:** a table `open_as_sessions`: who, as whom, reason, start, planned end, real end. In `audit_logs` two new columns: the person who was opened, and the session.
- **Server:** its own kind of token, as the Super Admin already has, for 15 minutes and without a refresh token. All routes refuse it, except the ones marked as safe to look at. A new route is therefore closed until somebody opens it on purpose. Each request checks both logins again.
- **App:** needed for parents and students, because their screens exist only in the phone app. Staff log in as themselves, find the person and open. The opened login is never saved on the phone, and the alerts in the background stay those of the staff member.
- **Panel:** needed for opening as office staff.

**You as the platform owner.** Super Admin is kept fully apart from the schools today, and that is a strong promise to give them. Proposal: leave it so in the first version. When you need it for support, a school admin allows it for some hours, sees it in their own log, and can stop it.

**Done when**

- A test calls every route with an "open as" token. Only the listed ones answer, and none of them changes anything.
- A staff member with the permission cannot open the admin, the principal, or somebody of another school.
- Taking the permission away ends a running session on the next request.
- The log names both people, and the opened person has the message.

---

## 4. Permissions as switches

**Built on 28/12/2026.** Until then a role decided everything, and the roles stood in the code. Now each right is a switch with a name. A role is a set of switches. The school admin can change the set of a role, and give one person more or less, with a last day if wanted.

Two kinds of switches are easy to mix up:

| | Module (change 5) | Permission (change 4) |
| --- | --- | --- |
| Question | Does this **school** have the gradebook? | May this **person** enter marks? |
| Who switches | You, by plan or as an extra | The school admin |
| Both are needed | A permission for a module that is off does nothing | |

**The switches, and what each role has at the start.** Admin, principal, accountant and driver can do exactly what they could before. Only teachers get something new.

| Permission | School admin | Principal | Accountant | Teacher |
| --- | --- | --- | --- | --- |
| See students | all | all | all | sections they teach |
| See parents' phone numbers | all | all | all | own section, as class teacher |
| See address, blood group and government numbers | all | all | all | |
| Add and change students | yes | | | |
| See staff | yes | yes | yes | |
| Add and change staff | yes | | | |
| Give new passwords, block logins | yes | | | |
| See classes and numbers of the school | yes | yes | yes | |
| Change classes, subjects and teachers | yes | | | |
| Move students up, start a new year | yes | | | |
| Send notifications | yes | | | |
| See buses | yes | yes | yes | |
| Add and change buses | yes | | | |
| See the activity log | yes | yes | | |
| Change permissions | always, and nobody else | | | |

The right for student codes came with step 3: admin for the school, class teacher for the own section. The one for parent links came with step 4: admin only. The three for attendance came with it, see [ATTENDANCE.md](ATTENDANCE.md#rights-and-module), and so did the two for staff attendance, see [STAFF_ATTENDANCE.md](STAFF_ATTENDANCE.md#rights-and-module), and the two for staff leave, see [STAFF_LEAVE.md](STAFF_LEAVE.md#rights-and-module). The rights for gradebook, report cards, old years and "open as" are added by the step that builds them, because each one needs code that checks it.

The three for payroll came with it, see [PAYROLL.md](PAYROLL.md#rights-and-module): admin all, accountant two of them, principal none. "Give new passwords, block logins" now needs "See salaries" too. Whoever had been given it without that one cannot use it until the school decides.

**How it works**

- **Class teacher and subject teacher are not roles.** They come from "who teaches what" in the school set-up, for each year. Change the teacher of 5-A, and the access moves with it, on the next request.
- The three rights about students can be given for the own class, for all classes somebody teaches, or for the whole school. All others are yes or no.
- **One person:** a right set for a person replaces what the role says for it, up or down. After the last day the role decides again.
- **Some rights need others.** Changing a student needs seeing everything about them, because the form writes every field back. Without the needed ones the right does nothing, and the page says so.
- **Parents and students** always see only their own. They have no switches, and no staff right can be given to them. A teacher whose child studies here sees the child as a parent, and their classes as a teacher. Neither makes the other wider.
- **Drivers** keep what they have: their own trips. **Other staff**, such as helpers and guards, have no rights at the start. A single person of both can be given one.
- **Own roles** such as "Receptionist" come later. The tables are ready: `access_roles` has a name for them, and what is new then is only who has such a role.

**Where it stands**

- **Data:** `access_roles`, `access_role_permissions` and `user_permissions` hold only what a school has changed. The start values stand in the code (`rights.rs`), so a new right has a value in every school at once. Migration 0005, because the branch `photos-in-s3` uses 0004.
- **Server:** each route names a permission in `lib.rs`. One function (`Auth::sections`) says for which sections of a year a person has a right, and every list uses it. `/me` tells the panel and the app what to show.
- **Panel:** the page "Rights", and the rights of one person on their staff page. "Who has this?" stands at each right. A teacher finds their students in the panel.
- **App:** what the office sees follows the rights. A page with the classes of a teacher is not in the app yet.

**Safety**

1. Only a school admin changes permissions, and needs two-step login for it. An admin's own rights cannot be made smaller. Giving roles to staff works without two-step login, as before.
2. Whoever may give new passwords, block logins or change staff cannot do it to somebody with more rights, and cannot add staff with more rights, by hand or by Excel. Otherwise one right would open all others.
3. There is always at least one active school admin who is not leaving, also when two admins remove each other at the same moment.
4. Every change is in the log, before and after. It works on the next request.
5. Phone numbers, addresses and government numbers that somebody may not see are never sent to the panel, not only hidden there.

**Done when** (each has a test in `tests/api.rs`)

- The test list names a permission for each route, checks each start role against it, and checks that a person with only one right opens only its routes.
- After the change, all seven roles can do exactly what they could before.
- A teacher sees 5-A and is refused 5-B, also with the address typed by hand.
- A right with an end date is gone on the next day without anybody doing something.

---

## 5. Modules by plan

**Built on 28/12/2026.** Until then every school had everything. Now the app is cut into modules. Your plans say which modules a school gets. You can also give one school a module outside its plan, or take one away.

**How it works**

| Who | What they do |
| --- | --- |
| You | On the page "Plans": make plans, choose their groups and parts and the number of students. At a school, "Plan": put it on a plan, or give or take a group or one part for that school, with a last day and a reason, such as "buses free for 3 months" |
| School admin | Sees the plan and what is included on the page "Plan". Can hide a whole group or one part the school does not want. Cannot switch on one it does not have |
| Everybody else | Sees only what is on. No locked buttons, no advertising to parents |

**Two levels.** A module is a group, such as LMS, or a part of a group, such as its timetable. A plan can have a whole group, or only some parts of it. A whole group also gets the parts that are added to it later.

**Who wins, for each part, in this order:**

1. The base is always on.
2. What you have set for this school and this part, while its date is valid.
3. What you have set for this school and its whole group, while its date is valid.
4. The plan of the school: the part, or its whole group.
5. Otherwise off.

So you can take LMS away from a school and still leave it the timetable, or give it all of Transport without one part. A part that the school hides, itself or with its whole group, is off too, whatever the plan says. A part that is not built yet is never on. In a plan it can already be named, and the pages say "Not built yet".

**The groups.** You said yes to them on 28/12/2026. Names and prices of the plans are yours:

| Group | Parts that are built | Parts that come later | Meant for |
| --- | --- | --- | --- |
| Base | Students, staff, classes, years, logins, permissions, student codes, parent links, activity log, receiving messages | - | Always on, cannot be switched off |
| Everyday | Attendance, notifications, calendar with holidays | - | In every plan. You can still take a part away from one school |
| LMS | Timetable, assignments (`homework` in the code) | Exams and report cards, study content | Higher plan or extra |
| Transport | Live bus | Stops and alerts | Higher plan or extra |
| Fees | - | Fee records, receipts, online payment | Higher plan or extra |
| Admissions | - | Enquiries, admission forms, applicant to student | Higher plan or extra |
| Staff | Staff attendance, staff leave, payroll | | Higher plan or extra |

- **Leave of a student** comes with attendance. Leave of the staff is a part of the group Staff.
- **Substitute teachers** are no part of their own: they need Staff leave and Timetable.
- **The calendar** was part of the notices before. Now a school can hide one and keep the other.
- **Receiving messages is part of the base.** The app also tells a person about their own account there, such as the message about a new phone that comes with step 3. Only sending is the module.
- **An app with the school's own name** is not a module, because nothing in the program is switched by it. It stays an extra you sell.
- **To begin with there is one plan, "Everything"**, and every school is on it, also each new one. So no school loses anything until you decide it.

**Study and books.** You asked for NCERT and CBSE books in the study extra. NCERT wrote in [April 2024](https://studycafe.in/wp-content/uploads/2024/04/NCERT-PRESS-RELEASE.pdf) that it acts against those who publish its textbooks for sale without permission. Proposal: link to the books on NCERT's own site for free, sell only your own content, and put books into the app only with written permission. See [LEGAL_TO_CONFIRM.md](LEGAL_TO_CONFIRM.md), number 12.

**When a module goes off**

- Nothing is deleted. Switched on again, everything is there.
- The office can still look at old messages and bus trips, but add nothing new and see no live bus. Families and drivers see nothing of it.
- A driver who is on the road can only end the trip. The phone does it by itself with the next place it sends.
- Report cards that were already published will stay visible for families (step 6).

**When a school stops paying: not built.** Bills, days of grace and read-only panels come with the money part, phase 6. The proposal in [RESOURCES.md](RESOURCES.md) holds: parents and children never lose access because of an unpaid bill.

**Where it stands**

- **Data:** migration 0013 makes the two levels out of the first modules: homework and timetable became two parts, the calendar left the notices, and buses became the group Transport. Migration 0006 with `plan_features` (plan and module) and `school_hidden_features`. `school_features` has got an end date, a reason, and who set it. Prices may stay empty until you decide them.
- **Server:** the modules stand in `modules.rs`. Each route names its module, or the two it needs, in `lib.rs`, next to its permission, and one function decides for all.
- **Super Admin:** the page "Plans", and "Plan" at each school. What you change also stands in the school's own log.
- **Panel and app:** menus and tiles follow `/me`.

**Safety and fairness**

1. The server refuses a module that is off, not only the screen.
2. A plan that schools already use is not changed. Make a new one, and move schools over. The agreed price of a school does not change with it.
3. At the student limit of a plan you and the school get a warning. No child is refused.
4. If the check itself fails, the answer is an error, never free access.
5. Before you move a school, the page says what it loses and gets.

**Done when** (each has a test in `tests/api.rs`)

- For each part, a test school without it is refused on every route of it.
- Every mix of plan, group and part has its test, also with switches that end on different days.
- "Outside the plan", "taken away", "ends on this day" and "plan changed" each have a test.
- A module switched off and on again has all its data.
- Schools that are there before the migration keep everything (in `scripts/test.sh`).

---

## 6. A gradebook for each class

**What it does.** Each class has one gradebook for each school year. All exams, subjects and marks of that class and year are in it.

**How class, section and subject fit together**

```mermaid
flowchart TD
  G["Gradebook<br/>Class 5, 2026-27<br/>grade scale, exams, highest marks"] --> A["Page 5-A<br/>class teacher: Ravi"]
  G --> B["Page 5-B<br/>class teacher: Meena"]
  A --> M["Sheet Maths<br/>entered by the Maths teacher of 5-A"]
  A --> H["Sheet Hindi"]
  B --> M2["Sheet Maths<br/>entered by the Maths teacher of 5-B"]
```

- **The class** has the rules: subjects, exams, highest and passing marks, how much each exam counts, and the grade scale. So 5-A and 5-B are measured the same way, while Nursery can have only grades.
- **The section** is a page in it, with its own students and class teacher.
- **The subject** is a sheet on that page, filled in by its teacher.

**How it works**

| Who | What they do |
| --- | --- |
| School admin | Sets up the gradebook of a class, or copies the one of last year or of another class |
| Subject teacher | Enters marks for their own subject and section, on the panel or from Excel, and hands the sheet in |
| Class teacher | Sees the whole page of the section, sees what is missing, checks and locks |
| Principal | Sees all gradebooks, can check and lock too |
| Parent, student | Never see the gradebook. They see the report card after it is published |

A sheet goes from **open** to **handed in** to **locked**. After that a mark changes only with a reason, and the log keeps the old and the new one.

**What exists today.** Tables only: `exams` (for the whole school), `exam_subjects` (for each class), `marks` (for each student and year), `grade_scales` and `grade_bands`. No code, no screens. It was in phase 7. What the tables cannot do yet:

| Missing | Why it matters |
| --- | --- |
| Subjects of a class | Only "who teaches what" hints at them |
| Subjects of a student | In classes 11 and 12, Maths and Biology students sit in one section |
| Grade scale for each class | It hangs on the exam, so Nursery and class 10 would share one |
| Parts of a subject | Such as written 80 and internal 20, or practical |
| How much an exam counts | Needed for a result of the whole year |
| Subjects with a grade and no marks | Such as art |
| "Excused" beside "absent" | A sick child is not a zero |

**What has to change**

- **Data:** `gradebooks` (one per class and year, with scale and rules, and the class name as it was that year), `gradebook_sheets` (section, subject, exam, state), `class_subjects` and `student_subjects`. `exams`, `exam_subjects` and `marks` get the missing columns. No code uses these tables yet, so they are easy to change now.
- **Server:** marks count only when the subject belongs to the class and to the student. Excel through `import.rs` as always: every row checked, errors with the row number.
- **Panel:** set up a gradebook, enter marks in a table with the keyboard, what is still missing.
- **App:** later. Marks are easier on a computer. Teachers with only a phone can use the panel in its browser.

**Special cases**

- **A child changes the section:** the marks go along, they hang on the child's year.
- **A child changes the class in the middle of the year:** the old marks stay visible, and the office decides whether they count.
- **A child comes late:** exams before that day are "excused", not zero.
- **Failing:** the result can suggest "stays in the class", the office decides, as today. A new choice "result awaited" lets the new year start before a compartment exam.

**Earlier years.** When the new year starts, the gradebooks of the old one are closed: everybody with the right can look, nobody can write, and the server refuses too. A mistake found later is corrected by the school admin with a reason.

**Done when**

- 5 and 6 have different subjects and scales, and 5-A and 5-B the same.
- The Maths teacher of 5-A cannot enter Hindi, and cannot enter 5-B.
- Two teachers save at the same moment and no mark is lost.
- A gradebook of an old year refuses every change, except a correction with a reason.

---

## 7. A report card for each student

**What it does.** Each student has a report card for each school year, made from the gradebook, with the terms and the final result. It stays for good, also after the child has moved up.

**From gradebook to report card**

1. All sheets of the section are locked. The panel lists what is missing.
2. The class teacher adds a remark for each child.
3. The office looks at a preview and publishes the section or the whole class. The parents get a message.
4. What is published is a **copy**. A later change in the gradebook, a new class name or a new logo does not alter it.
5. A mistake: correct it with a reason and publish again. The new card says "corrected on", and the old version is kept for the office.

**How it works**

| Who | What they see |
| --- | --- |
| Student | Own published results |
| Parent | The full report card of each linked child, all years |
| Class teacher | The cards of their section, before and after publishing |
| School admin, principal | All, and they publish |

**What is on it.** School, student, class, section, roll number, subjects with marks and grades, total, percent, result, remark, signatures. Rank in class: off at the start. Attendance: from [the registers](ATTENDANCE.md), which are built. Hindi or English. Whether the form is valid is number 8 in [LEGAL_TO_CONFIRM.md](LEGAL_TO_CONFIRM.md).

**What exists today.** `published_results` holds a fixed copy for each exam and student, with a place for a PDF. `report_card_templates` holds the layout. No code. Missing: a card over several exams of a year, and old versions, because there is one row for each exam and publishing again would overwrite it.

**What has to change**

- **Data:** `published_results` becomes `report_cards`: student and year, term or final, version, the fixed copy with all names as printed, remark, who published and when, why corrected.
- **Server:** the rule of the present plan stays: families read only what is published, never `marks`.
- **Panel:** preview, publish, correct, print a whole section.
- **App:** the tile "Results" opens the card, with a choice of the year.
- **PDF:** the first version is a page that prints well. A PDF for each child needs the background work and the file storage, which are both unfinished (branch `photos-in-s3`). The logo comes from the same branch.

**Safety**

1. Nothing is visible before publishing, not even that something is ready.
2. Only the child's own login and linked parents see it. A parent who is separated from a child (change 2) loses it at once.
3. A PDF is given out only after the same check, never through an open link.
4. When a child leaves, the logins are blocked today. Then the office prints old cards for the family.

**Done when**

- A parent sees the cards of two years, and a renamed class still has its old name on the old one.
- Changing a mark after publishing changes nothing for the parent until it is published again, and then both versions exist.
- A parent of another child is refused, also with the address typed by hand.

---

## Earlier years, for all changes

You asked for it, and the gradebook and report card need it, so it belongs in the base.

- A choice of the year on top of the panel, for the office and teachers. Old years carry a clear label, "2025-26, only looking".
- The server refuses changes in an old year. Today most routes simply take the current year.
- Teachers see the old years of the sections they taught then. Parents and students see their own results, not whole classes.
- A class that is renamed changes its name in old years too, today. The gradebook and report card keep their own copy of the name.

## What depends on what, and the order

```mermaid
flowchart TD
  S1["Step 1, built<br/>Permissions,<br/>only my classes (4)"] --> S2["Step 2, built<br/>Modules by plan (5)"]
  S2 --> S3["Step 3, built<br/>Student codes (1)"]
  S2 --> S4["Step 4, built<br/>Parent links (2)"]
  S2 --> S5["Step 5<br/>Earlier years, subjects of class<br/>and student, gradebook (6)"]
  S5 --> S6["Step 6<br/>Report card (7)"]
  S3 --> S7["Step 7, last<br/>Open as (3)"]
  S4 --> S7
  S6 --> S7
  P["Photos and files,<br/>background work"] -.->|"PDF and logo only"| S6
```

| Step | Why here |
| --- | --- |
| 1. Permissions | Every route is touched once. Done later, everything built before it is touched twice |
| 2. Modules by plan | Stands next to the permission at each route |
| 3. Student codes | Class teachers may look up only their own section, which needs step 1. Do it before a real school starts, so that nobody has to change over |
| 4. Parent links | Also before a real school starts, because it is about children's data |
| 5. Gradebook, with earlier years and subjects | Years and subjects are from phase 2, brought forward, because the gradebook stands on them. It needs "only my classes" too |
| 6. Report card | Made from the gradebook, and shown to the linked parents |
| 7. Open as | Last, as you decided. It needs the permissions, the correct links, a log with two names, and has to be safe on every screen, so the screens come first |

Each step is a pull request of its own, with its tests, that you check. Migrations: the branch `photos-in-s3` already uses number 0004, so step 1 took 0005, step 2 took 0006, step 3 took 0007 and step 4 took 0008. That branch does not touch the same tables, and either may be merged first.

**What moves:** marks and report cards were in phase 7 and come forward. Complaints and meetings stay there. Subjects of a class stay in phase 2, as you decided, and that part of phase 2 is built before the gradebook. Plans were open in phase 2 and are now here, without the prices.

**Not in this redesign:** attendance (built apart, see [ATTENDANCE.md](ATTENDANCE.md)), homework, fees and online payment, study content, one login for a group of schools, invitations by link.

## Answers to the open decisions

On 28/12/2026 you said to start, with the recommendations below. The owner confirmed decisions 4 through 7 before step 7 started.

| # | Question | Answer |
| --- | --- | --- |
| 1 | Code with 6 signs, or 8? | 6, together with the rule that the student ID is asked too after many wrong tries |
| 2 | Who may look up codes? | The office for all, class teachers for their own section. "Support" is the school's office, not your own team. The parents get a message when a code is used on a new phone |
| 3 | What does a student login not show? | Fees, address, parents' details, the live bus and the driver's phone. These only for parents |
| 4 | "Open as": only looking, or also acting? | Read-only |
| 5 | Can only staff get the "open as" permission, and never an admin or principal be opened? | Yes to both |
| 6 | Is the person told that somebody opened their login? | Yes, always. Notify the parents when the target is a student |
| 7 | May you as Super Admin open a user of a school? | School users only in the first version |
| 8 | May schools make their own roles, such as "Receptionist"? | Later. Ready-made roles first, with the database prepared, so that nothing has to be redone |
| 9 | Which modules are in every plan? | Base, attendance, notices and calendar. All other groups are for higher plans or extras |
| 10 | One gradebook for the class with a page for each section, or one for each section? | One for the class, so that all sections are measured the same way |
| 11 | Who may correct an old year? | Only the school admin, with a reason that goes into the log |
