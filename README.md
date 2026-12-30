# ProjectVidya

White-label school management for India: one server, one app and many schools, each with its own name, logo and colour. Rust server, React web panels, React Native apps, MySQL.

Now ready: Phase 1 (server, panels), the first part of Phase 2 (school set-up), the base of the mobile app, notifications, the live school bus, attendance, the school calendar, the timetable, assignments, staff attendance, and staff leave with substitute teachers. What comes next is in [docs/PLAN.md](docs/PLAN.md), first the 7 changes in [docs/PHASE_1_REDESIGN.md](docs/PHASE_1_REDESIGN.md), of which the first four, permissions as switches, modules by plan, student codes and parent links, are built. Services, costs and accounts you need are in [docs/RESOURCES.md](docs/RESOURCES.md).

Payroll is there in a first version too. No school should pay with it before its accountant has looked at [the list in docs/PAYROLL.md](docs/PAYROLL.md#the-schools-accountant-must-check).

## Run it

Needs only [Docker Desktop](https://www.docker.com/products/docker-desktop/) and [Git](https://git-scm.com/downloads). Docker brings Node, Rust and MySQL along.

```bash
git clone https://github.com/project-vidya/Vidya.git
cd Vidya
docker compose up
```

**On Windows** open Docker Desktop first and wait until it has started. Then open the folder and double-click `vidya.cmd` instead of the last line, or write `.\vidya` in the terminal. It does the same, and also shows the address that your phone needs.

The first start downloads everything, which takes several minutes. Later ones are quick. The server comes ready from GitHub, which builds it after each merge in about 10 minutes. Only server code that you have changed yourself is built on your computer: that needs about 2.5 GB of free memory, and the first time it can take half an hour. When the window says "Vidya is running", open:

| Page | Address |
| --- | --- |
| School panel | http://localhost:5173/admin |
| Super Admin | http://localhost:5173/super |
| All API routes, to try out | http://localhost:8900/api/docs |

- **Stop:** Ctrl+C in that window. Your data stays.
- **Change something:** save the file. The panel shows it at once. The server builds itself again, and while the code has a mistake the last working one keeps running.
- **New work from GitHub:** `git pull`, and start again.
- **Start over with the demo schools:** `.\vidya fresh` on Windows, elsewhere `docker compose down` and `docker volume rm vidya_mysql`. **This deletes the local data.**

The server is open to your Wi-Fi on port 8900, so that your phone reaches it, and the demo passwords are public. Do not put real data in, and stop it in a Wi-Fi you do not trust.

**Without Docker,** on Linux with Node 22, Rust and MySQL 8 (`mysqld`) installed: `npm run dev`. Ctrl+C stops everything, `npm run dev:fresh` deletes the local data and loads the demo schools again. The data is in `.data/`, the secrets are made on the first start in `.env`. Neither goes into git. It has its own data, apart from Docker's. Only this way can run `npm test`, and it needs JDK 17 and the Android SDK, in `~/Android/Sdk` or where `ANDROID_HOME` points, to build the Android app.

## The app on your Android phone

**The test app** needs only the phone and Vidya running on your computer. It is installed once. Then it gets its code from your computer, so a change shows on the phone within seconds.

1. Phone and computer are in the same Wi-Fi. Start Vidya with `vidya.cmd`. If Windows asks about the network, allow private networks.
2. Scan the QR code in its window with the camera of the phone. <http://localhost:8082> on the computer shows it larger.
3. A small page opens on the phone. The first time press "Download the app", tap the file, and allow the browser to install apps.
4. Back on that page press "Open the app". The first time it takes about a minute to load.
5. Log in with a [demo login](#demo-logins). A mother is "Parent or staff", `100007`, `Demo-School-1`. A student is "Student", `AAAA2222`.

Later just open "Vidya Test": it remembers the computer. When the computer has a new address, scan again. The address can also be typed: it stands under the QR code, and in the app itself with `:8081` behind it.

If it does not connect: Wi-Fi of an office, a college or for guests often keeps devices apart, then use the hotspot of your phone. A phone that is shaken shows a menu for developers. "Reload" loads the app again, "Go home" leads back to the address.

A new file is needed only when a part of the phone itself is added, such as the camera: on GitHub open Actions, "Test app for Android", "Run workflow", and download it again afterwards. The app for the stores has nothing of this, its server is built in.

**Without Docker,** the real app through a cable or Wireless debugging:

1. On the phone: Developer options, Wireless debugging on. The first time: "Pair device with pairing code", then `adb pair PHONE_IP:PORT` on the computer.
2. `adb connect PHONE_IP:PORT`, with the address shown under Wireless debugging.
3. `npm run dev` in one terminal.
4. In another terminal:

```bash
npm run app
```

This builds the one app for all schools, puts it on the phone and opens it. The first build takes several minutes. The phone reaches this computer through the debugging connection, so after connecting it again, run this once more or `adb reverse tcp:8900 tcp:8900`.

**A new school in the app** needs no new build:

1. In the Super Admin panel press "Add school". Write down the user ID and the first password of its admin.
2. The school admin opens School set-up, "Look in the app", on the panel, and chooses the logo and a dark colour.
3. Everybody at the school installs the same app and logs in. Nobody types a school: the user ID or the code of a student says which one it is, and the app shows its name, logo and colour.

**A school's own app**, with its own name and icon in the store, for a school that pays extra:

1. Get the school's logo as a PNG with a see-through background, and choose a dark colour. White must be readable on it.
2. Make its app folder, with the short name that stands under the icon, at most 30 letters:

```bash
npm run new-app -- sunrise SUN01 ~/logo.png "#7A1F2B" in.sunrise.app "Sunrise School"
```

This takes the names from the server, draws the icon, and stops when something is wrong. Look at the two pictures in `apps/mobile/schools/sunrise`. The app ID can never change after the first upload to a store.

3. Build it with `npm run app -- sunrise`. The code is the same, only this app shows the school already before login and opens nothing of another school. `demo-abc` and `demo-xyz` are two examples. It needs its own upload to the store at every update.

**Send a notification:** log in as school admin, on the panel or in the app, open Notifications, choose everyone, students, parents, teachers or only some IDs. On the panel the IDs can come from Excel: download the empty file, fill it, upload it. Wrong rows are shown and nothing is sent. The app shows new messages within 30 seconds while it is open, and about every 15 minutes in the background. On some phones (Realme, Oppo, Xiaomi) a fully closed app gets them only when "Auto launch" is on for it.

**Set up the school:** as school admin on the panel.

- School set-up: classes and sections, subjects, and for each section the class teacher and who teaches what. Under "Look in the app" the logo and the colour of the school.
- Students, Staff: "Add" for one person, press a name to change it. For a student, "Has left the school" blocks the logins; "Has come back" allows them again. For staff, "Leaves the school" asks for the last working day: the login closes by itself after it, and "Came back" opens it again. Helpers, guards and peons get the role "Other staff".
- At the end of the year, School set-up, School year: add the next year, choose for every section who goes up, stays, has passed out or leaves, then start the new year. Until then nothing changes. **After the start there is no way back.** Roll numbers are empty in the new year.

**Start from the classes:** whoever works at the school sees the classes first, in the app and on the panel. A teacher sees the lesson that is on or comes next, the rest of the day, and the own classes; the office sees every class with its attendance, the lesson that is on and the class teacher. Open a class for its assignments, attendance, students, timetable and what happened there. Everybody finds only what they may see. The office can write a message to one class: it goes to its students, their parents and its teachers.

**Decide who may do what:** as school admin on the panel, switch on two-step login under My account, then open Rights. There stands what principal, accountant and teachers may do, and "Who has this?" at each right. For one person open Staff and press the name; a right can have a last day. A teacher sees only the students of the sections they are named for under School set-up.

**Give students their codes:** students log in to the app with a code only. On the panel open Student codes, choose the class, press "Show codes" and print the slips. Class teachers can do it for their own class. A lost code can be looked up again; "New code" stops the old one and logs the child out everywhere. Parents get a message when a code is used on a new phone.

**Parents and their children:** on the panel open People, then the student. Under Parents you can add a second parent with a login of their own, and under "Children and first contact" join two logins of one person, separate two families, or remove a parent. Each needs a reason. When an Excel file has the same parent name and phone at more than one child, the panel asks before it saves: one person or different people?

**Mark attendance:** first name the class teacher of each section, on the panel under School set-up. The teacher then opens Attendance in the app, taps the children who are not there, and sends. It works without internet when the class was opened once with internet. Parents of an absent child get a message, and families see every marked day and the month. On the panel, the page Attendance shows which sections have not marked yet, and there the office corrects a day with a reason. In the demo school `T1` is not a class teacher yet.

**Keep the school calendar:** on the panel open Calendar. Choose the weekly days off, and add holidays, extra school days and events, for the whole school or for some classes. Everybody sees them in the app. On a day without school teachers cannot mark attendance; the school admin can, with a reason. A message about it goes out only when you tick it.

**Make the timetable:** first say who teaches which subject in each section, on the panel under School set-up. Then open Timetable, set the times of the periods once for the whole school, and fill in the week of each section. A teacher who has a lesson elsewhere at that time cannot be chosen. Teachers see their own week in the app, families the week of their child, and every week can be printed.

**Set assignments:** a teacher who is named for a subject under School set-up opens Assignments in the app, chooses the classes, writes what is to be done and until when. Students and parents see it at once; a message goes out only when the teacher ticks it. Afterwards the teacher notes who has done it, with a remark if wanted, and the family sees that too. The office does the same for every class on the panel under Assignments.

**Mark the staff:** on the panel open Staff attendance. On a new day everybody stands on present who is not on approved leave: change only who is not, and save. It needs internet. A day that was saved before asks for a reason, and so does one more than 7 days ago; after 60 days nothing can be changed. "Month" counts the days of each person. Staff see their own days in the app under "My attendance". More in [docs/STAFF_ATTENDANCE.md](docs/STAFF_ATTENDANCE.md).

**Staff leave:** on the panel open Staff leave, "Kinds of leave", and enter which kinds your school gives and how many days. No numbers are filled in for you. Then everybody who works here asks in the app under "My leave", and the office answers on the panel or in the app. For somebody without a phone press "Enter leave". Approved leave stands in the staff attendance by itself.

**Substitute teachers:** when a teacher is on leave or marked absent, open Substitute teachers on the panel and choose who takes each lesson. Only teachers who are free then can be chosen, and they get a message. It needs a timetable. More on both in [docs/STAFF_LEAVE.md](docs/STAFF_LEAVE.md).

**Sell parts of the app:** in the Super Admin panel open Plans and make a plan with whole groups, such as LMS or Transport, or single parts of them, and the number of students you want. Then open Schools and press "Plan" at a school to put it on a plan, or to give or take a group or one part for that school alone, with a last day if you like. Every school starts on "Everything". The admin of a school sees its plan on the page Plan, and can hide a group or a part there.

**Pay the staff:** on the panel open Payroll. First look at "Payroll settings", then enter a salary for everybody. At the end of the month open it, look at what stands on top, and press "I have checked it". The school admin approves, the school pays from its own bank, and the office notes who was paid. Staff see their payslips in the app under "My payslips". Whoever leaves gets a final settlement there. Vidya moves no money and files nothing. More in [docs/PAYROLL.md](docs/PAYROLL.md).

**Keep the rates for payroll:** in the Super Admin panel open "Payroll rates". When the law changes a rate, add a new version with its first month and the place where it is written. It holds for every school. Each April look up the rates of the income tax and add them, also when they are the same as before.

**See a bus live:**

1. On the panel, as school admin: Buses, "Add a bus trip". Choose the driver, the days and hours, and write the student IDs.
2. In the app, log in as the driver, open "Start trip", press Start and allow location "While using the app". A message stays on the phone as long as it sends its place, every 10 seconds, also with the screen off.
3. The school sees the bus on the panel under Buses. Parents and students of that trip see it in the app under School bus. After Stop, or when the hours are over, nobody sees it any more. Old places are not kept.

**Google Maps in the app** (until then the app shows the free map of OpenFreeMap):

1. In the [Google Cloud console](https://console.cloud.google.com/) make a project. Google asks for a payment card there.
2. Enable "Maps SDK for Android", then make an API key under "Keys & Credentials".
3. Restrict the key: only "Maps SDK for Android", and only your Android apps. For each app give the app ID (`appId` in its `school.json`) and the SHA-1 of its signature. This shows the SHA-1:

```bash
~/Android/Sdk/build-tools/*/apksigner verify --print-certs .data/apps/demo-sunrise.apk
```

4. Write the key in `.env` behind `GOOGLE_MAPS_KEY=` and build the app again. Do not send the key in a chat. The app of the Play Store gets another signature: add its SHA-1 too.

iPhone: the code is ready for it, but it was never built or tested. That needs a Mac or Expo's build service, and an Apple developer account.

## Working together

1. Read [CLAUDE.md](CLAUDE.md) first: the rules for server, panels and app, and the look the owner chose. The phases are in [docs/PLAN.md](docs/PLAN.md).
2. Never work on `main`. Make a branch, for example `git switch -c homework`.
3. Run `npm test` before you push. It must end with "All checks passed."
4. Open a pull request. One other person looks at it before it is merged.

Every developer gets their own `.env` and their own local data on the first start. Never put `.env`, API keys, signing keys or real student data into git.

## Demo logins

Only on your computer: in production the server refuses to load them. Parents and staff log in with a user ID, a number of six digits. Parents can also type their mobile number: `9000000001` (mother) or `9000000003` (father). Both have a login in each demo school, so they are asked which one. Password for all of them: `Demo-School-1`. Students have no password, only a code, in the app.

| Who | At ABC Public School | At XYZ Senior Secondary School | In the lists of the school |
| --- | --- | --- | --- |
| School admin | `100001` | `200001` | `ADMIN1` |
| Principal | `100002` | `200002` | `PRIN1` |
| Accountant | `100003` | `200003` | `ACC1` |
| Teacher, also a parent | `100004` | `200004` | `T1` |
| Bus driver | `100005` | `200005` | `D1` |
| Helper, a peon | `100006` | `200006` | `H1` |
| Mother of two children | `100007` | `200007` | `P1001` |
| Father of the first one | `100008` | `200008` | `P1001-2` |
| Student | code `AAAA2222` | code `DDDD5555` | `1001` |
| Student | code `BBBB3333` | code `EEEE6666` | `1002` |
| Student | code `CCCC4444` | code `FFFF7777` | `1003` |

Super Admin: `owner@example.com`. The first login shows a picture to scan with an authenticator app such as Google Authenticator.

## Commands

| Command | Does |
| --- | --- |
| `npm test` | Every check: format, lint, types, builds, tests on an empty MySQL |
| `npm run app` | Builds the Android app for all schools and installs it. `npm run app -- SCHOOL` does it for a school's own app. `--build-only` only makes the file in `.data/apps` |
| `npm run new-app -- ...` | Makes the app folder of a new school, see above |
| `npm run types` | Writes the TypeScript types again after a change in the API |
| `cargo run -- super-admin EMAIL "NAME"` in `apps/api`, with `DATABASE_URL` set | Adds a real Super Admin and shows the password once |

Only the database from Docker, and the rest without: `docker compose up -d mysql`, then the two lines in `.env`.
