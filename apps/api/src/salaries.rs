//! What the office enters for payroll: what a school has to do with, and for each person the salary,
//! the details for PF, ESI and tax, a bonus or a cut for one month, and advances. A month that is
//! paid stays as it is: nothing here can change it afterwards.
//!
//! The log says who, which month and which field, and never an amount or a number of the PF or ESI
//! office: not everybody who reads the log may see salaries.

use crate::{
    App,
    auth::Auth,
    crypto,
    db::SchoolDb,
    error::*,
    models::*,
    pay::{self, Esi, ExtraKind, PartKind, PtRow, School, Welfare},
    payroll_month::{LeftOut, Which, approved, left_out, parts_of, salary_in, tax_year},
    payroll_rules::{Rates, first_month, first_of, month_of, month_text},
    rights::Permission,
    setup::{Made, name_of},
    staff::locked_staff,
    superadmin::today_in_india,
};
use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use chrono::{Months, NaiveDate};
use rust_decimal::{Decimal, RoundingStrategy::MidpointAwayFromZero};
use sea_orm::{sea_query::Expr, *};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    cmp::{max, min},
    collections::{BTreeSet, HashMap},
};
use utoipa::ToSchema;

/// Rupees, for one line. So a sum of all lines of a payslip still fits into the table.
const AMOUNT_MAX: u64 = 10_000_000;
const PARTS_MAX: usize = 15;
/// Bonuses and cuts of one person in one month
const EXTRAS_MAX: usize = 30;
const PEOPLE_MAX: usize = 1000;
const PT_ROWS_MAX: usize = 20;
/// Letters
const NOTE_MAX: usize = 200;

// ── What is typed ───────────────────────────────────────────────────────────

/// Rupees and paise, not below zero.
fn amount(typed: Decimal) -> Res<Decimal> {
    let fits = (Decimal::ZERO..=Decimal::from(AMOUNT_MAX)).contains(&typed);
    match fits && typed.normalize().scale() <= 2 {
        true => Ok(typed),
        false => Err(bad("amount_wrong")),
    }
}

fn above_zero(typed: Decimal) -> Res<Decimal> {
    match typed.is_zero() {
        true => Err(bad("amount_wrong")),
        false => amount(typed),
    }
}

fn note_of(typed: Option<String>) -> Res<Option<String>> {
    let note = typed.map(|t| t.trim().to_string());
    let note = note.filter(|t| !t.is_empty());
    match note.as_ref().is_some_and(|t| t.chars().count() > NOTE_MAX) {
        true => Err(bad("message_too_long")),
        false => Ok(note),
    }
}

/// Such as the number at the PF office: only digits, exactly so many. Spaces are left out.
fn digits(typed: Option<String>, count: usize, wrong: &'static str) -> Res<Option<String>> {
    let number: String = typed.unwrap_or_default().split_whitespace().collect();
    match number.len() {
        0 => Ok(None),
        n if n == count && number.bytes().all(|b| b.is_ascii_digit()) => Ok(Some(number)),
        _ => Err(bad(wrong)),
    }
}

// ── What a school has to do with ────────────────────────────────────────────

#[derive(Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PayrollSettings {
    /// Provident fund
    pub pf: bool,
    /// State insurance
    pub esi: bool,
    /// Professional tax of the state, from low to high, up to 20 rows. Empty: the state has none
    pub pt: Vec<PtRow>,
    /// Labour welfare fund of the state. Empty: none
    pub welfare: Option<Welfare>,
}

/// Without a row nothing of it holds.
async fn settings(db: &SchoolDb) -> Res<PayrollSettings> {
    let Some(row) = db.one(payroll_settings::Entity::find()).await? else {
        return Ok(PayrollSettings {
            pf: false,
            esi: false,
            pt: vec![],
            welfare: None,
        });
    };
    let welfare = row.welfare.map(serde_json::from_value).transpose();
    Ok(PayrollSettings {
        pf: row.pf,
        esi: row.esi,
        pt: serde_json::from_value(row.pt).map_err(internal)?,
        welfare: welfare.map_err(internal)?,
    })
}

/// The same for the calculation.
pub(crate) async fn school_settings(db: &SchoolDb) -> Res<School> {
    let PayrollSettings {
        pf,
        esi,
        pt,
        welfare,
    } = settings(db).await?;
    Ok(School {
        pf,
        esi,
        pt,
        welfare,
    })
}

/// PF, ESI, professional tax and welfare fund of the school
#[utoipa::path(get, path = "/payroll/settings", tag = "payroll", responses((status = 200, body = PayrollSettings)))]
pub async fn get_payroll_settings(a: Auth) -> Res<Json<PayrollSettings>> {
    Ok(Json(settings(&a.db).await?))
}

/// Change them. Months that are approved stay as they are
#[utoipa::path(put, path = "/payroll/settings", tag = "payroll",
    responses((status = 204), (status = 422, body = ApiError)))]
pub async fn set_payroll_settings(a: Auth, Json(b): Json<PayrollSettings>) -> Res<StatusCode> {
    let db = &a.db;
    for row in &b.pt {
        amount(row.from)?;
        amount(row.monthly)?;
        row.february.map(amount).transpose()?;
    }
    let rising = b.pt.windows(2).all(|two| two[0].from < two[1].from);
    if b.pt.len() > PT_ROWS_MAX || !rising {
        return Err(bad("pt_rows_wrong"));
    }
    if let Some(w) = &b.welfare {
        amount(w.max)?;
        let to_hundred = |x: Decimal| (Decimal::ZERO..=Decimal::ONE_HUNDRED).contains(&x);
        if !to_hundred(w.percent) || !to_hundred(w.employer_times) {
            return Err(bad("amount_wrong"));
        }
    }
    locked_staff(db).await?;
    let old = settings(db).await?;
    let fields = [
        ("pf", old.pf != b.pf),
        ("esi", old.esi != b.esi),
        ("professional_tax", old.pt != b.pt),
        ("welfare_fund", old.welfare != b.welfare),
    ];
    let fields = changed(&fields);
    if fields.is_empty() {
        return Ok(StatusCode::NO_CONTENT);
    }
    db.delete(payroll_settings::Entity::delete_many()).await?;
    let json = |v: &Welfare| serde_json::to_value(v).map_err(internal);
    db.insert(payroll_settings::ActiveModel {
        pf: Set(b.pf),
        esi: Set(b.esi),
        pt: Set(serde_json::to_value(&b.pt).map_err(internal)?),
        welfare: Set(b.welfare.as_ref().map(json).transpose()?),
        ..Default::default()
    })
    .await?;
    let after = Some(json!({ "fields": fields }));
    let (action, entity) = ("payroll_settings_changed", "payroll_settings");
    db.audit(&a.actor, action, entity, None, None, after)
        .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// The names of those that are true, for the log.
fn changed(fields: &[(&'static str, bool)]) -> Vec<&'static str> {
    let changed = fields.iter().filter(|(_, is)| *is);
    changed.map(|(name, _)| *name).collect()
}

// ── One person ──────────────────────────────────────────────────────────────

struct Who {
    work: staff_members::Model,
    user: users::Model,
}

impl Who {
    /// For the log, with more fields.
    fn logged(&self, more: Value) -> Option<Value> {
        let mut entry = json!({ "staff_id": self.user.login_id, "name": self.user.name });
        if let (Some(entry), Value::Object(more)) = (entry.as_object_mut(), more) {
            entry.extend(more);
        }
        Some(entry)
    }
}

/// 404 for anybody who neither works here nor has worked here.
async fn who(db: &SchoolDb, user_id: u64) -> Res<Who> {
    let q = staff_members::Entity::find().filter(staff_members::Column::UserId.eq(user_id));
    let work = db.one(q).await?.ok_or(NOT_FOUND)?;
    let user = db.one(users::Entity::find_by_id(user_id)).await?;
    Ok(Who {
        work,
        user: user.ok_or(NOT_FOUND)?,
    })
}

async fn note_change(a: &Auth, action: &str, who: &Who, more: Value) -> Res<()> {
    let id = Some(who.user.id);
    let after = who.logged(more);
    (a.db.audit(&a.actor, action, "user", id, None, after)).await
}

/// The last month for which this person has an approved payslip.
pub(crate) async fn paid_until(db: &SchoolDb, user_id: u64) -> Res<Option<NaiveDate>> {
    use payslips::Column as P;
    let q = approved()
        .filter(P::UserId.eq(user_id))
        .order_by_desc(P::Month)
        .limit(1);
    Ok(db.one(q).await?.map(|p| p.month))
}

/// Refuses a salary that would hold in a month that is paid.
async fn not_paid_yet(db: &SchoolDb, user_id: u64, from: NaiveDate) -> Res<()> {
    match paid_until(db, user_id).await? {
        Some(month) if from <= month => Err(bad("month_is_paid")),
        _ => Ok(()),
    }
}

pub(crate) async fn details_of(
    db: &SchoolDb,
    ids: &[u64],
) -> Res<HashMap<u64, pay_details::Model>> {
    let q =
        pay_details::Entity::find().filter(pay_details::Column::UserId.is_in(ids.iter().copied()));
    let rows = db.all(q).await?.into_iter();
    Ok(rows.map(|d| (d.user_id, d)).collect())
}

/// What was earned and cut in this tax year before Vidya, or at another employer
#[derive(Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct EarnedBefore {
    /// The 1st of April of the tax year
    pub year: NaiveDate,
    #[schema(value_type = f64)]
    pub taxable: Decimal,
    /// Income tax that was cut
    #[schema(value_type = f64)]
    pub tax: Decimal,
}

/// How somebody is paid
#[derive(Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PayDetails {
    /// False: is not paid through Vidya, and stands in no month
    pub paid_here: bool,
    pub pf_member: bool,
    /// Also on wages above the ceiling
    pub pf_full_wage: bool,
    pub pf_pension: bool,
    pub esi: Esi,
    /// Had ESI before Vidya, and keeps it up to this day although the salary is above the limit
    pub esi_kept_until: Option<NaiveDate>,
    pub tax: TaxBy,
    /// Every month. Only with FIXED
    #[schema(value_type = Option<f64>)]
    pub tax_fixed: Option<Decimal>,
    /// Number at the PF office, 12 digits
    pub uan: Option<String>,
    /// Number at the ESI office, 10 digits
    pub esi_no: Option<String>,
    pub before: Option<EarnedBefore>,
}

/// A number that was sealed with the data key.
pub(crate) fn opened(key: &[u8; 32], sealed: Option<&Vec<u8>>) -> Res<Option<String>> {
    let open = |sealed: &Vec<u8>| {
        let plain = crypto::decrypt(key, sealed).and_then(|p| String::from_utf8(p).ok());
        plain.ok_or_else(|| internal("a number was sealed with another DATA_KEY"))
    };
    sealed.map(open).transpose()
}

impl PayDetails {
    fn of(key: &[u8; 32], row: pay_details::Model) -> Res<Self> {
        let earned = row.before_taxable.zip(row.before_tax);
        Ok(Self {
            paid_here: row.paid_here,
            pf_member: row.pf_member,
            pf_full_wage: row.pf_full_wage,
            pf_pension: row.pf_pension,
            esi: row.esi,
            esi_kept_until: row.esi_kept_until,
            tax: row.tax,
            tax_fixed: row.tax_fixed,
            uan: opened(key, row.uan_enc.as_ref())?,
            esi_no: opened(key, row.esi_no_enc.as_ref())?,
            before: (row.before_year.zip(earned)).map(|(year, (taxable, tax))| EarnedBefore {
                year,
                taxable,
                tax,
            }),
        })
    }

    fn checked(mut self) -> Res<Self> {
        self.uan = digits(self.uan, 12, "uan_wrong")?;
        self.esi_no = digits(self.esi_no, 10, "esi_no_wrong")?;
        self.tax_fixed.map(amount).transpose()?;
        if (self.tax == TaxBy::Fixed) != self.tax_fixed.is_some() {
            return Err(bad("amount_wrong"));
        }
        if let Some(before) = &self.before {
            amount(before.taxable)?;
            amount(before.tax)?;
            if before.year != tax_year(before.year) {
                return Err(bad("not_understood"));
            }
        }
        Ok(self)
    }
}

/// Change how somebody is paid. Send every field back, also those that stay
#[utoipa::path(put, path = "/staff/{user_id}/pay-details", tag = "payroll", params(("user_id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn set_pay_details(
    State(app): State<App>,
    a: Auth,
    Path(user_id): Path<u64>,
    Json(b): Json<PayDetails>,
) -> Res<StatusCode> {
    let db = &a.db;
    let new = b.checked()?;
    locked_staff(db).await?;
    let who = who(db, user_id).await?;
    let row = details_of(db, &[user_id]).await?.remove(&user_id);
    let old = PayDetails::of(&app.data_key, row.unwrap_or_default())?;
    let fields = [
        ("paid_here", old.paid_here != new.paid_here),
        ("pf_member", old.pf_member != new.pf_member),
        ("pf_full_wage", old.pf_full_wage != new.pf_full_wage),
        ("pf_pension", old.pf_pension != new.pf_pension),
        ("esi", old.esi != new.esi),
        ("esi_kept_until", old.esi_kept_until != new.esi_kept_until),
        (
            "income_tax",
            (old.tax, old.tax_fixed) != (new.tax, new.tax_fixed),
        ),
        ("uan", old.uan != new.uan),
        ("esi_no", old.esi_no != new.esi_no),
        ("earned_before", old.before != new.before),
    ];
    let fields = changed(&fields);
    if fields.is_empty() {
        return Ok(StatusCode::NO_CONTENT);
    }
    let q = pay_details::Entity::delete_many().filter(pay_details::Column::UserId.eq(user_id));
    db.delete(q).await?;
    let seal = |number: &String| crypto::encrypt(&app.data_key, number.as_bytes());
    db.insert(pay_details::ActiveModel {
        user_id: Set(user_id),
        paid_here: Set(new.paid_here),
        pf_member: Set(new.pf_member),
        pf_full_wage: Set(new.pf_full_wage),
        pf_pension: Set(new.pf_pension),
        esi: Set(new.esi),
        esi_kept_until: Set(new.esi_kept_until),
        tax: Set(new.tax),
        tax_fixed: Set(new.tax_fixed),
        uan_enc: Set(new.uan.as_ref().map(seal)),
        esi_no_enc: Set(new.esi_no.as_ref().map(seal)),
        before_year: Set(new.before.as_ref().map(|b| b.year)),
        before_taxable: Set(new.before.as_ref().map(|b| b.taxable)),
        before_tax: Set(new.before.as_ref().map(|b| b.tax)),
        ..Default::default()
    })
    .await?;
    note_change(&a, "pay_details_changed", &who, json!({ "fields": fields })).await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// ── Salaries ────────────────────────────────────────────────────────────────

#[derive(Clone, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SalaryPart {
    /// Up to 40 letters
    pub name: String,
    pub kind: PartKind,
    #[schema(value_type = f64)]
    pub monthly: Decimal,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NewSalary {
    /// Such as 2026-12. It holds until the next one begins
    from_month: String,
    /// 1 to 15
    parts: Vec<SalaryPart>,
}

async fn drop_salary(db: &SchoolDb, id: u64) -> Res<()> {
    let q = salary_parts::Entity::delete_many().filter(salary_parts::Column::SalaryId.eq(id));
    db.delete(q).await?;
    db.delete(salaries::Entity::delete_many().filter(salaries::Column::Id.eq(id)))
        .await?;
    Ok(())
}

/// The salary from a month on. One that begins in the same month is replaced
#[utoipa::path(post, path = "/staff/{user_id}/salaries", tag = "payroll", params(("user_id" = u64, Path)),
    responses((status = 200, body = Made), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn add_salary(
    a: Auth,
    Path(user_id): Path<u64>,
    Json(b): Json<NewSalary>,
) -> Res<Json<Made>> {
    use salaries::Column as S;
    let db = &a.db;
    let from_month = month_of(&b.from_month)?;
    if !(1..=PARTS_MAX).contains(&b.parts.len()) {
        return Err(bad("salary_parts_wrong"));
    }
    let mut parts = vec![];
    for p in b.parts {
        parts.push((name_of(&p.name, 40)?, p.kind, amount(p.monthly)?));
    }
    if parts.iter().all(|(.., monthly)| monthly.is_zero()) {
        return Err(bad("amount_wrong"));
    }
    locked_staff(db).await?;
    let who = who(db, user_id).await?;
    not_paid_yet(db, user_id, from_month).await?;
    let q = salaries::Entity::find()
        .filter(S::UserId.eq(user_id))
        .filter(S::FromMonth.eq(from_month));
    if let Some(old) = db.one(q).await? {
        drop_salary(db, old.id).await?;
    }
    let id = db
        .insert(salaries::ActiveModel {
            user_id: Set(user_id),
            from_month: Set(from_month),
            created_by: Set(a.user.id),
            ..Default::default()
        })
        .await?;
    let rows =
        (0..).zip(parts).map(
            |(position, (name, kind, monthly))| salary_parts::ActiveModel {
                salary_id: Set(id),
                position: Set(position),
                name: Set(name),
                kind: Set(kind),
                monthly: Set(monthly),
                ..Default::default()
            },
        );
    db.insert_many(rows.collect()).await?;
    let more = json!({ "from_month": month_text(from_month) });
    note_change(&a, "salary_set", &who, more).await?;
    a.db.commit().await?;
    Ok(Json(Made { id }))
}

/// Remove a salary that no approved month has used
#[utoipa::path(delete, path = "/staff/{user_id}/salaries/{id}", tag = "payroll",
    params(("user_id" = u64, Path), ("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn delete_salary(a: Auth, Path((user_id, id)): Path<(u64, u64)>) -> Res<StatusCode> {
    let db = &a.db;
    locked_staff(db).await?;
    let who = who(db, user_id).await?;
    let q = salaries::Entity::find()
        .filter(salaries::Column::Id.eq(id))
        .filter(salaries::Column::UserId.eq(user_id));
    let old = db.one(q).await?.ok_or(NOT_FOUND)?;
    not_paid_yet(db, user_id, old.from_month).await?;
    drop_salary(db, id).await?;
    let more = json!({ "from_month": month_text(old.from_month) });
    note_change(&a, "salary_deleted", &who, more).await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// ── For one month only ──────────────────────────────────────────────────────

/// Refuses when a bonus or a cut of this month would come too late for one of these people, or when
/// one of them did not work here in it.
async fn still_open(db: &SchoolDb, people: &[u64], month: NaiveDate) -> Res<()> {
    use {payroll_runs::Column as R, staff_members::Column as M};
    let q = staff_members::Entity::find().filter(M::UserId.is_in(people.iter().copied()));
    let rows = db.all(q).await?;
    if rows.len() != people.len() {
        return Err(NOT_FOUND);
    }
    let q = payroll_runs::Entity::find()
        .filter(R::Status.eq(RunStatus::Approved))
        .filter(R::Month.gte(month));
    let runs = db.all(q).await?;
    let month_done = runs.iter().any(|r| r.kind == RunKind::Month);
    let which = Which {
        month,
        person: None,
    };
    for p in rows {
        let joined = p.joined_on.is_none_or(|day| day <= which.last_day());
        if !joined || p.left_on.is_some_and(|day| day < month) {
            return Err(bad("not_here_in_month"));
        }
        // Who leaves in this month gets it with the settlement, also when the month itself is paid
        let leaves = p.left_on.is_some_and(|day| first_of(day) == month);
        let settled = runs.iter().any(|r| r.user_id == Some(p.user_id));
        if settled || (month_done && !leaves) {
            return Err(bad("month_is_paid"));
        }
    }
    Ok(())
}

/// The months in which something can still be typed in for one person, as `still_open` says.
struct OpenMonths {
    /// The first one. Empty: none is left, because this person is settled
    from: Option<NaiveDate>,
    /// The next one that is worked out, so its tax year is the one to enter something for
    next: NaiveDate,
}

async fn open_months(db: &SchoolDb, work: &staff_members::Model) -> Res<OpenMonths> {
    use payroll_runs::Column as R;
    let q = payroll_runs::Entity::find().filter(R::Status.eq(RunStatus::Approved));
    let runs = db.all(q).await?;
    let own = || runs.iter().filter(|r| r.user_id == Some(work.user_id));
    let leaves = work.left_on.map(first_of);
    let paid = runs.iter().filter(|r| r.kind == RunKind::Month);
    let paid = paid.chain(own()).map(|r| r.month).max();
    let after = paid.and_then(|month| month.checked_add_months(Months::new(1)));
    // The settlement takes it, also when its month is paid
    let next = match (after, leaves) {
        (Some(after), Some(last)) if last < after => Some(last),
        _ => after,
    };
    let settled = leaves.is_some_and(|last| own().any(|r| r.month >= last));
    let first = first_month(&db.payroll_rules().await?).ok_or(bad("no_rules_for_month"))?;
    let this = first_of(today_in_india());
    let from = max(next.unwrap_or(first), first);
    let from = work.joined_on.map_or(from, |day| max(from, first_of(day)));
    let is_open = !settled && leaves.is_none_or(|last| from <= last);
    Ok(OpenMonths {
        from: is_open.then_some(from),
        next: next.map_or(this, |next| min(next, this)),
    })
}

async fn save_extras(
    a: &Auth,
    month: NaiveDate,
    kind: ExtraKind,
    name: &str,
    each: Vec<(u64, Decimal)>,
) -> Res<()> {
    use pay_extras::Column as X;
    let q = pay_extras::Entity::find()
        .filter(X::Month.eq(month))
        .filter(X::UserId.is_in(each.iter().map(|(user, _)| *user)));
    let mut there: HashMap<u64, usize> = HashMap::new();
    for x in a.db.all(q).await? {
        *there.entry(x.user_id).or_default() += 1;
    }
    if there.values().any(|n| *n >= EXTRAS_MAX) {
        return Err(bad("too_many_rows"));
    }
    let rows = each
        .into_iter()
        .map(|(user, amount)| pay_extras::ActiveModel {
            user_id: Set(user),
            month: Set(month),
            kind: Set(kind),
            name: Set(name.into()),
            amount: Set(amount),
            created_by: Set(a.user.id),
            ..Default::default()
        });
    Ok(a.db.insert_many(rows.collect()).await?)
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NewExtra {
    /// Such as 2026-12
    month: String,
    kind: ExtraKind,
    /// As it stands on the payslip, up to 60 letters
    name: String,
    /// Above zero, also for a cut
    #[schema(value_type = f64)]
    amount: Decimal,
}

/// A bonus, a cut or something else for one month
#[utoipa::path(post, path = "/staff/{user_id}/extras", tag = "payroll", params(("user_id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn add_extra(
    a: Auth,
    Path(user_id): Path<u64>,
    Json(b): Json<NewExtra>,
) -> Res<StatusCode> {
    let db = &a.db;
    let (month, name) = (month_of(&b.month)?, name_of(&b.name, 60)?);
    let amount = above_zero(b.amount)?;
    locked_staff(db).await?;
    let who = who(db, user_id).await?;
    still_open(db, &[user_id], month).await?;
    save_extras(&a, month, b.kind, &name, vec![(user_id, amount)]).await?;
    let more = json!({ "month": month_text(month), "pay_line": b.kind });
    note_change(&a, "pay_extra_added", &who, more).await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ManyExtras {
    /// Up to 1000
    user_ids: Vec<u64>,
    kind: ExtraKind,
    /// As it stands on the payslip, up to 60 letters
    name: String,
    /// The same for everybody. Either this or `percent`
    #[schema(value_type = Option<f64>)]
    amount: Option<Decimal>,
    /// Of the wages of a whole month, to whole rupees
    #[schema(value_type = Option<f64>)]
    percent: Option<Decimal>,
}

/// The same bonus or cut for many
#[utoipa::path(post, path = "/payroll/{month}/extras", tag = "payroll", params(("month" = String, Path, description = "Such as 2026-12")),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn add_extras(
    a: Auth,
    Path(month): Path<String>,
    Json(b): Json<ManyExtras>,
) -> Res<StatusCode> {
    let db = &a.db;
    let (month, name) = (month_of(&month)?, name_of(&b.name, 60)?);
    let people: BTreeSet<u64> = b.user_ids.iter().copied().collect();
    if b.user_ids.len() > PEOPLE_MAX {
        return Err(bad("too_many_rows"));
    }
    if people.is_empty() || people.len() != b.user_ids.len() {
        return Err(bad("not_understood"));
    }
    let people: Vec<u64> = people.into_iter().collect();
    locked_staff(db).await?;
    still_open(db, &people, month).await?;
    let each = match (b.amount, b.percent) {
        (Some(same), None) => {
            let same = above_zero(same)?;
            people.iter().map(|user| (*user, same)).collect()
        }
        (None, Some(percent)) => {
            above_zero(percent)?;
            let rates = Rates::of_month(&db.payroll_rules().await?, month);
            let rules = rates.ok_or(bad("no_rules_for_month"))?.rules;
            let salaries = salary_in(db, &people, month).await?;
            let mut each = vec![];
            for user in &people {
                let parts = salaries.get(user).ok_or(bad("salary_missing"))?;
                let share = pay::full_wages(&rules, parts) * percent / Decimal::ONE_HUNDRED;
                let share = share.round_dp_with_strategy(0, MidpointAwayFromZero);
                each.push((*user, above_zero(share)?));
            }
            each
        }
        _ => return Err(bad("amount_wrong")),
    };
    save_extras(&a, month, b.kind, &name, each).await?;
    let q = users::Entity::find()
        .filter(users::Column::Id.is_in(people))
        .order_by_asc(users::Column::Name);
    let staff: Vec<String> = (db.all(q).await?.into_iter()).map(|u| u.login_id).collect();
    let month = month_text(month);
    let after = json!({ "month": month, "pay_line": b.kind, "staff": staff });
    let (action, entity) = ("pay_extras_added", "payroll");
    db.audit(&a.actor, action, entity, None, None, Some(after))
        .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Take a bonus or a cut away again
#[utoipa::path(delete, path = "/payroll/extras/{id}", tag = "payroll", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn delete_extra(a: Auth, Path(id): Path<u64>) -> Res<StatusCode> {
    let db = &a.db;
    locked_staff(db).await?;
    let old = db.one(pay_extras::Entity::find_by_id(id)).await?;
    let old = old.ok_or(NOT_FOUND)?;
    if old.payslip_id.is_some() {
        return Err(bad("month_is_paid"));
    }
    let who = who(db, old.user_id).await?;
    db.delete(pay_extras::Entity::delete_many().filter(pay_extras::Column::Id.eq(id)))
        .await?;
    let more = json!({ "month": month_text(old.month), "pay_line": old.kind });
    note_change(&a, "pay_extra_deleted", &who, more).await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// ── Advances ────────────────────────────────────────────────────────────────

/// An advance with what has come back of it: in cash, and cut from approved months.
pub(crate) struct OpenAdvance {
    pub row: advances::Model,
    pub left: Decimal,
    returns: Vec<advance_returns::Model>,
    cuts: Vec<Cut>,
}

#[derive(FromQueryResult)]
struct Cut {
    advance_id: u64,
    month: NaiveDate,
    amount: Decimal,
}

/// All advances of these people, also those that are paid back, the oldest first.
pub(crate) async fn advances_of(
    db: &SchoolDb,
    users: &[u64],
) -> Res<HashMap<u64, Vec<OpenAdvance>>> {
    use {
        advance_cuts::Column as C, advance_returns::Column as R, advances::Column as V,
        payslips::Column as P,
    };
    let q = advances::Entity::find()
        .filter(V::UserId.is_in(users.iter().copied()))
        .order_by_asc(V::GivenOn)
        .order_by_asc(V::Id);
    let rows = db.all(q).await?;
    let ids: Vec<u64> = rows.iter().map(|v| v.id).collect();
    let q = advance_returns::Entity::find()
        .filter(R::AdvanceId.is_in(ids.clone()))
        .order_by_asc(R::OnDate)
        .order_by_asc(R::Id);
    let mut returns: HashMap<u64, Vec<advance_returns::Model>> = HashMap::new();
    for r in db.all(q).await? {
        returns.entry(r.advance_id).or_default().push(r);
    }
    let slip: RelationDef = advance_cuts::Entity::belongs_to(payslips::Entity)
        .from((C::SchoolId, C::PayslipId))
        .to((P::SchoolId, P::Id))
        .into();
    let q = advance_cuts::Entity::find()
        .filter(C::AdvanceId.is_in(ids))
        .join(JoinType::InnerJoin, slip)
        .select_only()
        .columns([C::AdvanceId, C::Amount])
        .column(P::Month)
        .order_by_asc(P::Month)
        .order_by_asc(P::Id);
    let mut cuts: HashMap<u64, Vec<Cut>> = HashMap::new();
    for c in db.rows::<_, Cut>(q).await? {
        cuts.entry(c.advance_id).or_default().push(c);
    }
    let mut all: HashMap<u64, Vec<OpenAdvance>> = HashMap::new();
    for row in rows {
        let returns = returns.remove(&row.id).unwrap_or_default();
        let cuts = cuts.remove(&row.id).unwrap_or_default();
        let cash: Decimal = returns.iter().map(|r| r.amount).sum();
        let cut: Decimal = cuts.iter().map(|c| c.amount).sum();
        all.entry(row.user_id).or_default().push(OpenAdvance {
            left: row.amount - cash - cut,
            row,
            returns,
            cuts,
        });
    }
    Ok(all)
}

/// One of them, and whose it is. The caller holds the staff.
async fn one_advance(db: &SchoolDb, id: u64) -> Res<(Who, OpenAdvance)> {
    let row = db.one(advances::Entity::find_by_id(id)).await?;
    let user = row.ok_or(NOT_FOUND)?.user_id;
    let all = advances_of(db, &[user]).await?.remove(&user);
    let mut all = all.unwrap_or_default().into_iter();
    let advance = all.find(|v| v.row.id == id).ok_or(NOT_FOUND)?;
    Ok((who(db, user).await?, advance))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NewAdvance {
    /// Not ahead
    given_on: NaiveDate,
    #[schema(value_type = f64)]
    amount: Decimal,
    /// So much is cut each month, or less where the law allows no more
    #[schema(value_type = f64)]
    monthly: Decimal,
    /// The first month in which something is cut, such as 2026-12
    first_month: String,
    /// Up to 200 letters. Whoever may see salaries can read it
    note: Option<String>,
}

/// How an advance is paid back: the part of each month, and the first month.
fn plan_of(monthly: Decimal, first_month: &str, given_on: NaiveDate) -> Res<(Decimal, NaiveDate)> {
    let first_month = month_of(first_month)?;
    if first_month < first_of(given_on) {
        return Err(bad("advance_month_wrong"));
    }
    Ok((above_zero(monthly)?, first_month))
}

/// An advance or a loan from the school, cut from the pay in monthly parts
#[utoipa::path(post, path = "/staff/{user_id}/advances", tag = "payroll", params(("user_id" = u64, Path)),
    responses((status = 200, body = Made), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn add_advance(
    a: Auth,
    Path(user_id): Path<u64>,
    Json(b): Json<NewAdvance>,
) -> Res<Json<Made>> {
    let db = &a.db;
    if b.given_on > today_in_india() {
        return Err(bad("day_ahead"));
    }
    let amount = above_zero(b.amount)?;
    let (monthly, first_month) = plan_of(b.monthly, &b.first_month, b.given_on)?;
    let note = note_of(b.note)?;
    locked_staff(db).await?;
    let who = who(db, user_id).await?;
    let id = db
        .insert(advances::ActiveModel {
            user_id: Set(user_id),
            given_on: Set(b.given_on),
            amount: Set(amount),
            monthly: Set(monthly),
            first_month: Set(first_month),
            note: Set(note),
            created_by: Set(a.user.id),
            ..Default::default()
        })
        .await?;
    let more = json!({ "date": b.given_on, "first_month": month_text(first_month) });
    note_change(&a, "advance_added", &who, more).await?;
    a.db.commit().await?;
    Ok(Json(Made { id }))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AdvanceChange {
    #[schema(value_type = f64)]
    monthly: Decimal,
    /// Such as 2026-12. Later, to leave out some months
    first_month: String,
    /// Up to 200 letters
    note: Option<String>,
}

/// Change how an advance is paid back from now on
#[utoipa::path(put, path = "/advances/{id}", tag = "payroll", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn change_advance(
    a: Auth,
    Path(id): Path<u64>,
    Json(b): Json<AdvanceChange>,
) -> Res<StatusCode> {
    use advances::Column as V;
    let db = &a.db;
    let note = note_of(b.note)?;
    locked_staff(db).await?;
    let (who, old) = one_advance(db, id).await?;
    let old = old.row;
    let (monthly, first_month) = plan_of(b.monthly, &b.first_month, old.given_on)?;
    let fields = [
        ("monthly_part", old.monthly != monthly),
        ("first_month", old.first_month != first_month),
        ("note", old.note != note),
    ];
    let fields = changed(&fields);
    if fields.is_empty() {
        return Ok(StatusCode::NO_CONTENT);
    }
    let q = advances::Entity::update_many()
        .col_expr(V::Monthly, Expr::value(monthly))
        .col_expr(V::FirstMonth, Expr::value(first_month))
        .col_expr(V::Note, Expr::value(note))
        .filter(V::Id.eq(id));
    db.update(q).await?;
    let more = json!({ "date": old.given_on, "fields": fields });
    note_change(&a, "advance_changed", &who, more).await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Remove an advance of which nothing has come back yet
#[utoipa::path(delete, path = "/advances/{id}", tag = "payroll", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn delete_advance(a: Auth, Path(id): Path<u64>) -> Res<StatusCode> {
    let db = &a.db;
    locked_staff(db).await?;
    let (who, old) = one_advance(db, id).await?;
    if !old.returns.is_empty() || !old.cuts.is_empty() {
        return Err(bad("advance_has_returns"));
    }
    db.delete(advances::Entity::delete_many().filter(advances::Column::Id.eq(id)))
        .await?;
    let more = json!({ "date": old.row.given_on });
    note_change(&a, "advance_deleted", &who, more).await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NewReturn {
    /// Not ahead, and not before the advance was given
    on: NaiveDate,
    /// No more than is left
    #[schema(value_type = f64)]
    amount: Decimal,
    /// Up to 200 letters
    note: Option<String>,
}

/// A part of an advance was given back in cash
#[utoipa::path(post, path = "/advances/{id}/returns", tag = "payroll", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn add_return(a: Auth, Path(id): Path<u64>, Json(b): Json<NewReturn>) -> Res<StatusCode> {
    let db = &a.db;
    let (amount, note) = (above_zero(b.amount)?, note_of(b.note)?);
    if b.on > today_in_india() {
        return Err(bad("day_ahead"));
    }
    locked_staff(db).await?;
    let (who, advance) = one_advance(db, id).await?;
    if b.on < advance.row.given_on {
        return Err(bad("return_too_early"));
    }
    if amount > advance.left {
        return Err(bad("more_than_left"));
    }
    db.insert(advance_returns::ActiveModel {
        advance_id: Set(id),
        on_date: Set(b.on),
        amount: Set(amount),
        note: Set(note),
        created_by: Set(a.user.id),
        ..Default::default()
    })
    .await?;
    let more = json!({ "date": b.on });
    note_change(&a, "advance_returned", &who, more).await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Remove a cash return that was entered by mistake
///
/// 422 `month_is_paid`: this person has left and is settled, so nothing would collect it any more.
#[utoipa::path(delete, path = "/advances/{id}/returns/{return_id}", tag = "payroll",
    params(("id" = u64, Path), ("return_id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn delete_return(a: Auth, Path((id, return_id)): Path<(u64, u64)>) -> Res<StatusCode> {
    use payroll_runs::Column as R;
    let db = &a.db;
    locked_staff(db).await?;
    let (who, advance) = one_advance(db, id).await?;
    let old = advance.returns.iter().find(|r| r.id == return_id);
    let old = old.ok_or(NOT_FOUND)?;
    // Whoever came back is paid again, so the next month cuts what is left
    if let Some(left) = who.work.left_on {
        let q = payroll_runs::Entity::find()
            .filter(R::UserId.eq(who.user.id))
            .filter(R::Month.eq(first_of(left)))
            .filter(R::Status.eq(RunStatus::Approved));
        if db.one(q).await?.is_some() {
            return Err(bad("month_is_paid"));
        }
    }
    let q = advance_returns::Entity::delete_many();
    db.delete(q.filter(advance_returns::Column::Id.eq(return_id)))
        .await?;
    let more = json!({ "date": old.on_date });
    note_change(&a, "advance_return_deleted", &who, more).await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// ── Settled by hand ─────────────────────────────────────────────────────────

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NewByHand {
    /// Such as 2026-11
    month: String,
    /// `days` of the line that was looked at
    days: u32,
    /// How it was settled, up to 200 letters. Whoever may see salaries can read it
    note: String,
}

/// Note that the office has settled days that no run pays
///
/// This pays nothing. What goes through payroll is entered as arrears before.
/// 409 `payroll_changed`: it is about other days by now. Load it again.
#[utoipa::path(post, path = "/staff/{user_id}/by-hand", tag = "payroll", params(("user_id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn add_by_hand(
    a: Auth,
    Path(user_id): Path<u64>,
    Json(b): Json<NewByHand>,
) -> Res<StatusCode> {
    use pay_by_hand::Column as H;
    let db = &a.db;
    let month = month_of(&b.month)?;
    let note = note_of(Some(b.note))?.ok_or(bad("reason_needed"))?;
    locked_staff(db).await?;
    let who = who(db, user_id).await?;
    let open = left_out(db, Some(user_id)).await?.into_iter();
    let open = open
        .filter(|l| l.month == month_text(month))
        .map(|l| l.days);
    let days: u32 = open.sum();
    if days == 0 || days != b.days {
        return Err(err(StatusCode::CONFLICT, "payroll_changed"));
    }
    // There can be more days than when it was settled first
    let q = pay_by_hand::Entity::find()
        .filter(H::UserId.eq(user_id))
        .filter(H::Month.eq(month));
    let old = db.one(q).await?.map_or(0, |old| u32::from(old.days));
    drop_by_hand(db, user_id, month).await?;
    db.insert(pay_by_hand::ActiveModel {
        user_id: Set(user_id),
        month: Set(month),
        days: Set(u8::try_from(old + days).map_err(internal)?),
        note: Set(note),
        created_by: Set(a.user.id),
        ..Default::default()
    })
    .await?;
    // Without the note: there can be an amount in it
    let more = json!({ "month": month_text(month), "days": days });
    note_change(&a, "pay_by_hand_added", &who, more).await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn drop_by_hand(db: &SchoolDb, user_id: u64, month: NaiveDate) -> Res<u64> {
    use pay_by_hand::Column as H;
    let q = pay_by_hand::Entity::delete_many()
        .filter(H::UserId.eq(user_id))
        .filter(H::Month.eq(month));
    Ok(db.delete(q).await?)
}

/// Take that back. The days are open again
#[utoipa::path(delete, path = "/staff/{user_id}/by-hand/{month}", tag = "payroll",
    params(("user_id" = u64, Path), ("month" = String, Path, description = "Such as 2026-11")),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn delete_by_hand(
    a: Auth,
    Path((user_id, month)): Path<(u64, String)>,
) -> Res<StatusCode> {
    let db = &a.db;
    let month = month_of(&month)?;
    locked_staff(db).await?;
    let who = who(db, user_id).await?;
    if drop_by_hand(db, user_id, month).await? == 0 {
        return Err(NOT_FOUND);
    }
    let more = json!({ "month": month_text(month) });
    note_change(&a, "pay_by_hand_deleted", &who, more).await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize, ToSchema)]
pub struct ByHand {
    /// Such as 2026-11
    pub month: String,
    pub days: u32,
    pub note: String,
}

async fn by_hand_of(db: &SchoolDb, user_id: u64) -> Res<Vec<ByHand>> {
    use pay_by_hand::Column as H;
    let q = pay_by_hand::Entity::find()
        .filter(H::UserId.eq(user_id))
        .order_by_desc(H::Month);
    let rows = db.all(q).await?.into_iter().map(|b| ByHand {
        month: month_text(b.month),
        days: b.days.into(),
        note: b.note,
    });
    Ok(rows.collect())
}

// ── The page of one person ──────────────────────────────────────────────────

#[derive(Serialize, ToSchema)]
pub struct SalaryRow {
    pub id: u64,
    /// Such as 2026-12
    pub from_month: String,
    pub parts: Vec<SalaryPart>,
    /// Of a whole month
    #[schema(value_type = f64)]
    pub total: Decimal,
    /// An approved month has used it, so it stays
    pub used: bool,
}

#[derive(Serialize, ToSchema)]
pub struct ExtraRow {
    pub id: u64,
    /// Such as 2026-12
    pub month: String,
    pub kind: ExtraKind,
    pub name: String,
    #[schema(value_type = f64)]
    pub amount: Decimal,
}

#[derive(Serialize, ToSchema)]
pub struct AdvanceReturn {
    pub id: u64,
    pub on: NaiveDate,
    #[schema(value_type = f64)]
    pub amount: Decimal,
    pub note: Option<String>,
}

#[derive(Serialize, ToSchema)]
pub struct AdvanceCut {
    /// Such as 2026-12
    pub month: String,
    #[schema(value_type = f64)]
    pub amount: Decimal,
}

#[derive(Serialize, ToSchema)]
pub struct AdvanceRow {
    pub id: u64,
    pub given_on: NaiveDate,
    #[schema(value_type = f64)]
    pub amount: Decimal,
    #[schema(value_type = f64)]
    pub monthly: Decimal,
    /// Such as 2026-12
    pub first_month: String,
    pub note: Option<String>,
    #[schema(value_type = f64)]
    pub left: Decimal,
    /// In cash
    pub returns: Vec<AdvanceReturn>,
    /// From the pay of approved months
    pub cuts: Vec<AdvanceCut>,
}

impl From<OpenAdvance> for AdvanceRow {
    fn from(v: OpenAdvance) -> Self {
        Self {
            id: v.row.id,
            given_on: v.row.given_on,
            amount: v.row.amount,
            monthly: v.row.monthly,
            first_month: month_text(v.row.first_month),
            note: v.row.note,
            left: v.left,
            returns: (v.returns.into_iter())
                .map(|r| AdvanceReturn {
                    id: r.id,
                    on: r.on_date,
                    amount: r.amount,
                    note: r.note,
                })
                .collect(),
            cuts: (v.cuts.into_iter())
                .map(|c| AdvanceCut {
                    month: month_text(c.month),
                    amount: c.amount,
                })
                .collect(),
        }
    }
}

#[derive(Serialize, ToSchema)]
pub struct SlipRow {
    pub id: u64,
    /// Such as 2026-12
    pub month: String,
    /// FINAL: the settlement of somebody who left
    pub kind: RunKind,
    #[schema(value_type = f64)]
    pub gross: Decimal,
    #[schema(value_type = f64)]
    pub net: Decimal,
    /// Empty: not marked as paid
    pub paid_on: Option<NaiveDate>,
    pub paid_how: Option<PaidHow>,
}

/// The approved payslips of one person, the newest first.
pub(crate) async fn slips_of(db: &SchoolDb, user_id: u64) -> Res<Vec<SlipRow>> {
    use payslips::Column as P;
    #[derive(FromQueryResult)]
    struct Row {
        id: u64,
        month: NaiveDate,
        kind: RunKind,
        gross: Decimal,
        net: Decimal,
        paid_on: Option<NaiveDate>,
        paid_how: Option<PaidHow>,
    }
    let q = approved()
        .filter(P::UserId.eq(user_id))
        .select_only()
        .columns([P::Id, P::Month, P::Gross, P::Net, P::PaidOn, P::PaidHow])
        .column(payroll_runs::Column::Kind)
        .order_by_desc(P::Month)
        .order_by_desc(P::Id);
    let rows = db.rows::<_, Row>(q).await?.into_iter();
    let rows = rows.map(|r| SlipRow {
        id: r.id,
        month: month_text(r.month),
        kind: r.kind,
        gross: r.gross,
        net: r.net,
        paid_on: r.paid_on,
        paid_how: r.paid_how,
    });
    Ok(rows.collect())
}

/// What was typed in for this person and stands on no approved payslip yet. All of it, or what
/// belongs to this run.
pub(crate) async fn extras_of(
    db: &SchoolDb,
    user_id: u64,
    which: Option<Which>,
) -> Res<Vec<ExtraRow>> {
    use pay_extras::Column as X;
    let mut q = pay_extras::Entity::find()
        .filter(X::UserId.eq(user_id))
        .filter(X::PayslipId.is_null())
        .order_by_asc(X::Month)
        .order_by_asc(X::Id);
    if let Some(which) = which {
        q = q.filter(which.typed_in());
    }
    let rows = db.all(q).await?.into_iter().map(|x| ExtraRow {
        id: x.id,
        month: month_text(x.month),
        kind: x.kind,
        name: x.name,
        amount: x.amount,
    });
    Ok(rows.collect())
}

#[derive(Serialize, ToSchema)]
pub struct PersonPay {
    pub user_id: u64,
    pub name: String,
    pub login_id: String,
    pub job_title: Option<String>,
    pub joined_on: Option<NaiveDate>,
    /// The last working day, also one ahead
    pub left_on: Option<NaiveDate>,
    pub details: PayDetails,
    /// The newest first
    pub salaries: Vec<SalaryRow>,
    /// The last approved month, such as 2026-12. A salary can only change from the next one on
    pub paid_until: Option<String>,
    /// The first month for which a bonus or a cut can be typed in, such as 2026-12. Empty: none is
    /// left, because this person has left and is settled
    pub open_from: Option<String>,
    /// The 1st of April of the tax year for which `details.before` is needed: the one of the next month
    /// that is worked out
    pub tax_year: NaiveDate,
    /// Bonuses and cuts that stand on no approved payslip yet
    pub extras: Vec<ExtraRow>,
    /// The oldest first
    pub advances: Vec<AdvanceRow>,
    /// Approved ones, the newest first
    pub payslips: Vec<SlipRow>,
    /// Days of approved months that nothing pays by itself
    pub left_out: Vec<LeftOut>,
    /// Those of them that the office has settled, the newest first
    pub by_hand: Vec<ByHand>,
    /// This person may change it
    pub may_change: bool,
}

/// The salary of one person and all that belongs to it
#[utoipa::path(get, path = "/staff/{user_id}/pay", tag = "payroll", params(("user_id" = u64, Path)),
    responses((status = 200, body = PersonPay), (status = 404, body = ApiError)))]
pub async fn get_pay(
    State(app): State<App>,
    a: Auth,
    Path(user_id): Path<u64>,
) -> Res<Json<PersonPay>> {
    use salaries::Column as S;
    let db = &a.db;
    let Who { work, user } = who(db, user_id).await?;
    let details = details_of(db, &[user_id]).await?.remove(&user_id);
    let until = paid_until(db, user_id).await?;
    let open = open_months(db, &work).await?;
    let q = salaries::Entity::find()
        .filter(S::UserId.eq(user_id))
        .order_by_desc(S::FromMonth);
    let salaries = db.all(q).await?;
    let ids: Vec<u64> = salaries.iter().map(|s| s.id).collect();
    let mut parts = parts_of(db, &ids).await?;
    let salaries = salaries.into_iter().map(|s| {
        let parts = parts.remove(&s.id).unwrap_or_default().into_iter();
        let parts: Vec<_> = parts
            .map(|p| SalaryPart {
                name: p.name,
                kind: p.kind,
                monthly: p.monthly,
            })
            .collect();
        SalaryRow {
            id: s.id,
            from_month: month_text(s.from_month),
            total: parts.iter().map(|p| p.monthly).sum(),
            parts,
            used: until.is_some_and(|month| s.from_month <= month),
        }
    });
    let advances = advances_of(db, &[user_id]).await?.remove(&user_id);
    Ok(Json(PersonPay {
        user_id,
        name: user.name,
        login_id: user.login_id,
        job_title: work.job_title,
        joined_on: work.joined_on,
        left_on: work.left_on,
        details: PayDetails::of(&app.data_key, details.unwrap_or_default())?,
        salaries: salaries.collect(),
        paid_until: until.map(month_text),
        open_from: open.from.map(month_text),
        tax_year: tax_year(open.next),
        extras: extras_of(db, user_id, None).await?,
        advances: (advances.unwrap_or_default().into_iter())
            .map(AdvanceRow::from)
            .collect(),
        payslips: slips_of(db, user_id).await?,
        left_out: match a.looking_back {
            true => vec![],
            false => left_out(db, Some(user_id)).await?,
        },
        by_hand: by_hand_of(db, user_id).await?,
        may_change: a.rights.has(Permission::PreparePayroll) && !a.looking_back,
    }))
}
