//! Fees records (module FeeRecords), see `docs/FEES.md`. The office names fee heads, sets each fee of a
//! class for a year, and makes the dues of every student: one row of `student_fees` for each fee and
//! period, made once (its unique key says so). Families see what is left to pay of their own children.
//! Payments, receipts and reminders are in `fee_desk.rs`, the arithmetic in `fee_rules.rs`.
//!
//! The late fee is worked out each time from the rule of the fee and the day. It is written into
//! `student_fees.fine` only when a payment covers that due. A concession changes only dues that nobody
//! has paid anything on yet. Nothing about money is deleted, no amount goes into the log or a message,
//! and a student's own login never sees fees.
//!
//! What is held, in this order: the year, the fees of the year, the dues of a student by id, the
//! number of the receipt, then the logins.

use crate::{
    auth::{Auth, my_children},
    db::{PAGE_MAX, SchoolDb, held_in_order},
    error::*,
    fee_rules::{self, Fine, Period},
    models::*,
    people::current_year,
    setup::{locked_year_by_id, shared_year},
    superadmin::today_in_india,
    timetable::all_sections,
};
use axum::{
    Json,
    extract::{Path, Query},
    http::StatusCode,
};
use chrono::{DateTime, NaiveDate, TimeDelta, Utc};
use rust_decimal::Decimal;
use sea_orm::{sea_query::Expr, *};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use utoipa::{IntoParams, ToSchema};

/// The highest fee or payment, in rupees
pub(crate) const AMOUNT_MAX: u64 = 1_000_000;
/// Letters
const NAME_MAX: usize = 80;
pub(crate) const REASON_MAX: usize = 300;
const CONCESSION_REASON_MAX: usize = 200;
const GRACE_MAX: u8 = 60;
/// Students in one save of an optional fee
const TAKERS_MAX: usize = 1000;

// ── What is typed ───────────────────────────────────────────────────────────

/// Rupees and paise, above zero.
pub(crate) fn amount(typed: Decimal) -> Res<Decimal> {
    let fits = typed > Decimal::ZERO && typed <= Decimal::from(AMOUNT_MAX);
    match fits && typed.normalize().scale() <= 2 {
        true => Ok(typed),
        false => Err(bad("amount_wrong")),
    }
}

/// A reason that somebody must type, up to 300 letters.
pub(crate) fn reason_of(typed: &str) -> Res<String> {
    let r = typed.trim();
    match r.chars().count() {
        0 => Err(bad("reason_needed")),
        n if n > REASON_MAX => Err(bad("reason_too_long")),
        _ => Ok(r.into()),
    }
}

fn name_of(typed: &str) -> Res<String> {
    let n = typed.trim();
    match n.chars().count() {
        1..=NAME_MAX => Ok(n.into()),
        _ => Err(bad("name_wrong")),
    }
}

fn name_hi_of(typed: Option<String>) -> Res<Option<String>> {
    let n = typed
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty());
    match n.as_ref().is_some_and(|t| t.chars().count() > NAME_MAX) {
        true => Err(bad("name_wrong")),
        false => Ok(n),
    }
}

// ── The fees of a student, as everybody sees them ───────────────────────────

pub(crate) fn fine_of(f: &fee_structures::Model) -> Fine {
    Fine {
        kind: f.fine_type,
        amount: f.fine_amount,
        cap: f.fine_cap,
        grace_days: f.grace_days,
    }
}

/// One due with its fee and head, for working out what is owed on a day.
#[derive(Clone)]
pub(crate) struct Due {
    pub row: student_fees::Model,
    pub fee: fee_structures::Model,
    pub head: fee_heads::Model,
}

impl Due {
    /// The late fee on that day: what was written when a payment covered it, or more since.
    pub fn late_fee(&self, day: NaiveDate) -> Decimal {
        let now = fee_rules::late_fee(&fine_of(&self.fee), self.row.due_on, day);
        now.max(self.row.fine)
    }

    /// What is left of it on that day, the late fee included.
    pub fn owed(&self, day: NaiveDate) -> Decimal {
        let r = &self.row;
        (r.amount - r.concession + self.late_fee(day) - r.paid).max(Decimal::ZERO)
    }

    pub fn last_day(&self) -> NaiveDate {
        fine_of(&self.fee).last_day(self.row.due_on)
    }
}

/// The dues of this query with their fees and heads, the oldest first: the order in which a payment
/// covers them.
pub(crate) async fn dues_of(db: &SchoolDb, q: Select<student_fees::Entity>) -> Res<Vec<Due>> {
    let rows = db.all(q).await?;
    let ids: BTreeSet<u64> = rows.iter().map(|r| r.fee_structure_id).collect();
    let fees = fee_structures::Entity::find().filter(fee_structures::Column::Id.is_in(ids));
    let fees: HashMap<u64, fee_structures::Model> =
        db.all(fees).await?.into_iter().map(|f| (f.id, f)).collect();
    let heads: HashMap<u64, fee_heads::Model> = db
        .all(fee_heads::Entity::find())
        .await?
        .into_iter()
        .map(|h| (h.id, h))
        .collect();
    let mut all = vec![];
    for row in rows {
        let fee = fees.get(&row.fee_structure_id).ok_or(NOT_FOUND)?.clone();
        let head = heads.get(&fee.fee_head_id).ok_or(NOT_FOUND)?.clone();
        all.push(Due { row, fee, head });
    }
    all.sort_by_key(|d| (d.row.due_on, d.row.id));
    Ok(all)
}

/// Dues of which something is left, without the late fee: `balance` is worked out by MySQL.
pub(crate) fn open() -> sea_orm::sea_query::SimpleExpr {
    use sea_orm::sea_query::Alias;
    let balance = (Alias::new("student_fees"), Alias::new("balance"));
    Expr::col(balance).gt(0)
}

#[derive(Serialize, ToSchema)]
pub struct DueView {
    pub id: u64,
    pub fee_head_id: u64,
    pub head: String,
    pub head_hi: Option<String>,
    pub cycle: FeeCycle,
    /// The first day of the month, quarter or year it is for
    pub period_start: NaiveDate,
    pub due_on: NaiveDate,
    /// The last day without a late fee: the due day and the grace days
    pub last_day: NaiveDate,
    #[schema(value_type = f64)]
    pub amount: Decimal,
    #[schema(value_type = f64)]
    pub concession: Decimal,
    #[schema(value_type = f64)]
    pub paid: Decimal,
    /// The late fee today, in `to_pay`
    #[schema(value_type = f64)]
    pub late_fee: Decimal,
    /// What is left today, the late fee included
    #[schema(value_type = f64)]
    pub to_pay: Decimal,
    /// The late fee that is added the day after `last_day`, while nothing of it is paid
    #[schema(value_type = f64)]
    pub late_fee_after: Decimal,
    pub fine_type: FineType,
    /// Past the last day and not paid
    pub late: bool,
}

pub(crate) fn view(d: &Due, day: NaiveDate) -> DueView {
    let to_pay = d.owed(day);
    let last_day = d.last_day();
    let after = fee_rules::late_fee(
        &fine_of(&d.fee),
        d.row.due_on,
        last_day + TimeDelta::days(1),
    );
    DueView {
        id: d.row.id,
        fee_head_id: d.head.id,
        head: d.head.name.clone(),
        head_hi: d.head.name_hi.clone(),
        cycle: d.fee.cycle,
        period_start: d.row.period_start,
        due_on: d.row.due_on,
        last_day,
        amount: d.row.amount,
        concession: d.row.concession,
        paid: d.row.paid,
        late_fee: d.late_fee(day),
        to_pay,
        late_fee_after: after,
        fine_type: d.fee.fine_type,
        late: day > last_day && to_pay > Decimal::ZERO,
    }
}

/// What a student has to pay: now, and the next due after today.
#[derive(Serialize, ToSchema, Default)]
pub struct ToPay {
    /// Of every due whose day has come, the late fee included
    #[schema(value_type = f64)]
    pub now: Decimal,
    /// The late fee in it
    #[schema(value_type = f64)]
    pub late_fee: Decimal,
    /// Of every due that is open, also those of later months
    #[schema(value_type = f64)]
    pub all: Decimal,
    /// The earliest last day of what is due now
    pub last_day: Option<NaiveDate>,
    /// Something due now is past its last day
    pub late: bool,
    /// The next due after today
    pub next_on: Option<NaiveDate>,
    #[schema(value_type = Option<f64>)]
    pub next_amount: Option<Decimal>,
}

pub(crate) fn to_pay(dues: &[Due], day: NaiveDate) -> ToPay {
    let mut t = ToPay::default();
    for d in dues {
        let owed = d.owed(day);
        if owed <= Decimal::ZERO {
            continue;
        }
        t.all += owed;
        if d.row.due_on <= day {
            t.now += owed;
            t.late_fee += d.late_fee(day);
            t.late |= day > d.last_day();
            t.last_day = Some(
                t.last_day
                    .map_or(d.last_day(), |l| Ord::min(l, d.last_day())),
            );
        } else if t.next_on.is_none_or(|n| d.row.due_on < n) {
            t.next_on = Some(d.row.due_on);
            t.next_amount = Some(owed);
        } else if t.next_on == Some(d.row.due_on) {
            t.next_amount = t.next_amount.map(|a| a + owed);
        }
    }
    t
}

// ── Fee heads ───────────────────────────────────────────────────────────────

#[derive(Serialize, ToSchema)]
pub struct FeeHead {
    pub id: u64,
    pub name: String,
    pub name_hi: Option<String>,
    /// Only for the students ticked, such as transport
    pub is_optional: bool,
    pub is_active: bool,
}

impl From<fee_heads::Model> for FeeHead {
    fn from(h: fee_heads::Model) -> Self {
        Self {
            id: h.id,
            name: h.name,
            name_hi: h.name_hi,
            is_optional: h.is_optional,
            is_active: h.is_active,
        }
    }
}

/// The fee heads of the school, such as Tuition or Transport
#[utoipa::path(get, path = "/fee-heads", tag = "fees", responses((status = 200, body = Vec<FeeHead>)))]
pub async fn list_fee_heads(a: Auth) -> Res<Json<Vec<FeeHead>>> {
    let q = fee_heads::Entity::find().order_by_asc(fee_heads::Column::Name);
    Ok(Json(
        a.db.all(q).await?.into_iter().map(Into::into).collect(),
    ))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NewFeeHead {
    /// Up to 80 letters, once in the school
    name: String,
    name_hi: Option<String>,
    /// Only for the students ticked. It cannot be changed later
    #[serde(default)]
    is_optional: bool,
}

#[derive(Serialize, ToSchema)]
pub struct Made {
    pub id: u64,
}

/// Add a fee head
///
/// 409 `already_exists` for a name the school has. 422 `name_wrong`.
#[utoipa::path(post, path = "/fee-heads", tag = "fees", request_body = NewFeeHead,
    responses((status = 200, body = Made), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn add_fee_head(a: Auth, Json(b): Json<NewFeeHead>) -> Res<Json<Made>> {
    let name = name_of(&b.name)?;
    let name_hi = name_hi_of(b.name_hi)?;
    let id =
        a.db.insert(fee_heads::ActiveModel {
            name: Set(name.clone()),
            name_hi: Set(name_hi),
            is_optional: Set(b.is_optional),
            is_active: Set(true),
            ..Default::default()
        })
        .await?;
    let after = json!({ "name": name, "is_optional": b.is_optional });
    a.db.audit(
        &a.actor,
        "fee_head_added",
        "fee_head",
        Some(id),
        None,
        Some(after),
    )
    .await?;
    a.db.commit().await?;
    Ok(Json(Made { id }))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ChangeFeeHead {
    name: String,
    name_hi: Option<String>,
    /// A head that is off gets no new fees. Its dues stay
    is_active: bool,
}

/// Change a fee head
#[utoipa::path(put, path = "/fee-heads/{id}", tag = "fees", params(("id" = u64, Path)), request_body = ChangeFeeHead,
    responses((status = 204), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn change_fee_head(
    a: Auth,
    Path(id): Path<u64>,
    Json(b): Json<ChangeFeeHead>,
) -> Res<StatusCode> {
    let db = &a.db;
    let name = name_of(&b.name)?;
    let name_hi = name_hi_of(b.name_hi)?;
    let q = fee_heads::Entity::find_by_id(id).lock_exclusive();
    let old = db.one(q).await?.ok_or(NOT_FOUND)?;
    let q = fee_heads::Entity::update_many()
        .col_expr(fee_heads::Column::Name, Expr::value(name.clone()))
        .col_expr(fee_heads::Column::NameHi, Expr::value(name_hi))
        .col_expr(fee_heads::Column::IsActive, Expr::value(b.is_active))
        .filter(fee_heads::Column::Id.eq(id));
    db.update(q).await?;
    let before = json!({ "name": old.name, "is_active": old.is_active });
    let after = json!({ "name": name, "is_active": b.is_active });
    db.audit(
        &a.actor,
        "fee_head_changed",
        "fee_head",
        Some(id),
        Some(before),
        Some(after),
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// ── Fees of the classes ─────────────────────────────────────────────────────

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct YearQuery {
    /// Empty: the current year
    year_id: Option<u64>,
}

async fn year_by_id(db: &SchoolDb, id: Option<u64>) -> Res<academic_years::Model> {
    match id {
        None => current_year(db).await,
        Some(id) => db
            .one(academic_years::Entity::find_by_id(id))
            .await?
            .ok_or(NOT_FOUND),
    }
}

#[derive(Serialize, ToSchema)]
pub struct ClassFee {
    pub id: u64,
    pub class_id: u64,
    pub class_name: String,
    pub fee_head_id: u64,
    pub head: String,
    pub head_hi: Option<String>,
    pub is_optional: bool,
    pub cycle: FeeCycle,
    #[schema(value_type = f64)]
    pub amount: Decimal,
    pub due_day: u8,
    pub fine_type: FineType,
    #[schema(value_type = f64)]
    pub fine_amount: Decimal,
    #[schema(value_type = Option<f64>)]
    pub fine_cap: Option<Decimal>,
    pub grace_days: u8,
    /// Dues made of it. Then its cycle, amount and due day stay as they are
    pub dues: u64,
    /// Of an optional fee: the students who take it
    pub takers: u64,
}

#[derive(Serialize, ToSchema)]
pub struct ClassFees {
    pub year_id: u64,
    pub year: String,
    /// By class, then head
    pub fees: Vec<ClassFee>,
    /// Students of the year for whom "Make dues" would still add something
    pub dues_missing: bool,
}

#[derive(FromQueryResult)]
struct CountOf {
    id: u64,
    n: i64,
}

/// How many rows of this table name each of these fees.
async fn counts<E>(db: &SchoolDb, q: Select<E>, column: E::Column) -> Res<HashMap<u64, u64>>
where
    E: EntityTrait + crate::db::Table<crate::db::SchoolId>,
    E::Model: Sync,
{
    let q = q
        .select_only()
        .column_as(column, "id")
        .column_as(Expr::col(column).count(), "n")
        .group_by(column);
    let rows = db.rows::<_, CountOf>(q).await?;
    Ok(rows.into_iter().map(|r| (r.id, r.n as u64)).collect())
}

/// The fees of each class in a year
#[utoipa::path(get, path = "/fee-structures", tag = "fees", params(YearQuery),
    responses((status = 200, body = ClassFees), (status = 404, body = ApiError)))]
pub async fn list_class_fees(a: Auth, Query(q): Query<YearQuery>) -> Res<Json<ClassFees>> {
    use fee_structures::Column as F;
    let db = &a.db;
    let year = year_by_id(db, q.year_id).await?;
    let fees = db
        .all(fee_structures::Entity::find().filter(F::AcademicYearId.eq(year.id)))
        .await?;
    let ids: Vec<u64> = fees.iter().map(|f| f.id).collect();
    let dues = student_fees::Entity::find()
        .filter(student_fees::Column::FeeStructureId.is_in(ids.clone()));
    let dues = counts(db, dues, student_fees::Column::FeeStructureId).await?;
    let takers = student_optional_fees::Entity::find()
        .filter(student_optional_fees::Column::FeeStructureId.is_in(ids));
    let takers = counts(db, takers, student_optional_fees::Column::FeeStructureId).await?;
    let heads: HashMap<u64, fee_heads::Model> = db
        .all(fee_heads::Entity::find())
        .await?
        .into_iter()
        .map(|h| (h.id, h))
        .collect();
    let classes: HashMap<u64, classes::Model> = db
        .all(classes::Entity::find())
        .await?
        .into_iter()
        .map(|c| (c.id, c))
        .collect();
    let missing =
        has_started(db, &year).await? && !rows_to_make(db, &year, &fees).await?.is_empty();
    let mut out = vec![];
    for f in fees {
        let (Some(h), Some(c)) = (heads.get(&f.fee_head_id), classes.get(&f.class_id)) else {
            continue;
        };
        out.push((
            (c.sort_order, c.id, h.name.clone()),
            ClassFee {
                id: f.id,
                class_id: c.id,
                class_name: c.name.clone(),
                fee_head_id: h.id,
                head: h.name.clone(),
                head_hi: h.name_hi.clone(),
                is_optional: h.is_optional,
                cycle: f.cycle,
                amount: f.amount,
                due_day: f.due_day,
                fine_type: f.fine_type,
                fine_amount: f.fine_amount,
                fine_cap: f.fine_cap,
                grace_days: f.grace_days,
                dues: dues.get(&f.id).copied().unwrap_or(0),
                takers: takers.get(&f.id).copied().unwrap_or(0),
            },
        ));
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(Json(ClassFees {
        year_id: year.id,
        year: year.name,
        fees: out.into_iter().map(|(_, f)| f).collect(),
        dues_missing: missing,
    }))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SetClassFee {
    year_id: u64,
    class_id: u64,
    fee_head_id: u64,
    cycle: FeeCycle,
    #[schema(value_type = f64)]
    amount: Decimal,
    /// 1 to 28: the last day to pay in each month of the cycle
    due_day: u8,
    fine_type: FineType,
    /// The late fee once (FLAT) or for each day (PER_DAY). 0 with NONE
    #[serde(default)]
    #[schema(value_type = f64)]
    fine_amount: Decimal,
    /// Of PER_DAY: the most. Empty: no end
    #[schema(value_type = Option<f64>)]
    fine_cap: Option<Decimal>,
    /// Days after the last day before the late fee begins, up to 60
    #[serde(default)]
    grace_days: u8,
}

fn fine_typed(b: &SetClassFee) -> Res<(Decimal, Option<Decimal>)> {
    let wrong = || bad("fine_wrong");
    if b.grace_days > GRACE_MAX {
        return Err(wrong());
    }
    match b.fine_type {
        FineType::None => Ok((Decimal::ZERO, None)),
        FineType::Flat => Ok((amount(b.fine_amount).map_err(|_| wrong())?, None)),
        FineType::PerDay => {
            let each = amount(b.fine_amount).map_err(|_| wrong())?;
            let cap = b.fine_cap.map(amount).transpose().map_err(|_| wrong())?;
            match cap.is_some_and(|c| c < each) {
                true => Err(wrong()),
                false => Ok((each, cap)),
            }
        }
    }
}

/// The year is open for fees: the current one, or one that has not ended.
fn not_over(year: &academic_years::Model) -> Res<()> {
    match year.ends_on < today_in_india() {
        true => Err(bad("year_closed")),
        false => Ok(()),
    }
}

/// The year, held: alone when it is the current one, as for everything that writes into it.
async fn year_held(db: &SchoolDb, id: u64) -> Res<academic_years::Model> {
    let current = current_year(db).await?;
    let year = match id == current.id {
        true => locked_year_by_id(db, id).await?,
        false => {
            let held = shared_year(db).await?;
            // The requested year started while we waited. It now needs an exclusive lock.
            if held.id == id {
                return Err(bad("year_order"));
            }
            year_by_id(db, Some(id)).await?
        }
    };
    not_over(&year)?;
    Ok(year)
}

async fn has_started(db: &SchoolDb, year: &academic_years::Model) -> Res<bool> {
    Ok(year.is_current || year.starts_on <= current_year(db).await?.starts_on)
}

/// Student fee records must wait for the year to start, when moves no longer replace enrolments.
async fn started_year_held(db: &SchoolDb, id: u64) -> Res<academic_years::Model> {
    let year = year_held(db, id).await?;
    if !has_started(db, &year).await? {
        return Err(bad("fee_year_not_started"));
    }
    Ok(year)
}

/// Protect fees made for an upcoming year by an older server.
pub(crate) async fn check_enrollment_removal(db: &SchoolDb, enrollments: &[u64]) -> Res<()> {
    if enrollments.is_empty() {
        return Ok(());
    }
    let dues = student_fees::Entity::find()
        .filter(student_fees::Column::EnrollmentId.is_in(enrollments.iter().copied()));
    let takers = student_optional_fees::Entity::find()
        .filter(student_optional_fees::Column::EnrollmentId.is_in(enrollments.iter().copied()));
    if db.one(dues).await?.is_some() || db.one(takers).await?.is_some() {
        return Err(bad("move_up_has_fees"));
    }
    Ok(())
}

/// Set the fee of a class for a year
///
/// A fee is one head for one class in one year. Once dues are made of it, its cycle, amount and due day
/// stay as they are (`fee_has_dues`): give a concession instead. The late fee can always change: it is
/// worked out each time.
///
/// 422 `amount_wrong`, `due_day_wrong`, `fine_wrong`, `year_closed`, `fee_has_dues`.
#[utoipa::path(put, path = "/fee-structures", tag = "fees", request_body = SetClassFee,
    responses((status = 200, body = Made), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn set_class_fee(a: Auth, Json(b): Json<SetClassFee>) -> Res<Json<Made>> {
    use fee_structures::Column as F;
    let db = &a.db;
    let money = amount(b.amount)?;
    if !(1..=28).contains(&b.due_day) {
        return Err(bad("due_day_wrong"));
    }
    let (fine_amount, fine_cap) = fine_typed(&b)?;
    let year = year_held(db, b.year_id).await?;
    let class = classes::Entity::find_by_id(b.class_id);
    db.one(class).await?.ok_or(NOT_FOUND)?;
    let head = db
        .one(fee_heads::Entity::find_by_id(b.fee_head_id))
        .await?
        .filter(|h| h.is_active)
        .ok_or(NOT_FOUND)?;
    let q = fee_structures::Entity::find()
        .filter(F::AcademicYearId.eq(year.id))
        .filter(F::ClassId.eq(b.class_id))
        .filter(F::FeeHeadId.eq(head.id))
        .lock_exclusive();
    let old = db.one(q).await?;
    let after = json!({ "year": year.id, "class": b.class_id, "head": head.id, "cycle": b.cycle });
    let id = match old {
        None => {
            let row = fee_structures::ActiveModel {
                academic_year_id: Set(year.id),
                class_id: Set(b.class_id),
                fee_head_id: Set(head.id),
                cycle: Set(b.cycle),
                amount: Set(money),
                due_day: Set(b.due_day),
                fine_type: Set(b.fine_type),
                fine_amount: Set(fine_amount),
                fine_cap: Set(fine_cap),
                grace_days: Set(b.grace_days),
                ..Default::default()
            };
            let id = db.insert(row).await?;
            db.audit(
                &a.actor,
                "class_fee_set",
                "fee_structure",
                Some(id),
                None,
                Some(after),
            )
            .await?;
            id
        }
        Some(old) => {
            let billed = student_fees::Entity::find()
                .filter(student_fees::Column::FeeStructureId.eq(old.id));
            let same = old.cycle == b.cycle && old.amount == money && old.due_day == b.due_day;
            if !same && db.count(billed).await? > 0 {
                return Err(bad("fee_has_dues"));
            }
            let q = fee_structures::Entity::update_many()
                .col_expr(F::Cycle, Expr::value(b.cycle))
                .col_expr(F::Amount, Expr::value(money))
                .col_expr(F::DueDay, Expr::value(b.due_day))
                .col_expr(F::FineType, Expr::value(b.fine_type))
                .col_expr(F::FineAmount, Expr::value(fine_amount))
                .col_expr(F::FineCap, Expr::value(fine_cap))
                .col_expr(F::GraceDays, Expr::value(b.grace_days))
                .filter(F::Id.eq(old.id));
            db.update(q).await?;
            let before = json!({ "cycle": old.cycle, "fine_type": old.fine_type });
            let after = json!({ "cycle": b.cycle, "fine_type": b.fine_type });
            db.audit(
                &a.actor,
                "class_fee_changed",
                "fee_structure",
                Some(old.id),
                Some(before),
                Some(after),
            )
            .await?;
            old.id
        }
    };
    a.db.commit().await?;
    Ok(Json(Made { id }))
}

/// Remove the fee of a class
///
/// Only while no dues are made of it: 422 `fee_has_dues`.
#[utoipa::path(delete, path = "/fee-structures/{id}", tag = "fees", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn delete_class_fee(a: Auth, Path(id): Path<u64>) -> Res<StatusCode> {
    let db = &a.db;
    let fee = db
        .one(fee_structures::Entity::find_by_id(id))
        .await?
        .ok_or(NOT_FOUND)?;
    year_held(db, fee.academic_year_id).await?;
    let q = fee_structures::Entity::find_by_id(id).lock_exclusive();
    db.one(q).await?.ok_or(NOT_FOUND)?;
    let billed = student_fees::Entity::find().filter(student_fees::Column::FeeStructureId.eq(id));
    if db.count(billed).await? > 0 {
        return Err(bad("fee_has_dues"));
    }
    let takers = student_optional_fees::Entity::delete_many()
        .filter(student_optional_fees::Column::FeeStructureId.eq(id));
    db.delete(takers).await?;
    let q = fee_structures::Entity::delete_many().filter(fee_structures::Column::Id.eq(id));
    db.delete(q).await?;
    db.audit(
        &a.actor,
        "class_fee_removed",
        "fee_structure",
        Some(id),
        None,
        None,
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// ── Who takes an optional fee ───────────────────────────────────────────────

#[derive(Serialize, ToSchema)]
pub struct Taker {
    pub student_id: u64,
    pub admission_no: String,
    pub name: String,
    pub name_hi: Option<String>,
    pub section_name: String,
    pub takes: bool,
    /// Another amount for this student, such as transport by distance. Empty: the fee's own
    #[schema(value_type = Option<f64>)]
    pub amount: Option<Decimal>,
}

#[derive(Serialize, ToSchema)]
pub struct Takers {
    pub fee_id: u64,
    /// The students of the class in the year, by section and name
    pub students: Vec<Taker>,
}

/// The students of a class in a year, who have not left.
async fn of_class(
    db: &SchoolDb,
    year: u64,
    class: u64,
) -> Res<Vec<(student_enrollments::Model, students::Model)>> {
    use student_enrollments::Column as En;
    let q = student_enrollments::Entity::find()
        .filter(En::AcademicYearId.eq(year))
        .filter(En::ClassId.eq(class))
        .filter(En::Outcome.ne("LEFT"));
    let enrolled = db.all(q).await?;
    let ids: Vec<u64> = enrolled.iter().map(|e| e.student_id).collect();
    let q = students::Entity::find()
        .filter(students::Column::Id.is_in(ids))
        .filter(students::Column::Status.eq("ACTIVE"));
    let students: HashMap<u64, students::Model> =
        db.all(q).await?.into_iter().map(|s| (s.id, s)).collect();
    let mut all: Vec<_> = enrolled
        .into_iter()
        .filter_map(|e| Some((students.get(&e.student_id)?.clone(), e)))
        .map(|(s, e)| (e, s))
        .collect();
    all.sort_by(|x, y| (x.0.section_id, &x.1.name).cmp(&(y.0.section_id, &y.1.name)));
    Ok(all)
}

/// Who takes an optional fee
#[utoipa::path(get, path = "/fee-structures/{id}/students", tag = "fees", params(("id" = u64, Path)),
    responses((status = 200, body = Takers), (status = 404, body = ApiError)))]
pub async fn list_takers(a: Auth, Path(id): Path<u64>) -> Res<Json<Takers>> {
    let db = &a.db;
    let fee = db
        .one(fee_structures::Entity::find_by_id(id))
        .await?
        .ok_or(NOT_FOUND)?;
    let q = student_optional_fees::Entity::find()
        .filter(student_optional_fees::Column::FeeStructureId.eq(id));
    let taken: HashMap<u64, student_optional_fees::Model> = db
        .all(q)
        .await?
        .into_iter()
        .filter(|t| t.to_date.is_none())
        .map(|t| (t.enrollment_id, t))
        .collect();
    let names: HashMap<u64, String> = all_sections(db)
        .await?
        .into_iter()
        .map(|s| (s.section_id, s.label()))
        .collect();
    let students = of_class(db, fee.academic_year_id, fee.class_id)
        .await?
        .into_iter()
        .map(|(e, s)| Taker {
            student_id: s.id,
            admission_no: s.admission_no,
            name: s.name,
            name_hi: s.name_hi,
            section_name: names.get(&e.section_id).cloned().unwrap_or_default(),
            takes: taken.contains_key(&e.id),
            amount: taken.get(&e.id).and_then(|t| t.amount),
        })
        .collect();
    Ok(Json(Takers {
        fee_id: id,
        students,
    }))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct TakerIn {
    student_id: u64,
    #[schema(value_type = Option<f64>)]
    amount: Option<Decimal>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SetTakers {
    /// Everybody who takes it from now on. Who is left out stops: from today, or at once when no
    /// dues were made for them
    students: Vec<TakerIn>,
}

/// Who takes an optional fee, such as transport
///
/// 422 `not_optional` for a fee that every student pays, `not_in_class` for a student of another class,
/// `fee_year_not_started` while the roster is still being planned.
#[utoipa::path(put, path = "/fee-structures/{id}/students", tag = "fees", params(("id" = u64, Path)), request_body = SetTakers,
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn set_takers(a: Auth, Path(id): Path<u64>, Json(b): Json<SetTakers>) -> Res<StatusCode> {
    use student_optional_fees::Column as O;
    let db = &a.db;
    if b.students.len() > TAKERS_MAX {
        return Err(bad("too_many_rows"));
    }
    let fee = db
        .one(fee_structures::Entity::find_by_id(id))
        .await?
        .ok_or(NOT_FOUND)?;
    let year = started_year_held(db, fee.academic_year_id).await?;
    let q = fee_structures::Entity::find_by_id(id).lock_exclusive();
    let fee = db.one(q).await?.ok_or(NOT_FOUND)?;
    let head = db
        .one(fee_heads::Entity::find_by_id(fee.fee_head_id))
        .await?;
    if !head.is_some_and(|h| h.is_optional) {
        return Err(bad("not_optional"));
    }
    let class = of_class(db, year.id, fee.class_id).await?;
    let enrolment_of: HashMap<u64, u64> = class.iter().map(|(e, s)| (s.id, e.id)).collect();
    let mut wanted: HashMap<u64, Option<Decimal>> = HashMap::new();
    for t in &b.students {
        let e = enrolment_of.get(&t.student_id).ok_or(bad("not_in_class"))?;
        // Its own amount can be nothing, such as free transport for a child of the staff
        let own = t.amount.map(|x| match x.is_zero() {
            true => Ok(x),
            false => amount(x),
        });
        wanted.insert(*e, own.transpose()?);
    }
    let today = today_in_india();
    let starts = Ord::max(year.starts_on, Ord::min(today, year.ends_on));
    let had = db
        .all(student_optional_fees::Entity::find().filter(O::FeeStructureId.eq(id)))
        .await?;
    let billed = student_fees::Entity::find().filter(student_fees::Column::FeeStructureId.eq(id));
    let billed: HashSet<u64> = db
        .all(billed)
        .await?
        .into_iter()
        .map(|r| r.enrollment_id)
        .collect();
    let mut changed = 0;
    for h in &had {
        let key = O::EnrollmentId.eq(h.enrollment_id);
        match wanted.remove(&h.enrollment_id) {
            // Taken on, with what is typed now; one who had stopped starts again
            Some(amount) => {
                if h.amount != amount || h.to_date.is_some() {
                    let q = student_optional_fees::Entity::update_many()
                        .col_expr(O::Amount, Expr::value(amount))
                        .col_expr(O::ToDate, Expr::value(Option::<NaiveDate>::None))
                        .filter(O::FeeStructureId.eq(id))
                        .filter(key);
                    db.update(q).await?;
                    changed += 1;
                }
            }
            None if h.to_date.is_some() => {}
            // Stops: dues made stay, and later ones are not made
            None if billed.contains(&h.enrollment_id) => {
                let last = Ord::max(today, h.from_date);
                let q = student_optional_fees::Entity::update_many()
                    .col_expr(O::ToDate, Expr::value(Some(last)))
                    .filter(O::FeeStructureId.eq(id))
                    .filter(key);
                db.update(q).await?;
                drop_later_dues(db, id, h.enrollment_id, last).await?;
                changed += 1;
            }
            None => {
                let q = student_optional_fees::Entity::delete_many()
                    .filter(O::FeeStructureId.eq(id))
                    .filter(key);
                db.delete(q).await?;
                changed += 1;
            }
        }
    }
    let new: Vec<_> = wanted
        .into_iter()
        .map(|(enrollment, amount)| student_optional_fees::ActiveModel {
            enrollment_id: Set(enrollment),
            fee_structure_id: Set(id),
            amount: Set(amount),
            from_date: Set(starts),
            to_date: Set(None),
            ..Default::default()
        })
        .collect();
    changed += new.len();
    db.insert_many(new).await?;
    let after = json!({ "students": b.students.len(), "changed": changed });
    db.audit(
        &a.actor,
        "fee_takers_set",
        "fee_structure",
        Some(id),
        None,
        Some(after),
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Who stops an optional fee does not owe its later periods: their dues go, while nobody has paid
/// anything on them. A due that a payment ever touched stays, as everything about money does.
async fn drop_later_dues(db: &SchoolDb, fee: u64, enrolment: u64, last: NaiveDate) -> Res<()> {
    use student_fees::Column as Sf;
    let q = student_fees::Entity::find()
        .filter(Sf::FeeStructureId.eq(fee))
        .filter(Sf::EnrollmentId.eq(enrolment))
        .filter(Sf::PeriodStart.gt(last))
        .order_by_asc(Sf::Id)
        .lock_exclusive();
    let later = db.all(held_in_order(q)).await?;
    let ids: Vec<u64> = later
        .iter()
        .filter(|r| r.paid.is_zero())
        .map(|r| r.id)
        .collect();
    let q = payment_allocations::Entity::find()
        .filter(payment_allocations::Column::StudentFeeId.is_in(ids.clone()));
    let touched: HashSet<u64> = db
        .all(q)
        .await?
        .into_iter()
        .map(|x| x.student_fee_id)
        .collect();
    let gone: Vec<u64> = ids.into_iter().filter(|i| !touched.contains(i)).collect();
    if !gone.is_empty() {
        db.delete(student_fees::Entity::delete_many().filter(Sf::Id.is_in(gone)))
            .await?;
    }
    Ok(())
}

// ── Making the dues ─────────────────────────────────────────────────────────

/// What holds for a due of this period: the concessions of the enrolment that hold on any day of it,
/// for its head or every head.
fn holding(
    all: &[concessions::Model],
    head: u64,
    starts: NaiveDate,
    ends: NaiveDate,
) -> Vec<(ConcessionType, Decimal)> {
    all.iter()
        .filter(|c| c.fee_head_id.is_none_or(|h| h == head))
        .filter(|c| c.from_date <= ends && c.to_date.is_none_or(|t| t >= starts))
        .map(|c| (c.kind, c.value))
        .collect()
}

/// The period of a due, worked out again from its fee and year.
fn period_of(
    fee: &fee_structures::Model,
    year: &academic_years::Model,
    starts: NaiveDate,
) -> Period {
    let all = fee_rules::periods(fee.cycle, (year.starts_on, year.ends_on), fee.due_day);
    all.into_iter()
        .find(|p| p.starts == starts)
        .unwrap_or(Period {
            starts,
            ends: year.ends_on,
            due_on: starts,
        })
}

/// The dues that "Make dues" would add for these fees of the year.
async fn rows_to_make(
    db: &SchoolDb,
    year: &academic_years::Model,
    fees: &[fee_structures::Model],
) -> Res<Vec<student_fees::ActiveModel>> {
    use concessions::Column as Co;
    if fees.is_empty() {
        return Ok(vec![]);
    }
    let heads: HashMap<u64, fee_heads::Model> = db
        .all(fee_heads::Entity::find())
        .await?
        .into_iter()
        .map(|h| (h.id, h))
        .collect();
    let ids: Vec<u64> = fees.iter().map(|f| f.id).collect();
    let q = student_fees::Entity::find()
        .filter(student_fees::Column::FeeStructureId.is_in(ids.clone()));
    let made: HashSet<(u64, u64, NaiveDate)> = db
        .all(q)
        .await?
        .into_iter()
        .map(|r| (r.enrollment_id, r.fee_structure_id, r.period_start))
        .collect();
    let q = student_optional_fees::Entity::find()
        .filter(student_optional_fees::Column::FeeStructureId.is_in(ids));
    let mut takers: HashMap<(u64, u64), student_optional_fees::Model> = HashMap::new();
    for t in db.all(q).await? {
        takers.insert((t.fee_structure_id, t.enrollment_id), t);
    }
    let mut by_class: BTreeMap<u64, Vec<&fee_structures::Model>> = BTreeMap::new();
    for f in fees {
        by_class.entry(f.class_id).or_default().push(f);
    }
    let mut rows = vec![];
    for (class, fees) in by_class {
        let students = of_class(db, year.id, class).await?;
        let enrolments: Vec<u64> = students.iter().map(|(e, _)| e.id).collect();
        let q = concessions::Entity::find().filter(Co::EnrollmentId.is_in(enrolments));
        let mut given: HashMap<u64, Vec<concessions::Model>> = HashMap::new();
        for c in db.all(q).await? {
            given.entry(c.enrollment_id).or_default().push(c);
        }
        for f in fees {
            let Some(head) = heads.get(&f.fee_head_id).filter(|h| h.is_active) else {
                continue;
            };
            let periods = fee_rules::periods(f.cycle, (year.starts_on, year.ends_on), f.due_day);
            for (e, s) in &students {
                let taker = takers.get(&(f.id, e.id));
                if head.is_optional && taker.is_none() {
                    continue;
                }
                let money = taker.and_then(|t| t.amount).unwrap_or(f.amount);
                let none = vec![];
                let given = given.get(&e.id).unwrap_or(&none);
                for p in &periods {
                    let takes = taker.is_none_or(|t| {
                        t.from_date <= p.ends && t.to_date.is_none_or(|to| to >= p.starts)
                    });
                    let key = (e.id, f.id, p.starts);
                    if !takes
                        || made.contains(&key)
                        || !fee_rules::billed(f.cycle, p, s.admitted_on)
                    {
                        continue;
                    }
                    let off =
                        fee_rules::concession(money, &holding(given, head.id, p.starts, p.ends));
                    rows.push(student_fees::ActiveModel {
                        student_id: Set(s.id),
                        enrollment_id: Set(e.id),
                        fee_structure_id: Set(f.id),
                        period_start: Set(p.starts),
                        due_on: Set(p.due_on),
                        amount: Set(money),
                        concession: Set(off),
                        fine: Set(Decimal::ZERO),
                        paid: Set(Decimal::ZERO),
                        ..Default::default()
                    });
                }
            }
        }
    }
    Ok(rows)
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct MakeDues {
    year_id: u64,
}

#[derive(Serialize, ToSchema)]
pub struct DuesMade {
    /// New dues. Made again, only what is missing is added
    pub made: usize,
    pub students: usize,
}

/// Make the dues of a year
///
/// For every fee of every class, each period of the year, and every student of the class who has not
/// left: optional fees only for who takes them, and a period that was over before a student came is
/// left out. Only what is missing is added, so pressing it again after a new student or a new fee adds
/// just that.
///
/// 422 `year_closed` or `fee_year_not_started`.
#[utoipa::path(post, path = "/fee-dues", tag = "fees", request_body = MakeDues,
    responses((status = 200, body = DuesMade), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn make_dues(a: Auth, Json(b): Json<MakeDues>) -> Res<Json<DuesMade>> {
    use fee_structures::Column as F;
    let db = &a.db;
    let year = started_year_held(db, b.year_id).await?;
    // Two who make dues at once: the second waits, and finds what the first made
    let q = fee_structures::Entity::find()
        .filter(F::AcademicYearId.eq(year.id))
        .order_by_asc(F::Id)
        .lock_exclusive();
    let fees = db.all(held_in_order(q)).await?;
    let rows = rows_to_make(db, &year, &fees).await?;
    let made = rows.len();
    let students: HashSet<u64> = rows
        .iter()
        .filter_map(|r| r.student_id.clone().take())
        .collect();
    db.insert_many(rows).await?;
    let after = json!({ "year": year.id, "made": made, "students": students.len() });
    db.audit(
        &a.actor,
        "fee_dues_made",
        "academic_year",
        Some(year.id),
        None,
        Some(after),
    )
    .await?;
    a.db.commit().await?;
    Ok(Json(DuesMade {
        made,
        students: students.len(),
    }))
}

// ── Concessions ─────────────────────────────────────────────────────────────

/// Works out the concession again of every due of this enrolment that nobody has paid on yet. The
/// caller holds the year; the dues are held here, as a payment holds them.
async fn concessions_again(db: &SchoolDb, enrolment: &student_enrollments::Model) -> Res<()> {
    use student_fees::Column as Sf;
    let year = year_by_id(db, Some(enrolment.academic_year_id)).await?;
    let q = student_fees::Entity::find()
        .filter(Sf::EnrollmentId.eq(enrolment.id))
        .order_by_asc(Sf::Id)
        .lock_exclusive();
    let rows = db.all(held_in_order(q)).await?;
    let q = concessions::Entity::find().filter(concessions::Column::EnrollmentId.eq(enrolment.id));
    let given = db.all(q).await?;
    let fees: HashMap<u64, fee_structures::Model> = db
        .all(
            fee_structures::Entity::find()
                .filter(fee_structures::Column::Id.is_in(rows.iter().map(|r| r.fee_structure_id))),
        )
        .await?
        .into_iter()
        .map(|f| (f.id, f))
        .collect();
    for r in rows.iter().filter(|r| r.paid.is_zero()) {
        let Some(fee) = fees.get(&r.fee_structure_id) else {
            continue;
        };
        let p = period_of(fee, &year, r.period_start);
        let off = fee_rules::concession(
            r.amount,
            &holding(&given, fee.fee_head_id, p.starts, p.ends),
        );
        if off != r.concession {
            let q = student_fees::Entity::update_many()
                .col_expr(Sf::Concession, Expr::value(off))
                .filter(Sf::Id.eq(r.id));
            db.update(q).await?;
        }
    }
    Ok(())
}

async fn enrolment_now(db: &SchoolDb, student: u64) -> Res<student_enrollments::Model> {
    use student_enrollments::Column as En;
    let year = current_year(db).await?;
    let q = student_enrollments::Entity::find()
        .filter(En::StudentId.eq(student))
        .filter(En::AcademicYearId.eq(year.id));
    db.one(q).await?.ok_or(NOT_FOUND)
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NewConcession {
    /// Empty: every fee
    fee_head_id: Option<u64>,
    kind: ConcessionType,
    /// Percent up to 100, or rupees
    #[schema(value_type = f64)]
    value: Decimal,
    /// Such as "Sibling" or "Staff child", up to 200 letters
    reason: String,
    /// Empty: from the start of the year
    from_date: Option<NaiveDate>,
}

/// Give a concession to a student, in the current year
///
/// It holds for every due of the year from its first day on, made or made later, that nobody has paid
/// anything on yet. Who approved it is the one who enters it.
///
/// 422 `concession_wrong`, `reason_needed`, `reason_too_long`.
#[utoipa::path(post, path = "/students/{id}/concessions", tag = "fees", params(("id" = u64, Path)), request_body = NewConcession,
    responses((status = 200, body = Made), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn add_concession(
    a: Auth,
    Path(id): Path<u64>,
    Json(b): Json<NewConcession>,
) -> Res<Json<Made>> {
    let db = &a.db;
    let reason = reason_of(&b.reason)?;
    // The column of 0001 is shorter than other reasons
    if reason.chars().count() > CONCESSION_REASON_MAX {
        return Err(bad("reason_too_long"));
    }
    let fits = match b.kind {
        ConcessionType::Percent => b.value > Decimal::ZERO && b.value <= Decimal::ONE_HUNDRED,
        ConcessionType::Flat => amount(b.value).is_ok(),
    };
    if !fits || b.value.normalize().scale() > 2 {
        return Err(bad("concession_wrong"));
    }
    let year = shared_year(db).await?;
    let enrolment = enrolment_now(db, id).await?;
    if let Some(head) = b.fee_head_id {
        db.one(fee_heads::Entity::find_by_id(head))
            .await?
            .ok_or(NOT_FOUND)?;
    }
    let from = b.from_date.unwrap_or(year.starts_on);
    if !(year.starts_on..=year.ends_on).contains(&from) {
        return Err(bad("day_outside_year"));
    }
    let id = db
        .insert(concessions::ActiveModel {
            enrollment_id: Set(enrolment.id),
            fee_head_id: Set(b.fee_head_id),
            kind: Set(b.kind),
            value: Set(b.value),
            reason: Set(reason),
            from_date: Set(from),
            to_date: Set(None),
            approved_by: Set(a.user.id),
            ..Default::default()
        })
        .await?;
    concessions_again(db, &enrolment).await?;
    let after = json!({ "student": enrolment.student_id, "head": b.fee_head_id, "kind": b.kind });
    db.audit(
        &a.actor,
        "concession_given",
        "concession",
        Some(id),
        None,
        Some(after),
    )
    .await?;
    a.db.commit().await?;
    Ok(Json(Made { id }))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct EndConcession {
    /// The last day it holds. Dues of later periods that nobody has paid on yet lose it
    to_date: NaiveDate,
}

/// End a concession
#[utoipa::path(post, path = "/concessions/{id}/end", tag = "fees", params(("id" = u64, Path)), request_body = EndConcession,
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn end_concession(
    a: Auth,
    Path(id): Path<u64>,
    Json(b): Json<EndConcession>,
) -> Res<StatusCode> {
    use concessions::Column as Co;
    let db = &a.db;
    shared_year(db).await?;
    let c = db
        .one(concessions::Entity::find_by_id(id).lock_exclusive())
        .await?
        .ok_or(NOT_FOUND)?;
    if b.to_date < c.from_date {
        return Err(bad("dates_wrong"));
    }
    let enrolment = db
        .one(student_enrollments::Entity::find_by_id(c.enrollment_id))
        .await?
        .ok_or(NOT_FOUND)?;
    let q = concessions::Entity::update_many()
        .col_expr(Co::ToDate, Expr::value(Some(b.to_date)))
        .filter(Co::Id.eq(id));
    db.update(q).await?;
    concessions_again(db, &enrolment).await?;
    let after = json!({ "to_date": b.to_date });
    db.audit(
        &a.actor,
        "concession_ended",
        "concession",
        Some(id),
        None,
        Some(after),
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// ── What is left to pay ─────────────────────────────────────────────────────

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct DuesQuery {
    /// Empty: the current year
    year_id: Option<u64>,
    class_id: Option<u64>,
    section_id: Option<u64>,
    /// Only who is past a last day
    #[serde(default)]
    late: bool,
    /// Name or admission no.
    q: Option<String>,
    page: Option<u64>,
    size: Option<u64>,
}

#[derive(Serialize, ToSchema)]
pub struct DueStudent {
    pub student_id: u64,
    pub admission_no: String,
    pub name: String,
    pub name_hi: Option<String>,
    pub section_id: u64,
    pub section_name: String,
    pub roll_no: Option<u16>,
    pub to_pay: ToPay,
    /// The parents were reminded today
    pub reminded_today: bool,
}

#[derive(Serialize, ToSchema)]
pub struct DuesList {
    pub rows: Vec<DueStudent>,
    pub total: u64,
    /// Of all rows, not only this page
    #[schema(value_type = f64)]
    pub to_pay: Decimal,
}

/// Reminded today, of these students.
pub(crate) async fn reminded_on(
    db: &SchoolDb,
    day: NaiveDate,
    students: &[u64],
) -> Res<HashSet<u64>> {
    let q = fee_reminders::Entity::find()
        .filter(fee_reminders::Column::SentOn.eq(day))
        .filter(fee_reminders::Column::StudentId.is_in(students.to_vec()));
    Ok(db.all(q).await?.into_iter().map(|r| r.student_id).collect())
}

/// The open dues whose day has come of every student, grouped by student.
pub(crate) async fn due_now(
    db: &SchoolDb,
    day: NaiveDate,
    students: Option<Vec<u64>>,
) -> Res<BTreeMap<u64, Vec<Due>>> {
    use student_fees::Column as Sf;
    let mut q = student_fees::Entity::find()
        .filter(open())
        .filter(Sf::DueOn.lte(day));
    if let Some(ids) = students {
        q = q.filter(Sf::StudentId.is_in(ids));
    }
    let mut of: BTreeMap<u64, Vec<Due>> = BTreeMap::new();
    for d in dues_of(db, q).await? {
        of.entry(d.row.student_id).or_default().push(d);
    }
    Ok(of)
}

/// Who has something to pay now, with filters
///
/// A student is in it when a due whose day has come is open. Its amount has the late fee of today.
#[utoipa::path(get, path = "/fee-dues", tag = "fees", params(DuesQuery),
    responses((status = 200, body = DuesList), (status = 404, body = ApiError)))]
pub async fn list_dues(a: Auth, Query(q): Query<DuesQuery>) -> Res<Json<DuesList>> {
    use student_enrollments::Column as En;
    let db = &a.db;
    let today = today_in_india();
    let year = year_by_id(db, q.year_id).await?;
    let of = due_now(db, today, None).await?;
    let mut e = student_enrollments::Entity::find()
        .filter(En::AcademicYearId.eq(year.id))
        .filter(En::StudentId.is_in(of.keys().copied()));
    if let Some(c) = q.class_id {
        e = e.filter(En::ClassId.eq(c));
    }
    if let Some(s) = q.section_id {
        e = e.filter(En::SectionId.eq(s));
    }
    let enrolled: HashMap<u64, student_enrollments::Model> = db
        .all(e)
        .await?
        .into_iter()
        .map(|e| (e.student_id, e))
        .collect();
    let mut sq =
        students::Entity::find().filter(students::Column::Id.is_in(enrolled.keys().copied()));
    if let Some(text) = q.q.as_ref().map(|t| t.trim()).filter(|t| !t.is_empty()) {
        let mut any = Condition::any().add(students::Column::Name.contains(text));
        if text.is_ascii() {
            any = any.add(students::Column::AdmissionNo.starts_with(text));
        }
        sq = sq.filter(any);
    }
    let names: HashMap<u64, String> = all_sections(db)
        .await?
        .into_iter()
        .map(|s| (s.section_id, s.label()))
        .collect();
    let mut rows = vec![];
    for s in db.all(sq).await? {
        let (Some(e), Some(dues)) = (enrolled.get(&s.id), of.get(&s.id)) else {
            continue;
        };
        let t = to_pay(dues, today);
        if t.now <= Decimal::ZERO || (q.late && !t.late) {
            continue;
        }
        rows.push(DueStudent {
            student_id: s.id,
            admission_no: s.admission_no,
            name: s.name,
            name_hi: s.name_hi,
            section_id: e.section_id,
            section_name: names.get(&e.section_id).cloned().unwrap_or_default(),
            roll_no: e.roll_no,
            to_pay: t,
            reminded_today: false,
        });
    }
    // The oldest last day first, then by class
    rows.sort_by(|x, y| {
        let key = |r: &DueStudent| {
            (
                r.to_pay.last_day,
                r.section_name.clone(),
                r.roll_no,
                r.student_id,
            )
        };
        key(x).cmp(&key(y))
    });
    let total = rows.len() as u64;
    let sum = rows.iter().map(|r| r.to_pay.now).sum();
    let size = q.size.unwrap_or(PAGE_MAX).clamp(1, PAGE_MAX) as usize;
    let page = q.page.unwrap_or(1).clamp(1, 1_000_000) as usize;
    let mut rows: Vec<_> = rows
        .into_iter()
        .skip((page - 1) * size)
        .take(size)
        .collect();
    let ids: Vec<u64> = rows.iter().map(|r| r.student_id).collect();
    let reminded = reminded_on(db, today, &ids).await?;
    for r in &mut rows {
        r.reminded_today = reminded.contains(&r.student_id);
    }
    Ok(Json(DuesList {
        rows,
        total,
        to_pay: sum,
    }))
}

// ── The day at a glance ─────────────────────────────────────────────────────

#[derive(Serialize, ToSchema)]
pub struct FeeSummary {
    /// Payments of today, less what was reversed today
    #[schema(value_type = f64)]
    pub taken_today: Decimal,
    /// Receipts of today
    pub receipts_today: u64,
    /// Of every due whose day has come, the late fees of today included
    #[schema(value_type = f64)]
    pub still_due: Decimal,
    /// Families with something past its last day. Brothers and sisters count once
    pub families_late: u64,
    pub students_late: u64,
}

/// Students who share a parent are one family: the smallest login of all who are linked.
fn families(students: &[u64], parents: &HashMap<u64, BTreeSet<u64>>) -> u64 {
    // Joined by any parent they share
    let mut group: HashMap<u64, usize> = HashMap::new();
    let mut of_login: HashMap<u64, usize> = HashMap::new();
    let mut parent: Vec<usize> = (0..students.len()).collect();
    fn root(p: &mut [usize], mut i: usize) -> usize {
        while p[i] != i {
            p[i] = p[p[i]];
            i = p[i];
        }
        i
    }
    for (i, s) in students.iter().enumerate() {
        group.insert(*s, i);
        for login in parents.get(s).into_iter().flatten() {
            match of_login.get(login) {
                Some(&j) => {
                    let (a, b) = (root(&mut parent, i), root(&mut parent, j));
                    parent[a] = b;
                }
                None => {
                    of_login.insert(*login, i);
                }
            }
        }
    }
    let roots: HashSet<usize> = (0..students.len()).map(|i| root(&mut parent, i)).collect();
    roots.len() as u64
}

/// Fees taken today, what is still due, and the families past a last day
#[utoipa::path(get, path = "/fees/summary", tag = "fees", responses((status = 200, body = FeeSummary)))]
pub async fn fee_summary(a: Auth) -> Res<Json<FeeSummary>> {
    use payments::Column as P;
    let db = &a.db;
    let today = today_in_india();
    let paid = db
        .all(payments::Entity::find().filter(P::PaidOn.eq(today)))
        .await?;
    let taken_today = paid.iter().map(|p| p.amount).sum();
    let receipts_today = paid
        .iter()
        .filter(|p| p.kind == PaymentKind::Payment)
        .count() as u64;
    let of = due_now(db, today, None).await?;
    let mut still_due = Decimal::ZERO;
    let mut late = vec![];
    for (student, dues) in &of {
        let t = to_pay(dues, today);
        still_due += t.now;
        if t.late {
            late.push(*student);
        }
    }
    let parents = crate::codes::parents_of_each(db, &late).await?;
    Ok(Json(FeeSummary {
        taken_today,
        receipts_today,
        still_due,
        families_late: families(&late, &parents),
        students_late: late.len() as u64,
    }))
}

// ── One student ─────────────────────────────────────────────────────────────

#[derive(Serialize, ToSchema)]
pub struct PaymentRow {
    pub id: u64,
    pub kind: PaymentKind,
    #[schema(value_type = f64)]
    pub amount: Decimal,
    pub mode: PaymentMode,
    pub paid_on: NaiveDate,
    pub reference: Option<String>,
    pub receipt_id: Option<u64>,
    pub receipt_no: Option<String>,
    /// The receipt was cancelled: the payment was reversed
    pub cancelled: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Serialize, ToSchema)]
pub struct ConcessionRow {
    pub id: u64,
    pub fee_head_id: Option<u64>,
    pub kind: ConcessionType,
    #[schema(value_type = f64)]
    pub value: Decimal,
    pub reason: String,
    pub from_date: NaiveDate,
    pub to_date: Option<NaiveDate>,
}

#[derive(Serialize, ToSchema)]
pub struct StudentFees {
    pub student_id: u64,
    pub admission_no: String,
    pub name: String,
    pub name_hi: Option<String>,
    pub section_name: Option<String>,
    pub to_pay: ToPay,
    /// Every due, the oldest first, also those paid
    pub dues: Vec<DueView>,
    /// The newest first
    pub payments: Vec<PaymentRow>,
    /// Of the current year
    pub concessions: Vec<ConcessionRow>,
}

pub(crate) async fn payment_rows(db: &SchoolDb, student: u64) -> Res<Vec<PaymentRow>> {
    use payments::Column as P;
    let q = payments::Entity::find()
        .filter(P::StudentId.eq(student))
        .order_by_desc(P::Id);
    let all = db.all(q).await?;
    let q = receipts::Entity::find()
        .filter(receipts::Column::PaymentId.is_in(all.iter().map(|p| p.id)));
    let receipts: HashMap<u64, receipts::Model> = db
        .all(q)
        .await?
        .into_iter()
        .map(|r| (r.payment_id, r))
        .collect();
    Ok(all
        .into_iter()
        .map(|p| {
            let r = receipts.get(&p.id);
            PaymentRow {
                id: p.id,
                kind: p.kind,
                amount: p.amount,
                mode: p.mode,
                paid_on: p.paid_on,
                reference: p.reference,
                receipt_id: r.map(|r| r.id),
                receipt_no: r.map(|r| r.receipt_no.clone()),
                cancelled: r.is_some_and(|r| r.cancelled_at.is_some()),
                created_at: p.created_at,
            }
        })
        .collect())
}

/// The section of a student this year, such as 5-A.
pub(crate) async fn section_of(db: &SchoolDb, student: u64) -> Res<Option<String>> {
    let Ok(e) = enrolment_now(db, student).await else {
        return Ok(None);
    };
    let all = all_sections(db).await?;
    Ok(all
        .into_iter()
        .find(|s| s.section_id == e.section_id)
        .map(|s| s.label()))
}

/// The section of each of these students this year, such as 5-A. Two queries for all of them.
pub(crate) async fn sections_of(db: &SchoolDb, ids: &[u64]) -> Res<HashMap<u64, String>> {
    use student_enrollments::Column as En;
    let year = current_year(db).await?;
    let q = student_enrollments::Entity::find()
        .filter(En::AcademicYearId.eq(year.id))
        .filter(En::StudentId.is_in(ids.to_vec()));
    let enrolled = db.all(q).await?;
    let names: HashMap<u64, String> = all_sections(db)
        .await?
        .into_iter()
        .map(|s| (s.section_id, s.label()))
        .collect();
    Ok(enrolled
        .into_iter()
        .filter_map(|e| Some((e.student_id, names.get(&e.section_id)?.clone())))
        .collect())
}

/// Everything about the fees of one student
#[utoipa::path(get, path = "/students/{id}/fees", tag = "fees", params(("id" = u64, Path)),
    responses((status = 200, body = StudentFees), (status = 404, body = ApiError)))]
pub async fn student_fees(a: Auth, Path(id): Path<u64>) -> Res<Json<StudentFees>> {
    let db = &a.db;
    let today = today_in_india();
    let s = db
        .one(students::Entity::find_by_id(id))
        .await?
        .ok_or(NOT_FOUND)?;
    let q = student_fees::Entity::find().filter(student_fees::Column::StudentId.eq(id));
    let dues = dues_of(db, q).await?;
    let concessions = match enrolment_now(db, id).await {
        Ok(e) => {
            let q = concessions::Entity::find()
                .filter(concessions::Column::EnrollmentId.eq(e.id))
                .order_by_asc(concessions::Column::Id);
            db.all(q).await?
        }
        Err(_) => vec![],
    };
    Ok(Json(StudentFees {
        student_id: s.id,
        admission_no: s.admission_no,
        name: s.name,
        name_hi: s.name_hi,
        section_name: section_of(db, id).await?,
        to_pay: to_pay(&dues, today),
        dues: dues.iter().map(|d| view(d, today)).collect(),
        payments: payment_rows(db, id).await?,
        concessions: concessions
            .into_iter()
            .map(|c| ConcessionRow {
                id: c.id,
                fee_head_id: c.fee_head_id,
                kind: c.kind,
                value: c.value,
                reason: c.reason,
                from_date: c.from_date,
                to_date: c.to_date,
            })
            .collect(),
    }))
}

// ── For families ────────────────────────────────────────────────────────────

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct ChildQuery {
    /// The child, by `id`. Needed with more than one child
    student: Option<u64>,
}

/// One of my children. Never a student's own login: the route is not open to it.
pub(crate) async fn my_child(a: &Auth, student: Option<u64>) -> Res<students::Model> {
    let q = students::Entity::find().filter(my_children(a).await?);
    let q = match student {
        Some(id) => q.filter(students::Column::Id.eq(id)),
        None => q,
    };
    let all = a.db.all(q).await?;
    match all.len() {
        1 => all.into_iter().next().ok_or(NOT_FOUND),
        _ => Err(NOT_FOUND),
    }
}

#[derive(Serialize, ToSchema)]
pub struct MyReceipt {
    pub id: u64,
    pub receipt_no: String,
    pub paid_on: NaiveDate,
    #[schema(value_type = f64)]
    pub amount: Decimal,
    pub mode: PaymentMode,
    pub cancelled: bool,
}

#[derive(Serialize, ToSchema)]
pub struct MyFees {
    pub student_id: u64,
    pub name: String,
    pub name_hi: Option<String>,
    pub to_pay: ToPay,
    /// What is open, the oldest first, also of later months
    pub dues: Vec<DueView>,
    /// The newest first
    pub receipts: Vec<MyReceipt>,
}

/// The fees of a child of mine: what is open, and the receipts
///
/// Only for parents: a student's own login never sees fees.
#[utoipa::path(get, path = "/me/fees", tag = "fees", params(ChildQuery),
    responses((status = 200, body = MyFees), (status = 404, body = ApiError)))]
pub async fn my_fees(a: Auth, Query(q): Query<ChildQuery>) -> Res<Json<MyFees>> {
    let db = &a.db;
    let today = today_in_india();
    let child = my_child(&a, q.student).await?;
    let open = student_fees::Entity::find()
        .filter(student_fees::Column::StudentId.eq(child.id))
        .filter(open());
    let dues = dues_of(db, open).await?;
    let paid = payment_rows(db, child.id).await?;
    let receipts = paid
        .into_iter()
        .filter(|p| p.kind == PaymentKind::Payment)
        .filter_map(|p| {
            Some(MyReceipt {
                id: p.receipt_id?,
                receipt_no: p.receipt_no?,
                paid_on: p.paid_on,
                amount: p.amount,
                mode: p.mode,
                cancelled: p.cancelled,
            })
        })
        .collect();
    Ok(Json(MyFees {
        student_id: child.id,
        name: child.name,
        name_hi: child.name_hi,
        to_pay: to_pay(&dues, today),
        dues: dues
            .iter()
            .map(|d| view(d, today))
            .filter(|v| v.to_pay > Decimal::ZERO)
            .collect(),
        receipts,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn brothers_and_sisters_are_one_family() {
        let parents: HashMap<u64, BTreeSet<u64>> = [
            (1, BTreeSet::from([10])),
            (2, BTreeSet::from([10, 11])),
            (3, BTreeSet::from([11])),
            (4, BTreeSet::from([12])),
        ]
        .into();
        assert_eq!(families(&[1, 2, 3, 4, 5], &parents), 3);
        assert_eq!(families(&[1, 3], &parents), 2);
        assert_eq!(families(&[], &parents), 0);
    }
}
