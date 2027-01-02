# Phone homes

In progress on 02/01/2027 on `phone-usability`. Check family and teacher navigation, homework, marks, receipts, unread circulars and small screens. Keep the approved look and English and Hindi support.

Built 31/12/2026 on the branch `phone-homes`, from the proposed prototype (changes 2, 5, 6, 7, 15, 26, 27, 30, 33, 34, 37, 38, 41, 42, 43, 44, 45, 48).
The Current theme and layout stay: sky, glass, the running Thought, the tiles grid. The screens were not yet checked by the owner.

Which blocks of home show for whom is one pure function, `homeBlocks` in `packages/shared/src/home.ts`, with tests. Who somebody is decides the
blocks, what they may do decides the data in them. No new server route and no migration: everything comes from routes that were there.

## Families (parent, student)
- **Child switch**: with two children or more, chips on home. The choice is kept until logout (`useChild` in `session.tsx`), and the pages of a
  child (attendance, homework, timetable, calendar, report card) open with it.
- **Today card** (`src/Today.tsx`), for the chosen child: today's mark, or no school, or not marked yet; the homework of today for each subject of
  today's timetable, in its order, then homework of a subject without a lesson today; new circulars with the newest title. Each line opens its
  page. "Class tests coming" lists the tests of the next 7 days the families were told of, and opens the class tests of the report card.
- **Tiles**: six on home, the rest under More. No tile says Soon any more: a part shows once it is built and the school has it. Attendance,
  Homework and Circulars go last for a family, because the Today card leads there.

## Who works here
- **Next lesson**: the black card names the period and time. Under it "Take attendance" (only the class teacher of that section, with "Not taken yet
  today" or "Present n of m") and "Give homework" (with "Given this week: n", the homework that section got this week as far as this person sees it, opening the form for that section).
- **Extra period today**: a lesson taken today for somebody who is away has its own card.
- **Later today**: the rest of the day in one line, with "See the whole day", which opens the timetable.
- **My classes**: one card for each, with its name in words and the same two buttons.
- **Two roles**: a login that is staff and parent gets "Use the app as" Teacher or Parent; the whole home changes. A teacher who is also accountant
  gets one home: the classes, then a place for the fee summary until fees are built.
- **Principal**: "Today at a glance" (how many came, classes not marked, staff on leave today) and "Waiting for you" (staff leave). A principal who
  teaches sees the own classes first.
- **Office with `MANAGE_LOGINS`**: the notice "People waiting for a new password" opens the list (`src/app/passwords.tsx`), where "New password"
  gives one, through the same route as the panel. The new password shows once.

## Everybody
- **Circulars**: families get two tabs, From school and About my child (About me for a student), by the `kind` of a message (`aboutChild`).
- **Language** button on the top bar of home. At the first login the app asks the language after the new password is saved.
