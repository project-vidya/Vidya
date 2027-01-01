# ProjectVidya: task list

Use this tracker to pick the next task and record its status. The linked documents hold the detailed plans and acceptance checks. Manual checks for built features are listed separately.

## Current work

| Status | Task | Detail |
| --- | --- | --- |
| **Implemented on branch** | Phase 1 redesign step 7, “open as another user” | [PHASE_1_REDESIGN.md](PHASE_1_REDESIGN.md#3-open-as-another-user). Merge and manual review are pending. |

The owner authorized continuing the remaining application tasks. Active work is tracked below.

| Status | Task | Branch or pull request |
| --- | --- | --- |
| In review | Homework photo attachments, teacher uploads and family viewing | PR #42, `homework-photos` |
| In review | Driver trip start reminder | PR #43, `bus-start-reminder` |
| In progress | Per-school monthly billing price | `school-billing-price` |
| In progress | Library catalog, lending, returns and own-family loans | `school-library` |
| Merged | Subject syllabus and exam chapters | PR #44 |
| Merged | Family requests, certificates and transfer certificates | PR #39 |
| Needs account setup for delivery testing | Firebase push and payment-provider integrations | Demo mode selected by the owner; provider configuration pending |

### Step 7 checklist

- [x] Require an eligible target, a named staff grant where applicable, and the opener's password and two-step login.
- [x] Enforce the read-only route list and school, class and permission scope.
- [x] End sessions on Stop, expiry, block or permission removal.
- [x] Record both identities in the activity log and notify the target or the student's parents.
- [ ] Review the staff preview and session history in the school panel and the student and family previews on an Android device.

## Phase inventory

| Phase | Status | Remaining work |
| --- | --- | --- |
| 1. Base | Built | — |
| 1. Redesign | Steps 1–6 merged. Step 7 implemented on `open-as` | Review and merge “open as”. See the phase summary in [PLAN.md](PLAN.md). |
| 2. School set-up | Partly built | Review remaining school branding, study content as a paid extra, and plan pricing. Class subjects and photos are built. See [CLASS_SUBJECTS.md](CLASS_SUBJECTS.md), [FILES.md](FILES.md). |
| 3. Mobile app | Built for Android | Choose the app ID prefix before the first store upload. |
| Notifications | Core built | Instant closed-app push through Firebase remains. See [ATTENDANCE.md](ATTENDANCE.md), [BUS_STOPS.md](BUS_STOPS.md). |
| 4. Every day | Main features built | Homework files, notices, Firebase push, and remaining home integrations. See [ASSIGNMENTS.md](ASSIGNMENTS.md), [PHONE_HOMES.md](PHONE_HOMES.md). |
| 5. Buses | Live tracking and stops built | Driver start-time reminder; Firebase push remains part of notifications. See [BUS_STOPS.md](BUS_STOPS.md). |
| 6. Money | Fee records and platform billing built | Online payments, autopay, and settlement. Platform billing also has open work for per-school pricing, corrections, cancellations, invoice PDFs and SMS. See [FEES.md](FEES.md), [BILLING.md](BILLING.md). |
| 7. Support | Requests and certificates built | Family requests and certificates are merged through PR #39. Meetings remain pending. |
| 8. More | Staff attendance, leave and payroll built | Admission form, library and UDISE+ export. Transfer certificates are merged through PR #39. See [STAFF_ATTENDANCE.md](STAFF_ATTENDANCE.md), [STAFF_LEAVE.md](STAFF_LEAVE.md), [PAYROLL.md](PAYROLL.md). |
| 9. Launch | Not started | Production server, backups, security and load checks, app ID and store upload. See [RESOURCES.md](RESOURCES.md) and [LEGAL_TO_CONFIRM.md](LEGAL_TO_CONFIRM.md). |

## Owner screen review

These features are documented as built, while their screens are explicitly marked as not yet reviewed by the owner. Review the screens and Hindi text where applicable, then record any fixes in the feature document.

- [ ] [Gradebook](GRADEBOOK.md), [report cards](REPORT_CARDS.md), and [class tests](CLASS_TESTS.md)
- [ ] [Class subjects](CLASS_SUBJECTS.md), [student leave](STUDENT_LEAVE.md), [phone homes](PHONE_HOMES.md), and [panel office](PANEL_OFFICE.md)
- [ ] [Staff attendance](STAFF_ATTENDANCE.md), [staff leave](STAFF_LEAVE.md), and [payroll](PAYROLL.md)
- [ ] [Fees](FEES.md), [platform billing](BILLING.md), [files and report-card PDF](FILES.md), and [bus stops](BUS_STOPS.md)

## Recommended next task

Merge the verified homework photos and driver reminder pull requests, then finish school billing prices and the library. Review step 7 on the school panel and Android before marking its manual checklist complete. The [phase inventory](#phase-inventory) lists the remaining application work.
