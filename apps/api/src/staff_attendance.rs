//! Attendance of the people who work here: one register for the whole school and day. The office
//! marks it, everybody sees the own days, and payroll will count what is unpaid. Nobody gets a
//! message. It uses the marks of the students' attendance, and nothing else of it. With the module
//! Staff leave, approved leave stands here by itself: `counted` says what a mark is worth beside it.

use crate::{
    attendance::{LastSave, MayMark, MyClosedDay, MyDay, day_of, days_of},
    auth::{Auth, share_users},
    calendar::{Calendar, Closed},
    db::{Change, SchoolDb},
    error::*,
    models::*,
    modules::{Module, Modules},
    parents::reason_of,
    payroll::locked_on,
    rights::{Permission, roles_by_user},
    staff::{Employment, breaks, locked_staff},
    staff_leave::{HALF_DAY, LeaveDay, approved, by_day, leave_on},
    substitutes,
};
use axum::{Json, extract::Query, http::StatusCode};
use chrono::{DateTime, Datelike, NaiveDate, SubsecRound, Utc};
use rust_decimal::Decimal;
use sea_orm::{sea_query::Condition, *};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use staff_attendance::Column as A;
use staff_attendance_saves::{Column as Y, Model as Save};
use staff_members::Column as M;
use std::collections::{BTreeMap, HashMap, HashSet};
use utoipa::{IntoParams, ToSchema};

/// So many days later a day that nobody has saved needs no reason.
const DAYS_LATE: i64 = 7;
/// So many days back a day can be saved at all.
const DAYS_BACK: i64 = 60;
const MARKS_MAX: usize = 1000;

// ── What a day is now, and what can be done with it ─────────────────────────

/// Refuses a day that has not come yet, and one from before there was any register.
fn check_day(on: NaiveDate, today: NaiveDate) -> Res<()> {
    if on > today {
        return Err(bad("day_ahead"));
    }
    match on.year() < 2000 {
        true => Err(bad("not_understood")),
        false => Ok(()),
    }
}

/// The one place that decides it, for somebody who marks. Whether the school was closed plays no
/// part: people also work on a holiday.
fn may_mark(on: NaiveDate, today: NaiveDate, saved: bool) -> MayMark {
    match (today - on).num_days() {
        0 => MayMark::Save,
        1..=DAYS_LATE if !saved => MayMark::Save,
        1..=DAYS_BACK => MayMark::WithReason,
        _ => MayMark::No,
    }
}

/// Every write asks here, with the people whose day changes: what is paid stays as it is.
pub(crate) async fn may_change(db: &SchoolDb, on: NaiveDate, people: &[u64]) -> Res<()> {
    let locked = locked_on(db, on).await?;
    match locked.everybody || people.iter().any(|id| locked.people.contains(id)) {
        true => Err(bad("month_is_paid")),
        false => Ok(()),
    }
}

/// What a stored mark says beside approved leave. On a day of whole leave there is none: an absence that
/// was there before stays stored and says nothing. With half a day the mark is about the other half, and
/// somebody marked with half a day was here for it.
fn counted(mark: Option<Mark>, leave: Option<&LeaveDay>) -> Option<Mark> {
    match leave {
        None => mark,
        Some(l) if l.half.is_none() => None,
        Some(_) if mark == Some(Mark::HalfDay) => Some(Mark::Present),
        Some(_) => mark,
    }
}

/// How many days there are with each mark, and of leave. Beside half a day of leave a mark counts 0.5
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, ToSchema)]
pub struct StaffCounts {
    #[schema(value_type = f64)]
    pub present: Decimal,
    #[schema(value_type = f64)]
    pub absent: Decimal,
    #[schema(value_type = f64)]
    pub late: Decimal,
    /// Marked with half a day
    pub half_day: u32,
    /// Approved leave and days marked as leave. Half a day counts 0.5
    #[schema(value_type = f64)]
    pub leave: Decimal,
}

impl StaffCounts {
    /// One day of one person. The mark is one of `counted`.
    fn add(&mut self, mark: Option<Mark>, leave: Option<&LeaveDay>) {
        // Beside half a day of leave the mark is about the other half
        let part = match leave {
            Some(_) => HALF_DAY,
            None => Decimal::ONE,
        };
        match mark {
            Some(Mark::Present) => self.present += part,
            Some(Mark::Absent) => self.absent += part,
            Some(Mark::Late) => self.late += part,
            Some(Mark::HalfDay) => self.half_day += 1,
            // From the time without the module. It says the whole day
            Some(Mark::Leave) => return self.leave += Decimal::ONE,
            None => {}
        }
        self.leave += leave.map_or(Decimal::ZERO, |l| l.fraction);
    }
}

/// The newest save of a day. Its number is the version.
async fn newest(db: &SchoolDb, on: NaiveDate) -> Res<Option<Save>> {
    let q = staff_attendance_saves::Entity::find()
        .filter(Y::OnDate.eq(on))
        .order_by_desc(Y::Id);
    Ok(db.one(q.limit(1)).await?)
}

#[derive(FromQueryResult)]
struct Person {
    id: u64,
    login_id: String,
    name: String,
    is_active: bool,
    job_title: Option<String>,
    joined_on: Option<NaiveDate>,
    left_on: Option<NaiveDate>,
    #[sea_orm(skip)]
    breaks: Vec<(NaiveDate, NaiveDate)>,
}

impl Person {
    fn employment(&self) -> Employment {
        Employment {
            joined_on: self.joined_on,
            left_on: self.left_on,
            breaks: self.breaks.clone(),
        }
    }
}

/// Who worked here on one of these days, and whoever has a mark on one of them, by name. A blocked
/// login too: that person works here until the office says otherwise.
async fn people(db: &SchoolDb, from: NaiveDate, to: NaiveDate) -> Res<Vec<Person>> {
    use users::Column as U;
    let user: RelationDef = staff_members::Entity::belongs_to(users::Entity)
        .from((M::SchoolId, M::UserId))
        .to((U::SchoolId, U::Id))
        .into();
    let marked = staff_attendance::Entity::find()
        .filter(A::SchoolId.eq(db.school_id()))
        .filter(A::OnDate.between(from, to))
        .select_only()
        .column(A::UserId);
    let joined = Condition::any()
        .add(M::JoinedOn.is_null())
        .add(M::JoinedOn.lte(to));
    let not_left = Condition::any()
        .add(M::LeftOn.is_null())
        .add(M::LeftOn.gte(from));
    let q = staff_members::Entity::find()
        .join(JoinType::InnerJoin, user)
        .filter(
            Condition::any()
                .add(Condition::all().add(joined).add(not_left))
                .add(M::UserId.in_subquery(marked.into_query())),
        )
        .select_only()
        .columns([U::Id, U::LoginId, U::Name, U::IsActive])
        .columns([M::JobTitle, M::JoinedOn, M::LeftOn])
        .order_by_asc(U::Name)
        .order_by_asc(U::Id);
    let mut all: Vec<Person> = db.rows(q).await?;
    let mut away = breaks(db, from, to).await?;
    let marks = marks_of(db, from, to).await?;
    let marked: HashSet<u64> = marks.keys().map(|(user, _)| *user).collect();
    for p in &mut all {
        p.breaks = away.remove(&p.id).unwrap_or_default();
    }
    // Away on all of these days
    all.retain(|p| {
        let work = p.employment();
        let mut days = from.iter_days().take_while(|day| *day <= to);
        marked.contains(&p.id) || days.any(|day| work.works_on(day))
    });
    Ok(all)
}

/// Every mark of these days: who, when, which.
pub(crate) async fn marks_of(
    db: &SchoolDb,
    from: NaiveDate,
    to: NaiveDate,
) -> Res<HashMap<(u64, NaiveDate), Mark>> {
    let q = staff_attendance::Entity::find().filter(A::OnDate.between(from, to));
    let rows = db.all(q).await?.into_iter();
    Ok(rows.map(|m| ((m.user_id, m.on_date), m.status)).collect())
}

/// Of each of these, only the roles of the staff: that somebody has a child here belongs elsewhere.
async fn work_of(db: &SchoolDb, people: &[Person]) -> Res<HashMap<u64, Vec<Role>>> {
    let ids: Vec<u64> = people.iter().map(|p| p.id).collect();
    let mut roles = roles_by_user(db, &ids).await?;
    roles
        .values_mut()
        .for_each(|r| r.retain(|r| STAFF.contains(r)));
    Ok(roles)
}

// ── The office looks ────────────────────────────────────────────────────────

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct DayQuery {
    /// Empty: today, in India
    on: Option<NaiveDate>,
}

#[derive(Serialize, ToSchema)]
pub struct StaffDayRow {
    pub user_id: u64,
    pub login_id: String,
    pub name: String,
    pub job_title: Option<String>,
    /// Without PARENT
    pub roles: Vec<Role>,
    /// False: the login is blocked
    pub is_active: bool,
    /// Empty: no mark on this day. Always so on a day of whole leave. Marked as here, it is none
    pub mark: Option<Mark>,
    /// Approved leave on this day. A whole day of it takes no mark, half a day takes PRESENT, LATE or
    /// ABSENT for the other half. With `has_leave` false both take every mark
    pub leave: Option<DayLeave>,
}

#[derive(Serialize, ToSchema)]
pub struct DayLeave {
    /// Empty: the whole day
    pub half: Option<Half>,
    /// Only for those who may see staff leave. Two halves can be two leaves
    pub about: Vec<LeaveAbout>,
}

#[derive(Serialize, ToSchema)]
pub struct LeaveAbout {
    pub leave_id: u64,
    pub type_name: String,
    pub type_name_hi: Option<String>,
    pub reason: String,
}

#[derive(Serialize, ToSchema)]
pub struct StaffDay {
    /// The clock of the server
    pub now: DateTime<Utc>,
    /// In India
    pub today: NaiveDate,
    pub on: NaiveDate,
    /// Goes up with every save. Send it back as `based_on`
    pub version: Option<u64>,
    /// Empty: nobody has saved this day
    pub saved: Option<LastSave>,
    /// The whole school has no school, says the calendar. Also when it is marked: staff can work then
    pub closed: Option<Closed>,
    pub may: MayMark,
    /// The school has the module Staff leave: LEAVE is no mark here any more, it is asked for there.
    /// Switched off, approved leave still shows
    pub has_leave: bool,
    pub counts: StaffCounts,
    /// By name: who worked here on this day, and whoever has a mark on it
    pub people: Vec<StaffDayRow>,
}

/// The staff attendance of one day
#[utoipa::path(get, operation_id = "staff_day", path = "/staff-attendance", tag = "staff attendance", params(DayQuery),
    responses((status = 200, body = StaffDay), (status = 422, body = ApiError)))]
pub async fn day(a: Auth, Query(q): Query<DayQuery>) -> Res<Json<StaffDay>> {
    let db = &a.db;
    let now = Utc::now();
    let today = day_of(now).ok_or(NOT_FOUND)?;
    let on = q.on.unwrap_or(today);
    check_day(on, today)?;
    // Before the marks: a save in between makes this version an old one, and it is refused
    let last = newest(db, on).await?;
    let marks = marks_of(db, on, on).await?;
    let people = people(db, on, on).await?;
    let mut roles = work_of(db, &people).await?;
    let taken = approved(db, (on, on), None).await?;
    let leave = by_day(&taken, (on, on));
    // Kind and reason are for those who may see staff leave
    let mut about: HashMap<u64, Vec<LeaveAbout>> = HashMap::new();
    if a.rights.has(Permission::SeeStaffLeave) {
        for t in taken.into_iter().filter(|t| !t.days.is_empty()) {
            let of_person = about.entry(t.leave.user_id).or_default();
            of_person.push(LeaveAbout {
                leave_id: t.leave.id,
                type_name: t.kind.name,
                type_name_hi: t.kind.name_hi,
                reason: t.leave.reason,
            });
        }
    }
    let mut counts = StaffCounts::default();
    let by = last.as_ref().map(|l| l.marked_by);
    let by = users::Entity::find().filter(users::Column::Id.is_in(by));
    let by = db.one(by).await?;
    let marks_it = a.rights.has(Permission::MarkStaffAttendance)
        && !a.looking_back
        && !locked_on(db, on).await?.everybody;
    let calendar = Calendar::load(db, on, on).await?;
    Ok(Json(StaffDay {
        now,
        today,
        on,
        version: last.as_ref().map(|l| l.id),
        closed: calendar.closed(on, None).cloned(),
        may: match marks_it {
            true => may_mark(on, today, last.is_some()),
            false => MayMark::No,
        },
        saved: last.map(|l| LastSave {
            at: l.marked_at,
            by: by.map_or(String::new(), |u| u.name),
            corrected: l.corrected,
        }),
        has_leave: Modules::load(db).await?.on(Module::StaffLeave),
        people: people
            .into_iter()
            .map(|p| {
                let of_day = leave.get(&(p.id, on));
                let mark = counted(marks.get(&(p.id, on)).copied(), of_day);
                counts.add(mark, of_day);
                StaffDayRow {
                    user_id: p.id,
                    roles: roles.remove(&p.id).unwrap_or_default(),
                    mark,
                    leave: of_day.map(|l| DayLeave {
                        half: l.half,
                        about: about.remove(&p.id).unwrap_or_default(),
                    }),
                    login_id: p.login_id,
                    name: p.name,
                    job_title: p.job_title,
                    is_active: p.is_active,
                }
            })
            .collect(),
        counts,
    }))
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct MonthQuery {
    /// Such as 2026-12. Empty: this month, in India
    month: Option<String>,
}

impl MonthQuery {
    /// The month as it is written, its first and its last day.
    fn read(self, today: NaiveDate) -> Res<(String, NaiveDate, NaiveDate)> {
        let month = self.month.unwrap_or(today.format("%Y-%m").to_string());
        let (first, last) = days_of(&month).ok_or(bad("not_understood"))?;
        Ok((month, first, last))
    }
}

#[derive(Serialize, ToSchema)]
pub struct StaffMonthRow {
    pub user_id: u64,
    pub login_id: String,
    pub name: String,
    pub job_title: Option<String>,
    /// Without PARENT
    pub roles: Vec<Role>,
    /// False: the login is blocked
    pub is_active: bool,
    pub joined_on: Option<NaiveDate>,
    /// The last working day
    pub left_on: Option<NaiveDate>,
    /// Days with each mark, and days of leave up to today
    pub counts: StaffCounts,
    /// Days up to today without a mark, on which the school was not closed and this person worked here
    /// and was not on leave the whole day
    pub open: u32,
}

#[derive(Serialize, ToSchema)]
pub struct StaffMonth {
    /// In India
    pub today: NaiveDate,
    /// Such as 2026-12
    pub month: String,
    /// By name: who worked here in this month, and whoever has a mark in it
    pub people: Vec<StaffMonthRow>,
}

/// The staff attendance of one month, counted for each person
#[utoipa::path(get, path = "/staff-attendance/month", tag = "staff attendance", params(MonthQuery),
    responses((status = 200, body = StaffMonth), (status = 422, body = ApiError)))]
pub async fn month(a: Auth, Query(q): Query<MonthQuery>) -> Res<Json<StaffMonth>> {
    let db = &a.db;
    let today = day_of(Utc::now()).ok_or(NOT_FOUND)?;
    let (month, first, last) = q.read(today)?;
    let marks = marks_of(db, first, last).await?;
    let people = people(db, first, last).await?;
    let mut roles = work_of(db, &people).await?;
    let calendar = Calendar::load(db, first, last).await?;
    let leave = leave_on(db, first, last).await?;
    let until = std::cmp::min(last, today);
    let days = || first.iter_days().take_while(|day| *day <= until);
    let working: HashSet<NaiveDate> = days()
        .filter(|day| calendar.closed(*day, None).is_none())
        .collect();
    let people = people.into_iter().map(|p| {
        let work = p.employment();
        let (mut counts, mut open) = (StaffCounts::default(), 0);
        for day in days() {
            let of_day = leave.get(&(p.id, day));
            let mark = counted(marks.get(&(p.id, day)).copied(), of_day);
            counts.add(mark, of_day);
            let away = of_day.is_some_and(|l| l.half.is_none());
            if mark.is_none() && !away && working.contains(&day) && work.works_on(day) {
                open += 1;
            }
        }
        StaffMonthRow {
            open,
            user_id: p.id,
            roles: roles.remove(&p.id).unwrap_or_default(),
            counts,
            login_id: p.login_id,
            name: p.name,
            job_title: p.job_title,
            is_active: p.is_active,
            joined_on: p.joined_on,
            left_on: p.left_on,
        }
    });
    Ok(Json(StaffMonth {
        today,
        month,
        people: people.collect(),
    }))
}

// ── Saving ──────────────────────────────────────────────────────────────────

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct StaffMark {
    user_id: u64,
    /// Empty: no mark
    mark: Option<Mark>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SaveStaffDay {
    /// Not ahead, and at most 60 days ago
    on: NaiveDate,
    /// `version` of the day this was made from. Empty: it had none
    based_on: Option<u64>,
    /// Up to 1000. People who are not named keep what they have
    marks: Vec<StaffMark>,
    /// Needed when `may` is WITH_REASON. Up to 300 letters
    reason: Option<String>,
}

#[derive(Serialize, ToSchema)]
pub struct SavedStaffDay {
    pub version: u64,
}

/// For the log: these people, each with the mark before or after.
fn logged(on: NaiveDate, steps: &[(&Person, Option<Mark>, Option<Mark>)], after: bool) -> Value {
    let rows = steps.iter().map(|(p, old, new)| {
        let mark = if after { new } else { old };
        json!({ "staff_id": p.login_id, "name": p.name, "mark": mark })
    });
    json!({ "date": on, "marks": rows.collect::<Vec<_>>() })
}

/// Mark the staff on one day, or correct it with a reason
///
/// 409 `attendance_changed`: somebody else has saved it in the meantime. Load it again.
#[utoipa::path(post, operation_id = "save_staff_day", path = "/staff-attendance", tag = "staff attendance",
    responses((status = 200, body = SavedStaffDay), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn save(a: Auth, Json(b): Json<SaveStaffDay>) -> Res<Json<SavedStaffDay>> {
    let db = &a.db;
    if b.marks.len() > MARKS_MAX {
        return Err(bad("too_many_rows"));
    }
    let wanted: BTreeMap<u64, Option<Mark>> = b.marks.iter().map(|m| (m.user_id, m.mark)).collect();
    if wanted.len() != b.marks.len() {
        return Err(bad("not_understood"));
    }
    let reason = b.reason.as_deref().map(reason_of).transpose()?;

    // The year, and then everybody who works here: two saves take turns, and nobody joins, leaves or
    // gets another joining date in between. The logins come after them
    locked_staff(db).await?;

    let now = Utc::now();
    let today = day_of(now).ok_or(NOT_FOUND)?;
    check_day(b.on, today)?;
    may_change(db, b.on, &[]).await?;
    let last = newest(db, b.on).await?;
    let may = may_mark(b.on, today, last.is_some());
    if may == MayMark::No {
        return Err(bad("staff_day_too_old"));
    }
    // Before the reason: somebody whose screen is old must first see what stands there now
    if b.based_on != last.as_ref().map(|l| l.id) {
        return Err(err(StatusCode::CONFLICT, "attendance_changed"));
    }
    if may == MayMark::WithReason && reason.is_none() {
        return Err(bad("reason_needed"));
    }

    let people = people(db, b.on, b.on).await?;
    let here: HashSet<u64> = people.iter().map(|p| p.id).collect();
    if wanted.keys().any(|id| !here.contains(id)) {
        return Err(bad("not_at_school_then"));
    }
    let marks = marks_of(db, b.on, b.on).await?;
    let has_leave = Modules::load(db).await?.on(Module::StaffLeave);
    let leave = leave_on(db, b.on, b.on).await?;
    let (mut anything, mut steps) = (false, vec![]);
    for p in &people {
        let old = marks.get(&(p.id, b.on)).copied();
        let of_day = leave.get(&(p.id, b.on));
        let mut new = wanted.get(&p.id).copied().unwrap_or(old);
        if of_day.is_some_and(|l| l.half.is_none()) {
            let marked = wanted.get(&p.id).is_some_and(|mark| mark.is_some());
            // Without the module nobody could cancel the leave first
            if marked && has_leave {
                return Err(bad("on_leave"));
            }
            // Whoever sees the day does not see a mark from before the leave, and keeps it
            if !marked {
                new = old;
            }
        }
        if new != old && new == Some(Mark::HalfDay) && of_day.is_some() && has_leave {
            return Err(bad("half_on_leave"));
        }
        if new != old && new == Some(Mark::Leave) && has_leave {
            return Err(bad("use_leave"));
        }
        anything |= new.is_some() || of_day.is_some();
        if new != old {
            steps.push((p, old, new));
        }
    }
    // Taking the last mark away is a change, an empty page is none
    if steps.is_empty() && !anything {
        return Err(bad("no_staff_marked"));
    }
    // Some of them may not have to take a lesson for others any more, and get a message
    let days = (b.on, b.on);
    let covering = substitutes::covering(db, days).await?;
    share_users(db, covering.into_iter().chain([a.user.id])).await?;

    let changed: Vec<u64> = steps.iter().map(|(p, ..)| p.id).collect();
    may_change(db, b.on, &changed).await?;
    let q = staff_attendance::Entity::delete_many()
        .filter(A::OnDate.eq(b.on))
        .filter(A::UserId.is_in(changed));
    db.delete(q).await?;
    let rows = steps.iter().filter_map(|(p, _, new)| {
        Some(staff_attendance::ActiveModel {
            user_id: Set(p.id),
            on_date: Set(b.on),
            status: Set((*new)?),
            marked_by: Set(a.user.id),
            ..Default::default()
        })
    });
    db.insert_many(rows.collect()).await?;
    substitutes::tidy(&a, days, None).await?;
    let version = db
        .insert(staff_attendance_saves::ActiveModel {
            on_date: Set(b.on),
            marked_by: Set(a.user.id),
            marked_at: Set(now.trunc_subsecs(3)),
            corrected: Set(last.is_some() && may == MayMark::WithReason),
            ..Default::default()
        })
        .await?;

    let entry = match last {
        None => {
            // As the day is now: whoever was marked as here is not on leave any more
            let (marks, leave) = (
                marks_of(db, b.on, b.on).await?,
                leave_on(db, b.on, b.on).await?,
            );
            let mut counts = StaffCounts::default();
            for p in &people {
                let (mark, of_day) = (marks.get(&(p.id, b.on)), leave.get(&(p.id, b.on)));
                counts.add(counted(mark.copied(), of_day), of_day);
            }
            let mut after = serde_json::to_value(counts).map_err(internal)?;
            after["date"] = json!(b.on);
            Some(("staff_attendance_marked", None, after))
        }
        // Saved again as it was is no change
        Some(_) if steps.is_empty() => None,
        Some(_) => Some((
            "staff_attendance_changed",
            Some(logged(b.on, &steps, false)),
            logged(b.on, &steps, true),
        )),
    };
    if let Some((action, before, after)) = entry {
        let (entity, after) = ("staff_attendance", Some(after));
        match reason {
            Some(why) => {
                let change = Change { before, after };
                db.audit_because(&a.actor, action, (entity, version), change, why)
                    .await?;
            }
            None => {
                db.audit(&a.actor, action, entity, Some(version), before, after)
                    .await?;
            }
        }
    }
    a.db.commit().await?;
    Ok(Json(SavedStaffDay { version }))
}

// ── My own ──────────────────────────────────────────────────────────────────

#[derive(Serialize, ToSchema)]
pub struct MyStaffMonth {
    /// In India
    pub today: NaiveDate,
    /// Such as 2026-12
    pub month: String,
    /// There is nothing to show before it. Empty: the school has not entered it
    pub joined_on: Option<NaiveDate>,
    /// Only the days that were marked, oldest first
    pub days: Vec<MyDay>,
    /// Approved leave in the whole month, also ahead, oldest first
    pub leave: Vec<MyLeaveDay>,
    /// Of the days up to today
    pub counts: StaffCounts,
    /// Days of the whole month, also ahead, on which the whole school has no school. Without those
    /// that were marked or on which I am on leave, oldest first
    pub closed: Vec<MyClosedDay>,
}

#[derive(Serialize, ToSchema)]
pub struct MyLeaveDay {
    pub on: NaiveDate,
    /// Empty: the whole day
    pub half: Option<Half>,
}

/// One month of my own attendance, as somebody who works here
#[utoipa::path(get, path = "/me/staff-attendance", tag = "staff attendance", params(MonthQuery),
    responses((status = 200, body = MyStaffMonth), (status = 422, body = ApiError)))]
pub async fn my_days(a: Auth, Query(q): Query<MonthQuery>) -> Res<Json<MyStaffMonth>> {
    let db = &a.db;
    let today = day_of(Utc::now()).ok_or(NOT_FOUND)?;
    let (month, first, last) = q.read(today)?;
    let q = staff_members::Entity::find().filter(M::UserId.eq(a.user.id));
    let joined_on = db.one(q).await?.and_then(|m| m.joined_on);
    let q = staff_attendance::Entity::find()
        .filter(A::UserId.eq(a.user.id))
        .filter(A::OnDate.between(first, last))
        .select_only()
        .column_as(A::OnDate, "on")
        .column_as(A::Status, "mark")
        .order_by_asc(A::OnDate);
    let mut days: Vec<MyDay> = db.rows(q).await?;
    let taken = approved(db, (first, last), Some(a.user.id)).await?;
    let taken = by_day(&taken, (first, last)).into_iter();
    let leave: BTreeMap<NaiveDate, LeaveDay> = taken.map(|((_, on), l)| (on, l)).collect();
    days.retain_mut(|day| {
        let mark = counted(Some(day.mark), leave.get(&day.on));
        mark.map(|mark| day.mark = mark).is_some()
    });
    let marks: BTreeMap<NaiveDate, Mark> = days.iter().map(|d| (d.on, d.mark)).collect();
    let mut counts = StaffCounts::default();
    for on in first
        .iter_days()
        .take_while(|on| *on <= std::cmp::min(last, today))
    {
        counts.add(marks.get(&on).copied(), leave.get(&on));
    }
    let marked: HashSet<NaiveDate> = marks.into_keys().chain(leave.keys().copied()).collect();
    let calendar = Calendar::load(db, first, last).await?;
    let all = first.iter_days().take_while(|day| *day <= last);
    let closed = all.filter(|day| !marked.contains(day)).filter_map(|on| {
        let why = calendar.closed(on, None)?.clone();
        Some(MyClosedDay {
            on,
            title: why.title,
            title_hi: why.title_hi,
        })
    });
    let closed = closed.collect();
    Ok(Json(MyStaffMonth {
        today,
        month,
        joined_on,
        days,
        leave: leave
            .into_iter()
            .map(|(on, l)| MyLeaveDay { on, half: l.half })
            .collect(),
        counts,
        closed,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeDelta;

    #[test]
    fn which_day_can_be_saved() {
        let today: NaiveDate = "2026-12-29".parse().unwrap();
        use MayMark::*;
        for (ago, new, saved) in [
            (-1, No, No),
            (0, Save, Save),
            (1, Save, WithReason),
            (7, Save, WithReason),
            (8, WithReason, WithReason),
            (60, WithReason, WithReason),
            (61, No, No),
        ] {
            let on = today - TimeDelta::days(ago);
            assert_eq!(may_mark(on, today, false), new, "{ago}");
            assert_eq!(may_mark(on, today, true), saved, "{ago}");
        }
        assert_eq!(check_day(today, today).err().map(|e| e.code), None);
        for (on, code) in [
            ("2026-12-30", "day_ahead"),
            ("0001-01-01", "not_understood"),
        ] {
            let refused = check_day(on.parse().unwrap(), today).err();
            assert_eq!(refused.unwrap().code, code);
        }
    }
}
