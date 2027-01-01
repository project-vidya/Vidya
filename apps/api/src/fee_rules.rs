//! The arithmetic of fees, without database and clock: which periods a fee bills in a year, the late fee
//! on a day, a concession, and how a payment covers the dues. `packages/shared/src/fees.ts` repeats
//! the late fee, the spreading and the receipt number with the same tests, so that the panel, the
//! phone and the server agree. Money is `Decimal`, never a float.

use crate::models::{ConcessionType, FeeCycle, FineType};
use chrono::{Datelike, Months, NaiveDate, TimeDelta};
use rust_decimal::{Decimal, RoundingStrategy::MidpointAwayFromZero};

/// How a fee grows after its last day.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Fine {
    pub kind: FineType,
    pub amount: Decimal,
    /// The most of a fine by the day. None: no end
    pub cap: Option<Decimal>,
    /// Days after the last day before the late fee begins
    pub grace_days: u8,
}

impl Fine {
    pub const NONE: Fine = Fine {
        kind: FineType::None,
        amount: Decimal::ZERO,
        cap: None,
        grace_days: 0,
    };

    /// The last day on which it can be paid without a late fee.
    pub fn last_day(&self, due_on: NaiveDate) -> NaiveDate {
        due_on + TimeDelta::days(self.grace_days.into())
    }
}

/// The late fee of a due with this last day when it is paid on `day`. Nothing on the last day itself.
pub fn late_fee(fine: &Fine, due_on: NaiveDate, day: NaiveDate) -> Decimal {
    let last = fine.last_day(due_on);
    if day <= last {
        return Decimal::ZERO;
    }
    match fine.kind {
        FineType::None => Decimal::ZERO,
        FineType::Flat => fine.amount,
        FineType::PerDay => {
            let days = Decimal::from((day - last).num_days());
            let all = fine.amount * days;
            fine.cap.map_or(all, |cap| all.min(cap))
        }
    }
}

/// Months between two bills of a cycle. None: once a year.
fn months_of(cycle: FeeCycle) -> Option<u32> {
    match cycle {
        FeeCycle::Monthly => Some(1),
        FeeCycle::Quarterly => Some(3),
        FeeCycle::HalfYearly => Some(6),
        FeeCycle::Yearly | FeeCycle::OneTime => None,
    }
}

/// One bill of a fee: the first day of the period it is for, and the last day to pay it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Period {
    pub starts: NaiveDate,
    pub ends: NaiveDate,
    pub due_on: NaiveDate,
}

/// The periods of a fee in a school year. Each starts on the first of a month, from the month the year
/// starts in; its last day is `due_day` of that month, but never before the year starts.
pub fn periods(cycle: FeeCycle, year: (NaiveDate, NaiveDate), due_day: u8) -> Vec<Period> {
    let (starts_on, ends_on) = year;
    let first = starts_on.with_day(1).unwrap_or(starts_on);
    let step = months_of(cycle);
    let mut all = vec![];
    let mut starts = first;
    while starts <= ends_on {
        let next = match step {
            Some(n) => starts + Months::new(n),
            None => ends_on + TimeDelta::days(1),
        };
        let day = u32::from(due_day.clamp(1, 28));
        let due_on = starts.with_day(day).unwrap_or(starts).max(starts_on);
        let ends = (next - TimeDelta::days(1)).min(ends_on);
        all.push(Period {
            starts,
            ends,
            due_on,
        });
        if step.is_none() {
            break;
        }
        starts = next;
    }
    all
}

/// Whether a student who came on `admitted` pays for this period. A one-time fee is always paid; for
/// the others, a period that was over before the child came is not.
pub fn billed(cycle: FeeCycle, period: &Period, admitted: Option<NaiveDate>) -> bool {
    cycle == FeeCycle::OneTime || admitted.is_none_or(|day| day <= period.ends)
}

/// To two places, half a paisa up.
pub fn paise(x: Decimal) -> Decimal {
    x.round_dp_with_strategy(2, MidpointAwayFromZero)
}

/// What the concessions that hold take off this amount, never more than all of it.
pub fn concession(amount: Decimal, all: &[(ConcessionType, Decimal)]) -> Decimal {
    let off: Decimal = all
        .iter()
        .map(|(kind, value)| match kind {
            ConcessionType::Percent => paise(amount * value / Decimal::ONE_HUNDRED),
            ConcessionType::Flat => *value,
        })
        .sum();
    off.min(amount).max(Decimal::ZERO)
}

/// A due as a payment sees it, in the order it is paid: the oldest first.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Owed {
    pub id: u64,
    /// What is left of it on the day of the payment, its late fee included
    pub owed: Decimal,
}

/// How a payment covers dues: the oldest first, each in full before the next. None when it is more than
/// all of them together: money that covers nothing is not taken.
pub fn spread(dues: &[Owed], amount: Decimal) -> Option<Vec<(u64, Decimal)>> {
    let mut left = amount;
    let mut out = vec![];
    for d in dues {
        if left <= Decimal::ZERO {
            break;
        }
        if d.owed <= Decimal::ZERO {
            continue;
        }
        let take = left.min(d.owed);
        out.push((d.id, take));
        left -= take;
    }
    (left.is_zero()).then_some(out)
}

/// The number of a receipt: R-2026-27-0001. The year by its name, the number of at least four digits.
pub fn receipt_no(year: &str, n: u32) -> String {
    format!("R-{year}-{n:04}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(s: &str) -> Decimal {
        s.parse().unwrap()
    }

    fn day(s: &str) -> NaiveDate {
        s.parse().unwrap()
    }

    fn flat(amount: Decimal, grace: u8) -> Fine {
        Fine {
            kind: FineType::Flat,
            amount,
            cap: None,
            grace_days: grace,
        }
    }

    // The same cases as `fees.test.ts`
    #[test]
    fn the_late_fee_begins_after_the_last_day_and_the_grace_days() {
        let due = day("2026-04-10");
        let f = flat(d("200"), 0);
        assert_eq!(late_fee(&f, due, day("2026-04-10")), d("0"));
        assert_eq!(late_fee(&f, due, day("2026-04-11")), d("200"));
        assert_eq!(late_fee(&f, due, day("2026-06-30")), d("200"));
        let f = flat(d("200"), 5);
        assert_eq!(late_fee(&f, due, day("2026-04-15")), d("0"));
        assert_eq!(late_fee(&f, due, day("2026-04-16")), d("200"));
        let f = Fine {
            kind: FineType::PerDay,
            amount: d("10"),
            cap: Some(d("100")),
            grace_days: 2,
        };
        assert_eq!(late_fee(&f, due, day("2026-04-13")), d("10"));
        assert_eq!(late_fee(&f, due, day("2026-04-17")), d("50"));
        assert_eq!(late_fee(&f, due, day("2026-05-30")), d("100"));
        assert_eq!(late_fee(&Fine::NONE, due, day("2027-01-01")), d("0"));
    }

    #[test]
    fn a_payment_covers_the_oldest_due_first() {
        let dues = [
            Owed {
                id: 1,
                owed: d("1200"),
            },
            Owed {
                id: 2,
                owed: d("0"),
            },
            Owed {
                id: 3,
                owed: d("1000"),
            },
        ];
        assert_eq!(
            spread(&dues, d("1500")),
            Some(vec![(1, d("1200")), (3, d("300"))])
        );
        assert_eq!(spread(&dues, d("1200")), Some(vec![(1, d("1200"))]));
        assert_eq!(
            spread(&dues, d("2200")),
            Some(vec![(1, d("1200")), (3, d("1000"))])
        );
        assert_eq!(spread(&dues, d("2200.01")), None);
    }

    #[test]
    fn receipt_numbers_have_four_digits_at_least() {
        assert_eq!(receipt_no("2026-27", 1), "R-2026-27-0001");
        assert_eq!(receipt_no("2026-27", 12345), "R-2026-27-12345");
    }

    #[test]
    fn a_year_has_twelve_months_four_quarters_and_one_bill_once() {
        let year = (day("2026-04-01"), day("2027-03-31"));
        let months = periods(FeeCycle::Monthly, year, 10);
        assert_eq!(months.len(), 12);
        assert_eq!(
            months[0],
            Period {
                starts: day("2026-04-01"),
                ends: day("2026-04-30"),
                due_on: day("2026-04-10")
            }
        );
        assert_eq!(months[11].due_on, day("2027-03-10"));
        assert_eq!(months[11].ends, day("2027-03-31"));
        let quarters = periods(FeeCycle::Quarterly, year, 15);
        let starts: Vec<_> = quarters.iter().map(|p| p.starts).collect();
        assert_eq!(
            starts,
            [
                day("2026-04-01"),
                day("2026-07-01"),
                day("2026-10-01"),
                day("2027-01-01")
            ]
        );
        assert_eq!(periods(FeeCycle::HalfYearly, year, 10).len(), 2);
        let once = periods(FeeCycle::OneTime, year, 10);
        assert_eq!(once.len(), 1);
        assert_eq!(once[0].ends, day("2027-03-31"));
        // A year that starts after the due day of its first month
        let late = periods(
            FeeCycle::Monthly,
            (day("2026-04-15"), day("2027-03-31")),
            10,
        );
        assert_eq!(late[0].due_on, day("2026-04-15"));
    }

    #[test]
    fn who_came_later_pays_from_the_month_they_came() {
        let year = (day("2026-04-01"), day("2027-03-31"));
        let months = periods(FeeCycle::Monthly, year, 10);
        let came = Some(day("2026-10-20"));
        let paid = months.iter().filter(|p| billed(FeeCycle::Monthly, p, came));
        assert_eq!(paid.count(), 6);
        let once = periods(FeeCycle::OneTime, year, 10);
        assert!(billed(FeeCycle::OneTime, &once[0], Some(day("2027-03-31"))));
        assert!(billed(FeeCycle::Monthly, &months[0], None));
    }

    #[test]
    fn a_concession_is_never_more_than_the_fee() {
        let all = [
            (ConcessionType::Percent, d("25")),
            (ConcessionType::Flat, d("100")),
        ];
        assert_eq!(concession(d("1200"), &all), d("400"));
        assert_eq!(
            concession(d("333"), &[(ConcessionType::Percent, d("50"))]),
            d("166.50")
        );
        assert_eq!(concession(d("50"), &all), d("50"));
        assert_eq!(concession(d("50"), &[]), d("0"));
    }
}
