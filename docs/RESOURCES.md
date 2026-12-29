# What a complete school system needs

Looked up in December 2026. Prices change: check the page behind each link before you sign anything. "Not confirmed" means I found no source good enough.

## 1. What it costs to run

| Need | Choice | Cost | When |
| --- | --- | --- | --- |
| Login | ID and password, own system. Students: a code instead | Free | Now |
| Forgot password | School office gives a new one in the panel | Free | Now |
| Two-step login | Any authenticator app | Free | Now |
| Push notifications at once | Firebase Cloud Messaging | Free | When you create the account. Until then the phone looks for new messages itself, about every 15 minutes |
| Bus map in the Android app | Google Maps, [Maps SDK for Android](https://developers.google.com/maps/billing-and-pricing/pricing) | Free as long as no map ID is used (checked 25/12/2026). Needs your own key, steps in the README | When you have the key |
| Bus map on the panel, and in the app without a key | [OpenFreeMap](https://openfreemap.org/) with MapLibre | Free, no key, must show its name on the map | Now |
| Fee payments | Razorpay, one account per school | [2% + GST](https://razorpay.com/pricing/) per payment, no monthly fee on the standard plan | Phase 6 |
| WhatsApp, only if a school wants it | Meta through a partner | About ₹0.12 to ₹0.15 per fee or absence alert. Sources differ. Replies [also cost money since October 2026](https://www.goodreturns.in/news/whatsapp-business-new-rules-from-october-1-service-messages-to-become-chargeable-check-india-rates-1538179.html) | Later |
| SMS, only as a back-up | A DLT-registered sender | Not confirmed | Later |
| Server, database, backups | One small server in India to start | Not confirmed, compare before launch | Phase 9 |
| Photos and files | S3 or compatible, India region | Not confirmed | Phase 4 |

**Push first, message second.** An app notification is free. WhatsApp or SMS goes only to parents who have no app or did not open it. For 1,000 students with one alert each per day, that is the difference between about ₹3,000 a month and nearly nothing.

## 2. Accounts only you can open

| Account | For | Start |
| --- | --- | --- |
| Google Play and Apple developer | Publishing apps. **Apple wants an app made from a template to be sent in by the school itself**, so each school needs its own Apple account, or its iPhone users use one common app | Before the store upload |
| Firebase | Push | Phase 4 |
| Razorpay, one per school | Fees go straight to the school's bank, never through you. Autopay must be switched on by Razorpay | Before Phase 6, their check takes time |
| Razorpay, yours | Your own monthly fee from schools | Before Phase 6 |
| DLT and WhatsApp business | Only if you sell messages | Later |
| Domain and server | Launch | Phase 9 |

## 3. How each part is built

| Part | How | State |
| --- | --- | --- |
| **Accounts from Excel** | Download the file, fill it in, upload. Every mistake is shown with its row. Nothing is saved until all is right. IDs, student codes and first passwords come back as an Excel file | **Done** |
| **Login** | Students: a code only, in the app. Parents: P + student ID and password. Staff: staff ID and password. The first password must be changed. See [PHASE_1_REDESIGN.md](PHASE_1_REDESIGN.md) | **Done** |
| **Parent links** | Father and mother with a login each, join two logins, separate families, remove a parent, a yes or no to each match in the Excel file | **Done** |
| **Staff roles, blocking, activity log** | One person can be teacher and parent. Helpers, guards and peons are "Other staff". A block works at once, and a login closes by itself after the last working day | **Done** |
| **Permissions, modules by plan, open as another user** | See [PHASE_1_REDESIGN.md](PHASE_1_REDESIGN.md) | Phase 1, redesign |
| **App for each school** | One code base. The school's name, icon and colours are put in when the app is built | **Done for Android** |
| **Attendance** | Teacher marks the class once; works without internet and is sent later; parents of absent children get a message in the app, and at once when Firebase is built. See [ATTENDANCE.md](ATTENDANCE.md) | **First version done** |
| **School calendar and holidays** | Weekly days off, holidays, extra school days, events, for the school or for some classes. Attendance knows them. See [CALENDAR.md](CALENDAR.md) | **First version done** |
| **Timetable** | Times of the periods, the week of each section and teacher, to print, and in the app. Nobody is in two rooms. See [TIMETABLE.md](TIMETABLE.md) | **First version done** |
| **Assignments (homework)** | A teacher sets work with a last day and notes who has done it, families see it in the app. Files come later. See [ASSIGNMENTS.md](ASSIGNMENTS.md) | **First version done** |
| **Staff attendance** | The office marks on the panel who is not there, staff see their own days in the app. See [STAFF_ATTENDANCE.md](STAFF_ATTENDANCE.md) | **First version done**, pages not yet seen on a screen |
| **Staff leave, substitute teachers** | Staff ask in the app, the office answers, the days left are counted. The office chooses who takes the lessons of a teacher who is away. No numbers of days are filled in, see [STAFF_LEAVE.md](STAFF_LEAVE.md) | **First version done**, pages not yet seen on a screen |
| **Files with assignments, notices, leave of a student** | Photos and PDFs, read receipts | Phase 4 |
| **Bus** | See 4 | Phase 5 |
| **Fees** | See 5 | Phase 6 |
| **Exams** | A gradebook for each class, a report card for each student in Hindi or English, first to print, later as PDF. Parents see nothing before the school publishes | Phase 1, redesign |
| **Study content** | Your own notes, question banks and tests, as an extra with its own price. Books only with permission, see [LEGAL_TO_CONFIRM.md](LEGAL_TO_CONFIRM.md) | Phase 2 |
| **Complaints, meetings, chat with limits** | | Phase 7 |
| **Payroll** | Works out the pay of each month from salary, attendance and leave, with PF, ESI, income tax and advances. The office checks, the admin approves, staff see the payslip in the app. Moves no money and files nothing. The rates come from the law and cost nothing, but somebody has to look them up: the income tax each April, the others when they change. See [PAYROLL.md](PAYROLL.md) | **First version done**, pages not yet seen on a screen, an accountant must check it |
| **Admission form, transfer certificate, library, hostel, UDISE+ export** | Usual parts of Indian [school software](https://www.extramarks.com/blogs/schools/school-erp-software-for-indian-schools-complete-guide-2026/). Not in your first brief | Phase 8, you choose |

## 4. Bus tracking with the driver's phone

Built, except what is marked "later".

1. The admin adds the bus, the driver and the children (stops: later), and sets the hours: for example Bus 4, Monday to Saturday, 06:00 to 10:00. The way home is a trip of its own with its own hours.
2. The driver logs in with their own ID and sees only their trips. They press **Start trip**. A reminder at the start time: later.
3. The phone sends its place every 10 seconds, also with the screen off. Without signal that place is skipped, the next one is newer. Outside the set hours the server refuses it, and the phone stops by itself.
4. The admin sees all buses on a map. A parent sees only their own child's bus, only during the trip, with the time of the last position.

**Why the driver must press Start.** Google [checks apps that use location in the background](https://support.google.com/googleplay/android-developer/answer/9799150?hl=en) and wants a clear notice, a form and a video. Tracking started by the driver has a much better chance than an app that switches itself on. It also cannot follow the driver in private time.

**Load:** 100 schools with 10 buses are about 100 small messages a second. MySQL can hold that. Only the last place is kept, and it is deleted when the trip ends, so there is no history of where a driver was.

**Limits:** a phone can be switched off or run empty. It is a help for parents and probably does not replace the approved GPS device that rules may ask for. See [LEGAL_TO_CONFIRM.md](LEGAL_TO_CONFIRM.md).

## 5. Fees, autopay and settlement

- **Pay now:** the parent pays in the app by UPI, card or net banking. The server counts it only after checking Razorpay's signature. Two taps cannot make two payments; the database refuses the second.
- **Autopay:** the parent approves once in their UPI app, with a highest amount. The monthly fee is then taken on a day the school sets. Razorpay [allows one debit in each cycle](https://razorpay.com/docs/payments/payment-gateway/s2s-integration/recurring-payments/upi.md). Up to [₹15,000](https://paytm.com/blog/bill-payments/upi-autopay/upi-autopay-maximum-limit-complete-guide-2025) usually goes without the PIN; above it the parent confirms each time. Whether schools get a higher limit is not confirmed: ask Razorpay.
- **Settlement:** Razorpay pays the school's bank. The panel shows each bank transfer, its fees, and the payments inside it, so the accountant can match it with the bank statement.
- **Cash and cheque:** entered by the accountant, receipt with a running number. A wrong payment is reversed, never deleted.
- **Your income:** each school pays you monthly, also by autopay. If a payment fails there are days of grace, then the panel becomes read-only. Parents and children never lose access because of a school's bill. This is my proposal; you decide.

[One guide](https://www.extramarks.com/blogs/schools/school-erp-software-for-indian-schools-complete-guide-2026/) gives ₹5 to ₹50 per student per month as the market price. A school of 500 would then pay ₹2,500 to ₹25,000 a month.

## 6. Speed

Measured on this computer with 5,003 students in one school, which is much bigger than most:

| What | Time |
| --- | --- |
| A page of students, first or last | 45 ms |
| Search | 11 to 25 ms |
| Dashboard | 20 ms |
| Checking an Excel file of 5,000 rows | 0.1 to 0.3 s |
| Saving it, with 10,000 new logins | 7 s |
| 500 requests at the same moment, all answered | 5.4 s |

If a school types its own passwords into the Excel file, saving takes up to ten times longer, because typed passwords need stronger protection. The database and the server are not tested on a rented server yet.
