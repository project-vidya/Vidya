# ProjectVidya: task list

Use this tracker to pick the next task and record its status. The linked documents hold the detailed plans and acceptance checks. Manual checks for built features are listed separately.

## Current work

| Status | Task | Detail |
| --- | --- | --- |
| **In progress** | Build phase 1 redesign step 7: “open as another user” | [PHASE_1_REDESIGN.md](PHASE_1_REDESIGN.md#3-open-as-another-user). The owner approved the four proposed defaults. Implement the session, restricted read-only token, logging, notices and phone/panel flows; cover the listed route and permission cases. |

## Phase inventory

| Phase | Status | Remaining work |
| --- | --- | --- |
| 1. Base | Built | — |
| 1. Redesign | Steps 1–6 built; step 7 in progress | Finish “open as”. See the phase summary in [PLAN.md](PLAN.md). |
| 2. School set-up | Partly built | Review remaining school branding, study content as a paid extra, and plan pricing. Class subjects and photos are built. See [CLASS_SUBJECTS.md](CLASS_SUBJECTS.md), [FILES.md](FILES.md). |
| 3. Mobile app | Built for Android | Choose the app ID prefix before the first store upload. |
| Notifications | Core built | Instant closed-app push through Firebase remains. See [ATTENDANCE.md](ATTENDANCE.md), [BUS_STOPS.md](BUS_STOPS.md). |
| 4. Every day | Main features built | Homework files, notices, Firebase push, and remaining home integrations. See [ASSIGNMENTS.md](ASSIGNMENTS.md), [PHONE_HOMES.md](PHONE_HOMES.md). |
| 5. Buses | Live tracking and stops built | Driver start-time reminder; Firebase push remains part of notifications. See [BUS_STOPS.md](BUS_STOPS.md). |
| 6. Money | Fee records and platform billing built | Online payments, autopay, and settlement. Platform billing also has open work for per-school pricing, corrections, cancellations, invoice PDFs and SMS. See [FEES.md](FEES.md), [BILLING.md](BILLING.md). |
| 7. Support | Not started | Complaints and meetings. Marks/report cards moved to phase 1 redesign. |
| 8. More | Staff attendance, leave and payroll built | Admission form, transfer certificate, library and UDISE+ export. See [STAFF_ATTENDANCE.md](STAFF_ATTENDANCE.md), [STAFF_LEAVE.md](STAFF_LEAVE.md), [PAYROLL.md](PAYROLL.md). |
| 9. Launch | Not started | Production server, backups, security and load checks, and store upload. |

## Owner screen review

These features are documented as built, while their screens are explicitly marked as not yet reviewed by the owner. Review the screens and Hindi text where applicable, then record any fixes in the feature document.

- [Gradebook](GRADEBOOK.md), [report cards](REPORT_CARDS.md), and [class tests](CLASS_TESTS.md)
- [Class subjects](CLASS_SUBJECTS.md), [student leave](STUDENT_LEAVE.md), [phone homes](PHONE_HOMES.md), and [panel office](PANEL_OFFICE.md)
- [Staff attendance](STAFF_ATTENDANCE.md), [staff leave](STAFF_LEAVE.md), and [payroll](PAYROLL.md)
- [Fees](FEES.md), [platform billing](BILLING.md), [files and report-card PDF](FILES.md), and [bus stops](BUS_STOPS.md)

## Recommended next task

Complete step 7, “open as another user”, on the current work branch. The owner has approved the four policy defaults; use the detailed rules and “Done when” checks in [PHASE_1_REDESIGN.md](PHASE_1_REDESIGN.md#3-open-as-another-user). After implementation, update this inventory and the phase summary, then proceed to owner screen review.
