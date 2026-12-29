//! The pay runs of a school: a month with everybody, and the final settlement of somebody who
//! leaves. The office checks a run, an admin approves it, the school pays from its own bank, and the
//! office notes who was paid. Vidya moves no money.
//!
//! An open run has no row. What was checked is stored, and approving works it out once more: when
//! something is different, it has to be checked again. What is approved changes only by taking the
//! whole run back.
//!
//! Every write takes `locked_staff` first, then the runs, and the logins last. As in `salaries.rs`,
//! neither the log nor a message ever has an amount.

use crate::{
    App,
    attendance::day_of,
    auth::Auth,
    calendar::Calendar,
    db::{Change, SchoolDb, held_in_order},
    error::*,
    models::*,
    notify::{About as Message, tell},
    parents::reason_of,
    pay::{
        self, CutKind, CutLine, EarnedKind, EarnedLine, EmployerShare, ExtraKind, Slip, SlipDays,
    },
    payroll_month::{
        About, LeftOut, OnePay, PayNote, Which, WithoutSalary, Worked, approved, left_out,
        settled_later, tax_year, work_out,
    },
    payroll_rules::{Rates, RuleValue, first_month, first_of, month_of, month_text},
    rights::Permission,
    salaries::{ExtraRow, SlipRow, details_of, extras_of, opened, paid_until, slips_of},
    staff::locked_staff,
    staff_leave::waiting,
    superadmin::today_in_india,
};
use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use chrono::{DateTime, Datelike, Days, Months, NaiveDate, SubsecRound, Utc};
use payroll_runs::{Column as R, Model as Run};
use payslips::Column as P;
use rust_decimal::Decimal;
use sea_orm::{
    sea_query::{Condition, Expr},
    *,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    cmp::max,
    collections::{BTreeSet, HashMap, HashSet},
};
use utoipa::ToSchema;

/// So many months stand in the list.
const MONTHS_BACK: u32 = 24;

// ── Which run ───────────────────────────────────────────────────────────────

/// `2026-12` is a month, and `F17-2026-12` the final settlement of user 17, whose last day was in this
/// month. One that is stored stays where it was, also when that person has come back since.
async fn which(db: &SchoolDb, text: &str) -> Res<Which> {
    let Some(settlement) = text.strip_prefix('F') else {
        let month = month_of(text)?;
        return Ok(Which {
            month,
            person: None,
        });
    };
    let parts = settlement.split_once('-');
    let (user, month) = parts.ok_or(bad("not_understood"))?;
    if !user.bytes().all(|b| b.is_ascii_digit()) {
        return Err(bad("not_understood"));
    }
    let user: u64 = user.parse().map_err(|_| NOT_FOUND)?;
    let which = Which {
        month: month_of(month)?,
        person: Some(user),
    };
    let q = staff_members::Entity::find().filter(staff_members::Column::UserId.eq(user));
    let left = db.one(q).await?.ok_or(NOT_FOUND)?.left_on;
    let is_due = left.map(first_of) == Some(which.month);
    match is_due || stored(db, which).await?.is_some() {
        true => Ok(which),
        false => Err(NOT_FOUND),
    }
}

fn which_of(run: &Run) -> Which {
    Which {
        month: run.month,
        person: run.user_id,
    }
}

async fn stored(db: &SchoolDb, which: Which) -> Res<Option<Run>> {
    let q = payroll_runs::Entity::find()
        .filter(R::Month.eq(which.month))
        .filter(match which.person {
            None => R::UserId.is_null(),
            Some(user) => R::UserId.eq(user),
        });
    Ok(db.one(q).await?)
}

fn status_of(run: Option<&Run>) -> RunStatus {
    run.map_or(RunStatus::Open, |r| r.status)
}

async fn slips_in(db: &SchoolDb, run: &Run) -> Res<Vec<payslips::Model>> {
    let q = payslips::Entity::find()
        .filter(P::RunId.eq(run.id))
        .order_by_asc(P::UserId);
    Ok(db.all(q).await?)
}

/// For the log.
async fn logged(db: &SchoolDb, which: Which) -> Res<Value> {
    let mut entry = json!({ "month": month_text(which.month) });
    if let Some(user) = which.person {
        let user = db.one(users::Entity::find_by_id(user)).await?;
        let user = user.ok_or(NOT_FOUND)?;
        entry["final_settlement"] = json!(true);
        entry["staff_id"] = json!(user.login_id);
        entry["name"] = json!(user.name);
    }
    Ok(entry)
}

// ── What others may still change ────────────────────────────────────────────

/// Whose marks and leave of a day no longer change, because the pay is approved.
pub(crate) struct Locked {
    pub everybody: bool,
    pub people: HashSet<u64>,
}

/// An approval holds the days up to the one on which it was given. A month can be approved before it
/// is over: the days that were still ahead stay open, and the next run tells what came out
/// (`after_last`). Once that one is approved too, they are held as well: no other run tells them.
pub(crate) async fn locked_on(db: &SchoolDb, on: NaiveDate) -> Res<Locked> {
    let month = first_of(on);
    let q = payroll_runs::Entity::find()
        .filter(R::Month.gte(month))
        .filter(R::Status.eq(RunStatus::Approved));
    let runs = db.all(q).await?;
    // A month from before the school had payroll was never paid here
    let is_paid = (runs.iter()).any(|r| r.kind == RunKind::Month && r.month == month);
    let holds = |r: &&Run| {
        let until = r.approved_at.and_then(day_of);
        (is_paid || r.month == month) && until.is_none_or(|until| on <= until)
    };
    let holding = || runs.iter().filter(holds);
    Ok(Locked {
        everybody: holding().any(|r| r.kind == RunKind::Month),
        people: holding().filter_map(|r| r.user_id).collect(),
    })
}

/// Somebody gets another last day, or none. Refused when the days that are paid would change by it.
/// A settlement that was only checked was for the old day, so it is open again. The caller holds this
/// person's row in `staff_members`.
pub(crate) async fn last_day_changes(
    db: &SchoolDb,
    user_id: u64,
    old: Option<NaiveDate>,
    new: Option<NaiveDate>,
) -> Res<()> {
    let q = approved()
        .filter(P::UserId.eq(user_id))
        .select_only()
        .column(P::Month)
        .column(R::Kind);
    #[derive(FromQueryResult)]
    struct Paid {
        month: NaiveDate,
        kind: RunKind,
    }
    let paid: Vec<Paid> = db.rows(q).await?;
    let is_paid = |day: NaiveDate| {
        let settled = old.map(first_of);
        paid.iter().any(|p| {
            let which = Which {
                month: p.month,
                person: None,
            };
            match p.kind {
                RunKind::Month => day < which.last_day(),
                RunKind::Final => day <= which.last_day() || settled == Some(p.month),
            }
        })
    };
    if new.is_some_and(is_paid) {
        return Err(bad("month_is_paid"));
    }
    // A settlement would pay the same days once more
    if let Some(day) = new
        && let q = by_hand(Some(user_id)).filter(pay_by_hand::Column::Month.gte(first_of(day)))
        && db.one(q).await?.is_some()
    {
        return Err(bad("settled_by_hand"));
    }
    let q = payroll_runs::Entity::find()
        .filter(R::UserId.eq(user_id))
        .filter(R::Status.eq(RunStatus::Checked));
    for run in db.all(q).await? {
        drop_run(db, &run).await?;
    }
    Ok(())
}

/// Days that the office has settled by hand.
fn by_hand(person: Option<u64>) -> Select<pay_by_hand::Entity> {
    let q = pay_by_hand::Entity::find().limit(1);
    match person {
        Some(user) => q.filter(pay_by_hand::Column::UserId.eq(user)),
        None => q,
    }
}

async fn drop_run(db: &SchoolDb, run: &Run) -> Res<()> {
    let q = payslips::Entity::delete_many().filter(P::RunId.eq(run.id));
    db.delete(q).await?;
    let q = payroll_runs::Entity::delete_many().filter(R::Id.eq(run.id));
    db.delete(q).await?;
    Ok(())
}

// ── The list ────────────────────────────────────────────────────────────────

#[derive(Serialize, ToSchema)]
pub struct MonthLine {
    /// Such as 2026-12
    pub month: String,
    pub status: RunStatus,
    /// Empty while it is open, as the next two
    pub people: Option<u32>,
    #[schema(value_type = Option<f64>)]
    pub net: Option<Decimal>,
    /// People who are marked as paid
    pub paid: Option<u32>,
}

#[derive(Serialize, ToSchema)]
pub struct FinalLine {
    /// For the address of its page, such as F17-2026-12
    pub run: String,
    pub user_id: u64,
    pub name: String,
    pub login_id: String,
    /// The last working day
    pub left_on: NaiveDate,
    /// APPROVED: only the payment is missing
    pub status: RunStatus,
}

#[derive(Serialize, ToSchema)]
pub struct PayrollOverview {
    /// The newest first
    pub months: Vec<MonthLine>,
    /// Final settlements that are not finished: not approved, or not marked as paid
    pub finals: Vec<FinalLine>,
    /// Days of approved months that nothing pays by itself
    pub left_out: Vec<LeftOut>,
}

/// The months of the last two years, and who still waits for a final settlement
#[utoipa::path(get, path = "/payroll", tag = "payroll", responses((status = 200, body = PayrollOverview)))]
pub async fn payroll_overview(a: Auth) -> Res<Json<PayrollOverview>> {
    #[derive(FromQueryResult)]
    struct Sum {
        run_id: u64,
        people: i64,
        net: Option<Decimal>,
        paid: i64,
    }
    let db = &a.db;
    let this_month = first_of(today_in_india());
    let first = first_month(&db.payroll_rules().await?).ok_or(bad("no_rules_for_month"))?;
    let runs = db.all(payroll_runs::Entity::find()).await?;
    let q = payslips::Entity::find()
        .select_only()
        .column(P::RunId)
        .column_as(P::Id.count(), "people")
        .column_as(P::Net.sum(), "net")
        .column_as(P::PaidOn.count(), "paid")
        .group_by(P::RunId);
    let sums = db.rows::<_, Sum>(q).await?.into_iter();
    let sums: HashMap<u64, Sum> = sums.map(|s| (s.run_id, s)).collect();

    let months = runs.iter().filter(|r| r.kind == RunKind::Month);
    let months: HashMap<NaiveDate, &Run> = months.map(|r| (r.month, r)).collect();
    // A month before the first approved one cannot be paid any more
    let done = months.values().filter(|r| r.status == RunStatus::Approved);
    let begins = done.map(|r| r.month).min().map_or(first, |m| max(m, first));
    let back = (0..MONTHS_BACK).filter_map(|n| this_month.checked_sub_months(Months::new(n)));
    let lines = back.filter(|m| *m >= begins || months.contains_key(m));
    let lines = lines.filter_map(|month| {
        let run = months.get(&month).copied();
        let sum = run.and_then(|r| sums.get(&r.id));
        (run.is_some() || !a.looking_back).then(|| MonthLine {
            month: month_text(month),
            status: status_of(run),
            people: sum.map(|s| s.people as u32),
            net: sum.and_then(|s| s.net),
            paid: sum.map(|s| s.paid as u32),
        })
    });
    let months = lines.collect();
    let finals = open_finals(&a, first, &runs, |run| {
        sums.get(&run.id).is_some_and(|s| s.paid > 0)
    });
    Ok(Json(PayrollOverview {
        months,
        finals: finals.await?,
        left_out: match a.looking_back {
            true => vec![],
            false => left_out(db, None).await?,
        },
    }))
}

/// Those that are stored and not marked as paid, whatever came after them, and those that are due.
/// Of those who left long before the school began with payroll nothing is asked: only who has a
/// salary here, or left after the first run. That one may be of a later month than the last day.
/// `first` is the first month that can be worked out.
async fn open_finals(
    a: &Auth,
    first: NaiveDate,
    runs: &[Run],
    is_paid: impl Fn(&Run) -> bool,
) -> Res<Vec<FinalLine>> {
    use {salaries::Column as S, staff_members::Column as M, users::Column as U};
    let db = &a.db;
    let mut finals: Vec<FinalLine> = vec![];
    let waiting = runs
        .iter()
        .filter(|r| r.kind == RunKind::Final && !is_paid(r));
    let waiting: HashMap<u64, &Run> = waiting.map(|r| (r.id, r)).collect();
    let q = payslips::Entity::find().filter(P::RunId.is_in(waiting.keys().copied()));
    for row in db.all(q).await? {
        let run = waiting[&row.run_id];
        let Line { user_id, about, .. } = Line::read(row)?;
        finals.push(FinalLine {
            run: which_of(run).text(),
            user_id,
            name: about.name,
            login_id: about.login_id,
            left_on: about.left_on.unwrap_or(which_of(run).last_day()),
            status: run.status,
        });
    }
    if !a.looking_back {
        #[derive(FromQueryResult)]
        struct Leaver {
            id: u64,
            name: String,
            login_id: String,
            left_on: NaiveDate,
        }
        let user: RelationDef = staff_members::Entity::belongs_to(users::Entity)
            .from((M::SchoolId, M::UserId))
            .to((U::SchoolId, U::Id))
            .into();
        let to = Which {
            month: first_of(today_in_india()),
            person: None,
        };
        let q = staff_members::Entity::find()
            .join(JoinType::InnerJoin, user)
            .filter(M::LeftOn.between(first, to.last_day()))
            .select_only()
            .columns([U::Id, U::Name, U::LoginId])
            .column(M::LeftOn);
        let mut leavers: Vec<Leaver> = db.rows(q).await?;
        let has_run = |l: &Leaver| {
            let month = first_of(l.left_on);
            (runs.iter()).any(|r| r.user_id == Some(l.id) && r.month == month)
        };
        leavers.retain(|l| !has_run(l));
        let ids: Vec<u64> = leavers.iter().map(|l| l.id).collect();
        let details = details_of(db, &ids).await?;
        let q = salaries::Entity::find().filter(S::UserId.is_in(ids));
        let salaries = db.all(q).await?;
        let first_run = runs.iter().map(|r| r.month).min();
        for l in leavers {
            let month = first_of(l.left_on);
            let has_salary = (salaries.iter()).any(|s| s.user_id == l.id && s.from_month <= month);
            let since = first_run.is_some_and(|first| first <= month);
            if details.get(&l.id).is_none_or(|d| d.paid_here) && (has_salary || since) {
                let which = Which {
                    month,
                    person: Some(l.id),
                };
                finals.push(FinalLine {
                    run: which.text(),
                    user_id: l.id,
                    name: l.name,
                    login_id: l.login_id,
                    left_on: l.left_on,
                    status: RunStatus::Open,
                });
            }
        }
    }
    finals.sort_by_key(|f| (f.left_on, f.user_id));
    Ok(finals)
}

// ── One run ─────────────────────────────────────────────────────────────────

#[derive(Serialize, ToSchema)]
pub struct RunRow {
    pub user_id: u64,
    pub name: String,
    pub login_id: String,
    pub job_title: Option<String>,
    pub joined_on: Option<NaiveDate>,
    pub left_on: Option<NaiveDate>,
    pub days: SlipDays,
    /// Working days up to today without a mark. They are paid
    pub unmarked: u32,
    #[schema(value_type = f64)]
    pub gross: Decimal,
    #[schema(value_type = f64)]
    pub cuts: Decimal,
    #[schema(value_type = f64)]
    pub net: Decimal,
    /// Of the payslip before this one
    #[schema(value_type = Option<f64>)]
    pub last_net: Option<Decimal>,
    /// Unpaid days of the last approved month that came after its approval: they were paid, and
    /// nothing is cut by itself. Below 0: unpaid leave was cut, and cancelled since
    #[schema(value_type = f64)]
    pub after_last: Decimal,
    pub notes: Vec<PayNote>,
    pub warnings: Vec<pay::PayWarning>,
    /// Empty: not marked as paid
    pub paid_on: Option<NaiveDate>,
    pub paid_how: Option<PaidHow>,
}

#[derive(Serialize, ToSchema)]
pub struct CutSum {
    pub kind: CutKind,
    #[schema(value_type = f64)]
    pub amount: Decimal,
}

#[derive(Serialize, ToSchema)]
pub struct RunTotals {
    pub people: u32,
    #[schema(value_type = f64)]
    pub gross: Decimal,
    /// One for each kind of cut that there is
    pub cuts: Vec<CutSum>,
    #[schema(value_type = f64)]
    pub cuts_total: Decimal,
    #[schema(value_type = f64)]
    pub net: Decimal,
    /// What the school pays on top. In a month the admin charge of the PF office has its minimum
    pub employer: EmployerShare,
    /// Gross and all that the school pays on top
    #[schema(value_type = f64)]
    pub cost: Decimal,
    /// People who are marked as paid
    pub paid: u32,
}

#[derive(Serialize, ToSchema)]
pub struct UsedRule {
    pub kind: RuleKind,
    /// Such as 2026-10
    pub from_month: String,
    #[schema(value_type = RuleValue)]
    pub value: Value,
    pub source: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum RunNote {
    /// The rates of the income tax are those of an earlier tax year
    TaxRatesNotRenewed,
}

/// What this person may do with it as it is now
#[derive(Serialize, ToSchema)]
pub struct MayRun {
    pub check: bool,
    pub uncheck: bool,
    pub approve: bool,
    pub reopen: bool,
    pub mark_paid: bool,
    /// Salaries, bonuses and advances
    pub change: bool,
}

/// Help for a final settlement. Nothing of it is paid by itself: it has to be entered
#[derive(Serialize, ToSchema)]
pub struct FinalHelp {
    /// 0 when the years are not enough. Empty: the joining date is missing
    #[schema(value_type = Option<f64>)]
    pub gratuity: Option<Decimal>,
    /// From this day on the years count. Later than the joining date when the person had left in
    /// between, or when a gratuity was paid for the time before
    pub gratuity_from: Option<NaiveDate>,
    /// Two working days after the last day
    pub wages_due_on: NaiveDate,
}

#[derive(Serialize, ToSchema)]
pub struct RunView {
    /// Such as 2026-12, or F17-2026-12
    pub run: String,
    pub kind: RunKind,
    /// Such as 2026-12
    pub month: String,
    pub status: RunStatus,
    /// Stands for everything in it. Send it back to check or to approve
    pub version: String,
    /// It was checked, and something is different now. It has to be checked again
    pub changed: bool,
    /// By name
    pub rows: Vec<RunRow>,
    /// Nobody can check it while somebody is in this list
    pub without_salary: Vec<WithoutSalary>,
    /// Days of approved months that nothing pays by itself. Of a settlement only those of this person,
    /// and of an approved month only its own
    pub left_out: Vec<LeftOut>,
    /// Requests for leave that touch this month and that nobody has decided. Of a final settlement
    /// only those of this person. 0 without the part Staff leave
    pub waiting_leaves: u32,
    pub totals: RunTotals,
    pub rules: Vec<UsedRule>,
    pub notes: Vec<RunNote>,
    pub may: MayRun,
    /// The code of the error that `check` or `approve` would answer now. Empty: nothing is in the way
    pub not_yet: Option<String>,
    /// Only of a final settlement that is not approved
    pub help: Option<FinalHelp>,
    pub checked_by: Option<String>,
    pub checked_at: Option<DateTime<Utc>>,
    pub approved_by: Option<String>,
    pub approved_at: Option<DateTime<Utc>>,
}

/// One payslip, worked out now or stored.
struct Line {
    user_id: u64,
    about: About,
    slip: Slip,
    paid: Option<(NaiveDate, PaidHow)>,
}

impl Line {
    fn read(row: payslips::Model) -> Res<Self> {
        Ok(Self {
            user_id: row.user_id,
            about: serde_json::from_value(row.about).map_err(internal)?,
            slip: serde_json::from_value(row.slip).map_err(internal)?,
            paid: row.paid_on.zip(row.paid_how),
        })
    }

    fn all(people: Vec<OnePay>) -> Vec<Self> {
        let people = people.into_iter().map(|p| Self {
            user_id: p.user_id,
            about: p.about,
            slip: p.slip,
            paid: None,
        });
        people.collect()
    }
}

fn totals(kind: RunKind, rates: &Rates, lines: &[Line]) -> RunTotals {
    let sum = |of: fn(&Slip) -> Decimal| -> Decimal { lines.iter().map(|l| of(&l.slip)).sum() };
    let mut cuts: Vec<CutSum> = vec![];
    for cut in lines.iter().flat_map(|l| &l.slip.cuts) {
        match cuts.iter_mut().find(|c| c.kind == cut.kind) {
            Some(c) => c.amount += cut.amount,
            None => cuts.push(CutSum {
                kind: cut.kind,
                amount: cut.amount,
            }),
        }
    }
    let employer = EmployerShare {
        pf: sum(|s| s.employer.pf),
        pension: sum(|s| s.employer.pension),
        insurance: sum(|s| s.employer.insurance),
        // The minimum is for the school in a month, so it is not asked of one person again
        admin: match kind {
            RunKind::Month => {
                pay::pf_admin(&rates.rules.pf, lines.iter().map(|l| l.slip.employer.admin))
            }
            RunKind::Final => sum(|s| s.employer.admin),
        },
        esi: sum(|s| s.employer.esi),
        welfare: sum(|s| s.employer.welfare),
    };
    let e = &employer;
    let on_top = e.pf + e.pension + e.insurance + e.admin + e.esi + e.welfare;
    let gross = sum(|s| s.gross);
    RunTotals {
        people: lines.len() as u32,
        gross,
        cuts,
        cuts_total: sum(|s| s.cuts_total),
        net: sum(|s| s.net),
        cost: gross + on_top,
        employer,
        paid: lines.iter().filter(|l| l.paid.is_some()).count() as u32,
    }
}

/// Time away ends the years of work, so they count from the day on which this person came back last.
/// Whoever came back on the next day was never away, but may have got a gratuity.
async fn gratuity_from(
    db: &SchoolDb,
    user: u64,
    joined: Option<NaiveDate>,
    left: NaiveDate,
) -> Res<Option<NaiveDate>> {
    use staff_breaks::Column as B;
    let q = staff_breaks::Entity::find()
        .filter(B::UserId.eq(user))
        .filter(B::ToDate.lt(left))
        .order_by_desc(B::ToDate)
        .limit(1);
    let away_until = db.one(q).await?.map(|b| b.to_date);
    let mut from = max(joined, away_until.and_then(|day| day.succ_opt()));
    let q = approved()
        .filter(P::UserId.eq(user))
        .filter(R::Kind.eq(RunKind::Final));
    for row in db.all(q).await? {
        let Line { about, slip, .. } = Line::read(row)?;
        let gratuity = EarnedKind::Extra(ExtraKind::Gratuity);
        if slip.earned.iter().any(|l| l.kind == gratuity) {
            from = max(from, about.left_on.and_then(|day| day.succ_opt()));
        }
    }
    Ok(from)
}

/// `person` is the only one in it.
async fn help(db: &SchoolDb, worked: &Worked) -> Res<Option<FinalHelp>> {
    let Some(person) = worked.people.first() else {
        return Ok(None);
    };
    let Some(left) = person.about.left_on else {
        return Ok(None);
    };
    let rules = &worked.rates.rules.gratuity;
    let from = gratuity_from(db, person.user_id, person.about.joined_on, left).await?;
    let end = left.checked_add_days(Days::new(60)).unwrap_or(left);
    let calendar = Calendar::load(db, left, end).await?;
    let after = left.iter_days().skip(1).take_while(|day| *day <= end);
    let mut working = after.filter(|day| calendar.closed(*day, None).is_none());
    Ok(Some(FinalHelp {
        gratuity: from.map(|from| pay::gratuity(rules, person.wages, from, left)),
        gratuity_from: from,
        wages_due_on: working.nth(1).unwrap_or(end),
    }))
}

/// A month with everybody, such as 2026-12, or the final settlement of one person, such as F17-2026-12
#[utoipa::path(get, path = "/payroll/{run}", tag = "payroll", params(("run" = String, Path)),
    responses((status = 200, body = RunView), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn get_run(a: Auth, Path(run): Path<String>) -> Res<Json<RunView>> {
    let db = &a.db;
    let which = which(db, &run).await?;
    let run = stored(db, which).await?;
    let status = status_of(run.as_ref());
    // Nothing new is worked out while the part is off
    let worked = match status {
        RunStatus::Approved => None,
        _ if a.looking_back => None,
        _ => Some(work_out(db, which).await?),
    };
    let fresh = worked.as_ref().map(Worked::version);
    let incomplete = worked.as_ref().and_then(incomplete);
    let help = match (&worked, which.person) {
        (Some(worked), Some(_)) => help(db, worked).await?,
        _ => None,
    };
    let (version, rates, lines, without_salary) = match (&run, worked) {
        // The same payslips, with what is known today beside them, such as days without a mark
        (Some(run), Some(w)) if fresh.as_ref() == Some(&run.version) => {
            (run.version.clone(), w.rates, Line::all(w.people), w.missing)
        }
        (Some(run), _) => {
            let rates = Rates::stored(&db.payroll_rules().await?, &run.rules);
            let rates = rates.ok_or_else(|| internal("a payroll rule is gone"))?;
            let lines = slips_in(db, run).await?.into_iter().map(Line::read);
            let mut lines = lines.collect::<Res<Vec<_>>>()?;
            lines.sort_by_key(|l| l.about.name.to_lowercase());
            (run.version.clone(), rates, lines, vec![])
        }
        (None, Some(w)) => {
            // Is not paid here at all
            if which.person.is_some() && w.people.is_empty() && w.missing.is_empty() {
                return Err(NOT_FOUND);
            }
            let version = fresh.clone().unwrap_or_default();
            (version, w.rates, Line::all(w.people), w.missing)
        }
        (None, None) => return Err(NOT_FOUND),
    };
    let mut notes = vec![];
    let old_tax = rates.begins(RuleKind::Tax);
    if old_tax.is_some_and(|from| from < tax_year(which.month)) {
        notes.push(RunNote::TaxRatesNotRenewed);
    }
    let names = run.iter().flat_map(|r| [Some(r.checked_by), r.approved_by]);
    let q = users::Entity::find().filter(users::Column::Id.is_in(names.flatten()));
    let names = db.all(q).await?;
    let name = |id: Option<u64>| {
        let user = names.iter().find(|u| Some(u.id) == id);
        user.map(|u| u.name.clone())
    };
    let has = |p| a.rights.has(p) && !a.looking_back;
    let prepares = has(Permission::PreparePayroll);
    let approves = has(Permission::ApprovePayroll);
    let not_yet = match status {
        RunStatus::Approved => None,
        RunStatus::Checked => in_turn(db, which).await?,
        RunStatus::Open => not_yet(db, which).await?.or(incomplete),
    };
    let mut left_out = match a.looking_back {
        true => vec![],
        false => left_out(db, which.person).await?,
    };
    if status == RunStatus::Approved {
        left_out.retain(|l| l.month == month_text(which.month));
    }
    let days = (which.month, which.last_day());
    Ok(Json(RunView {
        left_out,
        waiting_leaves: waiting(db, days, which.person).await?,
        run: which.text(),
        kind: which.kind(),
        month: month_text(which.month),
        status,
        changed: status == RunStatus::Checked && fresh.is_some_and(|v| v != version),
        version,
        totals: totals(which.kind(), &rates, &lines),
        rows: (lines.into_iter())
            .map(|l| RunRow {
                user_id: l.user_id,
                name: l.about.name,
                login_id: l.about.login_id,
                job_title: l.about.job_title,
                joined_on: l.about.joined_on,
                left_on: l.about.left_on,
                days: l.slip.days,
                unmarked: l.about.unmarked,
                gross: l.slip.gross,
                cuts: l.slip.cuts_total,
                net: l.slip.net,
                last_net: l.about.last_net,
                after_last: l.about.after_last,
                notes: l.about.notes,
                warnings: l.slip.warnings,
                paid_on: l.paid.map(|(on, _)| on),
                paid_how: l.paid.map(|(_, how)| how),
            })
            .collect(),
        without_salary,
        rules: (rates.rows.into_iter())
            .map(|r| UsedRule {
                kind: r.kind,
                from_month: month_text(r.from_month),
                value: r.value,
                source: r.source,
            })
            .collect(),
        notes,
        may: MayRun {
            check: prepares && status == RunStatus::Open && not_yet.is_none(),
            uncheck: prepares && status == RunStatus::Checked,
            approve: approves && status == RunStatus::Checked && not_yet.is_none(),
            reopen: approves && status == RunStatus::Approved,
            mark_paid: prepares && status == RunStatus::Approved,
            change: prepares,
        },
        not_yet: not_yet.map(Into::into),
        help,
        checked_by: name(run.as_ref().map(|r| r.checked_by)),
        checked_at: run.as_ref().map(|r| r.checked_at),
        approved_by: name(run.as_ref().and_then(|r| r.approved_by)),
        approved_at: run.as_ref().and_then(|r| r.approved_at),
    }))
}

#[derive(Serialize, ToSchema)]
pub struct RunPerson {
    pub user_id: u64,
    pub name: String,
    pub login_id: String,
    pub job_title: Option<String>,
    pub status: RunStatus,
    pub slip: Slip,
    /// Working days up to today without a mark. They are paid
    pub unmarked: u32,
    pub notes: Vec<PayNote>,
    /// What was typed in for this month, while it can still be taken away
    pub extras: Vec<ExtraRow>,
    pub paid_on: Option<NaiveDate>,
    pub paid_how: Option<PaidHow>,
}

/// The whole payslip of one person in a run
#[utoipa::path(get, path = "/payroll/{run}/people/{user_id}", tag = "payroll",
    params(("run" = String, Path), ("user_id" = u64, Path)),
    responses((status = 200, body = RunPerson), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn get_run_person(
    a: Auth,
    Path((run, user_id)): Path<(String, u64)>,
) -> Res<Json<RunPerson>> {
    let db = &a.db;
    let which = which(db, &run).await?;
    let run = stored(db, which).await?;
    let lines = match &run {
        Some(run) => {
            let q = payslips::Entity::find()
                .filter(P::RunId.eq(run.id))
                .filter(P::UserId.eq(user_id));
            let row = db.one(q).await?.map(Line::read).transpose()?;
            row.into_iter().collect()
        }
        None if a.looking_back => vec![],
        None => Line::all(work_out(db, which).await?.people),
    };
    let mut lines = lines.into_iter();
    let line = lines.find(|l| l.user_id == user_id).ok_or(NOT_FOUND)?;
    let status = status_of(run.as_ref());
    let extras = match status {
        RunStatus::Approved => vec![],
        _ => extras_of(db, user_id, Some(which)).await?,
    };
    Ok(Json(RunPerson {
        user_id,
        name: line.about.name,
        login_id: line.about.login_id,
        job_title: line.about.job_title,
        status,
        slip: line.slip,
        unmarked: line.about.unmarked,
        notes: line.about.notes,
        extras,
        paid_on: line.paid.map(|(on, _)| on),
        paid_how: line.paid.map(|(_, how)| how),
    }))
}

// ── Check and approve ───────────────────────────────────────────────────────

const CHANGED: ApiError = err(StatusCode::CONFLICT, "payroll_changed");

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RunVersion {
    /// `version` of the run that was looked at
    version: String,
}

/// Why a run cannot be checked yet. A month can as soon as it has begun, a settlement from the last
/// day on: before it nobody knows the days.
async fn too_early(db: &SchoolDb, which: Which) -> Res<Option<&'static str>> {
    let today = today_in_india();
    let Some(user) = which.person else {
        return Ok((which.month > today).then_some("month_ahead"));
    };
    let q = staff_members::Entity::find().filter(staff_members::Column::UserId.eq(user));
    let left = db.one(q).await?.and_then(|m| m.left_on);
    Ok(left
        .is_some_and(|day| day > today)
        .then_some("last_day_ahead"))
}

/// The months go one after another, because the tax, ESI and the advances of one build on those
/// before: since the first approved month none may be left out, and nothing goes under a later one.
/// Under a settlement a month still goes, unless that person belongs into it. Says what is in the way.
async fn in_turn(db: &SchoolDb, which: Which) -> Res<Option<&'static str>> {
    let runs = db.all(payroll_runs::Entity::find()).await?;
    let months = || runs.iter().filter(|r| r.kind == RunKind::Month);
    let is_done = |r: &&Run| r.status == RunStatus::Approved;
    let later = match which.person {
        None => {
            months().filter(is_done).any(|r| r.month > which.month)
                || settled_later(db, which.month).await?
        }
        Some(user) => paid_until(db, user).await? > Some(which.month),
    };
    if later {
        return Ok(Some("later_month_approved"));
    }
    let started = months().any(|r| r.month < which.month && r.status != RunStatus::Approved);
    let done: HashSet<NaiveDate> = months().filter(is_done).map(|r| r.month).collect();
    let first = done.iter().min().copied().unwrap_or(which.month);
    let mut due = std::iter::successors(Some(first), |m| m.checked_add_months(Months::new(1)))
        .take_while(|m| *m < which.month);
    let open = started || due.any(|m| !done.contains(&m));
    Ok(open.then_some("earlier_month_open"))
}

/// Why this run cannot be checked now. The page shows the same.
async fn not_yet(db: &SchoolDb, which: Which) -> Res<Option<&'static str>> {
    match too_early(db, which).await? {
        Some(why) => Ok(Some(why)),
        None => in_turn(db, which).await,
    }
}

/// The same, for who is in it.
fn incomplete(worked: &Worked) -> Option<&'static str> {
    if !worked.missing.is_empty() {
        return Some("salary_missing");
    }
    worked.people.is_empty().then_some("nobody_to_pay")
}

/// The office has checked a run: it is stored as it is now
///
/// 409 `payroll_changed`: something changed since this version. Load it again.
#[utoipa::path(put, path = "/payroll/{run}/check", tag = "payroll", params(("run" = String, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn check_run(
    a: Auth,
    Path(run): Path<String>,
    Json(b): Json<RunVersion>,
) -> Res<StatusCode> {
    let db = &a.db;
    locked_staff(db).await?;
    let which = which(db, &run).await?;
    if let Some(why) = too_early(db, which).await? {
        return Err(bad(why));
    }
    match stored(db, which).await? {
        // Twice is no mistake
        Some(run) if run.version == b.version => return Ok(StatusCode::NO_CONTENT),
        Some(run) if run.status == RunStatus::Approved => return Err(bad("month_is_paid")),
        Some(_) => return Err(CHANGED),
        None => {}
    }
    if let Some(why) = in_turn(db, which).await? {
        return Err(bad(why));
    }
    let mut worked = work_out(db, which).await?;
    let version = worked.version();
    if version != b.version {
        return Err(CHANGED);
    }
    if let Some(why) = incomplete(&worked) {
        return Err(bad(why));
    }
    // The platform owner takes one of these rates back at this moment
    if !db.hold_payroll_rules(&worked.rates.rows).await? {
        return Err(CHANGED);
    }
    let run = payroll_runs::ActiveModel {
        kind: Set(which.kind()),
        month: Set(which.month),
        user_id: Set(which.person),
        status: Set(RunStatus::Checked),
        version: Set(version),
        rules: Set(worked.rates.ids()),
        checked_by: Set(a.user.id),
        checked_at: Set(Utc::now().trunc_subsecs(3)),
        ..Default::default()
    };
    let id = db.insert(run).await?;
    worked.people.sort_by_key(|p| p.user_id);
    let mut rows = vec![];
    for p in &worked.people {
        let taxes = p.slip.cuts.iter().filter(|c| c.kind == CutKind::IncomeTax);
        rows.push(payslips::ActiveModel {
            run_id: Set(id),
            user_id: Set(p.user_id),
            month: Set(which.month),
            about: Set(serde_json::to_value(&p.about).map_err(internal)?),
            slip: Set(serde_json::to_value(&p.slip).map_err(internal)?),
            gross: Set(p.slip.gross),
            taxable: Set(p.slip.taxable),
            tax: Set(taxes.map(|c| c.amount).sum()),
            net: Set(p.slip.net),
            has_esi: Set(p.has_esi),
            ..Default::default()
        });
    }
    db.insert_many(rows).await?;
    log(&a, "payroll_checked", id, logged(db, which).await?).await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn log(a: &Auth, action: &str, run: u64, after: Value) -> Res<()> {
    let run = Some(run);
    (a.db
        .audit(&a.actor, action, "payroll", run, None, Some(after)))
    .await
}

/// Take a check back, to change something
#[utoipa::path(put, path = "/payroll/{run}/uncheck", tag = "payroll", params(("run" = String, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn uncheck_run(a: Auth, Path(run): Path<String>) -> Res<StatusCode> {
    let db = &a.db;
    locked_staff(db).await?;
    let which = which(db, &run).await?;
    let run = match stored(db, which).await? {
        // Twice is no mistake
        None => return Ok(StatusCode::NO_CONTENT),
        Some(run) if run.status == RunStatus::Approved => return Err(bad("month_is_paid")),
        Some(run) => run,
    };
    drop_run(db, &run).await?;
    log(&a, "payroll_unchecked", run.id, logged(db, which).await?).await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Approve what was checked. From now on it cannot change, and everybody in it sees the payslip
///
/// 409 `payroll_changed`: something changed since it was checked. Nothing was approved.
#[utoipa::path(put, path = "/payroll/{run}/approve", tag = "payroll", params(("run" = String, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn approve_run(
    a: Auth,
    Path(run): Path<String>,
    Json(b): Json<RunVersion>,
) -> Res<StatusCode> {
    let db = &a.db;
    locked_staff(db).await?;
    let which = which(db, &run).await?;
    let run = stored(db, which).await?.ok_or(bad("not_checked_yet"))?;
    if run.version != b.version {
        return Err(CHANGED);
    }
    // Two admins at the same moment: the second one finds it done
    if run.status == RunStatus::Approved {
        return Ok(StatusCode::NO_CONTENT);
    }
    if let Some(why) = in_turn(db, which).await? {
        return Err(bad(why));
    }
    let worked = work_out(db, which).await?;
    if worked.version() != run.version {
        return Err(CHANGED);
    }
    let slips = slips_in(db, &run).await?;
    let to: Vec<u64> = slips.iter().map(|s| s.user_id).collect();
    held_logins(&a, &to).await?;
    let q = payroll_runs::Entity::update_many()
        .col_expr(R::Status, Expr::value(RunStatus::Approved))
        .col_expr(R::ApprovedBy, Expr::value(a.user.id))
        .col_expr(R::ApprovedAt, Expr::value(Utc::now().trunc_subsecs(3)))
        .filter(R::Id.eq(run.id));
    db.update(q).await?;
    // From here on these count: what was cut of an advance, and each bonus once
    let slip_of: HashMap<u64, u64> = slips.iter().map(|s| (s.user_id, s.id)).collect();
    let mut cuts = vec![];
    for p in &worked.people {
        let slip = slip_of.get(&p.user_id).copied().ok_or(CHANGED)?;
        let of_advances = p.slip.cuts.iter().filter_map(|c| Some((c.advance_id?, c)));
        cuts.extend(of_advances.map(|(advance, c)| advance_cuts::ActiveModel {
            payslip_id: Set(slip),
            advance_id: Set(advance),
            amount: Set(c.amount),
            ..Default::default()
        }));
        if !p.extras.is_empty() {
            let q = pay_extras::Entity::update_many()
                .col_expr(pay_extras::Column::PayslipId, Expr::value(slip))
                .filter(pay_extras::Column::Id.is_in(p.extras.iter().copied()));
            db.update(q).await?;
        }
    }
    db.insert_many(cuts).await?;
    let text = message(which.month, News::Ready);
    write_to(&a, text, to).await?;
    log(&a, "payroll_approved", run.id, logged(db, which).await?).await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Reopen {
    /// Up to 300 letters
    reason: String,
}

/// Take an approval back. The payslips go, and the run is open again
#[utoipa::path(put, path = "/payroll/{run}/reopen", tag = "payroll", params(("run" = String, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn reopen_run(
    a: Auth,
    Path(run): Path<String>,
    Json(b): Json<Reopen>,
) -> Res<StatusCode> {
    use {advance_cuts::Column as C, pay_extras::Column as X};
    let db = &a.db;
    let reason = reason_of(&b.reason)?;
    locked_staff(db).await?;
    let which = which(db, &run).await?;
    let run = stored(db, which).await?;
    let run = run.filter(|r| r.status == RunStatus::Approved);
    let run = run.ok_or(bad("not_approved_yet"))?;
    let slips = slips_in(db, &run).await?;
    if slips.iter().any(|s| s.paid_on.is_some()) {
        return Err(bad("already_marked_paid"));
    }
    // What came after was worked out from these. Also the settlement of somebody in the same month
    let to: Vec<u64> = slips.iter().map(|s| s.user_id).collect();
    let same_month = R::Kind.eq(RunKind::Final).and(P::Month.eq(which.month));
    let after = Condition::any()
        .add(P::Month.gt(which.month))
        .add_option(which.person.is_none().then_some(same_month));
    let q = approved().filter(P::UserId.is_in(to.clone())).filter(after);
    let q_month = payroll_runs::Entity::find()
        .filter(R::Kind.eq(RunKind::Month))
        .filter(R::Status.eq(RunStatus::Approved))
        .filter(R::Month.gt(which.month));
    if db.one(q.limit(1)).await?.is_some()
        || (which.person.is_none() && db.one(q_month.limit(1)).await?.is_some())
    {
        return Err(bad("later_month_approved"));
    }
    // The new run would have these days, and pay them once more
    let q = by_hand(which.person).filter(pay_by_hand::Column::Month.eq(which.month));
    if db.one(q).await?.is_some() {
        return Err(bad("settled_by_hand"));
    }
    held_logins(&a, &to).await?;
    let ids: Vec<u64> = slips.iter().map(|s| s.id).collect();
    let q = pay_extras::Entity::update_many()
        .col_expr(X::PayslipId, Expr::value(None::<u64>))
        .filter(X::PayslipId.is_in(ids.clone()));
    db.update(q).await?;
    db.delete(advance_cuts::Entity::delete_many().filter(C::PayslipId.is_in(ids)))
        .await?;
    drop_run(db, &run).await?;
    let text = message(which.month, News::Corrected);
    write_to(&a, text, to).await?;
    let change = Change {
        before: Some(logged(db, which).await?),
        after: None,
    };
    let about = ("payroll", run.id);
    db.audit_because(&a.actor, "payroll_reopened", about, change, reason)
        .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// ── Messages ────────────────────────────────────────────────────────────────

/// These logins and the own one, held in the order of `lock_users` before the first row that names
/// one of them. Shared, because nothing of them changes.
async fn held_logins(a: &Auth, people: &[u64]) -> Res<()> {
    let all: BTreeSet<u64> = people.iter().copied().chain([a.user.id]).collect();
    let q = users::Entity::find()
        .filter(users::Column::Id.is_in(all))
        .order_by_asc(users::Column::Id);
    a.db.all(held_in_order(q.lock_shared())).await?;
    Ok(())
}

enum News {
    Ready,
    Corrected,
}

/// Title and text in both languages, because the server does not know which one somebody reads.
/// Never an amount: a phone shows a message to whoever looks at it.
fn message(month: NaiveDate, news: News) -> (String, String) {
    const HINDI: [&str; 12] = [
        "जनवरी",
        "फ़रवरी",
        "मार्च",
        "अप्रैल",
        "मई",
        "जून",
        "जुलाई",
        "अगस्त",
        "सितंबर",
        "अक्टूबर",
        "नवंबर",
        "दिसंबर",
    ];
    let name = month.format("%B %Y");
    let name_hi = format!("{} {}", HINDI[month.month0() as usize], month.year());
    match news {
        News::Ready => (
            format!("Your payslip for {name} is ready / {name_hi} की आपकी वेतन पर्ची तैयार है"),
            format!(
                "{name_hi} की आपकी वेतन पर्ची ऐप में देखी जा सकती है।\n\n\
                 You can see your payslip for {name} in the app."
            ),
        ),
        News::Corrected => (
            format!(
                "Your payslip for {name} is being corrected / {name_hi} की आपकी वेतन पर्ची सुधारी जा रही है"
            ),
            format!(
                "स्कूल कार्यालय {name_hi} की आपकी वेतन पर्ची सुधार रहा है। नई पर्ची तैयार होने पर संदेश आएगा।\n\n\
                 The school office is correcting your payslip for {name}. You get a message when the new one is ready."
            ),
        ),
    }
}

async fn write_to(a: &Auth, (title, body): (String, String), to: Vec<u64>) -> Res<()> {
    let message = Message {
        kind: "payslip",
        title,
        body,
        student: None,
        by: Some(a.user.id),
        to,
    };
    tell(&a.db, vec![message]).await
}

// ── Paid ────────────────────────────────────────────────────────────────────

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct MarkPaid {
    user_ids: Vec<u64>,
    /// Not ahead. Empty only with `undo`
    paid_on: Option<NaiveDate>,
    how: Option<PaidHow>,
    /// They were not paid after all. Needs a reason
    #[serde(default)]
    undo: bool,
    /// Up to 300 letters
    reason: Option<String>,
}

/// Note who was paid, or take that back. The school pays by itself
#[utoipa::path(put, path = "/payroll/{run}/paid", tag = "payroll", params(("run" = String, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn mark_paid(
    a: Auth,
    Path(run): Path<String>,
    Json(b): Json<MarkPaid>,
) -> Res<StatusCode> {
    let db = &a.db;
    let today = today_in_india();
    let (new, reason) = match (b.undo, b.paid_on, b.how) {
        (true, None, None) => (
            None,
            Some(reason_of(b.reason.as_deref().unwrap_or_default())?),
        ),
        (false, Some(on), Some(_)) if on > today => return Err(bad("day_ahead")),
        (false, Some(on), Some(how)) => (Some((on, how)), None),
        _ => return Err(bad("not_understood")),
    };
    locked_staff(db).await?;
    let which = which(db, &run).await?;
    let run = stored(db, which).await?;
    let run = run.filter(|r| r.status == RunStatus::Approved);
    let run = run.ok_or(bad("not_approved_yet"))?;
    if new.is_some_and(|(on, _)| on < which.month) {
        return Err(bad("paid_too_early"));
    }
    let wanted: HashSet<u64> = b.user_ids.iter().copied().collect();
    let mut slips = slips_in(db, &run).await?;
    slips.retain(|s| wanted.contains(&s.user_id));
    if slips.is_empty() || slips.len() != wanted.len() {
        return Err(NOT_FOUND);
    }
    // Twice is no mistake
    slips.retain(|s| s.paid_on.zip(s.paid_how) != new);
    if slips.is_empty() {
        return Ok(StatusCode::NO_CONTENT);
    }
    // Another day or another way: first it is taken back, with a reason
    if new.is_some() && slips.iter().any(|s| s.paid_on.is_some()) {
        return Err(bad("already_marked_paid"));
    }
    let q = payslips::Entity::update_many()
        .col_expr(P::PaidOn, Expr::value(new.map(|(on, _)| on)))
        .col_expr(P::PaidHow, Expr::value(new.map(|(_, how)| how)))
        .filter(P::Id.is_in(slips.iter().map(|s| s.id)));
    db.update(q).await?;
    let mut entry = logged(db, which).await?;
    if which.person.is_none() {
        let abouts = slips.into_iter().map(Line::read);
        let abouts = abouts.collect::<Res<Vec<_>>>()?.into_iter();
        entry["staff"] = abouts.map(|l| l.about.login_id).collect();
    }
    let about = ("payroll", run.id);
    match (new, reason) {
        (None, Some(why)) => {
            let change = Change {
                before: Some(entry),
                after: None,
            };
            db.audit_because(&a.actor, "salary_not_paid", about, change, why)
                .await?;
        }
        _ => {
            entry["paid_on"] = json!(new.map(|(on, _)| on));
            entry["paid_how"] = json!(new.map(|(_, how)| how));
            log(&a, "salary_paid", run.id, entry).await?;
        }
    }
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// ── My own ──────────────────────────────────────────────────────────────────

/// My payslips, the newest first
#[utoipa::path(get, path = "/me/payslips", tag = "payroll", responses((status = 200, body = Vec<SlipRow>)))]
pub async fn my_payslips(a: Auth) -> Res<Json<Vec<SlipRow>>> {
    Ok(Json(slips_of(&a.db, a.user.id).await?))
}

#[derive(Serialize, ToSchema)]
pub struct MyPayslip {
    pub id: u64,
    /// Such as 2026-12
    pub month: String,
    /// FINAL: the settlement of somebody who left
    pub kind: RunKind,
    /// As it was then, like the next ones
    pub name: String,
    pub login_id: String,
    pub job_title: Option<String>,
    pub joined_on: Option<NaiveDate>,
    pub left_on: Option<NaiveDate>,
    /// Number at the PF office
    pub uan: Option<String>,
    /// Number at the ESI office
    pub esi_no: Option<String>,
    pub days: SlipDays,
    pub earned: Vec<EarnedLine>,
    pub cuts: Vec<CutLine>,
    #[schema(value_type = f64)]
    pub gross: Decimal,
    #[schema(value_type = f64)]
    pub cuts_total: Decimal,
    #[schema(value_type = f64)]
    pub net: Decimal,
    /// What the school pays on top
    pub employer: EmployerShare,
    /// Empty: not marked as paid
    pub paid_on: Option<NaiveDate>,
    pub paid_how: Option<PaidHow>,
}

/// One payslip of mine
#[utoipa::path(get, path = "/me/payslips/{id}", tag = "payroll", params(("id" = u64, Path)),
    responses((status = 200, body = MyPayslip), (status = 404, body = ApiError)))]
pub async fn my_payslip(
    State(app): State<App>,
    a: Auth,
    Path(id): Path<u64>,
) -> Res<Json<MyPayslip>> {
    let db = &a.db;
    let q = approved()
        .filter(P::Id.eq(id))
        .filter(P::UserId.eq(a.user.id));
    let row = db.one(q).await?.ok_or(NOT_FOUND)?;
    let run = payroll_runs::Entity::find_by_id(row.run_id);
    let run = db.one(run).await?.ok_or(NOT_FOUND)?;
    let details = details_of(db, &[a.user.id]).await?.remove(&a.user.id);
    let details = details.unwrap_or_default();
    let Line {
        about, slip, paid, ..
    } = Line::read(row)?;
    Ok(Json(MyPayslip {
        id,
        month: month_text(run.month),
        kind: run.kind,
        name: about.name,
        login_id: about.login_id,
        job_title: about.job_title,
        joined_on: about.joined_on,
        left_on: about.left_on,
        uan: opened(&app.data_key, details.uan_enc.as_ref())?,
        esi_no: opened(&app.data_key, details.esi_no_enc.as_ref())?,
        days: slip.days,
        earned: slip.earned,
        cuts: slip.cuts,
        gross: slip.gross,
        cuts_total: slip.cuts_total,
        net: slip.net,
        employer: slip.employer,
        paid_on: paid.map(|(on, _)| on),
        paid_how: paid.map(|(_, how)| how),
    }))
}
