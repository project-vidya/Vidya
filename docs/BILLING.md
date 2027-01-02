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
| 5 | Making bills | You press **Make bills for <month>** on the Billing page, for this month from its 2nd day on (so that every student of the 1st counts), or for the month before. Older months are refused: they would be billed by today's plans and prices. One bill per school and month. Pressing it again adds only what is missing (a school added since) and changes no bill; a school whose bill of the month was cancelled is left out |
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

## Cancelling a bill, and a bill as a PDF

Built on 02/01/2027 (branch `panel-gaps`).

- **Cancel bill** on the Billing page, for a bill that is not paid, with the reason (3 to 200 letters). The bill stays as a record with the state Cancelled, who cancelled it, when and why, and counts no more: not in the totals, not for the school, which no longer sees it. The reason is only on the Billing page, never in a log or a message.
- Ticked by default: **Make a new bill for the month now**, with the students of the 1st and the school's price of today. This is the way to bill a month again after an agreed price was changed (the price itself is set with **Change** in the price column, as before). The new bill gets the number of the first with `-2`, then `-3`. Only for this month or the month before, as when bills are made; a school that is not billed any more, or had no student on the 1st, keeps its bill and gets an error.
- Without the tick the month stays without a bill for that school: **Make bills** leaves it out and counts it as cancelled. **Make a new bill** on the cancelled bill bills the month later, the same way. A month older than the month before cannot be billed again: the cancel is then refused as a whole, so untick the box to cancel it without a new bill.
- When the cancelled bill had been sent, the school's admins get a message in the app that it is cancelled, with the new bill's number if there is one, without amount or reason.
- **PDF in English** and **PDF in Hindi** for each bill: on the Billing page (also a cancelled one, which says so on top) and on the school's **Vidya bill** page (only bills that count). Made fresh by `pdf.rs` from `assets/vidya-bill.typ`: Vidya on top, the school with its code, address and district, the month, students on the 1st, the price, the day it is due, whether it is paid, late or cancelled, and the total.
- Routes: `PUT /super/billing/bills/{id}/cancel` (body `reason`, `new_bill`; the same a second time changes nothing), `GET /super/billing/bills/{id}/pdf?lang=`, `GET /vidya-bills/{id}/pdf?lang=` (See school). Migration `0038_cancel_vidya_bill.sql`: the cancel columns, and one bill that counts for a school and month (a cancelled one no longer holds its month).

## Not built

- Taking back "paid".
- Bills for message credits (the table has the kind), online payment, autopay.
- An SMS with the first password, or with the bill.


## Per-school price

The Billing page can set an agreed monthly price per student for a school that has a subscription.
Use a non-negative amount with at most two decimal places. The change is serialized with invoice generation.
It applies when making new invoices. Existing invoices keep their amounts, and repeating the same change adds no audit entry.
The platform audit records that the price field changed and the school concerned.

Restoring the platform default requires an explicit reset. A missing price field is rejected without changing the rate or its audit history.
