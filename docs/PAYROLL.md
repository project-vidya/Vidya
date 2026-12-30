# Payroll: how it works

The office enters what everybody earns, Vidya works out the pay of each month, somebody approves it, the school pays from its own bank, and everybody finds the payslip in the app. It is the third part of the group Staff, after [staff attendance](STAFF_ATTENDANCE.md) and [staff leave](STAFF_LEAVE.md), and it counts from both. **Built in its first version on 29/12/2026, and not yet seen on a screen**, see [below](#not-yet-seen-on-a-screen). What you can change is in one list [near the end](#what-i-chose-for-you).

**Vidya only works out and keeps records.** It moves no money, and it files nothing with the PF office, the ESI office or the tax office. **No school should pay with it before its accountant has looked at [this list](#the-schools-accountant-must-check).**

## Who does what

| Who | What they do |
| --- | --- |
| School admin | Everything: enters salaries, checks a month, approves it, notes who was paid, and sets PF, ESI and the taxes of the state for the school |
| Accountant | The same, but does not approve and does not change the settings |
| Principal, teacher, driver, other staff | See the own payslips in the app under "My payslips". Nothing about others |
| Parent, student | See nothing of it |
| You, the platform owner | Keep the rates of the law, for all schools at once |

## The way of a month

1. **Enter salaries**, once, on the panel under Payroll, or under Staff at a person. A salary has 1 to 15 parts, such as basic pay and house rent, and holds from a month until the next one begins. A raise is a new salary. In the details of a person stand PF, ESI, income tax and what was earned earlier in this tax year. For somebody whom another firm or the government pays, take away the tick "Is paid through Vidya" there. That person then stands in no month.
2. **Work out.** Nobody has to start it. While a month is open, it is worked out fresh each time somebody looks. On top stands what to look at first: people without a salary, days that nobody marked, leave requests without an answer, cuts above the limit, and people for whom nobody has entered what they earned earlier in this tax year.
3. **Check.** The office looks at each person and says "I have checked it". Now the numbers are kept. A month can be checked as soon as it has begun, and not while somebody in it has no salary.
4. **Approve.** Vidya works everything out once more. If something is different by now, nothing is approved, and the month has to be checked again. After the approval everybody in it gets a message that the payslip is ready, without any amount.
5. **Pay.** The school pays from its own bank. Vidya says how much is needed there: for the staff, the PF office, the ESI office and the taxes. Then the office notes who was paid, on which day, and how: bank, cash or cheque.
6. **Payslip.** In the app the amounts are hidden until somebody taps the eye. The office can print one payslip, or all of a month, one on each sheet.

**The months go one after another**, because tax, ESI and advances of one month build on those before. The school begins with the month it wants, from October 2026 on. Months before the first approved one cannot be added later.

## How a salary is worked out

1. **Paid days.** Each part of the salary × paid days ÷ days of the month, to whole rupees. All days of the calendar count, also Sundays and holidays. So somebody who joins on the 16th of a month with 31 days gets 16 of 31.
2. **What is added:** bonus, overtime, leave paid out, pay for an earlier month, and so on.
3. **The wages that count** for PF, ESI and the limit of the cuts: all parts without house rent and travel allowance. If these two are more than half of the salary, what is above the half counts too. Pay for an earlier month counts. Bonus and overtime do not, only ESI is also paid on overtime.
4. **PF**, when the school and the person have it: 12% of the wages, up to ₹25,000 of them, or of all wages if the person wants that. The school adds 12% too, of which 8.33% of the wages up to the limit goes into the pension, and pays the insurance and the charge of the PF office. The charge is at least ₹500 a month for the whole school.
5. **ESI**, when the school has it: for people whose wages of a whole month are ₹21,000 or less. 0.75% from the person, 3.25% from the school, each rounded up to a whole rupee. After a raise above the limit it goes on until the end of the half year, 31 March or 30 September. Whoever earns ₹176 a day or less pays no own share.
6. **Professional tax and welfare fund** of the state, from the table that the school has entered. Without one: nothing.
7. **Income tax:** Vidya adds up what was earned in this tax year, from April to March, and what is still expected, takes the tax of the whole year by the new rules, and spreads what is missing over the months that are left. So a bonus or an unpaid month is set right by the months after it. With the rates of today a salary of up to ₹12,75,000 in the year has no tax. For somebody with the old rules the office types a fixed amount for each month. **What was earned since April before Vidya, or at another employer,** the office enters in the details of the person, also when it was nothing. Until then the month names everybody for whom it can be missing: all, when the school began with Vidya after April, and later whoever joined or came back in this tax year. Vidya still works out the tax, and nothing is blocked.
8. **Cuts typed by the office**, then **advances**. An advance is cut only as far as all cuts together stay within half of the wages. The rest waits for the next month. If the other cuts alone are more than half, they are still cut, and the page warns. The half is of the whole month: when somebody is settled after the month was paid, the wages and cuts of that payslip count too.

**An example**, worked out by the server. A teacher earns ₹18,000 basic pay and ₹6,000 house rent, was absent for one day in November 2026, and pays back an advance of ₹10,000 with ₹2,000 a month. The school has PF, and no ESI.

| Line | How | ₹ |
| --- | --- | ---: |
| Basic pay | 18,000 × 29 ÷ 30 | 17,400 |
| House rent | 6,000 × 29 ÷ 30 | 5,800 |
| **Pay before cuts** | | **23,200** |
| PF | 12% of 17,400. House rent does not count, because it is less than half | − 2,088 |
| Income tax | Far below the limit of the year | 0 |
| Advance | 2,000 fit: all cuts may be 8,700, half of 17,400 | − 2,000 |
| **Take-home pay** | | **19,112** |

The school pays on top: ₹1,449 for the pension, ₹639 for PF, ₹87 for the insurance, and the charge of the PF office: ₹87, or ₹500 if that is all of the school in this month.

## Days without pay

| The day | What is not paid |
| --- | --- |
| Absent, without leave | The whole day |
| Half day | Half |
| Late, or "on leave" as a mark without approved leave | Nothing |
| Paid leave | Nothing |
| Leave without pay | The day, or the half |
| Half a day of leave, and marked absent | The other half too |
| The school is closed, says the [calendar](CALENDAR.md) | Nothing, unless leave without pay of a kind that counts every day lies on it |
| **Nobody marked it** | **Nothing: it is paid.** The page says how many there are |

If the school does not use the part Staff attendance, everybody is paid for all days without unpaid leave.

## Bonus, cuts and advances

- **For one month only:** bonus, overtime, leave paid out, pay for an earlier month, something else, or a cut. For one person, or the same for many: one amount, or a percentage of the wages that count. The person sees the name on the payslip.
- **No bonus comes by itself.** The school decides and types it. An amount for overtime is typed too, because Vidya knows no hours.
- **An advance** has an amount, the part for each month, and the first month. The part can change at any time, and a later first month makes a pause.
- What is given back in cash is entered at the advance. An advance can be removed as long as nothing has come back.

## Joining, leaving and the final settlement

- **Joining:** paid from the joining date on. Without a date the whole month is paid.
- **Away for a whole month,** left and back by now: this person is not in that month, unless the office has entered something for it.
- **Leaving:** whoever has a last working day in a month is not in that month but has a **final settlement**, also when it is the last day of the month. It waits on the first page of Payroll until it is paid, also when its month is before the first one that the school has approved. It can be checked from the last working day on.
- **What Vidya suggests there:** the day until which the pay is due, two working days after the last one, and the gratuity: wages of a whole month × 15 ÷ 26 for each year, from 5 years on, at most ₹20,00,000. More than 6 months over count as one more year. One press enters it. Without a joining date there is no suggestion. The years count from the day on which the person came back last, not from the first joining date, and never include time for which a settlement has already paid a gratuity. The page says from which day it counts.
- **What the office enters:** leave that is paid out, and notice that was paid or not worked. Vidya works out no amount for it.
- **Entered for a later month already,** a bonus, pay for an earlier month or a cut: the settlement takes it, because no month comes after it. The line has its month behind the name, such as "Bonus (01/2027)".
- **Advances** are taken as a whole. If the pay is not enough, the page says how much stays open. Nobody collects that by itself.
- **The month was approved before the last day was known:** then its days are paid already, and the settlement has only what comes on top.
- **The login is closed after the last working day**, also for a parent who keeps the parent side: the payslips are no longer in the app. So print the settlement and hand it over.
- **Somebody comes back:** the next month is a normal one again.

## When something changes after the approval

An approved payslip never changes by itself.

| What changes | What happens |
| --- | --- |
| Attendance or leave of a day up to the day of the approval | Refused |
| A day after it, because the month was approved before its end | It can be marked. The day was paid as worked. **Nothing is cut by itself:** the next month names the person and the days, and the office decides. Once that month is approved too, these days are closed as well |
| Leave without pay that was cut already, and cancelled later | The next month says so. The office enters it as pay for an earlier month |
| A salary, bonus or cut for this month | Refused. A new salary begins with the next month, the rest is entered there |
| Joining date or last working day | Refused when it changes paid days |
| Somebody worked in an approved month but is on no payslip, for example because the person stays after all or was entered late | Every open month and the first page name the person, the month and the days until the office says "Is settled". The pay for it goes into the next month as pay for an earlier month. "Is settled" alone pays nothing |
| A bonus or cut stands for an approved month, but the person was not in it because of a last working day that has moved since | No month takes it by itself. It stays on the page of the person, and the office enters it again for the next month |
| A holiday entered later for a day of this month | Nothing: no payslip changes, also when somebody was marked absent on that day. What the school wants to give back is entered as pay for an earlier month |
| A rate of the law, or the settings of the school | Only months that are not approved yet |

**Take the approval back:** with a reason, by whoever may approve. The payslips go, everybody in it gets a message that theirs is being corrected, and the month is open again. It is not possible while somebody is marked as paid, after a later month was approved, after somebody in it was settled, or while days of this month are noted as settled by hand.

## The rates of the law

The rates stand in no code. They are in one list for all schools, each with the month from which it holds and the place where it is written. A school sees them under "Payroll settings" and cannot change them.

**When a rate changes:** in the Super Admin panel open "Payroll rates", press "Add a new version" at the rate, choose the month, change the number, and write where it stands. From that month on it holds for every school. Old payslips stay as they are.

- A new version cannot begin in a month that is over, and must begin later than the newest one of its kind.
- A wrong version can be removed until a school has checked a month with it. After that it stays, and the right one can begin with the next month. A school that has only checked can take the check back, and then it can go.
- **Every April you have to look up the income tax** and add a version, also when nothing changed. Until then you and every school see a note from April on. The old rates go on: Vidya stops nobody.

## Who reads what

- Salaries, payslips and the numbers of the PF and ESI offices are only for those who may see salaries, and for the person. Both numbers are stored encrypted.
- The activity log and the messages never have an amount, and no number of the PF or ESI office. The log says who, which month and what kind of change. Notes at an advance are not in the log either.

## Rights and module

| Permission | School admin | Principal | Accountant | Teacher |
| --- | --- | --- | --- | --- |
| See salaries | yes | | yes | |
| Prepare the payroll | yes | | yes | |
| Approve the payroll | yes | | | |

- All three are for the whole school. Preparing and approving need "See salaries" and "See staff". The own payslips need no right.
- **The principal sees no salaries** until the school gives the right.
- The same person can check and approve, also the own salary. A small school has nobody else. Both steps stand in the log with the name.
- **Whoever may give new passwords must also be allowed to see salaries**, because that person could open the payslips of others.
- **What happens at the update:** whoever was given "Give new passwords" by the school, as a person or with a role, but may not see salaries, can no longer give passwords until the school decides: give "See salaries" too, or leave it. This is so in every school, also in one without the part Payroll. At attendance and leave the new right came by itself. Here it does not, on purpose: nobody should see salaries because of an update. School admins lose nothing, and an accountant only if the school has taken "See salaries" away. The page Rights shows which right is missing. No message is sent, so tell the schools.
- An accountant now has rights that a principal does not have. So a principal who may change staff or give passwords can no longer do that to the accountant, unless the school gives the principal the same rights.
- It is the part **Payroll** in the group Staff, for higher plans or as an extra. The plan "Everything" has it, so after the update every school on that plan sees it. Switched off, nobody enters or approves anything. The office can still look at what was checked or approved. Staff no longer see "My payslips" in the menu and find the old ones only through the message. Nothing is deleted.

## Where it stands

- **Data:** migration 0016. `payroll_rules` has the rates, for all schools. `payroll_settings`, `salaries`, `salary_parts` and `pay_details` have what the office enters once, `pay_extras`, `advances` and `advance_returns` what comes in between. `payroll_runs` has a row only for a month or a settlement that was checked, `payslips` each payslip as it was, `advance_cuts` what was cut of an advance, and `pay_by_hand` the days that the office has settled in another way.
- **Server:** `pay.rs` is only arithmetic, without database and clock. `payroll_month.rs` collects the days and works out a month, `payroll.rs` checks, approves and notes the payment, `salaries.rs` has what the office enters, `payroll_rules.rs` the rates.
- **Panel:** Payroll with the months and settlements, one month, one person, the settings, and the payslips to print. In the Super Admin panel "Payroll rates".
- **App:** the page `payslips`. Nothing else of payroll is in the app.
- What the panel and the app work out is in `packages/shared/src/payroll.ts`, with tests.

## What I chose for you

1. Vidya works out and keeps records. It moves no money and files nothing.
2. No Excel reports, because you dropped them.
3. The principal sees no salaries at the start.
4. Whoever may give new passwords must be allowed to see salaries, and nobody gets that right by the update.
5. A day that nobody marked is paid. Better pay one day too many than cut one by mistake.
6. A month can be approved before it is over, for schools that pay before its last day. What comes after is not cut by itself, the next month tells the office.
7. The office types every bonus. As I read it, the part of the wage law about the yearly bonus leaves out schools.
8. The first month is October 2026, because the new PF limit holds from then on and I entered no older one.
9. Income tax by the new rules only. The old ones only as a fixed amount.
10. Somebody whose login is closed gets the last payslip on paper.
11. The salaries in the demo schools are invented.

Not in this version: files for the PF, ESI or tax office, a file for the bank, Form 16, reports in Excel, the payslip as a PDF by e-mail, salaries from an Excel file, overtime from hours, asking for an advance in the app, and a yearly bonus that is worked out.

## The school's accountant must check

I am not an accountant. I compared these rates with the places named here on 29/12/2026. The migration has the same list.

| Rate | Holds from | Numbers | Where it is written |
| --- | --- | --- | --- |
| What counts as wages | 12/2025 | House rent and travel allowance do not count up to 50% of the salary | Code on Wages 2019, section 2(y); FAQ of the Ministry of Labour, 25/10/2026 |
| PF | 10/2026 | Limit ₹25,000, person 12%, school 12%, of that pension 8.33%, insurance 0.5%, charge 0.5% and at least ₹500 | S.O. 5109(E), 17/09/2026 |
| ESI | 04/2026 | Limit ₹21,000, person 0.75%, school 3.25%, no own share up to ₹176 a day | esic.gov.in/contribution; FAQ of the Ministry of Labour, December 2026 |
| Income tax, new rules | 04/2026 | Standard deduction ₹75,000. Up to ₹4,00,000: 0%, ₹8,00,000: 5%, ₹12,00,000: 10%, ₹16,00,000: 15%, ₹20,00,000: 20%, ₹24,00,000: 25%, above: 30%. No tax up to ₹12,00,000 (rebate of at most ₹60,000). Surcharge above ₹50,00,000: 10%, ₹1,00,00,000: 15%, ₹2,00,00,000: 25%. Cess 4% | Income-tax Act 2025, section 202; Budget 2026 |
| Gratuity | 12/2025 | 15 days of wages for each year, a month has 26, from 5 years on, at most ₹20,00,000 | Code on Social Security 2020; FAQ, 25/10/2026 |
| Limit of all cuts | 12/2025 | 50% of the wages | Code on Wages 2019, section 18(3) |

Above all these, in this order:

1. **PF with the new limit of ₹25,000:** the limit and all shares, and who in the school has to be in PF and in the pension. Vidya takes everybody as a member with pension until the office changes it, whatever the age and the salary.
2. **Half of the pay counts as wages:** which parts of the school's salaries are house rent or travel allowance, and which are "other". This decides PF, ESI, gratuity and the limit of the cuts.
3. **Income tax:** only the new rules are worked out. **The standard deduction of ₹75,000 I have not read on an official page.** If the school begins in the middle of a tax year, somebody has to enter for each person what was earned and cut since April. Without it the tax can be too low or too high. The page of the month names these people, but does not stop anybody.
4. **Leave paid out:** in a final settlement Vidya takes it as free of tax, whatever the amount: it knows no limit. Paid out in a normal month it is taxed. Is that right for this school?
5. **Gratuity:** Vidya takes it as free of tax without a limit, also when the office types more than the law asks for. It counts from the joining date, or from the day on which the person came back last, to the last working day. Is that right also after a short time away? It needs 5 full years for everybody. Is there another rule for somebody with a contract for a fixed time, or after a death?
6. **Bonus:** does the yearly bonus of the law really not hold for this school? And is there a promise in the contracts?
7. **ESI in the first months:** does the school have to be in ESI? Whoever was in it before Vidya and earns more than the limit now stays in until the end of the half year. The office has to enter that day, Vidya cannot know it.
8. **Professional tax and welfare fund of the state:** Vidya fills in none. The accountant enters the table of the state. Both are taken from the whole pay before cuts, also from a bonus, pay for an earlier month, leave paid out or a gratuity. Is that right in this state?
9. **The pay is due two working days after the last one.** Vidya only shows the day. When a normal month has to be paid, it does not say.
10. **The payslip:** has it all that the law asks for, and how long must it be kept? See [LEGAL_TO_CONFIRM.md](LEGAL_TO_CONFIRM.md), number 18.

For the first month work out three or four people by hand and compare: one with PF, one above ₹25,000, one with unpaid days, one with income tax.

## Not yet seen on a screen

The rules on the server have tests. The pages were built without a browser and without a phone, so nobody has looked at them yet: everything under "Payroll" on the panel, the salary of a person on the page "Staff", the printed payslip, "Payroll rates" in the Super Admin panel, and "My payslips" in the app with its new picture.

To look at them, run `npm run dev`. Demo schools that are there already have no salaries: enter them first. `npm run dev:fresh` brings them from October 2026 on, with PF, but it **deletes the local data first**. All logins are in the [README](../README.md#demo-logins).

1. Panel, as the admin of ABC (`100001`): open Payroll, then "Payroll settings". Compare the rates with the table above.
2. Open November 2026 and press the name of `T1`: ₹24,000, of that ₹2,160 for PF. On top stands that nobody has entered what was earned since April: enter "Nothing" for `T1`, and that name goes. Add a bonus for `T1`, then one for many.
3. As `ACC1`: check November. "Approve" must not be there. As `PRIN1`: there is no Payroll in the menu.
4. As `ADMIN1`: approve November. Under Staff attendance a day in November can no longer be saved.
5. App, as `T1`: the message leads to the payslip. The amounts are hidden until you tap the eye.
6. Panel: mark two people as paid, take one back, then try to take the approval back: first nobody may be marked as paid. Print all payslips.
7. In the month press `T1`, then "Salary and payslips of this person": enter an advance and a new salary. Then look at December.
8. Staff: give `H1` a joining date in 2018, then "Leaves the school" with yesterday as the last day. Payroll now has a final settlement. Add the gratuity, check, approve and print it.
9. Super Admin, "Payroll rates": add a version for the next month, look at it, remove it.
10. All of it once in Hindi, the panel once in a narrow window, and one payslip once on real paper.

**Done when** (each has a test)

- A month goes from the salary to the payslip in the app, and everybody sees only the own one.
- When something changes between check and approval, nothing is approved. Two who approve at the same moment do it once.
- No amount and no number of an office stands in the log or in a message.
- Days up to the approval stay as they are, and later ones are told with the next month.
- Whoever joined in the middle of a month is paid by the days.
- An advance comes back in parts and in cash, and a settlement takes the rest.
- Whoever worked in an approved month without being paid is named until it is settled.
- What was entered for a month after the last working day comes with the settlement, and once only.
- A gratuity counts from the last return, and nobody gets one twice for the same years.
- Whoever was away for a whole month is not in it.
- The month names whoever may have earned something before in this tax year, until somebody enters it.
- The tax counts what was earned before, and ESI goes on after a raise until its half year ends.
- A new rate changes no old payslip, and a rate that a school uses cannot go.
- With the module off the office can look, and nobody can change anything.
