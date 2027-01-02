//! Vidya's own bill to each school (`docs/BILLING.md`): made once a month by the platform owner, sent
//! to the school's admins in the app and marked paid by hand. No money moves through the app. It is
//! kept apart from the fees a school takes from its families in every way: other tables, other routes,
//! other rights.

use crate::{
    auth::{Auth, SuperAuth, lock_users},
    db::{Change, Page, PlatformDb, SchoolId, held_in_order},
    error::*,
    models::*,
    notify::{About, tell},
    staff::roles_now,
    superadmin::today_in_india,
};
use axum::{
    Json,
    extract::{Path, Query},
    http::StatusCode,
};
use chrono::{Datelike, Months, NaiveDate, TimeDelta, Utc};
use rust_decimal::Decimal;
use sea_orm::{
    sea_query::{Condition, Expr},
    *,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{HashMap, HashSet};
use utoipa::{IntoParams, ToSchema};

/// For one student and month, where nothing else was agreed with the school. The owner's default of
/// 31/12/2026 (`plan-wave3.md`, section 2).
pub const PRICE: Decimal = Decimal::from_parts(20, 0, 0, false, 0);
/// No tax until the owner sets it: `LEGAL_TO_CONFIRM.md`, point 7.
pub const TAX_PERCENT: Decimal = Decimal::ZERO;
const KIND: &str = "SUBSCRIPTION";
/// A bill is due on the 15th of its month, and never sooner than a week after it is made.
const DUE_DAY: u32 = 15;
const DAYS_TO_PAY: i64 = 7;
const REFERENCE_MAX: usize = 80;

/// Subscriptions that are billed. A trial is free; a school that is suspended or has left is not billed.
const BILLED: [&str; 2] = ["ACTIVE", "GRACE"];

const MONTHS: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];
const MONTHS_HI: [&str; 12] = [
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

/// The first day of this month in India.
fn this_month() -> NaiveDate {
    let today = today_in_india();
    today.with_day(1).unwrap_or(today)
}

/// A month is named by its first day. 422 `month_wrong`, `month_ahead`.
fn month_of(first: NaiveDate) -> Res<(NaiveDate, NaiveDate)> {
    if first.day() != 1 {
        return Err(bad("month_wrong"));
    }
    if first > this_month() {
        return Err(bad("month_ahead"));
    }
    let last = first + Months::new(1) - TimeDelta::days(1);
    Ok((first, last))
}

/// Bills are made for this month once its 1st is over, so that every student of that day counts, or
/// for the month before. An older month would be billed by today's plans and prices, and a bill cannot
/// be taken back. 422 `month_wrong`, `month_ahead`, `month_first_day`, `month_too_old`.
fn month_to_bill(first: NaiveDate, today: NaiveDate) -> Res<(NaiveDate, NaiveDate)> {
    let (first, last) = month_of(first)?;
    let now = today.with_day(1).unwrap_or(today);
    if first == now && today == first {
        return Err(bad("month_first_day"));
    }
    if first < now - Months::new(1) {
        return Err(bad("month_too_old"));
    }
    Ok((first, last))
}

fn invoice_no(school: u64, first: NaiveDate) -> String {
    format!("VID-{}-{school:05}", first.format("%Y-%m"))
}

fn due_on(first: NaiveDate, today: NaiveDate) -> NaiveDate {
    let due = first.with_day(DUE_DAY).unwrap_or(first);
    Ord::max(due, today + TimeDelta::days(DAYS_TO_PAY))
}

#[derive(Clone, Copy, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum BillState {
    Paid,
    /// Not paid, and the day it is due has not passed
    Due,
    /// Not paid after the day it was due
    Late,
}

#[derive(Serialize, ToSchema)]
pub struct Bill {
    pub id: u64,
    pub invoice_no: String,
    /// The first day of the month it is for
    pub month: NaiveDate,
    /// Students of the school on the first day of the month
    pub students: u32,
    #[schema(value_type = f64)]
    pub price_per_student: Decimal,
    #[schema(value_type = f64)]
    pub amount: Decimal,
    #[schema(value_type = f64)]
    pub tax_percent: Decimal,
    #[schema(value_type = f64)]
    pub tax_amount: Decimal,
    #[schema(value_type = f64)]
    pub total: Decimal,
    pub state: BillState,
    pub due_on: NaiveDate,
    /// The last time the school's admins were told of it
    pub sent_at: Option<chrono::DateTime<Utc>>,
    pub paid_on: Option<NaiveDate>,
    pub paid_by_mode: Option<PaymentMode>,
    /// Cheque number or UTR
    pub paid_reference: Option<String>,
}

impl Bill {
    fn of(i: subscription_invoices::Model, today: NaiveDate) -> Bill {
        let state = match i.status.as_str() {
            "PAID" => BillState::Paid,
            _ if i.due_on < today => BillState::Late,
            _ => BillState::Due,
        };
        Bill {
            id: i.id,
            invoice_no: i.invoice_no,
            month: i.period_start.unwrap_or(i.due_on),
            students: i.student_count.unwrap_or(0),
            price_per_student: i.price_per_student.unwrap_or_default(),
            amount: i.amount,
            tax_percent: i.tax_percent,
            tax_amount: i.tax_amount,
            total: i.total,
            state,
            due_on: i.due_on,
            sent_at: i.sent_at,
            paid_on: i.paid_on,
            paid_by_mode: i.paid_by_mode,
            paid_reference: i.paid_reference,
        }
    }
}

fn bills_of_month(first: NaiveDate) -> Select<subscription_invoices::Entity> {
    use subscription_invoices::Column as I;
    subscription_invoices::Entity::find()
        .filter(I::Kind.eq(KIND))
        .filter(I::PeriodStart.eq(first))
}

// ── The platform owner ──────────────────────────────────────────────────────

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct BillingQuery {
    /// The first day of the month. Empty: this month
    month: Option<NaiveDate>,
    page: Option<u64>,
    size: Option<u64>,
    /// Start of a name or code
    search: Option<String>,
}

#[derive(Serialize, FromQueryResult, ToSchema)]
pub struct SchoolBillRow {
    pub school_id: u64,
    pub name: String,
    pub code: String,
    /// ACTIVE or CLOSED
    pub status: String,
    /// Empty when the school is on no plan
    pub plan: Option<String>,
    /// Of the subscription: TRIAL, ACTIVE, GRACE, SUSPENDED or CANCELLED. Only ACTIVE and GRACE are billed
    pub subscription: Option<String>,
    /// For one student and month. Empty: `price` of the page
    #[schema(value_type = Option<f64>)]
    pub price: Option<Decimal>,
    /// Today, without those who have left
    #[sea_orm(skip)]
    pub students_now: u64,
    /// Empty while no bill was made for the month
    #[sea_orm(skip)]
    pub bill: Option<Bill>,
}

#[derive(Serialize, ToSchema)]
pub struct MonthTotals {
    pub bills: u64,
    #[schema(value_type = f64)]
    pub total: Decimal,
    #[schema(value_type = f64)]
    pub paid: Decimal,
    /// Not paid yet, late ones included
    #[schema(value_type = f64)]
    pub open: Decimal,
    pub late: u64,
}

#[derive(Serialize, ToSchema)]
pub struct BillingMonth {
    pub month: NaiveDate,
    /// For one student and month, where nothing else was agreed
    #[schema(value_type = f64)]
    pub price: Decimal,
    #[schema(value_type = f64)]
    pub tax_percent: Decimal,
    /// Of every bill of the month, not only this page
    pub totals: MonthTotals,
    pub schools: Page<SchoolBillRow>,
}

/// Every school with its bill for a month
#[utoipa::path(get, path = "/super/billing", tag = "super admin", params(BillingQuery),
    responses((status = 200, body = BillingMonth), (status = 422, body = ApiError)))]
pub async fn billing(a: SuperAuth, Query(q): Query<BillingQuery>) -> Res<Json<BillingMonth>> {
    use {plans::Column as P, schools::Column as S, subscriptions::Column as Sub};
    let (first, _) = month_of(q.month.unwrap_or_else(this_month))?;
    let today = today_in_india();
    let subscription: RelationDef = schools::Entity::belongs_to(subscriptions::Entity)
        .from(S::Id)
        .to(Sub::SchoolId)
        .into();
    let plan: RelationDef = subscriptions::Entity::belongs_to(plans::Entity)
        .from(Sub::PlanId)
        .to(P::Id)
        .into();
    let mut s = schools::Entity::find()
        .join(JoinType::LeftJoin, subscription)
        .join(JoinType::LeftJoin, plan)
        .select_only()
        .column_as(S::Id, "school_id")
        .columns([S::Name, S::Code, S::Status])
        .column_as(P::Name, "plan")
        .column_as(Sub::Status, "subscription")
        .column_as(Sub::Price, "price")
        .order_by_asc(S::Name)
        .order_by_asc(S::Id);
    if let Some(t) = q.search.filter(|t| !t.trim().is_empty()) {
        let t = t.trim();
        // MySQL fails when a code, in English letters, is compared with Hindi
        let code = t.is_ascii().then(|| S::Code.starts_with(t));
        s = s.filter(
            Condition::any()
                .add(S::Name.starts_with(t))
                .add_option(code),
        );
    }
    let mut page: Page<SchoolBillRow> =
        a.db.page(s, q.page.unwrap_or(1), q.size.unwrap_or(25))
            .await?;
    let ids: Vec<u64> = page.rows.iter().map(|r| r.school_id).collect();
    let students = a.db.students_by_school(ids.clone()).await?;
    let all = bills_of_month(first).filter(subscription_invoices::Column::Status.ne("VOID"));
    let all = a.db.all(all).await?;
    let mut totals = MonthTotals {
        bills: all.len() as u64,
        total: Decimal::ZERO,
        paid: Decimal::ZERO,
        open: Decimal::ZERO,
        late: 0,
    };
    let mut bills: HashMap<u64, Bill> = HashMap::new();
    for i in all {
        let school = i.school_id;
        let bill = Bill::of(i, today);
        totals.total += bill.total;
        match bill.state {
            BillState::Paid => totals.paid += bill.total,
            state => {
                totals.open += bill.total;
                totals.late += u64::from(state == BillState::Late);
            }
        }
        if ids.contains(&school) {
            bills.insert(school, bill);
        }
    }
    for row in &mut page.rows {
        row.students_now = students.get(&row.school_id).copied().unwrap_or(0);
        row.bill = bills.remove(&row.school_id);
    }
    Ok(Json(BillingMonth {
        month: first,
        price: PRICE,
        tax_percent: TAX_PERCENT,
        totals,
        schools: page,
    }))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct MakeBills {
    /// The first day of the month, which must have begun
    month: NaiveDate,
}

#[derive(Serialize, ToSchema)]
pub struct BillsMade {
    /// New bills
    pub made: u64,
    /// Schools that had theirs already: they are left as they are
    pub already: u64,
    /// Schools that are billed but had no student on the first day: no bill
    pub without_students: u64,
}

/// Make the bills of a month, one for each school that is billed. Made a second time, it adds only
/// those that are missing and changes none. 422 `month_wrong`, `month_ahead`, `month_first_day`,
/// `month_too_old`
#[utoipa::path(post, path = "/super/billing/bills", tag = "super admin",
    responses((status = 200, body = BillsMade), (status = 422, body = ApiError)))]
pub async fn make_bills(a: SuperAuth, Json(b): Json<MakeBills>) -> Res<Json<BillsMade>> {
    use {schools::Column as S, subscriptions::Column as Sub};
    let today = today_in_india();
    let (first, last) = month_to_bill(b.month, today)?;
    // Held, so that two who make bills, or one who moves a school to another plan, take turns
    let subscriptions = subscriptions::Entity::find()
        .filter(Sub::Status.is_in(BILLED))
        .filter(Sub::PeriodStart.lte(last))
        .order_by_asc(Sub::SchoolId)
        .lock_exclusive();
    let subscriptions = a.db.all(held_in_order(subscriptions)).await?;
    let open = schools::Entity::find()
        .filter(S::Id.is_in(subscriptions.iter().map(|s| s.school_id)))
        .filter(S::Status.eq("ACTIVE"));
    let open: HashSet<u64> = a.db.all(open).await?.iter().map(|s| s.id).collect();
    let have: HashSet<u64> =
        a.db.all(bills_of_month(first))
            .await?
            .iter()
            .map(|i| i.school_id)
            .collect();
    let counts = a.db.students_on(first).await?;
    let mut made = BillsMade {
        made: 0,
        already: 0,
        without_students: 0,
    };
    let mut rows = vec![];
    for s in subscriptions.iter().filter(|s| open.contains(&s.school_id)) {
        if have.contains(&s.school_id) {
            made.already += 1;
            continue;
        }
        let students = counts.get(&s.school_id).copied().unwrap_or(0);
        if students == 0 {
            made.without_students += 1;
            continue;
        }
        let students = u32::try_from(students).map_err(internal)?;
        let price = s.price.unwrap_or(PRICE);
        let amount = price * Decimal::from(students);
        let tax_amount = (amount * TAX_PERCENT / Decimal::ONE_HUNDRED).round_dp(2);
        // Invoice amounts share the DECIMAL(12,2) database range.
        if amount + tax_amount > Decimal::new(999_999_999_999, 2) {
            return Err(bad("bill_total_wrong"));
        }
        rows.push(subscription_invoices::ActiveModel {
            school_id: Set(s.school_id),
            invoice_no: Set(invoice_no(s.school_id, first)),
            kind: Set(KIND.into()),
            period_start: Set(Some(first)),
            period_end: Set(Some(last)),
            student_count: Set(Some(students)),
            price_per_student: Set(Some(price)),
            amount: Set(amount),
            tax_percent: Set(TAX_PERCENT),
            tax_amount: Set(tax_amount),
            total: Set(amount + tax_amount),
            status: Set("DUE".into()),
            due_on: Set(due_on(first, today)),
            made_by: Set(Some(a.admin.id)),
            ..Default::default()
        });
        made.made += 1;
    }
    a.db.insert_many(rows).await?;
    if made.made > 0 {
        // Numbers of bills only, never an amount
        let after = json!({ "month": first, "made": made.made });
        let change = Change {
            before: None,
            after: Some(after),
        };
        a.db.audit(&a.actor, "vidya_bills_made", "bill", None, None, change)
            .await?;
    }
    a.db.commit().await?;
    Ok(Json(made))
}

/// The bill, held to the end of the transaction. Whoever changes one takes it first.
async fn held_bill(db: &PlatformDb, id: u64) -> Res<subscription_invoices::Model> {
    use subscription_invoices::Column as I;
    let q = subscription_invoices::Entity::find()
        .filter(I::Id.eq(id))
        .filter(I::Kind.eq(KIND))
        .filter(I::Status.ne("VOID"))
        .lock_exclusive();
    db.one(q).await?.ok_or(NOT_FOUND)
}

fn month_name(first: NaiveDate) -> (String, String) {
    let i = first.month0() as usize;
    let year = first.year();
    (
        format!("{} {year}", MONTHS[i]),
        format!("{} {year}", MONTHS_HI[i]),
    )
}

/// Tell the school's admins in the app that a bill is there, again after a reminder. The message names
/// the month, never the amount, which stands only on the panel. Only a bill that is not paid. 422
/// `bill_paid`, `no_admin`
#[utoipa::path(post, path = "/super/billing/bills/{id}/send", tag = "super admin", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn send_bill(a: SuperAuth, Path(id): Path<u64>) -> Res<StatusCode> {
    use subscription_invoices::Column as I;
    let bill = held_bill(&a.db, id).await?;
    if bill.status == "PAID" {
        return Err(bad("bill_paid"));
    }
    let q = subscription_invoices::Entity::update_many()
        .col_expr(I::SentAt, Expr::value(Utc::now()))
        .col_expr(I::SentBy, Expr::value(a.admin.id))
        .filter(I::Id.eq(id));
    a.db.update(q).await?;
    let month = bill.period_start.unwrap_or(bill.due_on);
    let data = json!({ "invoice_no": bill.invoice_no, "month": month });
    let change = Change {
        before: None,
        after: Some(data),
    };
    a.db.audit(
        &a.actor,
        "vidya_bill_sent",
        "bill",
        Some(id),
        Some(bill.school_id),
        change.clone(),
    )
    .await?;
    let db = a.db.into_school(SchoolId::trusted(bill.school_id));
    let admins = roles_now(&db).filter(user_roles::Column::Role.eq(Role::SchoolAdmin));
    let admins = db.all(admins).await?.into_iter().map(|r| r.user_id);
    let to: Vec<u64> = lock_users(&db, admins.collect())
        .await?
        .into_iter()
        .filter(|u| u.is_active)
        .map(|u| u.id)
        .collect();
    if to.is_empty() {
        return Err(bad("no_admin"));
    }
    let (en, hi) = month_name(month);
    let no = &bill.invoice_no;
    tell(
        &db,
        vec![About {
            kind: "vidya_bill",
            title: format!("Vidya bill for {en} / {hi} का Vidya बिल"),
            body: format!(
                "{hi} का Vidya बिल {no} तैयार है। पैनल में “Vidya बिल” पर देखें।\n\n\
                 The Vidya bill {no} for {en} is ready. See it on the panel under “Vidya bill”."
            ),
            student: None,
            by: None,
            to,
        }],
    )
    .await?;
    db.audit_of_owner("vidya_bill_sent", "bill", change).await?;
    db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct MarkBillPaid {
    /// The day in India the money came, not after today
    paid_on: NaiveDate,
    /// CASH, CHEQUE, UPI or BANK. Online payment is not built
    mode: PaymentMode,
    /// Cheque number or UTR, up to 80 letters. Needed except for cash
    reference: Option<String>,
}

/// Mark a bill paid, by hand: the money came outside the app. The same a second time changes
/// nothing. 422 `bill_mode_wrong`, `reference_needed`, `too_long`, `day_ahead`, `paid_before_month`,
/// `bill_paid`
#[utoipa::path(put, path = "/super/billing/bills/{id}/paid", tag = "super admin", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn mark_bill_paid(
    a: SuperAuth,
    Path(id): Path<u64>,
    Json(b): Json<MarkBillPaid>,
) -> Res<StatusCode> {
    use subscription_invoices::Column as I;
    if b.mode == PaymentMode::Online {
        return Err(bad("bill_mode_wrong"));
    }
    let reference = b.reference.map(|r| r.trim().to_string());
    let reference = reference.filter(|r| !r.is_empty());
    if reference
        .as_ref()
        .is_some_and(|r| r.chars().count() > REFERENCE_MAX)
    {
        return Err(bad("too_long"));
    }
    if b.mode != PaymentMode::Cash && reference.is_none() {
        return Err(bad("reference_needed"));
    }
    if b.paid_on > today_in_india() {
        return Err(bad("day_ahead"));
    }
    let bill = held_bill(&a.db, id).await?;
    if bill.period_start.is_some_and(|first| b.paid_on < first) {
        return Err(bad("paid_before_month"));
    }
    if bill.status == "PAID" {
        // Twice is no mistake, another payment is
        let same = bill.paid_on == Some(b.paid_on)
            && bill.paid_by_mode == Some(b.mode)
            && bill.paid_reference == reference;
        return match same {
            true => Ok(StatusCode::NO_CONTENT),
            false => Err(bad("bill_paid")),
        };
    }
    let q = subscription_invoices::Entity::update_many()
        .col_expr(I::Status, Expr::value("PAID"))
        .col_expr(I::PaidOn, Expr::value(b.paid_on))
        .col_expr(I::PaidByMode, Expr::value(b.mode))
        .col_expr(I::PaidReference, Expr::value(reference))
        .col_expr(I::MarkedPaidBy, Expr::value(a.admin.id))
        .filter(I::Id.eq(id));
    a.db.update(q).await?;
    // Neither the amount nor the reference
    let month = bill.period_start.unwrap_or(bill.due_on);
    let after = json!({ "invoice_no": bill.invoice_no, "month": month, "paid_on": b.paid_on, "mode": b.mode });
    let change = Change {
        before: None,
        after: Some(after),
    };
    a.db.audit(
        &a.actor,
        "vidya_bill_paid",
        "bill",
        Some(id),
        Some(bill.school_id),
        change.clone(),
    )
    .await?;
    let db = a.db.into_school(SchoolId::trusted(bill.school_id));
    db.audit_of_owner("vidya_bill_paid", "bill", change).await?;
    db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// ── The school ──────────────────────────────────────────────────────────────

/// What Vidya billed this school, newest month first, the last 100
#[utoipa::path(get, path = "/vidya-bills", tag = "school", responses((status = 200, body = Vec<Bill>)))]
pub async fn my_bills(a: Auth) -> Res<Json<Vec<Bill>>> {
    let today = today_in_india();
    let bills = a.db.vidya_bills().await?.into_iter();
    Ok(Json(bills.map(|i| Bill::of(i, today)).collect()))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SetSchoolPrice {
    /// Rupees for one student and month. Explicit null restores the default for new invoices.
    #[serde(deserialize_with = "Option::<Decimal>::deserialize")]
    #[schema(required = true, value_type = Option<f64>)]
    price: Option<Decimal>,
}

/// Change the agreed rate for new invoices. Existing invoices retain their recorded amount.
#[utoipa::path(put, path = "/super/billing/schools/{id}/price", tag = "billing",
    params(("id" = u64, Path)), request_body = SetSchoolPrice,
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn set_school_price(
    a: SuperAuth,
    Path(id): Path<u64>,
    Json(b): Json<SetSchoolPrice>,
) -> Res<StatusCode> {
    use subscriptions::Column as Sub;
    let maximum = Decimal::new(999_999_999_999, 2);
    if b.price.is_some_and(|price| {
        price < Decimal::ZERO || price > maximum || price.normalize().scale() > 2
    }) {
        return Err(bad("billing_price_wrong"));
    }
    let row =
        a.db.one(subscriptions::Entity::find_by_id(id).lock_exclusive())
            .await?
            .ok_or(NOT_FOUND)?;
    if row.price == b.price {
        return Ok(StatusCode::NO_CONTENT);
    }
    a.db.update(
        subscriptions::Entity::update_many()
            .col_expr(Sub::Price, Expr::value(b.price))
            .filter(Sub::SchoolId.eq(id)),
    )
    .await?;
    a.db.audit(
        &a.actor,
        "school_billing_price_changed",
        "subscription",
        None,
        Some(id),
        Change {
            before: None,
            after: Some(json!({"fields": ["price"]})),
        },
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(y: i32, m: u32, d: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(y, m, d).unwrap()
    }

    #[test]
    fn changing_a_price_requires_an_explicit_value_or_null() {
        assert!(serde_json::from_value::<SetSchoolPrice>(json!({})).is_err());
        let reset = serde_json::from_value::<SetSchoolPrice>(json!({"price": null})).unwrap();
        assert_eq!(reset.price, None);
    }

    #[test]
    fn price_is_twenty_rupees() {
        assert_eq!(PRICE, Decimal::from(20));
    }

    #[test]
    fn a_bill_is_due_on_the_15th_and_never_in_less_than_a_week() {
        assert_eq!(due_on(day(2027, 1, 1), day(2027, 1, 1)), day(2027, 1, 15));
        assert_eq!(due_on(day(2027, 1, 1), day(2027, 1, 12)), day(2027, 1, 19));
        assert_eq!(due_on(day(2026, 12, 1), day(2027, 1, 1)), day(2027, 1, 8));
    }

    #[test]
    fn numbers_name_the_school_and_month() {
        assert_eq!(invoice_no(12, day(2027, 1, 1)), "VID-2027-01-00012");
        // The column takes 30
        assert_eq!(invoice_no(9_999_999_999, day(2027, 12, 1)).len(), 22);
    }

    #[test]
    fn a_month_is_named_by_its_first_day() {
        assert_eq!(month_of(day(2027, 1, 2)).unwrap_err().code, "month_wrong");
        let (first, last) = month_of(day(2024, 2, 1)).unwrap();
        assert_eq!((first, last), (day(2024, 2, 1), day(2024, 2, 29)));
        let next = this_month() + Months::new(1);
        assert_eq!(month_of(next).unwrap_err().code, "month_ahead");
    }

    #[test]
    fn only_this_month_after_its_first_day_or_the_month_before() {
        let code = |first, today| {
            month_to_bill(first, today)
                .map(|_| "")
                .unwrap_or_else(|e| e.code)
        };
        assert_eq!(code(day(2026, 12, 1), day(2026, 12, 1)), "month_first_day");
        assert_eq!(code(day(2026, 12, 1), day(2026, 12, 2)), "");
        assert_eq!(code(day(2026, 11, 1), day(2026, 12, 1)), "");
        assert_eq!(code(day(2026, 10, 1), day(2026, 12, 31)), "month_too_old");
    }
}
