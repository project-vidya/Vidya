//! Works out what everybody gets in a month: collects the salary, the days, the bonuses and the
//! advances, and hands them to `pay.rs`, which does the arithmetic. It only reads. The same month is
//! worked out again each time somebody looks, checks or approves, so what was changed in between
//! shows.

use crate::{
    attendance::{day_of, days_of},
    calendar::Calendar,
    db::SchoolDb,
    error::*,
    models::*,
    modules::{Module, Modules},
    pay::{self, Advance, Esi, Extra, Month, Part, Person, PersonPf, Slip, Tax, TaxYear, Used},
    payroll_rules::{Rates, first_of, month_text},
    salaries::{advances_of, details_of, school_settings},
    staff::breaks,
    staff_attendance::marks_of,
    staff_leave::{LeaveDay, leave_on},
    superadmin::{today_in_india, year_of},
    timetable::version_of,
};
use chrono::{DateTime, Datelike, Months, NaiveDate, Utc};
use pay_extras::Column as X;
use rust_decimal::Decimal;
use sea_orm::{sea_query::Condition, *};
use serde::{Deserialize, Serialize};
use staff_members::Column as M;
use std::{
    cmp::{max, min},
    collections::{BTreeSet, HashMap, HashSet, hash_map::Entry},
};
use utoipa::ToSchema;

// ── Days ────────────────────────────────────────────────────────────────────

/// What is known about somebody on one day
#[derive(Clone, Copy)]
struct Day {
    leave: Option<LeaveDay>,
    mark: Option<Mark>,
    /// The calendar closes the whole school
    closed: bool,
    /// Today or before
    has_come: bool,
}

impl Day {
    /// So much of the day is not paid.
    fn unpaid(self) -> Decimal {
        let off = self.leave.map_or(Decimal::ZERO, |l| l.fraction);
        let unpaid = match self.leave {
            Some(leave) => leave.unpaid,
            None => Decimal::ZERO,
        };
        if self.closed {
            return unpaid;
        }
        // The mark is about what the leave has left of the day
        unpaid
            + match self.mark {
                Some(Mark::Absent) => (Decimal::ONE - off).max(Decimal::ZERO),
                Some(Mark::HalfDay) if self.leave.is_none() => Decimal::new(5, 1),
                _ => Decimal::ZERO,
            }
    }

    /// Somebody should have marked it. It is paid all the same.
    fn is_unmarked(self) -> bool {
        let away = self.leave.is_some_and(|l| l.fraction >= Decimal::ONE);
        self.has_come && !self.closed && !away && self.mark.is_none()
    }
}

/// The days of a person in this month: from the joining date up to the last day, without the time between
/// leaving and coming back.
fn employed(
    (first, last): (NaiveDate, NaiveDate),
    joined: Option<NaiveDate>,
    left: Option<NaiveDate>,
    away: &[(NaiveDate, NaiveDate)],
) -> Vec<NaiveDate> {
    let from = joined.map_or(first, |day| max(day, first));
    let to = left.map_or(last, |day| min(day, last));
    let days = from.iter_days().take_while(|day| *day <= to);
    days.filter(|day| !away.iter().any(|(a, b)| (*a..=*b).contains(day)))
        .collect()
}

/// All that says what the days of a time are worth, for everybody.
struct Register {
    range: (NaiveDate, NaiveDate),
    marks: HashMap<(u64, NaiveDate), Mark>,
    leave: HashMap<(u64, NaiveDate), LeaveDay>,
    away: HashMap<u64, Vec<(NaiveDate, NaiveDate)>>,
    closed: HashSet<NaiveDate>,
    /// Up to here somebody should have marked. Empty: without the staff attendance nobody has to
    marked_until: Option<NaiveDate>,
}

impl Register {
    async fn load(db: &SchoolDb, range: (NaiveDate, NaiveDate)) -> Res<Self> {
        let (from, to) = range;
        let calendar = Calendar::load(db, from, to).await?;
        let days = from.iter_days().take_while(|day| *day <= to);
        let marking = Modules::load(db).await?.on(Module::StaffAttendance);
        Ok(Self {
            range,
            marks: marks_of(db, from, to).await?,
            leave: leave_on(db, from, to).await?,
            away: breaks(db, from, to).await?,
            closed: days
                .filter(|day| calendar.closed(*day, None).is_some())
                .collect(),
            marked_until: marking.then(today_in_india),
        })
    }

    /// The days on which this person works here.
    fn days(&self, w: &Worker) -> Vec<(NaiveDate, Day)> {
        let away = self.away.get(&w.id).map_or(&[][..], Vec::as_slice);
        let days = employed(self.range, w.joined_on, w.left_on, away).into_iter();
        days.map(|on| {
            let day = Day {
                leave: self.leave.get(&(w.id, on)).copied(),
                mark: self.marks.get(&(w.id, on)).copied(),
                closed: self.closed.contains(&on),
                has_come: self.marked_until.is_some_and(|until| on <= until),
            };
            (on, day)
        })
        .collect()
    }
}

/// Only the days of which something is not paid.
fn unpaid_days(days: &[(NaiveDate, Day)]) -> Vec<(NaiveDate, Decimal)> {
    let unpaid = days.iter().map(|(on, day)| (*on, day.unpaid()));
    unpaid.filter(|(_, part)| !part.is_zero()).collect()
}

// ── Periods ─────────────────────────────────────────────────────────────────

fn month_no(month: NaiveDate) -> i32 {
    month.year() * 12 + month.month0() as i32
}

/// The first of April before or on this month.
pub(crate) fn tax_year(month: NaiveDate) -> NaiveDate {
    year_of(month).map_or(month, |(_, starts_on, _)| starts_on)
}

/// The contribution period of ESI: from April to September, and from October to March.
fn esi_period(month: NaiveDate) -> NaiveDate {
    let back = (month.month0() + 3) % 6;
    month.checked_sub_months(Months::new(back)).unwrap_or(month)
}

/// How many months of the tax year are still paid, with this one. `left` is the last day, when it is
/// known.
fn months_left(month: NaiveDate, left: Option<NaiveDate>) -> u32 {
    let march = month_no(tax_year(month)) + 11;
    let end = left.map_or(march, |day| min(march, month_no(day)));
    max(1, end - month_no(month) + 1) as u32
}

// ── What comes out ──────────────────────────────────────────────────────────

/// A month with everybody, or the final settlement of one person in the month of the last day
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Which {
    pub month: NaiveDate,
    pub person: Option<u64>,
}

impl Which {
    pub fn kind(self) -> RunKind {
        match self.person {
            None => RunKind::Month,
            Some(_) => RunKind::Final,
        }
    }

    /// As it stands in the address of a page: 2026-12, or F17-2026-12.
    pub fn text(self) -> String {
        match self.person {
            None => month_text(self.month),
            Some(user) => format!("F{user}-{}", month_text(self.month)),
        }
    }

    pub fn last_day(self) -> NaiveDate {
        last_day_of(self.month)
    }

    /// What was typed in and belongs to this run. After a settlement there is no other run, so it
    /// takes the later months too: the last day may have been entered after them.
    pub fn typed_in(self) -> Condition {
        let open = Condition::all().add(X::PayslipId.is_null());
        match self.person {
            None => open.add(X::Month.eq(self.month)),
            Some(user) => open.add(X::Month.gte(self.month)).add(X::UserId.eq(user)),
        }
    }
}

fn last_day_of(month: NaiveDate) -> NaiveDate {
    days_of(&month_text(month)).map_or(month, |(_, last)| last)
}

/// Why it is good to look at this person twice
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum PayNote {
    /// There was no payslip in the last twelve months
    New,
    /// Another salary than on the last payslip
    SalaryChanged,
    /// Something was typed in for this month only
    Extras,
    /// Had other pay in this tax year, or may have had, and nobody has entered how much. So the
    /// income tax can be wrong
    EarnedBefore,
}

/// Who it is about, as it was then. Stored with the payslip
#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct About {
    pub name: String,
    pub login_id: String,
    pub job_title: Option<String>,
    pub joined_on: Option<NaiveDate>,
    pub left_on: Option<NaiveDate>,
    pub unmarked: u32,
    pub notes: Vec<PayNote>,
    /// Of the payslip before
    pub last_net: Option<Decimal>,
    /// The days that were not paid, and how much of each
    #[serde(default)]
    pub unpaid_on: Vec<(NaiveDate, Decimal)>,
    /// See `RunRow`
    #[serde(default)]
    pub after_last: Decimal,
}

pub(crate) struct OnePay {
    pub user_id: u64,
    pub about: About,
    pub slip: Slip,
    pub has_esi: bool,
    /// What was typed in for this month
    pub extras: Vec<u64>,
    /// Of a whole month, for the gratuity
    pub wages: Decimal,
}

/// Somebody who should be paid, but nobody has entered what
#[derive(Serialize, ToSchema)]
pub struct WithoutSalary {
    pub user_id: u64,
    pub name: String,
    pub login_id: String,
    pub job_title: Option<String>,
    pub left_on: Option<NaiveDate>,
}

pub(crate) struct Worked {
    pub rates: Rates,
    /// By name
    pub people: Vec<OnePay>,
    pub missing: Vec<WithoutSalary>,
}

impl Worked {
    /// Stands for all of it. Not for what does not change a payslip, such as a day that has gone by
    /// without a mark. But for unpaid days after the last approval: this run is the last one that
    /// tells them.
    pub fn version(&self) -> String {
        let of_person = |p: &OnePay| {
            let a = &p.about;
            let who = (&a.name, &a.login_id, &a.job_title, a.joined_on, a.left_on);
            let unpaid = (&a.unpaid_on, a.after_last);
            serde_json::json!([p.user_id, who, p.slip, p.has_esi, p.extras, unpaid])
        };
        let people: Vec<_> = self.people.iter().map(of_person).collect();
        let missing: Vec<_> = self.missing.iter().map(|m| m.user_id).collect();
        version_of(&(self.rates.ids(), people, missing))
    }
}

// ── Collecting ──────────────────────────────────────────────────────────────

/// Approved payslips, joined with their run.
pub(crate) fn approved() -> Select<payslips::Entity> {
    use {payroll_runs::Column as R, payslips::Column as P};
    let run: RelationDef = payslips::Entity::belongs_to(payroll_runs::Entity)
        .from((P::SchoolId, P::RunId))
        .to((R::SchoolId, R::Id))
        .into();
    payslips::Entity::find()
        .join(JoinType::InnerJoin, run)
        .filter(R::Status.eq(RunStatus::Approved))
}

/// The numbers of an earlier payslip
#[derive(FromQueryResult)]
struct Earlier {
    id: u64,
    user_id: u64,
    month: NaiveDate,
    kind: RunKind,
    taxable: Decimal,
    tax: Decimal,
    net: Decimal,
    has_esi: bool,
    approved_at: Option<DateTime<Utc>>,
}

/// Approved payslips of the last twelve months and of this one, oldest first.
async fn earlier(db: &SchoolDb, which: Which) -> Res<HashMap<u64, Vec<Earlier>>> {
    use payslips::Column as P;
    let from = which.month.checked_sub_months(Months::new(12));
    let mut q = approved()
        .filter(P::Month.between(from.unwrap_or(which.month), which.month))
        .select_only()
        .columns([P::Id, P::UserId, P::Month])
        .columns([P::Taxable, P::Tax, P::Net, P::HasEsi])
        .columns([payroll_runs::Column::Kind, payroll_runs::Column::ApprovedAt])
        .order_by_asc(P::Month)
        .order_by_asc(P::Id);
    if let Some(user) = which.person {
        q = q.filter(P::UserId.eq(user));
    }
    let mut all: HashMap<u64, Vec<Earlier>> = HashMap::new();
    for row in db.rows::<_, Earlier>(q).await? {
        all.entry(row.user_id).or_default().push(row);
    }
    Ok(all)
}

#[derive(FromQueryResult)]
struct Worker {
    id: u64,
    login_id: String,
    name: String,
    job_title: Option<String>,
    joined_on: Option<NaiveDate>,
    left_on: Option<NaiveDate>,
}

/// The days of a month that came after its approval. They were paid as they looked then. Of a
/// settlement there are none.
fn after_approval(last: &Earlier) -> Option<(NaiveDate, NaiveDate)> {
    let from = day_of(last.approved_at?)?.succ_opt()?;
    let to = last_day_of(last.month);
    (last.kind == RunKind::Month && from <= to).then_some((from, to))
}

/// Unpaid days that nobody knew of when the last month was approved, for `RunRow::after_last`.
async fn unpaid_since(
    db: &SchoolDb,
    workers: &[Worker],
    earlier: &HashMap<u64, Vec<Earlier>>,
) -> Res<HashMap<u64, Decimal>> {
    let since = workers.iter().filter_map(|w| {
        let last = earlier.get(&w.id)?.last()?;
        Some((w, last.id, after_approval(last)?))
    });
    let since: Vec<_> = since.collect();
    let mut all = HashMap::new();
    if since.is_empty() {
        return Ok(all);
    }
    let q = payslips::Entity::find()
        .filter(payslips::Column::Id.is_in(since.iter().map(|(_, slip, _)| *slip)));
    let slips = db.all(q).await?.into_iter();
    let mut abouts: HashMap<u64, serde_json::Value> = slips.map(|p| (p.id, p.about)).collect();
    // One for most schools: everybody was in the same month
    let mut registers: HashMap<(NaiveDate, NaiveDate), Register> = HashMap::new();
    for (w, slip, range) in since {
        let register = match registers.entry(range) {
            Entry::Occupied(there) => there.into_mut(),
            Entry::Vacant(new) => new.insert(Register::load(db, range).await?),
        };
        let about = abouts.remove(&slip).unwrap_or_default();
        let about: About = serde_json::from_value(about).map_err(internal)?;
        let sum = |days: &[(NaiveDate, Decimal)]| -> Decimal {
            let since = days.iter().filter(|(on, _)| *on >= range.0);
            since.map(|(_, part)| *part).sum()
        };
        // Leave ahead was known, and is cut already
        let now = unpaid_days(&register.days(w));
        all.insert(w.id, sum(&now) - sum(&about.unpaid_on));
    }
    Ok(all)
}

/// Somebody who worked here in a month that is paid, and has no pay for these days. The joining date
/// or the last day changed after the approval, or the person came back in the month of the settlement
#[derive(Clone, Serialize, ToSchema)]
pub struct LeftOut {
    pub user_id: u64,
    pub name: String,
    /// Such as 2026-12
    pub month: String,
    /// Without those that the office has settled by hand
    pub days: u32,
}

/// All of them, or only this person, by month and name. No run pays these days. What a run or a
/// settlement will still pay is not here.
pub(crate) async fn left_out(db: &SchoolDb, person: Option<u64>) -> Res<Vec<LeftOut>> {
    use {payroll_runs::Column as R, payslips::Column as P};
    let q = payroll_runs::Entity::find().filter(R::Status.eq(RunStatus::Approved));
    let runs = db.all(q).await?;
    let paid = runs.iter().filter(|r| r.kind == RunKind::Month);
    let paid: HashSet<NaiveDate> = paid.map(|r| r.month).collect();
    let months: BTreeSet<NaiveDate> = runs.iter().map(|r| r.month).collect();
    let (Some(first), Some(last)) = (months.first(), months.last()) else {
        return Ok(vec![]);
    };
    let range = (*first, last_day_of(*last));

    // In a month nobody who has a payslip of it is left out
    let q = approved()
        .filter(R::Kind.eq(RunKind::Month))
        .select_only()
        .columns([P::UserId, P::Month]);
    #[derive(FromQueryResult)]
    struct Slip {
        user_id: u64,
        month: NaiveDate,
    }
    let slips = db.rows::<_, Slip>(q).await?.into_iter();
    let slips: HashSet<(u64, NaiveDate)> = slips.map(|s| (s.user_id, s.month)).collect();
    // A settlement has the days up to the last one
    let mut settled: HashMap<(u64, NaiveDate), NaiveDate> = HashMap::new();
    for slip in db
        .all(approved().filter(R::Kind.eq(RunKind::Final)))
        .await?
    {
        let about: About = serde_json::from_value(slip.about).map_err(internal)?;
        let until = about.left_on.unwrap_or(last_day_of(slip.month));
        settled.insert((slip.user_id, slip.month), until);
    }
    let rows = db.all(pay_by_hand::Entity::find()).await?.into_iter();
    let by_hand: HashMap<(u64, NaiveDate), u32> = rows
        .map(|b| ((b.user_id, b.month), b.days.into()))
        .collect();

    let mut here = Condition::all().add(
        Condition::any()
            .add(M::LeftOn.is_null())
            .add(M::LeftOn.gte(range.0)),
    );
    here = here.add_option(person.map(|id| M::UserId.eq(id)));
    let workers = paid_here(db, workers_where(db, here).await?).await?;
    let away = breaks(db, range.0, range.1).await?;
    let mut all = vec![];
    for month in months {
        for w in &workers {
            let key = (w.id, month);
            let until = settled.get(&key).copied();
            let leaves = w.left_on.is_some_and(|day| first_of(day) == month);
            let will_be = until.is_none() && (leaves || !paid.contains(&month));
            if slips.contains(&key) || will_be {
                continue;
            }
            let away = away.get(&w.id).map_or(&[][..], Vec::as_slice);
            let days = employed((month, last_day_of(month)), w.joined_on, w.left_on, away);
            let open = days.iter().filter(|day| until.is_none_or(|u| **day > u));
            let by_hand = by_hand.get(&key).copied().unwrap_or_default();
            let days = (open.count() as u32).saturating_sub(by_hand);
            if days > 0 {
                all.push(LeftOut {
                    user_id: w.id,
                    name: w.name.clone(),
                    month: month_text(month),
                    days,
                });
            }
        }
    }
    Ok(all)
}

/// Whether another joining date changes the days of a month that is approved for this person.
pub(crate) async fn joining_is_paid(
    db: &SchoolDb,
    work: &staff_members::Model,
    new: Option<NaiveDate>,
) -> Res<bool> {
    if work.joined_on == new {
        return Ok(false);
    }
    let q = approved().filter(payslips::Column::UserId.eq(work.user_id));
    let months: HashSet<NaiveDate> = db.all(q).await?.into_iter().map(|p| p.month).collect();
    for month in months {
        let range = (month, last_day_of(month));
        let away = breaks(db, range.0, range.1).await?;
        let away = away.get(&work.user_id).map_or(&[][..], Vec::as_slice);
        let days = |joined| employed(range, joined, work.left_on, away);
        if days(work.joined_on) != days(new) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Who worked here in this month and does not leave in it. Those who leave have a settlement of
/// their own, also when the last day is the last one of the month.
async fn workers(db: &SchoolDb, which: Which) -> Res<Vec<Worker>> {
    let last = which.last_day();
    let wanted = match which.person {
        Some(id) => Condition::all().add(M::UserId.eq(id)),
        None => {
            let joined = Condition::any()
                .add(M::JoinedOn.is_null())
                .add(M::JoinedOn.lte(last));
            let stays = Condition::any()
                .add(M::LeftOn.is_null())
                .add(M::LeftOn.gt(last));
            Condition::all().add(joined).add(stays)
        }
    };
    workers_where(db, wanted).await
}

/// By name.
async fn workers_where(db: &SchoolDb, wanted: Condition) -> Res<Vec<Worker>> {
    use users::Column as U;
    let user: RelationDef = staff_members::Entity::belongs_to(users::Entity)
        .from((M::SchoolId, M::UserId))
        .to((U::SchoolId, U::Id))
        .into();
    let q = staff_members::Entity::find()
        .join(JoinType::InnerJoin, user)
        .filter(wanted)
        .select_only()
        .columns([U::Id, U::LoginId, U::Name])
        .columns([M::JobTitle, M::JoinedOn, M::LeftOn])
        .order_by_asc(U::Name)
        .order_by_asc(U::Id);
    Ok(db.rows(q).await?)
}

/// Those of them who are paid through Vidya.
async fn paid_here(db: &SchoolDb, mut workers: Vec<Worker>) -> Res<Vec<Worker>> {
    let ids: Vec<u64> = workers.iter().map(|w| w.id).collect();
    let details = details_of(db, &ids).await?;
    workers.retain(|w| details.get(&w.id).is_none_or(|d| d.paid_here));
    Ok(workers)
}

/// Those of them who have something in this month. Whoever was away all of it, and has come back
/// since, has no pay in it, unless the office has typed something in.
async fn not_away(db: &SchoolDb, month: NaiveDate, mut workers: Vec<Worker>) -> Res<Vec<Worker>> {
    let which = Which {
        month,
        person: None,
    };
    let range = (month, which.last_day());
    let away = breaks(db, range.0, range.1).await?;
    let q = pay_extras::Entity::find().filter(which.typed_in());
    let typed: HashSet<u64> = db.all(q).await?.into_iter().map(|x| x.user_id).collect();
    workers.retain(|w| {
        let away = away.get(&w.id).map_or(&[][..], Vec::as_slice);
        typed.contains(&w.id) || !employed(range, w.joined_on, w.left_on, away).is_empty()
    });
    Ok(workers)
}

/// The month with which the school began to pay here: the first one that is approved, or this one.
async fn began(db: &SchoolDb, month: NaiveDate) -> Res<NaiveDate> {
    use payroll_runs::Column as R;
    let q = payroll_runs::Entity::find()
        .filter(R::Kind.eq(RunKind::Month))
        .filter(R::Status.eq(RunStatus::Approved))
        .filter(R::Month.lt(month))
        .order_by_asc(R::Month)
        .limit(1);
    Ok(db.one(q).await?.map_or(month, |r| r.month))
}

/// Whether somebody who belongs into this month has a settlement of a later one. That one was worked
/// out without this month: tax, ESI and advances would be wrong.
pub(crate) async fn settled_later(db: &SchoolDb, month: NaiveDate) -> Res<bool> {
    use payroll_runs::Column as R;
    let q = payroll_runs::Entity::find()
        .filter(R::Kind.eq(RunKind::Final))
        .filter(R::Status.eq(RunStatus::Approved))
        .filter(R::Month.gte(month));
    let runs = db.all(q).await?;
    let settled = |this: bool| -> HashSet<u64> {
        let of = runs.iter().filter(|r| (r.month == month) == this);
        of.filter_map(|r| r.user_id).collect()
    };
    let (now, later) = (settled(true), settled(false));
    if later.is_empty() {
        return Ok(false);
    }
    let which = Which {
        month,
        person: None,
    };
    let here = paid_here(db, workers(db, which).await?).await?;
    let here = not_away(db, month, here).await?;
    Ok((here.iter()).any(|w| later.contains(&w.id) && !now.contains(&w.id)))
}

/// The salaries of these people that had begun in this month: each person's, oldest first.
async fn salaries_until(
    db: &SchoolDb,
    ids: &[u64],
    month: NaiveDate,
) -> Res<HashMap<u64, Vec<salaries::Model>>> {
    use salaries::Column as S;
    let q = salaries::Entity::find()
        .filter(S::UserId.is_in(ids.to_vec()))
        .filter(S::FromMonth.lte(month))
        .order_by_asc(S::FromMonth);
    let mut all: HashMap<u64, Vec<salaries::Model>> = HashMap::new();
    for row in db.all(q).await? {
        all.entry(row.user_id).or_default().push(row);
    }
    Ok(all)
}

/// The parts of these salaries, in their order.
pub(crate) async fn parts_of(db: &SchoolDb, salaries: &[u64]) -> Res<HashMap<u64, Vec<Part>>> {
    use salary_parts::Column as P;
    let q = salary_parts::Entity::find()
        .filter(P::SalaryId.is_in(salaries.to_vec()))
        .order_by_asc(P::SalaryId)
        .order_by_asc(P::Position);
    let mut all: HashMap<u64, Vec<Part>> = HashMap::new();
    for row in db.all(q).await? {
        all.entry(row.salary_id).or_default().push(Part {
            name: row.name,
            kind: row.kind,
            monthly: row.monthly,
        });
    }
    Ok(all)
}

/// What each of these people earns in a whole month, as it is in this one. Whoever has no salary is
/// left out.
pub(crate) async fn salary_in(
    db: &SchoolDb,
    ids: &[u64],
    month: NaiveDate,
) -> Res<HashMap<u64, Vec<Part>>> {
    let begun = salaries_until(db, ids, month).await?;
    let newest = begun
        .iter()
        .filter_map(|(user, all)| Some((*user, all.last()?.id)));
    let newest: Vec<(u64, u64)> = newest.collect();
    let salaries: Vec<u64> = newest.iter().map(|(_, id)| *id).collect();
    let mut parts = parts_of(db, &salaries).await?;
    let of_user = newest
        .iter()
        .filter_map(|(user, id)| Some((*user, parts.remove(id)?)));
    Ok(of_user.collect())
}

async fn used_by(db: &SchoolDb, payslip: u64) -> Res<Used> {
    let row = db.one(payslips::Entity::find_by_id(payslip)).await?;
    let slip = row.ok_or_else(|| internal("a payslip is gone"))?.slip;
    let slip: Slip = serde_json::from_value(slip).map_err(internal)?;
    Ok(Used::of(&slip))
}

/// Everything about this month, worked out as it is now. The caller has approved nothing of it.
pub(crate) async fn work_out(db: &SchoolDb, which: Which) -> Res<Worked> {
    let Which { month, person } = which;
    let last = which.last_day();
    let rates = Rates::of_month(&db.payroll_rules().await?, month);
    let rates = rates.ok_or(bad("no_rules_for_month"))?;
    let school = school_settings(db).await?;
    let earlier = earlier(db, which).await?;
    let before = |user: u64| earlier.get(&user).map_or(&[][..], |all| all.as_slice());

    let mut workers = workers(db, which).await?;
    let ids: Vec<u64> = workers.iter().map(|w| w.id).collect();
    let mut details = details_of(db, &ids).await?;
    // Settled already, and back again in the same month
    let settled =
        |user| (before(user).iter()).any(|e| e.month == month && e.kind == RunKind::Final);
    workers.retain(|w| {
        details.get(&w.id).is_none_or(|d| d.paid_here) && (person.is_some() || !settled(w.id))
    });
    if person.is_none() {
        workers = not_away(db, month, workers).await?;
    }

    let salaries = salaries_until(db, &ids, month).await?;
    let mut parts = salary_in(db, &ids, month).await?;
    let register = Register::load(db, (month, last)).await?;
    let mut late = unpaid_since(db, &workers, &earlier).await?;
    let mut extras: HashMap<u64, Vec<pay_extras::Model>> = HashMap::new();
    {
        let q = pay_extras::Entity::find()
            .filter(which.typed_in())
            .order_by_asc(X::Month)
            .order_by_asc(X::Id);
        for x in db.all(q).await? {
            extras.entry(x.user_id).or_default().push(x);
        }
    }
    let mut advances = advances_of(db, &ids).await?;
    let year = tax_year(month);
    let from_the_start = began(db, month).await? <= year;
    let away_in_year = breaks(db, year, last).await?;

    let (mut people, mut missing) = (vec![], vec![]);
    for w in workers {
        let Some(parts) = parts.remove(&w.id) else {
            missing.push(WithoutSalary {
                user_id: w.id,
                name: w.name,
                login_id: w.login_id,
                job_title: w.job_title,
                left_on: w.left_on,
            });
            continue;
        };
        let before = before(w.id);
        // The month was paid before the last day was known. Only the rest is settled, and what is cut
        // once a month is not cut again
        let paid = before.iter().find(|e| e.month == month);
        let paid = paid.filter(|_| person.is_some());
        let paid_already = paid.is_some();
        let used = match paid {
            Some(e) => used_by(db, e.id).await?,
            None => Used::default(),
        };
        let days = match paid_already {
            true => vec![],
            false => register.days(&w),
        };
        let unpaid_on = unpaid_days(&days);

        let d = details.remove(&w.id).unwrap_or_default();
        let at_other = |amount: Option<Decimal>| amount.filter(|_| d.before_year == Some(year));
        let this_year = || before.iter().filter(|e| e.month >= year);
        let taxable: Decimal = this_year().map(|e| e.taxable).sum();
        let tax: Decimal = this_year().map(|e| e.tax).sum();
        let months_left = months_left(month, w.left_on);
        let period = esi_period(month);
        let kept = d.esi_kept_until.is_some_and(|until| until >= month);
        let person = Person {
            parts,
            pf: PersonPf {
                member: d.pf_member,
                full_wage: d.pf_full_wage,
                pension: d.pf_pension,
            },
            esi: d.esi,
            esi_before: kept || before.iter().any(|e| e.month >= period && e.has_esi),
            tax: match d.tax_fixed {
                None => Tax::Auto,
                Some(_) if paid_already => Tax::Fixed(Decimal::ZERO),
                Some(amount) => Tax::Fixed(amount),
            },
        };
        let extras = extras.remove(&w.id).unwrap_or_default();
        let last_one = which.person.is_some();
        let open = advances.remove(&w.id).unwrap_or_default().into_iter();
        let due = open.filter(|a| last_one || a.row.first_month <= month);
        let input = Month {
            days_in_month: last.day(),
            days_employed: days.len() as u32,
            unpaid_days: unpaid_on.iter().map(|(_, part)| *part).sum(),
            is_february: month.month() == 2,
            last: last_one,
            extras: extras
                .iter()
                .map(|x| Extra {
                    // In numbers: the name can be in either language
                    name: match x.month == month {
                        true => x.name.clone(),
                        false => format!("{} ({})", x.name, x.month.format("%m/%Y")),
                    },
                    kind: x.kind,
                    amount: x.amount,
                    at_leaving: last_one,
                })
                .collect(),
            advances: due
                .filter(|a| a.left > Decimal::ZERO)
                .map(|a| Advance {
                    id: a.row.id,
                    wanted: a.row.monthly,
                    left: a.left,
                })
                .collect(),
            used,
        };
        let so_far = TaxYear {
            months_left,
            taxable_before: taxable + at_other(d.before_taxable).unwrap_or_default(),
            tax_before: tax + at_other(d.before_tax).unwrap_or_default(),
            expected_regular_months: months_left - 1,
        };
        let mut of_school = school.clone();
        if paid_already {
            of_school.pt.clear();
            of_school.welfare = None;
        }
        let slip = pay::slip(&rates.rules, &of_school, &person, &input, &so_far);

        let last_slip = before.last();
        let salary_at = |month: NaiveDate| {
            let all = salaries.get(&w.id)?;
            all.iter().rfind(|s| s.from_month <= month).map(|s| s.id)
        };
        let mut notes = vec![];
        match last_slip {
            None => notes.push(PayNote::New),
            Some(e) if salary_at(e.month) != salary_at(month) => notes.push(PayNote::SalaryChanged),
            _ => {}
        }
        if !extras.is_empty() {
            notes.push(PayNote::Extras);
        }
        // Only who was here and paid with Vidya since April has certainly earned nothing else
        let began_later =
            w.joined_on.is_some_and(|day| day > year) || away_in_year.contains_key(&w.id);
        let entered = d.before_year == Some(year);
        if d.tax_fixed.is_none() && !entered && (began_later || !from_the_start) {
            notes.push(PayNote::EarnedBefore);
        }
        people.push(OnePay {
            user_id: w.id,
            about: About {
                name: w.name,
                login_id: w.login_id,
                job_title: w.job_title,
                joined_on: w.joined_on,
                left_on: w.left_on,
                unmarked: days.iter().filter(|(_, day)| day.is_unmarked()).count() as u32,
                notes,
                last_net: last_slip.map(|e| e.net),
                unpaid_on,
                after_last: late.remove(&w.id).unwrap_or_default(),
            },
            has_esi: school.esi && pay::has_esi(&rates.rules, &person),
            slip,
            extras: extras.iter().map(|x| x.id).collect(),
            wages: pay::full_wages(&rates.rules, &person.parts),
        });
    }
    Ok(Worked {
        rates,
        people,
        missing,
    })
}

/// How somebody is paid, without a row.
impl Default for pay_details::Model {
    fn default() -> Self {
        Self {
            school_id: 0,
            user_id: 0,
            paid_here: true,
            pf_member: true,
            pf_full_wage: false,
            pf_pension: true,
            esi: Esi::Auto,
            esi_kept_until: None,
            tax: TaxBy::Auto,
            tax_fixed: None,
            uan_enc: None,
            esi_no_enc: None,
            before_year: None,
            before_taxable: None,
            before_tax: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(text: &str) -> NaiveDate {
        text.parse().unwrap()
    }

    fn half() -> Decimal {
        Decimal::new(5, 1)
    }

    #[test]
    fn what_of_a_day_is_not_paid() {
        let (one, zero) = (Decimal::ONE, Decimal::ZERO);
        let leave = |fraction: Decimal, is_paid| {
            Some(LeaveDay {
                fraction,
                unpaid: if is_paid { zero } else { fraction },
                half: None,
            })
        };
        let (paid, unpaid) = (leave(one, true), leave(one, false));
        let (half_paid, half_unpaid) = (leave(half(), true), leave(half(), false));
        use Mark::*;
        for (leave, mark, open, closed) in [
            // Without leave the mark decides. Without a mark the day is paid
            (None, None, zero, zero),
            (None, Some(Present), zero, zero),
            (None, Some(Late), zero, zero),
            (None, Some(Leave), zero, zero),
            (None, Some(HalfDay), half(), zero),
            (None, Some(Absent), one, zero),
            // A whole day of leave leaves nothing for the mark
            (paid, None, zero, zero),
            (paid, Some(Absent), zero, zero),
            (unpaid, None, one, one),
            (unpaid, Some(Absent), one, one),
            (unpaid, Some(HalfDay), one, one),
            // Half a day does
            (half_paid, None, zero, zero),
            (half_paid, Some(Present), zero, zero),
            (half_paid, Some(HalfDay), zero, zero),
            (half_paid, Some(Absent), half(), zero),
            (half_unpaid, Some(Present), half(), half()),
            (half_unpaid, Some(HalfDay), half(), half()),
            (half_unpaid, Some(Absent), one, half()),
        ] {
            let of = |closed| Day {
                leave,
                mark,
                closed,
                has_come: true,
            };
            assert_eq!(of(false).unpaid(), open, "{leave:?} {mark:?}");
            assert_eq!(of(true).unpaid(), closed, "closed: {leave:?} {mark:?}");
        }
    }

    #[test]
    fn which_day_somebody_should_have_marked() {
        let plain = Day {
            leave: None,
            mark: None,
            closed: false,
            has_come: true,
        };
        let leave = |fraction| {
            Some(LeaveDay {
                fraction,
                unpaid: Decimal::ZERO,
                half: None,
            })
        };
        assert!(plain.is_unmarked());
        for (other, unmarked) in [
            (
                Day {
                    closed: true,
                    ..plain
                },
                false,
            ),
            (
                Day {
                    has_come: false,
                    ..plain
                },
                false,
            ),
            (
                Day {
                    mark: Some(Mark::Late),
                    ..plain
                },
                false,
            ),
            (
                Day {
                    leave: leave(Decimal::ONE),
                    ..plain
                },
                false,
            ),
            (
                Day {
                    leave: leave(half()),
                    ..plain
                },
                true,
            ),
        ] {
            assert_eq!(other.is_unmarked(), unmarked);
        }
    }

    #[test]
    fn days_from_joining_to_the_last_one() {
        let december = (day("2026-12-01"), day("2026-12-31"));
        let count = |joined: Option<&str>, left: Option<&str>| {
            employed(december, joined.map(day), left.map(day), &[]).len()
        };
        assert_eq!(count(None, None), 31);
        assert_eq!(count(Some("2020-04-01"), Some("2027-01-05")), 31);
        assert_eq!(count(Some("2026-12-16"), None), 16);
        assert_eq!(count(None, Some("2026-12-10")), 10);
        assert_eq!(count(Some("2026-12-10"), Some("2026-12-10")), 1);
        assert_eq!(count(Some("2026-12-31"), None), 1);
        assert_eq!(count(Some("2027-01-01"), None), 0);
        assert_eq!(count(None, Some("2026-11-30")), 0);
    }

    #[test]
    fn the_periods_of_tax_and_esi() {
        for (month, year, period, left) in [
            ("2026-04-01", "2026-04-01", "2026-04-01", 12),
            ("2026-09-01", "2026-04-01", "2026-04-01", 7),
            ("2026-10-01", "2026-04-01", "2026-10-01", 6),
            ("2026-12-01", "2026-04-01", "2026-10-01", 4),
            ("2027-01-01", "2026-04-01", "2026-10-01", 3),
            ("2027-03-01", "2026-04-01", "2026-10-01", 1),
            ("2027-04-01", "2027-04-01", "2027-04-01", 12),
        ] {
            assert_eq!(tax_year(day(month)), day(year), "{month}");
            assert_eq!(esi_period(day(month)), day(period), "{month}");
            assert_eq!(months_left(day(month), None), left, "{month}");
        }
        let left = |last: &str| months_left(day("2026-12-01"), Some(day(last)));
        assert_eq!(left("2026-12-10"), 1);
        assert_eq!(left("2027-02-10"), 3);
        assert_eq!(left("2027-08-10"), 4, "no further than March");
    }
}
