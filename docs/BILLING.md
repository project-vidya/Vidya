# Vidya's bill to schools, and adding a school

Status: **built** on 01/01/2027 (branch `super-billing`): the super panel pages **Add school** and **Billing**, and the school panel page **Vidya bill**. The screens were not yet seen by you. Part of phase 6 in [PLAN.md](PLAN.md), stream S8 of the wave 3 plan (prototype change 49). You said yes on 31/12/2026: "dont wait for my approval after plan pick them", for every feature of that plan with the defaults below.

A bill here is only a record: no money moves through the app, and nothing is sent by SMS. It is kept apart from the fees a school takes from its families in every way: other tables, other routes, other rights.

## Defaults, each can change on your word

| # | Question | Default |
| --- | --- | --- |
| 1 | Price | ₹20 for one student and month (`billing::PRICE`). A price agreed with one school stands in `subscriptions.price` and wins; the Billing page can set it for new invoices |
| 2 | Tax | 0 % until you set it (`billing::TAX_PERCENT`, [LEGAL_TO_CONFIRM.md](LEGAL_TO_CONFIRM.md) point 7) |
| 3 | Who is billed | Schools that are open, on a subscription that is running (ACTIVE or GRACE). A trial, a suspended or a cancelled school is not billed, and neither is a school with no student on the 1st |
| 4 | Students counted | Those of the school on the 1st of the month in India: added by the end of that day and not left before it. Whether one has left is read as it stands today: a student who left before the 1st and came back later in the month counts |
| 5 | Making bills | You press **Make bills for <month>** on the Billing page, for this month from its 2nd day on (so that every student of the 1st counts), or for the month before. Older months are refused: they would be billed by today's plans and prices. One bill per school and month. Pressing it again adds only what is missing (a school added since) and changes no bill |
| 6 | Number | `VID-2027-01-00012`: the month and the school's number. No counter, because each school has one bill a month |
| 7 | Due | On the 15th of the month, and never sooner than 7 days after the bill was made. Late from the day after |
| 8 | Send invoice | A message in the app to the school's admins that the bill of the month is ready, with its number. It names no amount: that stands only on the panel. It can be sent again as a reminder while the bill is not paid |
| 9 | Mark paid | By hand, when the money has come outside the app: the day (not before the bill's month), cash, cheque, UPI or bank transfer, and the cheque number or UTR (not for cash). It cannot be taken back on the panel yet |
| 10 | The school | Admin, principal and accountant (right See school) see the school's own bills under **Vidya bill**, newest first |
| 11 | Add a school | As in the prototype: name, code, board, district, the office head's name, mobile and staff ID, and the plan. The mobile is kept as a contact only. The first login number and password show once on the screen: nothing is sent by SMS, so you give them to the office head. The school's office then goes through its own set-up checklist |

## The server

- `billing.rs`, with the routes in `billing_routes()` of `lib.rs`:
  - `GET /super/billing?month=`: every school with its bill of the month, and the totals of the month.
  - `POST /super/billing/bills`: make the bills of a month. It holds the subscriptions first, so that two who press it take turns.
  - `POST /super/billing/bills/{id}/send`: the message to the admins.
  - `PUT /super/billing/bills/{id}/paid`: mark paid. The same a second time changes nothing; another payment is refused.
  - `GET /vidya-bills`: the school's own bills, through `SchoolDb::vidya_bills`, which only reads.
- The owner's routes take only the owner's login (`SuperAuth`); a school's login is refused on each of them.
- Migration `0035_vidya_bill.sql` adds to `subscription_invoices` (there since 0001, unused until now) the price per student, who made, sent and marked it, when it was sent, the day it was paid with its reference, and one bill of a kind per school and month.
- Neither a log nor a message has an amount or the payment reference.
- `create_school` takes the office head's mobile, checked as every phone (`import::clean_phone`).

## Not built

- Taking back "paid" and cancelling a bill.
- Bills for message credits (the table has the kind), online payment, autopay, a PDF of the bill.
- An SMS with the first password, or with the bill.


## Per-school price

The Billing page can set an agreed monthly price per student for a school that has a subscription.
Use a non-negative amount with at most two decimal places. The change is serialized with invoice generation.
It applies when making new invoices. Existing invoices keep their amounts, and repeating the same change adds no audit entry.
The platform audit records that the price field changed and the school concerned.

Restoring the platform default requires an explicit reset. A missing price field is rejected without changing the rate or its audit history.
