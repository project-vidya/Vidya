//! Leave of the people who work here: they ask for it, the office says yes or no, and the days they
//! have left follow by themselves. How many days a leave has is worked out each time and never
//! stored, so a holiday entered later gives the day back. Approved leave stands in the staff
//! attendance and frees the lessons of a teacher for somebody else. Only the person and who may see
//! staff leave read the reason and the kind: neither goes into a message to others or into the log.

use crate::{
    auth::{Auth, share_users},
    calendar::Calendar,
    db::{Page, SchoolDb, held_in_order},
    error::*,
    models::*,
    modules::{Module, Modules},
    notify::{About, TITLE_MAX, cut_both, tell},
    people::{current_year, year_on},
    rights::{Permission, holders},
    setup::{Made, name_of, shared_year},
    staff::{breaks, works_on},
    staff_attendance::may_change,
    substitutes,
    superadmin::today_in_india,
    timetable::version_of,
};
use axum::{
    Json,
    extract::{Path, Query},
    http::StatusCode,
};
use chrono::{DateTime, Datelike, NaiveDate, SubsecRound, TimeDelta, Utc};
use leave_entitlements::Column as En;
use leave_types::Column as Ty;
use rust_decimal::Decimal;
use sea_orm::{
    sea_query::{Condition, Expr, ExprTrait},
    *,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use staff_leaves::{Column as L, Model as Leave};
use staff_members::Column as M;
use std::collections::{BTreeSet, HashMap, HashSet};
use utoipa::{IntoParams, ToSchema};

/// So many days back somebody can still ask for a leave. The office enters any day of the year.
const DAYS_BACK: i64 = 60;
/// Letters
const TYPE_NAME_MAX: usize = 40;
const LEAVE_REASON_MAX: usize = 500;
const NOTE_MAX: usize = 300;
/// The newest ones on the own page
const MINE_MAX: u64 = 100;
pub(crate) const HALF_DAY: Decimal = Decimal::from_parts(5, 0, 0, false, 1);

// ── The days of a leave ─────────────────────────────────────────────────────

/// The one place that says which days a leave takes, and how much of each: its days without those on
/// which the whole school is closed, unless this kind counts every day, and only while the person
/// works here.
fn days_of(
    (from, to): (NaiveDate, NaiveDate),
    half: Option<Half>,
    every_day: bool,
    work: &staff_members::Model,
    closed: impl Fn(NaiveDate) -> bool,
) -> Vec<(NaiveDate, Decimal)> {
    let days = from.iter_days().take_while(|day| *day <= to);
    let counts = |day: &NaiveDate| works_on(work, *day) && (every_day || !closed(*day));
    let each = match half {
        Some(_) => HALF_DAY,
        None => Decimal::ONE,
    };
    days.filter(counts).map(|day| (day, each)).collect()
}

/// A leave with its kind and its days.
pub(crate) struct Taken {
    pub leave: Leave,
    pub kind: leave_types::Model,
    pub days: Vec<(NaiveDate, Decimal)>,
}

impl Taken {
    fn sum(&self) -> Decimal {
        sum(&self.days)
    }
}

fn sum(days: &[(NaiveDate, Decimal)]) -> Decimal {
    days.iter().map(|(_, part)| *part).sum()
}

/// Who of these is marked as here, and when, for a part of the day or all of it.
async fn marked_here(
    db: &SchoolDb,
    (from, to): (NaiveDate, NaiveDate),
    people: impl Iterator<Item = u64>,
) -> Res<BTreeSet<(u64, NaiveDate)>> {
    use staff_attendance::Column as A;
    let q = staff_attendance::Entity::find()
        .filter(A::UserId.is_in(people))
        .filter(A::OnDate.between(from, to))
        .filter(A::Status.is_in([Mark::Present, Mark::Late, Mark::HalfDay]));
    let rows = db.all(q).await?.into_iter();
    Ok(rows.map(|m| (m.user_id, m.on_date)).collect())
}

/// The one function that works out the days of leave. Balance, attendance and payroll all use it.
async fn with_days(db: &SchoolDb, rows: Vec<Leave>) -> Res<Vec<Taken>> {
    let from = rows.iter().map(|l| l.from_date).min();
    let to = rows.iter().map(|l| l.to_date).max();
    let (Some(from), Some(to)) = (from, to) else {
        return Ok(vec![]);
    };
    let kinds = all_types(db).await?.into_iter();
    let kinds: HashMap<u64, leave_types::Model> = kinds.map(|t| (t.id, t)).collect();
    let people: BTreeSet<u64> = rows.iter().map(|l| l.user_id).collect();
    let q = staff_members::Entity::find().filter(M::UserId.is_in(people));
    let work = db.all(q).await?.into_iter();
    let work: HashMap<u64, staff_members::Model> = work.map(|m| (m.user_id, m)).collect();
    let away = breaks(db, from, to).await?;
    let here = marked_here(db, (from, to), work.keys().copied()).await?;
    let calendar = Calendar::load(db, from, to).await?;
    let closed = |day| calendar.closed(day, None).is_some();
    let taken = rows.into_iter().map(|leave| {
        // Both are links, so they are there
        let (kind, work) = (&kinds[&leave.leave_type_id], &work[&leave.user_id]);
        let dates = (leave.from_date, leave.to_date);
        let mut days = days_of(dates, leave.half, kind.counts_days_off, work, closed);
        // Between leaving and coming back nobody has leave
        let away = away.get(&leave.user_id).map_or(&[][..], Vec::as_slice);
        days.retain(|(day, _)| !away.iter().any(|(a, b)| (*a..=*b).contains(day)));
        // Whoever was here had no leave, such as on a holiday that was one no longer afterwards. One that
        // is not approved keeps these days, because it is not approved with them
        if leave.status == LeaveStatus::Approved && leave.half.is_none() {
            days.retain(|(day, _)| !here.contains(&(leave.user_id, *day)));
        }
        Taken {
            days,
            kind: kind.clone(),
            leave,
        }
    });
    Ok(taken.collect())
}

/// What approved leave takes of one day of one person
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct LeaveDay {
    /// 1 or 0.5. Two halves of a day are a whole one
    pub fraction: Decimal,
    /// So much of it is unpaid leave: the two halves can be of two kinds
    pub unpaid: Decimal,
    /// Which half, when it is only one
    pub half: Option<Half>,
}

/// Approved leave that touches these days, of everybody or of one person. Also when the module is off
/// by now: it was leave, and payroll must not take it for something else.
pub(crate) async fn approved(
    db: &SchoolDb,
    (from, to): (NaiveDate, NaiveDate),
    user: Option<u64>,
) -> Res<Vec<Taken>> {
    let mut q = staff_leaves::Entity::find()
        .filter(L::Status.eq(LeaveStatus::Approved))
        .filter(L::FromDate.lte(to))
        .filter(L::ToDate.gte(from))
        .order_by_asc(L::Id);
    if let Some(user) = user {
        q = q.filter(L::UserId.eq(user));
    }
    with_days(db, db.all(q).await?).await
}

/// These leaves by person and day, each day from `from` to `to` once.
pub(crate) fn by_day(
    all: &[Taken],
    (from, to): (NaiveDate, NaiveDate),
) -> HashMap<(u64, NaiveDate), LeaveDay> {
    let mut of: HashMap<(u64, NaiveDate), LeaveDay> = HashMap::new();
    for t in all {
        for (day, part) in &t.days {
            if !(from..=to).contains(day) {
                continue;
            }
            let unpaid = if t.kind.is_paid { Decimal::ZERO } else { *part };
            of.entry((t.leave.user_id, *day))
                .and_modify(|d| {
                    d.fraction += *part;
                    d.unpaid += unpaid;
                    d.half = None;
                })
                .or_insert(LeaveDay {
                    fraction: *part,
                    unpaid,
                    half: t.leave.half,
                });
        }
    }
    of
}

/// Approved leave of everybody on these days. For the staff attendance, the substitutes and payroll.
pub(crate) async fn leave_on(
    db: &SchoolDb,
    from: NaiveDate,
    to: NaiveDate,
) -> Res<HashMap<(u64, NaiveDate), LeaveDay>> {
    Ok(by_day(&approved(db, (from, to), None).await?, (from, to)))
}

/// How many requests that touch these days wait for an answer, of everybody or of one person.
pub(crate) async fn waiting(
    db: &SchoolDb,
    (from, to): (NaiveDate, NaiveDate),
    user: Option<u64>,
) -> Res<u32> {
    if !Modules::load(db).await?.on(Module::StaffLeave) {
        return Ok(0);
    }
    let mut q = staff_leaves::Entity::find()
        .filter(L::Status.eq(LeaveStatus::Pending))
        .filter(L::FromDate.lte(to))
        .filter(L::ToDate.gte(from));
    if let Some(user) = user {
        q = q.filter(L::UserId.eq(user));
    }
    Ok(db.count(q).await? as u32)
}

// ── How much somebody has ───────────────────────────────────────────────────

async fn all_types(db: &SchoolDb) -> Res<Vec<leave_types::Model>> {
    let q = leave_types::Entity::find()
        .order_by_asc(Ty::Name)
        .order_by_asc(Ty::Id);
    Ok(db.all(q).await?)
}

/// One kind of leave in a school year, and what one person has of it
#[derive(Clone, Serialize, ToSchema)]
pub struct LeaveBalance {
    pub type_id: u64,
    pub name: String,
    pub name_hi: Option<String>,
    pub is_paid: bool,
    /// Every day of the calendar counts, also a holiday
    pub counts_days_off: bool,
    /// False: nobody can ask for it any more
    pub is_active: bool,
    /// Days in this year. Empty: no limit
    #[schema(value_type = Option<f64>)]
    pub has: Option<Decimal>,
    /// The office has set `has` for this person
    pub own: bool,
    /// Approved
    #[schema(value_type = f64)]
    pub used: Decimal,
    /// Asked for, and nobody has decided yet
    #[schema(value_type = f64)]
    pub waiting: Decimal,
    /// What can still be asked for. Below 0 when the school lowered it later
    #[schema(value_type = Option<f64>)]
    pub left: Option<Decimal>,
}

/// Every kind somebody can ask for, and those that are switched off but were used in this year.
async fn balances(
    db: &SchoolDb,
    year: &academic_years::Model,
    user: u64,
) -> Res<Vec<LeaveBalance>> {
    let q = staff_leaves::Entity::find()
        .filter(L::UserId.eq(user))
        .filter(L::Status.is_in([LeaveStatus::Pending, LeaveStatus::Approved]))
        // A leave lies in one year
        .filter(L::FromDate.between(year.starts_on, year.ends_on));
    let mut of: HashMap<u64, (Decimal, Decimal)> = HashMap::new();
    for t in with_days(db, db.all(q).await?).await? {
        let (used, waiting) = of.entry(t.kind.id).or_default();
        match t.leave.status {
            LeaveStatus::Approved => *used += t.sum(),
            _ => *waiting += t.sum(),
        }
    }
    let q = leave_entitlements::Entity::find()
        .filter(En::UserId.eq(user))
        .filter(En::AcademicYearId.eq(year.id));
    let own = db.all(q).await?.into_iter();
    let own: HashMap<u64, Decimal> = own.map(|e| (e.leave_type_id, e.days)).collect();
    let mut types = all_types(db).await?;
    types.retain(|t| t.is_active || of.contains_key(&t.id));
    let balance = |t: leave_types::Model| {
        let (used, waiting) = of.get(&t.id).copied().unwrap_or_default();
        let own = own.get(&t.id).copied();
        let has = own.or(t.days_per_year);
        LeaveBalance {
            type_id: t.id,
            name: t.name,
            name_hi: t.name_hi,
            is_paid: t.is_paid,
            counts_days_off: t.counts_days_off,
            is_active: t.is_active,
            has,
            own: own.is_some(),
            used,
            waiting,
            left: has.map(|has| has - used - waiting),
        }
    };
    Ok(types.into_iter().map(balance).collect())
}

/// The school year in which a leave lies.
async fn year_of_leave(db: &SchoolDb, leave: &Leave) -> Res<academic_years::Model> {
    match year_on(db, leave.from_date).await? {
        Some(year) => Ok(year),
        // The dates of the year were changed since
        None => current_year(db).await,
    }
}

// ── Who takes turns ─────────────────────────────────────────────────────────

/// The work rows of these people, held to the end of the transaction. Whoever changes leave, marks
/// attendance or chooses a substitute takes them after the year and before any login, so that these
/// take turns for one person.
pub(crate) async fn held_staff(db: &SchoolDb, users: &[u64]) -> Res<Vec<staff_members::Model>> {
    let q = staff_members::Entity::find()
        .filter(M::UserId.is_in(users.iter().copied()))
        .order_by_asc(M::UserId)
        .lock_exclusive();
    Ok(db.all(held_in_order(q)).await?)
}

/// The same for everybody who works here, for what concerns the whole school.
pub(crate) async fn all_held_staff(db: &SchoolDb) -> Res<()> {
    let q = staff_members::Entity::find()
        .order_by_asc(M::UserId)
        .lock_exclusive();
    db.all(held_in_order(q)).await?;
    Ok(())
}

/// Those with an open login who decide about leave, without this person.
async fn deciders(db: &SchoolDb, but: u64) -> Res<Vec<u64>> {
    let q = users::Entity::find()
        .filter(users::Column::Id.is_in(holders(db, Permission::DecideStaffLeave).await?))
        .filter(users::Column::Id.ne(but))
        .filter(users::Column::IsActive.eq(true));
    Ok(db.all(q).await?.into_iter().map(|u| u.id).collect())
}

/// Nobody decides about the own leave while somebody else can. Alone in the office it is allowed, and
/// the log shows it.
async fn not_about_oneself(a: &Auth, person: u64) -> Res<()> {
    match person == a.user.id && !deciders(&a.db, person).await?.is_empty() {
        true => Err(bad("not_yourself")),
        false => Ok(()),
    }
}

// ── What is said about it ───────────────────────────────────────────────────

/// Such as "from 05/01/2027 to 07/01/2027", in Hindi and English.
fn when(leave: &Leave) -> (String, String) {
    let day = |d: NaiveDate| d.format("%d/%m/%Y");
    let (from, to) = (day(leave.from_date), day(leave.to_date));
    match leave.half {
        Some(Half::First) => (
            format!("{from} को दिन के पहले हिस्से में"),
            format!("on {from}, the first half of the day"),
        ),
        Some(Half::Second) => (
            format!("{from} को दिन के दूसरे हिस्से में"),
            format!("on {from}, the second half of the day"),
        ),
        None if leave.from_date == leave.to_date => (format!("{from} को"), format!("on {from}")),
        None => (format!("{from} से {to} तक"), format!("from {from} to {to}")),
    }
}

/// To those who decide. Neither the kind of leave nor the reason: a phone shows it to anybody near.
fn request_text(name: &str, leave: &Leave, days: Decimal) -> (String, String) {
    let fixed = "Leave request:  / छुट्टी माँगी: ".chars().count();
    let (first, second) = cut_both(name, name, TITLE_MAX - fixed);
    let (when_hi, when) = when(leave);
    let days = days.normalize();
    let body = format!(
        "{name} ने {when_hi} छुट्टी माँगी है। कुल दिन: {days}। “स्टाफ़ की छुट्टी” में देखकर उत्तर दें।\n\n\
         {name} asks for leave {when}. Days: {days}. Please answer it under “Staff leave”."
    );
    (
        format!("Leave request: {first} / छुट्टी माँगी: {second}"),
        body,
    )
}

/// To the person, with what the office wrote.
fn answer_text(leave: &Leave, status: LeaveStatus, note: Option<&str>) -> (String, String) {
    let (when_hi, when) = when(leave);
    let (title, mut hindi, mut english) = match status {
        LeaveStatus::Approved => (
            "Leave approved / छुट्टी मंज़ूर",
            format!("{when_hi} आपकी छुट्टी मंज़ूर हो गई है।"),
            format!("Your leave {when} is approved."),
        ),
        LeaveStatus::Refused => (
            "Leave not approved / छुट्टी मंज़ूर नहीं",
            format!("{when_hi} आपकी छुट्टी मंज़ूर नहीं हुई।"),
            format!("Your leave {when} is not approved."),
        ),
        _ => (
            "Leave cancelled / छुट्टी रद्द",
            format!("कार्यालय ने {when_hi} आपकी छुट्टी रद्द कर दी है।"),
            format!("The office has cancelled your leave {when}."),
        ),
    };
    if let Some(note) = note {
        hindi += &format!(" कार्यालय ने लिखा है: “{note}”");
        english += &format!(" The office wrote: “{note}”");
    }
    (title.into(), format!("{hindi}\n\n{english}"))
}

/// To the person, when the office ends the leave on this day and not on the last one it had.
fn ended_text(leave: &Leave, last: NaiveDate, note: &str) -> (String, String) {
    let day = |d: NaiveDate| d.format("%d/%m/%Y");
    let (old, last) = (day(leave.to_date), day(last));
    let body = format!(
        "आपकी छुट्टी अब {old} तक नहीं, {last} तक है। कार्यालय ने लिखा है: “{note}”\n\n\
         Your leave now ends on {last} and not on {old}. The office wrote: “{note}”"
    );
    (
        "Your leave is shorter now / आपकी छुट्टी अब कम दिनों की है".into(),
        body,
    )
}

/// To those who decide, when somebody works after all on days that were approved. Neither the kind of
/// leave nor the reason.
fn taken_back_text(name: &str, leave: &Leave) -> (String, String) {
    let fixed = "Leave taken back:  / छुट्टी वापस ली: ".chars().count();
    let (first, second) = cut_both(name, name, TITLE_MAX - fixed);
    let (when_hi, when) = when(leave);
    let body = format!(
        "{name} ने अपनी मंज़ूर छुट्टी वापस ले ली है, जो {when_hi} थी।\n\n\
         {name} has taken back the approved leave {when}."
    );
    (
        format!("Leave taken back: {first} / छुट्टी वापस ली: {second}"),
        body,
    )
}

/// The kinds of these messages. The app leads to a page by them.
const REQUEST: &str = "leave_request";
const TAKEN_BACK: &str = "leave_taken_back";
const ANSWER: &str = "leave_answer";

fn message(kind: &'static str, (title, body): (String, String), by: u64, to: Vec<u64>) -> About {
    About {
        kind,
        title,
        body,
        student: None,
        by: Some(by),
        to,
    }
}

/// For the log: only who, when and what became of it.
fn logged(user: &users::Model, leave: &Leave) -> Value {
    json!({ "staff_id": user.login_id, "name": user.name, "from_date": leave.from_date,
        "to_date": leave.to_date, "status": leave.status })
}

// ── Asking ──────────────────────────────────────────────────────────────────

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AskLeave {
    type_id: u64,
    from_date: NaiveDate,
    /// The same day for one day only. Both in one school year, also an earlier one or the next
    to_date: NaiveDate,
    /// Only for one single day. Empty: whole days
    half: Option<Half>,
    /// Up to 500 letters
    reason: String,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct EnterLeave {
    user_id: u64,
    type_id: u64,
    from_date: NaiveDate,
    /// The same day for one day only. Both in one school year, also an earlier one or the next
    to_date: NaiveDate,
    /// Only for one single day. Empty: whole days
    half: Option<Half>,
    /// Up to 500 letters
    reason: String,
}

/// The checks for a new leave. `first`: the earliest day it may begin, if there is one. The person is
/// held. What comes back is not stored yet and waits for an answer.
async fn check(
    a: &Auth,
    work: &staff_members::Model,
    b: AskLeave,
    first: Option<NaiveDate>,
) -> Res<Taken> {
    let db = &a.db;
    let reason = b.reason.trim();
    if !(1..=LEAVE_REASON_MAX).contains(&reason.chars().count()) {
        return Err(bad("leave_reason_needed"));
    }
    if b.to_date < b.from_date {
        return Err(bad("dates_wrong"));
    }
    if b.half.is_some() && b.from_date != b.to_date {
        return Err(bad("half_one_day"));
    }
    // Any one that is there: the last days of a year can be entered in the next one, and the first days
    // of the next one before it starts
    let year = year_on(db, b.from_date).await?;
    let year = year.filter(|y| b.to_date <= y.ends_on);
    let year = year.ok_or(bad("leave_one_year"))?;
    if first.is_some_and(|first| b.from_date < first) {
        return Err(bad("leave_too_old"));
    }
    // Held, so that nobody changes in this moment what it means
    let q = leave_types::Entity::find_by_id(b.type_id).lock_shared();
    let kind = db.one(q).await?.ok_or(NOT_FOUND)?;
    if !kind.is_active {
        return Err(bad("leave_type_off"));
    }
    let q = staff_leaves::Entity::find()
        .filter(L::UserId.eq(work.user_id))
        .filter(L::Status.is_in([LeaveStatus::Pending, LeaveStatus::Approved]))
        .filter(L::FromDate.lte(b.to_date))
        .filter(L::ToDate.gte(b.from_date));
    let other_half = |l: &Leave| l.half.is_some() && b.half.is_some() && l.half != b.half;
    if !db.all(q).await?.iter().all(other_half) {
        return Err(bad("leave_overlaps"));
    }
    let leave = Leave {
        id: 0,
        school_id: work.school_id,
        user_id: work.user_id,
        leave_type_id: kind.id,
        from_date: b.from_date,
        to_date: b.to_date,
        half: b.half,
        reason: reason.into(),
        status: LeaveStatus::Pending,
        requested_by: a.user.id,
        created_at: Utc::now().trunc_subsecs(3),
        decided_by: None,
        decided_at: None,
        decision_note: None,
    };
    let taken = with_days(db, vec![leave]).await?.remove(0);
    if taken.days.is_empty() {
        return Err(bad("leave_no_days"));
    }
    let balances = balances(db, &year, work.user_id).await?;
    let left = balances.iter().find(|b| b.type_id == kind.id);
    if left.and_then(|b| b.left).is_some_and(|l| taken.sum() > l) {
        return Err(bad("leave_not_enough"));
    }
    Ok(taken)
}

fn new_row(leave: Leave) -> staff_leaves::ActiveModel {
    staff_leaves::ActiveModel {
        id: NotSet,
        ..leave.into()
    }
}

/// Ask for leave
///
/// Those who decide get a message, without the kind of leave and the reason.
#[utoipa::path(post, operation_id = "ask_for_leave", path = "/me/leaves", tag = "staff leave",
    responses((status = 200, body = Made), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn ask(a: Auth, Json(b): Json<AskLeave>) -> Res<Json<Made>> {
    let db = &a.db;
    let me = a.user.id;
    shared_year(db).await?;
    let work = held_staff(db, &[me]).await?.pop().ok_or(NOT_FOUND)?;
    let first = today_in_india() - TimeDelta::days(DAYS_BACK);
    let taken = check(&a, &work, b, Some(first)).await?;
    let to = deciders(db, me).await?;
    share_users(db, to.iter().copied().chain([me])).await?;
    let text = request_text(&a.user.name, &taken.leave, taken.sum());
    let after = logged(&a.user, &taken.leave);
    let id = db.insert(new_row(taken.leave)).await?;
    if !to.is_empty() {
        tell(db, vec![message(REQUEST, text, me, to)]).await?;
    }
    let entity = "staff_leave";
    db.audit(&a.actor, "leave_asked", entity, Some(id), None, Some(after))
        .await?;
    a.db.commit().await?;
    Ok(Json(Made { id }))
}

/// Enter leave for somebody, such as for a person without a phone. It is approved at once
///
/// 422 `leave_day_worked`: marked as here on whole days of it, which stand in `days`.
#[utoipa::path(post, operation_id = "enter_leave", path = "/staff-leaves", tag = "staff leave",
    responses((status = 200, body = Made), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn enter(a: Auth, Json(b): Json<EnterLeave>) -> Res<Json<Made>> {
    let db = &a.db;
    let person = b.user_id;
    shared_year(db).await?;
    let work = held_staff(db, &[person]).await?.pop().ok_or(NOT_FOUND)?;
    not_about_oneself(&a, person).await?;
    let asked = AskLeave {
        type_id: b.type_id,
        from_date: b.from_date,
        to_date: b.to_date,
        half: b.half,
        reason: b.reason,
    };
    let mut taken = check(&a, &work, asked, None).await?;
    may_be_approved(db, &taken).await?;
    let id = db.insert(new_row(taken.leave.clone())).await?;
    taken.leave.id = id;
    settle(a, taken, ENTERED, Now::all(LeaveStatus::Approved), None).await?;
    Ok(Json(Made { id }))
}

// ── Deciding and cancelling ─────────────────────────────────────────────────

/// Stands for what was looked at.
fn leave_version(leave: &Leave) -> String {
    version_of(&(leave.id, leave.status, leave.decided_at))
}

fn changed_meanwhile() -> ApiError {
    err(StatusCode::CONFLICT, "leave_changed")
}

/// A leave and its person, held to the end of the transaction.
async fn held(db: &SchoolDb, id: u64) -> Res<Taken> {
    shared_year(db).await?;
    let find = || staff_leaves::Entity::find_by_id(id);
    let person = db.one(find()).await?.ok_or(NOT_FOUND)?.user_id;
    held_staff(db, &[person]).await?;
    // As it is now that nobody else can change it
    let leave = db.one(find()).await?.ok_or(NOT_FOUND)?;
    Ok(with_days(db, vec![leave]).await?.remove(0))
}

/// Nobody can have been here on a day of whole leave. Two halves are one too.
async fn may_be_approved(db: &SchoolDb, taken: &Taken) -> Res<()> {
    let leave = &taken.leave;
    let range = (leave.from_date, leave.to_date);
    let there = approved(db, range, Some(leave.user_id)).await?;
    let there = by_day(&there, range);
    let whole = |(day, part): &(NaiveDate, Decimal)| {
        let other = there.get(&(leave.user_id, *day)).map(|d| d.fraction);
        (*part + other.unwrap_or_default() >= Decimal::ONE).then_some(*day)
    };
    let whole: Vec<NaiveDate> = taken.days.iter().filter_map(whole).collect();
    let here = marked_here(db, range, [leave.user_id].into_iter()).await?;
    let days = here.into_iter().map(|(_, day)| day);
    let days: Vec<NaiveDate> = days.filter(|day| whole.contains(day)).collect();
    match days.is_empty() {
        true => Ok(()),
        false => Err(ApiError {
            days,
            ..bad("leave_day_worked")
        }),
    }
}

/// The names of what is done to a leave, in the log.
const ENTERED: &str = "leave_entered";
const DECIDED: &str = "leave_decided";
const CANCELLED: &str = "leave_cancelled";
const ENDED: &str = "leave_ended";

/// What becomes of a leave.
struct Now {
    status: LeaveStatus,
    /// The first day that is taken away from an approved one, which keeps those before. Empty: this is
    /// about the whole leave
    from: Option<NaiveDate>,
}

impl Now {
    fn all(status: LeaveStatus) -> Self {
        Self { status, from: None }
    }
}

/// The days up to today whose worth changes with a leave, from `first` on. Those before stay as they
/// are, also when their month is closed.
fn days_to_change(
    days: &[(NaiveDate, Decimal)],
    first: NaiveDate,
    today: NaiveDate,
) -> impl Iterator<Item = NaiveDate> {
    let days = days.iter().map(|(day, _)| *day);
    days.filter(move |day| (first..=today).contains(day))
}

/// Writes what became of a leave, takes back the substitutes that are not needed any more, and tells
/// the person. Who takes back the own approved leave is not told: those who decide are. The person is
/// held.
async fn settle(
    a: Auth,
    taken: Taken,
    action: &str,
    Now { status, from }: Now,
    note: Option<String>,
) -> Res<StatusCode> {
    let db = &a.db;
    let (leave, me) = (&taken.leave, a.user.id);
    let range = (from.unwrap_or(leave.from_date), leave.to_date);
    let mut after = Leave {
        status,
        ..leave.clone()
    };
    if let Some(from) = from {
        after.to_date = from - TimeDelta::days(1);
    }
    let counts = [leave.status, status].contains(&LeaveStatus::Approved);
    if counts {
        for day in days_to_change(&taken.days, range.0, today_in_india()) {
            may_change(db, day, &[leave.user_id]).await?;
        }
    }
    let covering = match counts {
        true => substitutes::covering(db, range).await?,
        false => vec![],
    };
    let own = action == CANCELLED && leave.user_id == me;
    let to_office = match own && leave.status == LeaveStatus::Approved {
        true => deciders(db, me).await?,
        false => vec![],
    };
    let named = covering.into_iter().chain(to_office.iter().copied());
    let held = share_users(db, named.chain([leave.user_id, me])).await?;
    let person = held.into_iter().find(|u| u.id == leave.user_id);
    let person = person.ok_or(NOT_FOUND)?;
    let q = staff_leaves::Entity::update_many()
        .col_expr(L::Status, Expr::value(status))
        .col_expr(L::ToDate, Expr::value(after.to_date))
        .col_expr(L::DecidedBy, Expr::value(me))
        .col_expr(L::DecidedAt, Expr::value(Utc::now().trunc_subsecs(3)))
        .col_expr(L::DecisionNote, Expr::value(note.clone()))
        .filter(L::Id.eq(leave.id));
    db.update(q).await?;
    if counts {
        substitutes::tidy(&a, range, Some(leave.user_id)).await?;
    }
    if person.id != me && person.is_active {
        let text = match from {
            Some(_) => ended_text(leave, after.to_date, note.as_deref().unwrap_or_default()),
            None => answer_text(leave, status, note.as_deref()),
        };
        tell(db, vec![message(ANSWER, text, me, vec![person.id])]).await?;
    }
    if !to_office.is_empty() {
        let text = taken_back_text(&person.name, leave);
        tell(db, vec![message(TAKEN_BACK, text, me, to_office)]).await?;
    }
    // Nobody has asked for what the office enters
    let before = (action != ENTERED).then(|| logged(&person, leave));
    let after = Some(logged(&person, &after));
    let id = Some(leave.id);
    db.audit(&a.actor, action, "staff_leave", id, before, after)
        .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// What the office writes to the person, trimmed. For the leave of a student too.
pub(crate) fn note_of(typed: Option<String>, needed: bool) -> Res<Option<String>> {
    let note = typed.map(|t| t.trim().to_string());
    let note = note.filter(|t| !t.is_empty());
    let long = note.as_ref().is_some_and(|t| t.chars().count() > NOTE_MAX);
    match long || (needed && note.is_none()) {
        true => Err(bad("leave_note_needed")),
        false => Ok(note),
    }
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct DecideLeave {
    approve: bool,
    /// Up to 300 letters, for the person. Needed for a no
    note: Option<String>,
    /// `version` of what was looked at. 409 `leave_changed` when it is not the newest
    seen: String,
}

/// Approve or refuse a leave. The person gets a message
///
/// 422 `leave_day_worked`: marked as here on whole days of it, which stand in `days`.
#[utoipa::path(put, operation_id = "decide_leave", path = "/staff-leaves/{id}/decision", tag = "staff leave", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn decide(a: Auth, Path(id): Path<u64>, Json(b): Json<DecideLeave>) -> Res<StatusCode> {
    let db = &a.db;
    let taken = held(db, id).await?;
    let leave = &taken.leave;
    if leave.status != LeaveStatus::Pending || leave_version(leave) != b.seen {
        return Err(changed_meanwhile());
    }
    not_about_oneself(&a, leave.user_id).await?;
    let note = note_of(b.note, !b.approve)?;
    if !b.approve {
        return settle(a, taken, DECIDED, Now::all(LeaveStatus::Refused), note).await;
    }
    // A holiday was entered since, or the person leaves before
    if taken.days.is_empty() {
        return Err(bad("leave_no_days"));
    }
    let year = year_of_leave(db, leave).await?;
    let balances = balances(db, &year, leave.user_id).await?;
    let balance = balances.iter().find(|b| b.type_id == taken.kind.id);
    // What else they have asked for does not count against this one
    let after = balance.and_then(|b| Some(b.has? - b.used - taken.sum()));
    if after.is_some_and(|left| left < Decimal::ZERO) {
        return Err(bad("leave_not_enough"));
    }
    may_be_approved(db, &taken).await?;
    settle(a, taken, DECIDED, Now::all(LeaveStatus::Approved), note).await
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CancelLeave {
    /// Up to 300 letters, for the person
    reason: String,
    /// Only for an approved leave of several days: the first day that is no leave any more, such as
    /// when the person is back earlier. Empty, or its first day: the whole leave
    from: Option<NaiveDate>,
}

/// Cancel the leave of somebody, also one that has begun, or end it early. The person gets a message
///
/// 422 `leave_end_wrong`: `from` is no day of it, or it is not approved. 422 `leave_end_empty`: no day
/// that counts would stay.
#[utoipa::path(put, operation_id = "cancel_leave", path = "/staff-leaves/{id}/cancel", tag = "staff leave", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn cancel(a: Auth, Path(id): Path<u64>, Json(b): Json<CancelLeave>) -> Res<StatusCode> {
    let note = note_of(Some(b.reason), true)?;
    let taken = held(&a.db, id).await?;
    if ![LeaveStatus::Pending, LeaveStatus::Approved].contains(&taken.leave.status) {
        return Err(changed_meanwhile());
    }
    not_about_oneself(&a, taken.leave.user_id).await?;
    let leave = &taken.leave;
    let Some(from) = b.from.filter(|from| *from != leave.from_date) else {
        return settle(a, taken, CANCELLED, Now::all(LeaveStatus::Cancelled), note).await;
    };
    // Half a day has only its first day
    let within = (leave.from_date..=leave.to_date).contains(&from);
    if !within || leave.status != LeaveStatus::Approved {
        return Err(bad("leave_end_wrong"));
    }
    if !taken.days.iter().any(|(day, _)| *day < from) {
        return Err(bad("leave_end_empty"));
    }
    let now = Now {
        status: LeaveStatus::Approved,
        from: Some(from),
    };
    settle(a, taken, ENDED, now, note).await
}

/// The person can take it back by themself: until it is decided, or until an approved one begins.
fn may_take_back(leave: &Leave, today: NaiveDate) -> bool {
    match leave.status {
        LeaveStatus::Pending => true,
        LeaveStatus::Approved => leave.from_date > today,
        LeaveStatus::Refused | LeaveStatus::Cancelled => false,
    }
}

/// Take back my own leave, as long as it is not decided or has not begun
#[utoipa::path(put, operation_id = "cancel_my_leave", path = "/me/leaves/{id}/cancel", tag = "staff leave", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn cancel_mine(a: Auth, Path(id): Path<u64>) -> Res<StatusCode> {
    let mine = staff_leaves::Entity::find_by_id(id).filter(L::UserId.eq(a.user.id));
    a.db.one(mine).await?.ok_or(NOT_FOUND)?;
    let taken = held(&a.db, id).await?;
    match taken.leave.status {
        // Twice is no mistake
        LeaveStatus::Cancelled => Ok(StatusCode::NO_CONTENT),
        LeaveStatus::Refused => Err(changed_meanwhile()),
        _ if !may_take_back(&taken.leave, today_in_india()) => Err(bad("leave_started")),
        _ => settle(a, taken, CANCELLED, Now::all(LeaveStatus::Cancelled), None).await,
    }
}

// ── Looking ─────────────────────────────────────────────────────────────────

#[derive(Serialize, ToSchema)]
pub struct LeaveShown {
    pub id: u64,
    pub type_id: u64,
    pub type_name: String,
    pub type_name_hi: Option<String>,
    pub is_paid: bool,
    pub from_date: NaiveDate,
    pub to_date: NaiveDate,
    /// Empty: whole days
    pub half: Option<Half>,
    /// How many it takes, as the calendar is now
    #[schema(value_type = f64)]
    pub days: Decimal,
    pub reason: String,
    pub status: LeaveStatus,
    /// What the office wrote with the answer
    pub note: Option<String>,
    pub created_at: DateTime<Utc>,
    /// When it was approved, refused or cancelled
    pub decided_at: Option<DateTime<Utc>>,
}

impl From<Taken> for LeaveShown {
    fn from(t: Taken) -> Self {
        LeaveShown {
            days: t.sum(),
            id: t.leave.id,
            type_id: t.kind.id,
            type_name: t.kind.name,
            type_name_hi: t.kind.name_hi,
            is_paid: t.kind.is_paid,
            from_date: t.leave.from_date,
            to_date: t.leave.to_date,
            half: t.leave.half,
            reason: t.leave.reason,
            status: t.leave.status,
            note: t.leave.decision_note,
            created_at: t.leave.created_at,
            decided_at: t.leave.decided_at,
        }
    }
}

#[derive(Serialize, ToSchema)]
pub struct MyLeave {
    #[serde(flatten)]
    pub leave: LeaveShown,
    /// I can take it back myself
    pub may_cancel: bool,
}

#[derive(Serialize, ToSchema)]
pub struct LeaveYear {
    pub starts_on: NaiveDate,
    pub ends_on: NaiveDate,
    /// What I have in it, by name
    pub balance: Vec<LeaveBalance>,
}

#[derive(Serialize, ToSchema)]
pub struct MyLeaves {
    /// In India
    pub today: NaiveDate,
    /// The first day a new one can begin
    pub first_day: NaiveDate,
    /// What I have in the school year of today, by name. Between two years: in the current one
    pub balance: Vec<LeaveBalance>,
    /// The school years in which a new one can lie, oldest first. It lies in one of them
    pub years: Vec<LeaveYear>,
    /// Newest first, 100 at most
    pub leaves: Vec<MyLeave>,
}

/// My own leave, and how much I have
#[utoipa::path(get, path = "/me/leaves", tag = "staff leave", responses((status = 200, body = MyLeaves)))]
pub async fn my_leaves(a: Auth) -> Res<Json<MyLeaves>> {
    let db = &a.db;
    let today = today_in_india();
    let first_day = today - TimeDelta::days(DAYS_BACK);
    let q = academic_years::Entity::find()
        .filter(academic_years::Column::EndsOn.gte(first_day))
        .order_by_asc(academic_years::Column::StartsOn);
    let mut years = vec![];
    for y in db.all(q).await? {
        years.push(LeaveYear {
            balance: balances(db, &y, a.user.id).await?,
            starts_on: y.starts_on,
            ends_on: y.ends_on,
        });
    }
    let now = years.iter();
    let mut now = now.filter(|y| (y.starts_on..=y.ends_on).contains(&today));
    let balance = match now.next() {
        Some(year) => year.balance.clone(),
        None => balances(db, &current_year(db).await?, a.user.id).await?,
    };
    let q = staff_leaves::Entity::find()
        .filter(L::UserId.eq(a.user.id))
        .order_by_desc(L::Id)
        .limit(MINE_MAX);
    let leaves = with_days(db, db.all(q).await?).await?.into_iter();
    let leaves = leaves.map(|t| MyLeave {
        may_cancel: may_take_back(&t.leave, today),
        leave: t.into(),
    });
    Ok(Json(MyLeaves {
        today,
        first_day: years
            .first()
            .map_or(first_day, |y| std::cmp::max(y.starts_on, first_day)),
        balance,
        years,
        leaves: leaves.collect(),
    }))
}

#[derive(Serialize, ToSchema)]
pub struct StaffLeaveRow {
    #[serde(flatten)]
    pub leave: LeaveShown,
    pub user_id: u64,
    pub login_id: String,
    pub name: String,
    pub job_title: Option<String>,
    /// The office has entered it, not the person
    pub by_office: bool,
    /// Who approved, refused or cancelled it
    pub decided_by: Option<String>,
    /// To send back with the answer
    pub version: String,
}

/// With the names.
async fn rows(db: &SchoolDb, all: Vec<Taken>) -> Res<Vec<StaffLeaveRow>> {
    let ids = all
        .iter()
        .flat_map(|t| [Some(t.leave.user_id), t.leave.decided_by]);
    let ids: BTreeSet<u64> = ids.flatten().collect();
    let q = users::Entity::find().filter(users::Column::Id.is_in(ids.iter().copied()));
    let users = db.all(q).await?.into_iter();
    let users: HashMap<u64, users::Model> = users.map(|u| (u.id, u)).collect();
    let q = staff_members::Entity::find().filter(M::UserId.is_in(ids));
    let jobs = db.all(q).await?.into_iter();
    let jobs: HashMap<u64, Option<String>> = jobs.map(|m| (m.user_id, m.job_title)).collect();
    let rows = all.into_iter().map(|t| {
        let user = &users[&t.leave.user_id];
        let by = t.leave.decided_by.and_then(|id| users.get(&id));
        StaffLeaveRow {
            user_id: user.id,
            login_id: user.login_id.clone(),
            name: user.name.clone(),
            job_title: jobs.get(&user.id).cloned().flatten(),
            by_office: t.leave.requested_by != user.id,
            decided_by: by.map(|u| u.name.clone()),
            version: leave_version(&t.leave),
            leave: t.into(),
        }
    });
    Ok(rows.collect())
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct LeavesQuery {
    /// Empty: all of them
    status: Option<LeaveStatus>,
    /// Only those that touch the days from here
    from: Option<NaiveDate>,
    /// to here, by their first day. Both or none
    to: Option<NaiveDate>,
    page: Option<u64>,
    size: Option<u64>,
}

/// Leave of the staff, the newest request first, or by day for a calendar of who is away
///
/// Without requests nobody has answered of people who have left before the first day.
#[utoipa::path(get, path = "/staff-leaves", tag = "staff leave", params(LeavesQuery),
    responses((status = 200, body = Page<StaffLeaveRow>), (status = 422, body = ApiError)))]
pub async fn list_leaves(a: Auth, Query(q): Query<LeavesQuery>) -> Res<Json<Page<StaffLeaveRow>>> {
    let db = &a.db;
    // MySQL does not take every day that can be typed
    let known = |day: &NaiveDate| (2000..=9999).contains(&day.year());
    if !q.from.iter().chain(&q.to).all(known) {
        return Err(bad("dates_wrong"));
    }
    let work: RelationDef = staff_leaves::Entity::belongs_to(staff_members::Entity)
        .from((L::SchoolId, L::UserId))
        .to((M::SchoolId, M::UserId))
        .into();
    let last_day = Expr::col((staff_members::Entity, M::LeftOn));
    let open = Condition::any()
        .add(L::Status.ne(LeaveStatus::Pending))
        .add(M::LeftOn.is_null())
        .add(last_day.gte(Expr::col((staff_leaves::Entity, L::FromDate))));
    let mut all = staff_leaves::Entity::find()
        .join(JoinType::InnerJoin, work)
        .filter(open);
    if let Some(status) = q.status {
        all = all.filter(L::Status.eq(status));
    }
    all = match (q.from, q.to) {
        (Some(from), Some(to)) if from <= to => all
            .filter(L::FromDate.lte(to))
            .filter(L::ToDate.gte(from))
            .order_by_asc(L::FromDate)
            .order_by_asc(L::Id),
        (None, None) => all.order_by_desc(L::Id),
        _ => return Err(bad("dates_wrong")),
    };
    let (page, size) = (q.page.unwrap_or(1), q.size.unwrap_or(25));
    let page: Page<Leave> = db.page(all, page, size).await?;
    Ok(Json(Page {
        rows: rows(db, with_days(db, page.rows).await?).await?,
        total: page.total,
    }))
}

#[derive(Serialize, ToSchema)]
pub struct AwayPerson {
    pub user_id: u64,
    pub name: String,
}

#[derive(Serialize, ToSchema)]
pub struct StaffLeaveDetail {
    #[serde(flatten)]
    pub row: StaffLeaveRow,
    /// What the person has in the school year of this leave, by name
    pub balance: Vec<LeaveBalance>,
    /// Others with approved leave on one of its days, by name
    pub away: Vec<AwayPerson>,
    /// Lessons of the person on its days. Empty: the school has no timetable here
    pub lessons: Option<u64>,
    /// The person asking may answer it now
    pub may_decide: bool,
    /// The person asking may cancel it now, or end it early
    pub may_cancel: bool,
}

/// One leave, what the person has left, and who else is away then
#[utoipa::path(get, path = "/staff-leaves/{id}", tag = "staff leave", params(("id" = u64, Path)),
    responses((status = 200, body = StaffLeaveDetail), (status = 404, body = ApiError)))]
pub async fn one_leave(a: Auth, Path(id): Path<u64>) -> Res<Json<StaffLeaveDetail>> {
    let db = &a.db;
    let leave = db.one(staff_leaves::Entity::find_by_id(id)).await?;
    let taken = with_days(db, vec![leave.ok_or(NOT_FOUND)?])
        .await?
        .remove(0);
    let leave = &taken.leave;
    let (person, range) = (leave.user_id, (leave.from_date, leave.to_date));
    let year = year_of_leave(db, leave).await?;
    let days: HashSet<NaiveDate> = taken.days.iter().map(|(day, _)| *day).collect();
    let others = approved(db, range, None).await?.into_iter();
    let others = others.filter(|t| t.leave.user_id != person);
    let others = others.filter(|t| t.days.iter().any(|(day, _)| days.contains(day)));
    let others: BTreeSet<u64> = others.map(|t| t.leave.user_id).collect();
    let q = users::Entity::find()
        .filter(users::Column::Id.is_in(others))
        .order_by_asc(users::Column::Name)
        .order_by_asc(users::Column::Id);
    let away = db.all(q).await?.into_iter().map(|u| AwayPerson {
        user_id: u.id,
        name: u.name,
    });
    let decides = a.rights.has(Permission::DecideStaffLeave) && !a.looking_back;
    let decides = decides && not_about_oneself(&a, person).await.is_ok();
    let waits = leave.status == LeaveStatus::Pending;
    let open = waits || leave.status == LeaveStatus::Approved;
    Ok(Json(StaffLeaveDetail {
        balance: balances(db, &year, person).await?,
        away: away.collect(),
        lessons: substitutes::lessons_of(db, year.id, &taken).await?,
        may_decide: decides && waits,
        may_cancel: decides && open,
        row: rows(db, vec![taken]).await?.remove(0),
    }))
}

// ── The kinds of leave ──────────────────────────────────────────────────────

#[derive(Serialize, ToSchema)]
pub struct LeaveType {
    pub id: u64,
    pub name: String,
    pub name_hi: Option<String>,
    pub is_paid: bool,
    /// For each person. Empty: no limit
    #[schema(value_type = Option<f64>)]
    pub days_per_year: Option<Decimal>,
    /// Every day of the calendar counts, also a holiday, such as for maternity leave
    pub counts_days_off: bool,
    /// False: nobody can ask for it any more
    pub is_active: bool,
    /// Somebody has asked for it before. Then `is_paid` and `counts_days_off` stay as they are
    pub used: bool,
}

/// The kinds of leave of this school, by name. Empty until the office has entered them
#[utoipa::path(get, operation_id = "list_leave_types", path = "/leave-types", tag = "staff leave", responses((status = 200, body = Vec<LeaveType>)))]
pub async fn list_types(a: Auth) -> Res<Json<Vec<LeaveType>>> {
    #[derive(FromQueryResult)]
    struct Used {
        leave_type_id: u64,
    }
    let q = staff_leaves::Entity::find()
        .select_only()
        .column(L::LeaveTypeId)
        .distinct();
    let used = a.db.rows::<_, Used>(q).await?.into_iter();
    let used: HashSet<u64> = used.map(|u| u.leave_type_id).collect();
    let all = all_types(&a.db).await?.into_iter().map(|t| LeaveType {
        used: used.contains(&t.id),
        id: t.id,
        name: t.name,
        name_hi: t.name_hi,
        is_paid: t.is_paid,
        days_per_year: t.days_per_year,
        counts_days_off: t.counts_days_off,
        is_active: t.is_active,
    });
    Ok(Json(all.collect()))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SaveLeaveType {
    /// Up to 40 letters. No two with the same one
    name: String,
    name_hi: Option<String>,
    is_paid: bool,
    /// In whole or half days, up to 366. Empty: no limit
    #[schema(value_type = Option<f64>)]
    days_per_year: Option<Decimal>,
    counts_days_off: bool,
    is_active: bool,
}

/// A number of days somebody can have in a year.
fn days_in_year(days: Decimal) -> Res<Decimal> {
    // The range first: twice the greatest number there is does not fit any more, and panics
    let fits = (Decimal::ZERO..=Decimal::from(366)).contains(&days);
    match fits && (days * Decimal::TWO).fract().is_zero() {
        true => Ok(days),
        false => Err(bad("leave_days_wrong")),
    }
}

impl SaveLeaveType {
    fn check(self, id: u64, school_id: u64) -> Res<leave_types::Model> {
        let name_hi = self.name_hi.filter(|n| !n.trim().is_empty());
        Ok(leave_types::Model {
            id,
            school_id,
            name: name_of(&self.name, TYPE_NAME_MAX)?,
            name_hi: name_hi.map(|n| name_of(&n, TYPE_NAME_MAX)).transpose()?,
            is_paid: self.is_paid,
            days_per_year: self.days_per_year.map(days_in_year).transpose()?,
            counts_days_off: self.counts_days_off,
            is_active: self.is_active,
        })
    }
}

/// For the log.
fn logged_type(t: &leave_types::Model) -> Value {
    json!({ "name": t.name, "name_hi": t.name_hi, "paid": t.is_paid, "days_per_year": t.days_per_year,
        "counts_days_off": t.counts_days_off, "active": t.is_active })
}

/// Add a kind of leave
#[utoipa::path(post, operation_id = "add_leave_type", path = "/leave-types", tag = "staff leave",
    responses((status = 200, body = Made), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn add_type(a: Auth, Json(b): Json<SaveLeaveType>) -> Res<Json<Made>> {
    let db = &a.db;
    let new = b.check(0, db.school_id())?;
    let after = Some(logged_type(&new));
    // MySQL refuses a name that is there: `already_exists`
    let row = leave_types::ActiveModel {
        id: NotSet,
        ..new.into()
    };
    let id = db.insert(row).await?;
    let (action, entity) = ("leave_type_added", "leave_type");
    db.audit(&a.actor, action, entity, Some(id), None, after)
        .await?;
    a.db.commit().await?;
    Ok(Json(Made { id }))
}

/// Change a kind of leave, or switch it off. It is never removed
///
/// 409 `leave_type_used`: whether it is paid and which days count cannot change once somebody has
/// asked for it.
#[utoipa::path(put, operation_id = "change_leave_type", path = "/leave-types/{id}", tag = "staff leave", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn change_type(
    a: Auth,
    Path(id): Path<u64>,
    Json(b): Json<SaveLeaveType>,
) -> Res<StatusCode> {
    let db = &a.db;
    let new = b.check(id, db.school_id())?;
    // Waits for whoever is asking for it now
    let q = leave_types::Entity::find_by_id(id).lock_exclusive();
    let old = db.one(q).await?.ok_or(NOT_FOUND)?;
    if old == new {
        return Ok(StatusCode::NO_CONTENT);
    }
    let fixed = |t: &leave_types::Model| (t.is_paid, t.counts_days_off);
    let used = staff_leaves::Entity::find().filter(L::LeaveTypeId.eq(id));
    if fixed(&old) != fixed(&new) && db.one(used.limit(1)).await?.is_some() {
        return Err(err(StatusCode::CONFLICT, "leave_type_used"));
    }
    let (before, after) = (logged_type(&old), logged_type(&new));
    let q = leave_types::Entity::update_many()
        .col_expr(Ty::Name, Expr::value(new.name))
        .col_expr(Ty::NameHi, Expr::value(new.name_hi))
        .col_expr(Ty::IsPaid, Expr::value(new.is_paid))
        .col_expr(Ty::DaysPerYear, Expr::value(new.days_per_year))
        .col_expr(Ty::CountsDaysOff, Expr::value(new.counts_days_off))
        .col_expr(Ty::IsActive, Expr::value(new.is_active))
        .filter(Ty::Id.eq(id));
    db.update(q).await?;
    db.audit(
        &a.actor,
        "leave_type_changed",
        "leave_type",
        Some(id),
        Some(before),
        Some(after),
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// ── Another number of days for one person ───────────────────────────────────

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct LeaveDaysQuery {
    /// In the school year of this day. Empty, or a day of no year: in the current one
    on: Option<NaiveDate>,
}

/// What one person has in a school year
#[utoipa::path(get, operation_id = "leave_days_of_person", path = "/staff/{user_id}/leave-days", tag = "staff leave", params(("user_id" = u64, Path), LeaveDaysQuery),
    responses((status = 200, body = Vec<LeaveBalance>), (status = 404, body = ApiError)))]
pub async fn days_of_person(
    a: Auth,
    Path(user_id): Path<u64>,
    Query(q): Query<LeaveDaysQuery>,
) -> Res<Json<Vec<LeaveBalance>>> {
    let work = staff_members::Entity::find().filter(M::UserId.eq(user_id));
    a.db.one(work).await?.ok_or(NOT_FOUND)?;
    let year = match q.on {
        Some(on) => year_on(&a.db, on).await?,
        None => None,
    };
    let year = match year {
        Some(year) => year,
        None => current_year(&a.db).await?,
    };
    Ok(Json(balances(&a.db, &year, user_id).await?))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SetLeaveDays {
    type_id: u64,
    /// For the current school year, in whole or half days, up to 366. Empty: as the type says
    #[schema(value_type = Option<f64>)]
    days: Option<Decimal>,
}

/// Give one person another number of days than the type says, such as for days left from last year
///
/// 422 `leave_days_used`: more than that is approved already.
#[utoipa::path(put, operation_id = "set_leave_days_of_person", path = "/staff/{user_id}/leave-days", tag = "staff leave", params(("user_id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn set_days_of_person(
    a: Auth,
    Path(user_id): Path<u64>,
    Json(b): Json<SetLeaveDays>,
) -> Res<StatusCode> {
    let db = &a.db;
    let days = b.days.map(days_in_year).transpose()?;
    let year = shared_year(db).await?;
    held_staff(db, &[user_id]).await?.pop().ok_or(NOT_FOUND)?;
    not_about_oneself(&a, user_id).await?;
    let q = leave_types::Entity::find_by_id(b.type_id).lock_shared();
    let kind = db.one(q).await?.ok_or(NOT_FOUND)?;
    let balances = balances(db, &year, user_id).await?;
    let used = balances.iter().find(|b| b.type_id == kind.id);
    let used = used.map_or(Decimal::ZERO, |b| b.used);
    if days.or(kind.days_per_year).is_some_and(|has| has < used) {
        return Err(bad("leave_days_used"));
    }
    let own = || {
        Condition::all()
            .add(En::UserId.eq(user_id))
            .add(En::LeaveTypeId.eq(kind.id))
            .add(En::AcademicYearId.eq(year.id))
    };
    let old = db
        .one(leave_entitlements::Entity::find().filter(own()))
        .await?;
    if old.map(|e| e.days) == days {
        return Ok(StatusCode::NO_CONTENT);
    }
    db.delete(leave_entitlements::Entity::delete_many().filter(own()))
        .await?;
    if let Some(days) = days {
        db.insert(leave_entitlements::ActiveModel {
            user_id: Set(user_id),
            leave_type_id: Set(kind.id),
            academic_year_id: Set(year.id),
            days: Set(days),
            ..Default::default()
        })
        .await?;
    }
    let user = db.one(users::Entity::find_by_id(user_id)).await?;
    let user = user.ok_or(NOT_FOUND)?;
    // Not which kind of leave: it can say why somebody is away
    let after = json!({ "staff_id": user.login_id, "name": user.name, "year": year.name });
    let (action, id) = ("leave_days_set", Some(user_id));
    db.audit(&a.actor, action, "user", id, None, Some(after))
        .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(s: &str) -> NaiveDate {
        s.parse().unwrap()
    }

    fn work(joined_on: Option<&str>, left_on: Option<&str>) -> staff_members::Model {
        staff_members::Model {
            school_id: 1,
            user_id: 1,
            job_title: None,
            joined_on: joined_on.map(day),
            left_on: left_on.map(day),
        }
    }

    #[test]
    fn a_leave_takes_only_days_that_count() {
        // Friday to Tuesday, with a Sunday in it
        let dates = (day("2027-01-01"), day("2027-01-05"));
        let sunday = |on: NaiveDate| on == day("2027-01-03");
        let of = |every_day, joined, left| {
            sum(&days_of(
                dates,
                None,
                every_day,
                &work(joined, left),
                sunday,
            ))
        };
        let n = |n: i64| Decimal::from(n);
        assert_eq!(of(false, None, None), n(4));
        assert_eq!(of(true, None, None), n(5));
        assert_eq!(of(false, Some("2027-01-02"), None), n(3));
        assert_eq!(of(true, None, Some("2027-01-03")), n(3));
        assert_eq!(of(true, None, Some("2026-12-31")), n(0));
        let one = |on: &str| {
            let half = Some(Half::Second);
            days_of((day(on), day(on)), half, false, &work(None, None), sunday)
        };
        assert_eq!(one("2027-01-04"), [(day("2027-01-04"), HALF_DAY)]);
        assert_eq!(one("2027-01-03"), []);
    }

    #[test]
    fn a_leave_that_ends_early_changes_no_day_before() {
        let dates = (day("2027-01-28"), day("2027-02-04"));
        let days = days_of(dates, None, true, &work(None, None), |_| false);
        // Such as in January, which is closed already
        let of = |first, today| {
            let all = days_to_change(&days, day(first), day(today));
            all.map(|day| day.to_string()).collect::<Vec<_>>()
        };
        assert_eq!(of("2027-02-02", "2027-02-03"), ["2027-02-02", "2027-02-03"]);
        assert_eq!(of("2027-01-28", "2027-02-10").len(), 8);
        assert!(of("2027-02-02", "2027-02-01").is_empty());
    }

    #[test]
    fn a_number_of_days_has_no_smaller_part_than_a_half() {
        for (text, fine) in [
            ("0", true),
            ("7.5", true),
            ("366", true),
            ("366.5", false),
            ("0.25", false),
            ("-1", false),
            ("70000000000000000000000000000", false),
            ("-70000000000000000000000000000", false),
        ] {
            let days = text.parse().unwrap();
            assert_eq!(days_in_year(days).is_ok(), fine, "{text}");
        }
    }

    #[test]
    fn a_message_never_says_which_leave_it_is() {
        let on = day("2027-01-05");
        let leave = Leave {
            id: 1,
            school_id: 1,
            user_id: 1,
            leave_type_id: 1,
            from_date: on,
            to_date: on,
            half: Some(Half::First),
            reason: "Fever".into(),
            status: LeaveStatus::Pending,
            requested_by: 1,
            created_at: Utc::now(),
            decided_by: None,
            decided_at: None,
            decision_note: None,
        };
        let long = "क".repeat(150);
        let (title, body) = request_text(&long, &leave, HALF_DAY);
        assert!(title.chars().count() <= TITLE_MAX, "{title}");
        assert!(body.contains("Days: 0.5.") && !body.contains("Fever"));
        let note = "x".repeat(NOTE_MAX);
        let (_, body) = answer_text(&leave, LeaveStatus::Refused, Some(&note));
        assert!(body.chars().count() <= crate::notify::BODY_MAX);
    }
}
