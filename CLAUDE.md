# ProjectVidya

White-label school platform. `apps/api` Rust (Axum, SeaORM, MySQL), `apps/web` React panels, `apps/mobile` Expo app, one for all schools, or a school's own as a paid extra, `packages/shared` API types, login client and Hindi/English texts for web and app. Plan and phases: `docs/PLAN.md`. In work: `docs/PHASE_1_REDESIGN.md`, 7 steps, steps 1 (permissions), 2 (modules by plan), 3 (student codes) and 4 (parent links) are built. Attendance, from phase 4, is built too: `docs/ATTENDANCE.md`, the calendar with holidays: `docs/CALENDAR.md`, the timetable: `docs/TIMETABLE.md`, homework, which people see as "Assignments": `docs/ASSIGNMENTS.md`, staff attendance: `docs/STAFF_ATTENDANCE.md`, and staff leave with substitute teachers: `docs/STAFF_LEAVE.md`. Each next step, and what it marks as a proposal, needs the owner's yes before code. Ask the owner before a new phase, before changing the stack, and before deleting data.

Payroll, the third part of the group Staff, is built in a first version: `docs/PAYROLL.md`. Its rates and rules wait for an accountant: do not change one because it looks wrong, ask the owner.

## Commands
- `docker compose up`, on Windows `vidya.cmd`: everything, with only Docker installed. The owner works this way, so keep it working: scripts in `docker/`, no Linux commands for the owner. `npm run dev` is the same without Docker: MySQL 3310, API 8900, web 5173. `npm test`: every check. Run it before saying a phase is done.
- After changing a route or a response type: `npm run types`.

## Agents
The owner wants this by default for every task, without being asked: the strong model plans and checks, the cheapest model that can do a piece does it. This part is for the main session. An agent reading this does its own piece and starts no others.

- The main session (Opus) leads: understands the task, plans, splits it, writes the briefs, decides. It does not drive the phone, sweep through files or read long logs itself.
- A question, or a small edit where the file is already known: do it directly. Handing it over costs more than doing it.

| Work | Agent | Model, effort |
|---|---|---|
| Phone: install, open, tap, screenshot, log | `phone` | Haiku, low |
| Find code (instead of `Explore`), run `npm test`, read logs, spelled-out edits | `helper` | Haiku, medium |
| Write code from the plan, with its test | `builder` | Sonnet, medium |
| Decide and build a look: screen, motion, drawing | `designer` | Opus, high |
| Review, audit, find the cause of a hard bug | `reviewer` | Opus, high |

- Start `builder` with `effort: "high"` for login, `crypto.rs`, `SchoolDb`, rights, migrations, import and anything with money.
- A brief has: the goal, the files with lines, what is decided, what "done" means, which check to run. The agent knows nothing of this conversation.
- Agents at the same time only when they share no files. Only one uses the phone.
- `reviewer` once, after the pieces are together, for every change to the server, login, rights, data or the bus, and for anything big. Not for texts, colours or one-line changes. Real findings go back to `builder`.
- Look at the diff or the test result before telling the owner it is done. An agent's report is not proof.

When a piece fails (its check still fails, or `reviewer` finds the same problem again), start it again one step higher, with the exact error and what was tried. Never the same step twice:
1. `helper` or `phone`: `model: "sonnet"`. If the phone is not connected or locked, ask the owner instead.
2. `builder`: `effort: "xhigh"`, then `model: "opus"` with `effort: "high"`.
3. `designer` or `reviewer`: `effort: "xhigh"`.
4. Still failing: stop and tell the owner what is known. The only bigger model is `fable`. It needs paid usage credits, which were off on 27/12/2026, so use it only when the owner says yes.

A wrong plan is not a weak model: if the report says the plan does not fit, plan again first.

## Rules for the server
- Handlers get school data only through `Auth.db` (`SchoolDb`), which adds `school_id` to everything. Never take a school from a body, query or header.
- Never open a second connection or wait for something slow while `Auth.db` is open: use `a.away(...)`.
- A new table: `school_id`, primary key `(school_id, id)`, links as `(school_id, x_id)`, its model through `table!` in `models.rs`. Migrations are plain SQL in `apps/api/migrations`; never edit one that has run in production.
- A new route: put it under its permission in `lib.rs` and add it to `RIGHTS` in `tests/api.rs`, or the test fails.
- Rights (`rights.rs`): ask for a permission, never for a role. Whatever shows students goes through `a.sections(permission, year)`, so that a teacher gets only their own sections. Whatever lets somebody act on another login calls `a.must_cover` first. A new permission needs a start value for each role, its `needs`, and a name and line in `rights` of both language files.
- Modules (`modules.rs`): a group, such as LMS, or a part of one. Routes, rights and `/me` name only parts; plans, the switches of a school and what it hides name both. For one school the part's own switch decides, else that of its group, else the plan; hiding either takes the part away. `packages/shared/src/groups.ts` repeats this for its previews: change both together. Everyday is in every plan and never stored. A new part: `group()`, icon, `name`, `line` and `off` in both language files. A part that gets a new name needs a migration for the three tables with `feature`. A route that belongs to a part goes into `part_of` in `lib.rs`, and into the fourth column of `RIGHTS`. A route that needs two parts goes into `part_of_both`. `past_of` is for the one route that shows what is left when the part is off. A part gets its first route: add it to `built()`. Receiving messages belongs to no module. Migrate only with the old server stopped, and never put an older server under a newer app or panel.
- Attendance (`attendance.rs`): a register is one section on one day. Its version is the newest row in `attendance_syncs`; whoever saves says which version they saw, and `client_id` makes a second try count once. Save under `shared_year`, then the lock on the section. A day counts when it was marked, whatever the calendar says: never fill in days. Only "absent" tells the parents, through `notify::tell`, in the same transaction.
- Calendar (`calendar.rs`, module Calendar; telling people about an entry needs Notices too): `Calendar::closed` is the one place that says whether a class has school on a day. An extra school day goes before a holiday, that before the weekly days off. An entry without rows in `calendar_entry_classes` is for the whole school. Marks win: only a day without marks can be closed. With the module off nothing is ever closed. Whoever changes an entry takes `shared_year`, then `locked_admins`. A test that marks attendance opens every day first (`open_every_day`), because today can be a Sunday.
- Timetable (`timetable.rs`, module Timetable): the teacher of a lesson is always named for that subject in that section and year in `teacher_assignments`. So whoever changes that table calls `timetable::fit_teachers` in the same transaction. It gives no rights. Whoever writes periods or lessons takes `locked_year`, so that nobody ends in two rooms; `uq_timetable_teacher` is only the last guard. Both saves send back the version they were loaded with.
- Homework (`homework.rs`, module Assignments): "Assignments" in every text for people, `homework` in the code. `a.subjects(permission, year)` is the one place that says for which subject in which section somebody may do something. Whoever changes, checks or takes back one goes through `Held::take`. A family gets the check and remark of its own child and nothing about others. A message goes only when the teacher ticks it. A change sends back the `version` it was loaded with.
- Who works here (`staff.rs`): `staff_members` has one row for everybody with a staff role, made in the same transaction as the first one. After `left_on` the staff roles stay stored and stop counting, and nothing runs at night. So ask `roles_now` or `roles_today` who works here, never `user_roles` or `roles_of`, which also know those who have left. `must_cover` counts them on purpose: they can come back.
- Staff attendance (`staff_attendance.rs`, module StaffAttendance): one register for the whole school and day, its version is the newest row in `staff_attendance_saves`. A save takes `shared_year`, then the rows of `staff_members`, then the logins; whoever changes somebody of the staff takes the last two in the same order. Every write asks `may_change` first: payroll will lock its months there. A closed day can be marked, and nobody gets a message about a mark. What a mark is worth beside approved leave says only `counted`.
- Staff leave (`staff_leave.rs`, module StaffLeave): `with_days` is the one place that says which days a leave takes. Never store that number: a holiday entered later gives the day back, and a day marked as here is no leave. Attendance and payroll read approved leave through `approved` or `leave_on`, also when the module is off. Whoever changes a leave takes `shared_year`, then `held_staff`, then the logins, and asks `not_about_oneself`. Reason, kind and note never go into the log, and reason and kind never into a message.
- Substitutes (`substitutes.rs`, needs StaffLeave and Timetable): a row counts only while `needed` says so. Whoever changes what that depends on (leave, staff marks, last working day, roles or block of a login, calendar, timetable, who teaches what) calls `substitutes::tidy` in the same transaction. It sends messages, so hold the logins of `covering` before the first write that names a login. It gives no rights, and families never see it.
- What a login shows about its own person, `ManageLogins` needs the right to see too (`needs` in `rights.rs`): whoever gives a new password can read it.
- Payroll (`payroll.rs`, `payroll_month.rs`, `salaries.rs`, module Payroll): `pay.rs` is the arithmetic, without database, clock and rates. An open month has no row: `work_out` does it fresh each time. Approving works it out once more and compares `version`, so whatever changes a payslip has to be in there. What is approved changes only through `reopen_run`. Money is `Decimal`, never a float.
- Payroll takes `locked_staff` first, then the runs, and the logins last. Whoever changes what a paid day depends on asks first: `may_change` for marks and leave, `joining_is_paid` for the joining date, `last_day_changes` for the last day. Days that no run pays by itself are told by `left_out` and `after_last`: never let one get lost, never pay one twice.
- The rates of the law stand only in `payroll_rules`, with source and date, and a run keeps the ids it used. Never write a rate into the code, never change or delete a row that a run has used. A school reads them only through `SchoolDb::payroll_rules`. A new number in a rule needs an end in `makes_sense`: a slip of the finger would stop payroll for all schools.
- Neither the log nor a message ever has an amount, a number of the PF or ESI office, or the note of an advance.
- Rows that are held by `id` go through `db::held_in_order`: ORDER BY alone does not say in which order MySQL locks them, and two who hold the same logins would block each other.
- A route that takes a file goes into the group `files` in `lib.rs`, which has its own limits.
- Errors are codes. Each code needs a text in `packages/shared/src/en.json` and `hi.json`; a test checks it.
- Never log passwords, tokens, codes or ID numbers. Never store Aadhaar numbers.
- Excel files go through `import.rs`: a column list, a template to download, every row checked, errors with the Excel row number.
- How a school looks (`look.rs`): logo and colour are public, before login. The logo is a small PNG in `school_logos`; its fingerprint in `school_branding.logo_key` is part of its address, so phones keep it until it changes. White must be readable on the colour, the same rule as in `app.config.ts`.
- One person typed by hand (`byhand.rs`) goes through the same checks as an Excel row; put a new rule into `import.rs` only. Class names are compared with `class_key`: "Class 5" is "5".
- Whatever writes into the current year takes `locked_year` first, or it lands in the old year while a new one is started.
- The activity log says which field changed, never phone, address, email, birth date or government IDs.
- ID, code and phone columns are `ascii`. MySQL fails when they are compared with Hindi text, so check `is_ascii()` first, as `find_login` does.
- Lists have pages, 100 rows at most. Filters and orders on big tables need an index.
- Random first passwords get a light hash on purpose (`FirstPassword` in `crypto.rs`). Typed ones always get the full one.

## Rules for the web
- The panels keep their own look: white, black, solid saffron `#CC4A00` with white text. Light only, no pale tints.
- Every screen: loading, empty, error, offline. All texts from `packages/shared/src/en.json` and `hi.json`.
- Reuse `src/common` (DataTable, Field, Load, Empty, NewPasswords). `src/components/ui` is shadcn.
- Dates DD/MM/YYYY in Asia/Kolkata, stored in UTC. Numbers and ₹ in `en-IN`.

## Rules for the app
- The shared app is `apps/mobile/schools/vidya`, whose `code` is null: people type the school code once, and `src/school.ts` keeps what the server says about that school (name, logo, colour). `useSchool`, `SchoolIcon` and `SchoolMark` are the only way to them. A school's own app has everything built in and never asks: what is its own is only in `apps/mobile/schools/<slug>/`, imported as `@school/...` only in `src/school.ts` and `src/SchoolIcon.tsx`. `SCHOOL` picks the folder at build time, without it the shared app is built. `npm run new-app` makes the folder, `app.config.ts` checks it. Never write a school's name, code or colour into the code.
- Parts are in `src/ui.tsx`, screens in `src/app`. Colours come from `c`, never written into a screen. Every page has `src/TopBar.tsx`: back (not on home), side menu, messages, own account. The owner does not want a bar at the bottom, and no school name in the top line: it stands in the side menu. A new page gets a line in `pages` there.
- Look, chosen by the owner: white page, black glass buttons (`black`), round corners, Poppins, no other colour except the drawings below. Only the icon (`SchoolIcon`, also in the login and the side menu) and the splash use the school's colour. On top is a living sky that follows the clock (`src/sky-shader.ts`): from 6 am to 6 pm one plain sky blue, a small sun with single rays that grow and shrink, clouds like icons going both ways; space at night. It must stay cheap: `opaque`, 20 pictures a second. Look at it on the phone: its chip gets `exp(-max(...))` wrong.
- Home, in the owner's order: `src/Thought.tsx` (one good thought a day, running left to right, no heading; texts in `thoughts` of both language files, same length), then the tiles in `parts` of `src/app/index.tsx`, most important first. Give a tile its `to` when its page is built; until then it says "Soon". The thought stands in a black glass pill and scrolls with the page.
- `Screen` in `src/ui.tsx`: greeting and name (Amita) stand in the sky only on home (`hello`). Every other page opens with the white page right under the buttons and its `title` inside. Scrolling up covers the whole top, buttons too; scrolling back shows them again.
- Login: a small glass drawer that rises with the keyboard. On top the choice "Student" or "Parent or staff", under it only the code, or only User ID and Password.
- The cards on the home screen have small realistic drawings, our own (`src/icons`, 44 dp). The owner wants them small, professional and not from the internet. A new one: an SVG in `art/icons` in the same light and shadow, saved as a 132 px webp.
- Bus: `src/trip.ts` sends the driver's place every 10 seconds, only between Start and Stop, with a message on the phone all the time. It asks only for location "while using the app"; never ask for the background permission. The server (`bus.rs`) keeps only the last place and forgets it on Stop. The page is one full map (`src/BusMap.tsx`) with a black bar for bus, driver and phone number: Google Maps when `GOOGLE_MAPS_KEY` was there at build time, else MapLibre with OpenFreeMap, whose name must stay visible. The Google one was never seen with a real key.
- Attendance: `src/attendance.ts` keeps every save on the phone first, sealed, and then sends it; the rules of that queue are pure functions in `packages/shared/src/attendance.ts`. Call a save "sent" only after the server's answer, never delete one that was refused before the teacher has seen it, and wipe names on logout. Both have tests (`npm test -w apps/mobile`): a change to the queue needs one.
- Calendar: `src/app/calendar.tsx`, its month in `src/MonthGrid.tsx`, shared with the attendance of a child. Days are told apart by border and sign, never by colour alone.
- My attendance, for everybody who works here: `src/app/my-days.tsx`. It shares `Months` in `src/Month.tsx` with the month of a child. The page `attendance` is for classes and children: keep the two names apart.
- My leave, for everybody who works here: `src/app/my-leave.tsx`, with `view=staff` also the requests of others. The tile `leave` is for students and not built: keep the two apart. After a lost answer the same request is looked up before it counts as refused.
- Timetable: `src/app/timetable.tsx`, one day at a time. Which day opens, and what stands in it, are pure functions in `packages/shared/src/timetable.ts` with tests.
- Payslips: `src/app/payslips.tsx`, only the own ones. Amounts stay hidden until somebody taps the eye. The page also opens from a message while the part is off, so it handles `module_off` itself.
- Assignments: `src/app/homework.tsx` and the files around `src/homework.tsx`, rules with tests in `packages/shared/src/homework.ts`. Nothing waits on the phone here. After a lost answer say that nobody knows whether it was saved. Give `router.back()` to `mutate()`, not to `useMutation`: a late answer must not close another page.
- Notifications: `src/alerts.ts` shows new messages on the phone. A message leads to a page by its `kind`: `ABOUT` in `packages/shared/src/leave.ts`, then `pageOf` in `src/messages.ts`. It is loaded in `index.ts` before the screens, because the phone also starts only that part while the app is closed. Some phones (Realme) do not start a closed app unless the person allows "Auto launch". Messages at once need Firebase, not built yet.
- Import icons one by one (`lucide-react-native/icons/phone`): the main import puts all of them into the app.
- Expo decides the versions of native libraries. Reanimated, Worklets and Gesture Handler are listed only because npm would otherwise take newer ones that do not build. React is pinned in the root `overrides`: two copies crash the app.
- Test on the owner's phone, not an emulator. Build and test only the shared app, `npm run app`: a school's own app differs only in name, icon, code and app ID. Build another one only when the owner needs it, or when `app.config.ts` or the school folders changed.

## Login
Links between parents and children change only in `parents.rs`, the upload and a new student, always with the office's yes: take `locked_year`, then the rows of `students`, then `lock_users`. A login called P + a student ID must belong to a parent of that student (`ParentIds`), and only `set_active` opens a login that was blocked by hand.

No OTP. Parents (P + student ID, a second one `P1001-2`) and staff (staff ID) have a password. The first one must be changed; forgotten, the school office gives a new one. Students have only a random code of 6 signs, in the app, no ID and no password (`codes.rs`; `password_hash` is NULL). Whoever sees a code can log in as that child: never put one into a log, an error or a cache, and show a student login no address, parent, phone number, bus or fees. A new phone sends the parents a message in the same transaction. The command `migrate` also gives codes to students who have none.
