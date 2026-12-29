//! Who takes the lessons of a teacher who is away. The lessons come from the timetable, who is away
//! from approved leave and the staff attendance. A row says only who takes one lesson on one day. It
//! counts as long as it is needed, and `tidy` removes it when it is not, such as after a leave was
//! cancelled. It gives no rights over the class.

use crate::{
    auth::{Auth, lock_users, share_users},
    calendar::{Calendar, Closed},
    db::SchoolDb,
    error::*,
    models::*,
    modules::{Module, Modules},
    notify::{About, tell},
    people::{current_year, year_on},
    rights::Permission,
    setup::shared_year,
    staff::{roles_now, works_on},
    staff_leave::{LeaveDay, Taken, held_staff, leave_on},
    superadmin::today_in_india,
    timetable::{Lesson, Period, SectionName, all_periods, all_sections, clock, lessons},
};
use axum::{Json, extract::Query, http::StatusCode};
use chrono::{Datelike, NaiveDate, NaiveTime, TimeDelta};
use lesson_substitutes::{Column as S, Model as Substitute};
use sea_orm::{
    sea_query::{Expr, SimpleExpr},
    *,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{BTreeSet, HashMap, HashSet};
use utoipa::{IntoParams, ToSchema};

/// So many days ahead a substitute can be chosen.
const DAYS_AHEAD: i64 = 60;
/// The own timetable shows these, from today on: each weekday once.
const SHOWN_AHEAD: i64 = 6;

/// From one day to another
type Days = (NaiveDate, NaiveDate);

/// Every day on which there can be a substitute that still matters.
pub(crate) fn from_today() -> Days {
    let today = today_in_india();
    (today, today + TimeDelta::days(DAYS_AHEAD))
}

// ── Which lessons, and who is away ──────────────────────────────────────────

/// The one place that says which half of the school day a period belongs to: the first one, when it
/// begins before the middle between the start of the first period and the end of the last.
fn half_of(starts_at: NaiveTime, all: &[timetable_periods::Model]) -> Half {
    let first = all.iter().map(|p| p.starts_at).min();
    let last = all.iter().map(|p| p.ends_at).max();
    let (Some(first), Some(last)) = (first, last) else {
        return Half::First;
    };
    match starts_at < first + (last - first) / 2 {
        true => Half::First,
        false => Half::Second,
    }
}

/// The timetable on real days: lessons, and which classes have school.
struct Week {
    calendar: Calendar,
    periods: Vec<timetable_periods::Model>,
    sections: HashMap<u64, SectionName>,
    lessons: Vec<Lesson>,
}

impl Week {
    async fn load(db: &SchoolDb, year: u64, (from, to): Days, which: SimpleExpr) -> Res<Self> {
        let sections = all_sections(db).await?.into_iter();
        Ok(Self {
            calendar: Calendar::load(db, from, to).await?,
            periods: all_periods(db).await?,
            sections: sections.map(|s| (s.section_id, s)).collect(),
            lessons: lessons(db, year, which).await?,
        })
    }

    /// The lessons of a day, by period, without the classes that have no school.
    fn on(&self, on: NaiveDate) -> impl Iterator<Item = &Lesson> {
        let weekday = on.weekday().number_from_monday() as u8;
        let of_day = self.lessons.iter().filter(move |l| l.weekday == weekday);
        of_day.filter(move |l| {
            let class = self.sections.get(&l.section_id).map(|s| s.class_id);
            self.calendar.closed(on, class).is_none()
        })
    }

    fn half(&self, period: u64) -> Half {
        let period = self.periods.iter().find(|p| p.id == period);
        period.map_or(Half::First, |p| half_of(p.starts_at, &self.periods))
    }
}

/// A teacher of the school, also one who has left.
struct Teacher {
    /// Of `teachers`
    id: u64,
    name: String,
    work: Option<staff_members::Model>,
}

/// Everything about some days that says who has to be replaced and by whom.
struct Plan {
    week: Week,
    /// By user ID
    teachers: HashMap<u64, Teacher>,
    leave: HashMap<(u64, NaiveDate), LeaveDay>,
    absent: HashSet<(u64, NaiveDate)>,
    /// Those who can take a lesson now, by name: with the role and an open login
    open: Vec<LessonTeacher>,
    rows: Vec<Substitute>,
}

async fn open_teachers(db: &SchoolDb) -> Res<Vec<LessonTeacher>> {
    use {user_roles::Column as R, users::Column as U};
    let q = roles_now(db).filter(R::Role.eq(Role::Teacher));
    let ids = db.all(q).await?.into_iter().map(|r| r.user_id);
    let q = users::Entity::find()
        .filter(U::Id.is_in(ids))
        .filter(U::IsActive.eq(true))
        .order_by_asc(U::Name)
        .order_by_asc(U::Id);
    let open = db.all(q).await?.into_iter().map(|u| LessonTeacher {
        user_id: u.id,
        name: u.name,
    });
    Ok(open.collect())
}

async fn rows_on(db: &SchoolDb, (from, to): Days) -> Res<Vec<Substitute>> {
    let q = lesson_substitutes::Entity::find()
        .filter(S::OnDate.between(from, to))
        .order_by_asc(S::OnDate)
        .order_by_asc(S::Id);
    Ok(db.all(q).await?)
}

impl Plan {
    async fn load(db: &SchoolDb, year: u64, days: Days) -> Res<Self> {
        use staff_attendance::Column as A;
        let all = db.all(teachers::Entity::find()).await?;
        let ids = || all.iter().map(|t| t.user_id);
        let q = staff_members::Entity::find().filter(staff_members::Column::UserId.is_in(ids()));
        let work = db.all(q).await?.into_iter();
        let mut work: HashMap<_, _> = work.map(|m| (m.user_id, m)).collect();
        let q = users::Entity::find().filter(users::Column::Id.is_in(ids()));
        let names = db.all(q).await?.into_iter();
        let mut names: HashMap<_, _> = names.map(|u| (u.id, u.name)).collect();
        let teachers = all.iter().map(|t| {
            let teacher = Teacher {
                id: t.id,
                name: names.remove(&t.user_id).unwrap_or_default(),
                work: work.remove(&t.user_id),
            };
            (t.user_id, teacher)
        });
        // LEAVE is a mark from the time when the school had no staff leave here
        let q = staff_attendance::Entity::find()
            .filter(A::OnDate.between(days.0, days.1))
            .filter(A::Status.is_in([Mark::Absent, Mark::Leave]));
        let absent = db.all(q).await?.into_iter();
        let mut rows = rows_on(db, days).await?;
        rows.retain(|r| r.academic_year_id == year);
        Ok(Self {
            teachers: teachers.collect(),
            week: Week::load(db, year, days, Expr::value(true)).await?,
            leave: leave_on(db, days.0, days.1).await?,
            absent: absent.map(|m| (m.user_id, m.on_date)).collect(),
            open: open_teachers(db).await?,
            rows,
        })
    }

    /// Not here in this period: marked absent, on approved leave, or does not work here on this day.
    /// So the lessons of somebody who has left can be taken until the timetable has a new teacher.
    fn away(&self, user: u64, on: NaiveDate, period: u64) -> bool {
        let work = self.teachers.get(&user).and_then(|t| t.work.as_ref());
        let leave = self.leave.get(&(user, on));
        work.is_none_or(|w| !works_on(w, on))
            || self.absent.contains(&(user, on))
            || leave.is_some_and(|l| l.half.is_none_or(|half| half == self.week.half(period)))
    }

    /// Has a lesson of their own then.
    fn teaches(&self, user: u64, on: NaiveDate, period: u64) -> bool {
        let mut own = self.week.on(on).filter(|l| l.user_id == Some(user));
        own.any(|l| l.period_id == period)
    }

    fn user_of(&self, teacher: u64) -> Option<u64> {
        let mut all = self.teachers.iter();
        all.find(|(_, t)| t.id == teacher).map(|(user, _)| *user)
    }

    fn name(&self, user: u64) -> &str {
        self.teachers.get(&user).map_or("", |t| &t.name)
    }

    /// The lesson of a row, as long as it still needs somebody and who takes it still can.
    fn needed(&self, row: &Substitute) -> Option<&Lesson> {
        let (absent, takes) = (
            self.user_of(row.absent_teacher_id)?,
            self.user_of(row.teacher_id)?,
        );
        let (on, period) = (row.on_date, row.period_id);
        let mut all = self.week.on(on);
        let lesson = all.find(|l| l.section_id == row.section_id && l.period_id == period)?;
        // What was, stays: who took a lesson last week can be blocked by now
        let can = on < today_in_india() || self.open.iter().any(|t| t.user_id == takes);
        let still = can
            && lesson.user_id == Some(absent)
            && self.away(absent, on, period)
            && !self.away(takes, on, period)
            && !self.teaches(takes, on, period);
        still.then_some(lesson)
    }

    /// Who takes this lesson, by user ID.
    fn taken_by(&self, on: NaiveDate, l: &Lesson) -> Option<u64> {
        let row = self.rows.iter().find(|r| {
            (r.on_date, r.section_id, r.period_id) == (on, l.section_id, l.period_id)
                && self.needed(r).is_some()
        });
        self.user_of(row?.teacher_id)
    }

    /// Rows that are not needed any more. `who`: only those that name one of these people, whom the
    /// caller holds.
    fn stale(&self, who: Option<&[u64]>) -> Vec<Substitute> {
        let names = |r: &Substitute| {
            let both = [r.absent_teacher_id, r.teacher_id].map(|t| self.user_of(t));
            who.is_none_or(|who| both.iter().flatten().any(|user| who.contains(user)))
        };
        let stale = self.rows.iter();
        let stale = stale.filter(|r| names(r) && self.needed(r).is_none());
        stale.cloned().collect()
    }

    /// The message to who takes a lesson, or does not have to any more.
    fn message(&self, row: &Substitute, by: u64, takes: bool) -> Option<About> {
        let to = self.user_of(row.teacher_id)?;
        let day = row.on_date.format("%d/%m/%Y");
        let section = self.week.sections.get(&row.section_id)?;
        let period = self.week.periods.iter().find(|p| p.id == row.period_id)?;
        let place = format!("{}-{}", section.class_name, section.section_name);
        let (from, until) = (clock(period.starts_at), clock(period.ends_at));
        let time = format!("{} ({from}–{until})", period.name);
        let (title, body) = match takes {
            true => {
                let mut all = self.week.lessons.iter();
                let weekday = row.on_date.weekday().number_from_monday() as u8;
                let lesson = all.find(|l| {
                    (l.weekday, l.section_id, l.period_id)
                        == (weekday, row.section_id, row.period_id)
                })?;
                let subject = &lesson.subject;
                let subject_hi = lesson.subject_hi.as_ref().unwrap_or(subject);
                let absent = self.name(self.user_of(row.absent_teacher_id)?);
                (
                    format!("Extra lesson on {day} / {day} को एक और पीरियड"),
                    format!(
                        "{day} को {absent} की जगह आपको पढ़ाना है: कक्षा {place}, {subject_hi}, पीरियड {time}।\n\n\
                         Please take a lesson for {absent} on {day}: class {place}, {subject}, period {time}."
                    ),
                )
            }
            false => (
                format!("Extra lesson not needed on {day} / {day} का पीरियड अब नहीं लेना है"),
                format!(
                    "{day} को यह पीरियड अब आपको नहीं लेना है: कक्षा {place}, पीरियड {time}।\n\n\
                     You do not have to take this lesson on {day} any more: class {place}, period {time}."
                ),
            ),
        };
        Some(About {
            kind: "substitute",
            title,
            body,
            student: None,
            by: Some(by),
            to: vec![to],
        })
    }

    /// Removes these rows and tells who does not have to come. Their logins are held.
    async fn take_back(&self, db: &SchoolDb, by: u64, rows: &[Substitute]) -> Res<()> {
        let ids = rows.iter().map(|r| r.id);
        db.delete(lesson_substitutes::Entity::delete_many().filter(S::Id.is_in(ids)))
            .await?;
        let told = rows.iter().filter_map(|r| self.message(r, by, false));
        tell(db, told.collect()).await
    }
}

async fn both_on(db: &SchoolDb) -> Res<bool> {
    let modules = Modules::load(db).await?;
    Ok(modules.on(Module::StaffLeave) && modules.on(Module::Timetable))
}

// ── For the leave, the attendance and the timetable ─────────────────────────

/// The logins of those who take a lesson on these days, for `share_users`: whoever calls `tidy` after
/// other writes holds them before the first one.
pub(crate) async fn covering(db: &SchoolDb, days: Days) -> Res<Vec<u64>> {
    let rows = rows_on(db, days).await?;
    let q = teachers::Entity::find()
        .filter(teachers::Column::Id.is_in(rows.iter().map(|r| r.teacher_id)));
    Ok(db.all(q).await?.into_iter().map(|t| t.user_id).collect())
}

/// For a change of one login that `tidy` follows. The person is held. Holds the login, the own one and
/// those of everybody who takes a lesson, all at once, before the first row that names one of them.
pub(crate) async fn hold_covering(a: &Auth, user: u64) -> Res<()> {
    let covering = covering(&a.db, from_today()).await?;
    if !covering.is_empty() {
        let all = covering.into_iter().chain([user, a.user.id]);
        lock_users(&a.db, all.collect()).await?;
    }
    Ok(())
}

/// Takes back what is not needed any more from today on, and tells those who were to come. Call it
/// after a change of leave, of the marks of a day, of a last working day, of the roles or the login of
/// somebody who works here, of the calendar or of the timetable. `who`: only what concerns this one
/// person. The caller holds that person, or all, or the year alone.
pub(crate) async fn tidy(a: &Auth, days: Days, who: Option<u64>) -> Res<()> {
    let db = &a.db;
    let days = (std::cmp::max(days.0, today_in_india()), days.1);
    // While a module is off nothing says who is away, and the rows stay
    if days.0 > days.1 || rows_on(db, days).await?.is_empty() || !both_on(db).await? {
        return Ok(());
    }
    let plan = Plan::load(db, current_year(db).await?.id, days).await?;
    let stale = plan.stale(who.as_ref().map(std::slice::from_ref));
    if stale.is_empty() {
        return Ok(());
    }
    let to = stale.iter().filter_map(|r| plan.user_of(r.teacher_id));
    share_users(db, to.chain([a.user.id])).await?;
    plan.take_back(db, a.user.id, &stale).await
}

/// How many lessons a person has on the days of a leave. Nothing without the timetable.
pub(crate) async fn lessons_of(db: &SchoolDb, year: u64, taken: &Taken) -> Res<Option<u64>> {
    if !Modules::load(db).await?.on(Module::Timetable) {
        return Ok(None);
    }
    let leave = &taken.leave;
    let own = users::Column::Id.eq(leave.user_id);
    let week = Week::load(db, year, (leave.from_date, leave.to_date), own).await?;
    let missed = |l: &&Lesson| leave.half.is_none_or(|half| half == week.half(l.period_id));
    let days = taken.days.iter();
    let n = days.map(|(day, _)| week.on(*day).filter(missed).count() as u64);
    Ok(Some(n.sum()))
}

/// A lesson I take for somebody else on one day
#[derive(Serialize, ToSchema)]
pub struct Covering {
    pub on: NaiveDate,
    pub period_id: u64,
    pub section_id: u64,
    pub class_name: String,
    pub section_name: String,
    pub subject_id: u64,
    pub subject: String,
    pub subject_hi: Option<String>,
    pub room: Option<String>,
    /// Who is away
    pub teacher: String,
}

/// What this person takes for others in the next 7 days, and writes into these lessons of a week who
/// takes them instead.
pub(crate) async fn next_days(
    db: &SchoolDb,
    year: u64,
    user: u64,
    lessons: &mut [Lesson],
) -> Res<Vec<Covering>> {
    let today = today_in_india();
    let days = (today, today + TimeDelta::days(SHOWN_AHEAD));
    if rows_on(db, days).await?.is_empty() || !both_on(db).await? {
        return Ok(vec![]);
    }
    let plan = Plan::load(db, year, days).await?;
    let mut mine = vec![];
    for row in &plan.rows {
        let (Some(l), Some(takes)) = (plan.needed(row), plan.user_of(row.teacher_id)) else {
            continue;
        };
        let same = |o: &&mut Lesson| {
            (o.weekday, o.section_id, o.period_id) == (l.weekday, l.section_id, l.period_id)
        };
        if let Some(shown) = lessons.iter_mut().find(same) {
            shown.covered_by = Some(plan.name(takes).into());
        }
        if takes == user {
            mine.push(Covering {
                on: row.on_date,
                period_id: l.period_id,
                section_id: l.section_id,
                class_name: l.class_name.clone(),
                section_name: l.section_name.clone(),
                subject_id: l.subject_id,
                subject: l.subject.clone(),
                subject_hi: l.subject_hi.clone(),
                room: l.room.clone(),
                teacher: l.teacher.clone().unwrap_or_default(),
            });
        }
    }
    let starts = |c: &Covering| {
        let period = plan.week.periods.iter().find(|p| p.id == c.period_id);
        (c.on, period.map(|p| p.starts_at))
    };
    mine.sort_by_key(starts);
    Ok(mine)
}

// ── The office chooses ──────────────────────────────────────────────────────

#[derive(Serialize, ToSchema)]
pub struct LessonTeacher {
    pub user_id: u64,
    pub name: String,
}

/// Somebody who can take a lesson: here on this day, without a lesson then, and not taking another
#[derive(Serialize, ToSchema)]
pub struct FreeTeacher {
    pub user_id: u64,
    pub name: String,
    /// Named for this subject in some section this year
    pub teaches_subject: bool,
    /// Teaches in this section, or is its class teacher
    pub teaches_section: bool,
    /// Lessons on this day, with those taken for others
    pub lessons: u64,
}

#[derive(Serialize, ToSchema)]
pub struct LessonToCover {
    pub period_id: u64,
    pub section_id: u64,
    pub class_name: String,
    pub section_name: String,
    pub subject_id: u64,
    pub subject: String,
    pub subject_hi: Option<String>,
    pub room: Option<String>,
    /// Who is away
    pub absent: LessonTeacher,
    /// Who takes it. Empty: nobody yet
    pub covered_by: Option<LessonTeacher>,
    /// The best first: teaches the subject, then the section, then has the fewest lessons. Empty when
    /// `may_change` is false
    pub free: Vec<FreeTeacher>,
}

#[derive(Serialize, ToSchema)]
pub struct SubstituteDay {
    /// In India
    pub today: NaiveDate,
    pub on: NaiveDate,
    /// The last day for which somebody can be chosen, or today when that is over
    pub last_day: NaiveDate,
    /// The person asking may choose for this day
    pub may_change: bool,
    /// No class has school on this day
    pub closed: Option<Closed>,
    /// By time
    pub periods: Vec<Period>,
    /// Lessons of teachers who are away, by the time of the period
    pub lessons: Vec<LessonToCover>,
}

/// What speaks for each who can be chosen.
struct Choices {
    /// Of the year: teacher, section, and the subject or nothing for the class teacher
    named: Vec<(u64, u64, Option<u64>)>,
}

impl Choices {
    async fn load(db: &SchoolDb, year: u64) -> Res<Self> {
        use teacher_assignments::Column as Ta;
        let q = teacher_assignments::Entity::find().filter(Ta::AcademicYearId.eq(year));
        let named = db.all(q).await?.into_iter();
        Ok(Self {
            named: named
                .map(|n| (n.teacher_id, n.section_id, n.subject_id))
                .collect(),
        })
    }

    fn free(&self, plan: &Plan, on: NaiveDate, l: &Lesson) -> Vec<FreeTeacher> {
        let (period, mut taking) = (l.period_id, HashMap::<u64, Vec<u64>>::new());
        for row in plan.rows.iter().filter(|r| r.on_date == on) {
            if let (Some(_), Some(user)) = (plan.needed(row), plan.user_of(row.teacher_id)) {
                taking.entry(user).or_default().push(row.period_id);
            }
        }
        let can = |t: &&LessonTeacher| {
            let user = t.user_id;
            let takes = taking.get(&user).is_some_and(|all| all.contains(&period));
            !takes && !plan.away(user, on, period) && !plan.teaches(user, on, period)
        };
        let free = plan.open.iter().filter(can).map(|t| {
            let id = plan.teachers.get(&t.user_id).map(|t| t.id);
            let own = || self.named.iter().filter(|n| Some(n.0) == id);
            let lessons = plan.week.on(on).filter(|l| l.user_id == Some(t.user_id));
            FreeTeacher {
                user_id: t.user_id,
                name: t.name.clone(),
                teaches_subject: own().any(|n| n.2 == Some(l.subject_id)),
                teaches_section: own().any(|n| n.1 == l.section_id),
                lessons: (lessons.count() + taking.get(&t.user_id).map_or(0, Vec::len)) as u64,
            }
        });
        let mut free: Vec<FreeTeacher> = free.collect();
        // Those who are alike stay by name
        free.sort_by_key(|t| (!t.teaches_subject, !t.teaches_section, t.lessons));
        free
    }
}

/// A day of the current year that is not too far ahead.
fn check_day(on: NaiveDate, year: &academic_years::Model) -> Res<()> {
    if on > from_today().1 {
        return Err(bad("day_too_far"));
    }
    match (year.starts_on..=year.ends_on).contains(&on) {
        true => Ok(()),
        false => Err(bad("day_outside_year")),
    }
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct SubstitutesQuery {
    /// At most 60 days ahead. A day of no school year has no lessons. Empty: today, in India
    on: Option<NaiveDate>,
}

/// The lessons of a day whose teacher is away, who takes them, and who could
#[utoipa::path(get, path = "/substitutes", tag = "substitutes", params(SubstitutesQuery),
    responses((status = 200, body = SubstituteDay), (status = 422, body = ApiError)))]
pub async fn lessons_to_cover(
    a: Auth,
    Query(q): Query<SubstitutesQuery>,
) -> Res<Json<SubstituteDay>> {
    let db = &a.db;
    let (today, latest) = from_today();
    let on = q.on.unwrap_or(today);
    if on > latest {
        return Err(bad("day_too_far"));
    }
    let last_day = std::cmp::min(latest, current_year(db).await?.ends_on);
    let last_day = std::cmp::max(last_day, today);
    // Between two years, or before the first one
    let Some(year) = year_on(db, on).await? else {
        let periods = all_periods(db).await?.into_iter();
        return Ok(Json(SubstituteDay {
            today,
            on,
            last_day,
            may_change: false,
            closed: None,
            periods: periods.map(Period::from).collect(),
            lessons: vec![],
        }));
    };
    let plan = Plan::load(db, year.id, (on, on)).await?;
    let chooses = a.rights.has(Permission::ChangeTimetable);
    let may_change = chooses && on >= today && year.is_current;
    let choices = Choices::load(db, year.id).await?;
    let open = plan.week.on(on).filter_map(|l| {
        let absent = l.user_id?;
        plan.away(absent, on, l.period_id).then_some((l, absent))
    });
    let teacher = |user_id: u64| LessonTeacher {
        user_id,
        name: plan.name(user_id).into(),
    };
    let lessons = open.map(|(l, absent)| LessonToCover {
        period_id: l.period_id,
        section_id: l.section_id,
        class_name: l.class_name.clone(),
        section_name: l.section_name.clone(),
        subject_id: l.subject_id,
        subject: l.subject.clone(),
        subject_hi: l.subject_hi.clone(),
        room: l.room.clone(),
        absent: teacher(absent),
        covered_by: plan.taken_by(on, l).map(teacher),
        free: match may_change {
            true => choices.free(&plan, on, l),
            false => vec![],
        },
    });
    Ok(Json(SubstituteDay {
        today,
        on,
        last_day,
        may_change,
        closed: plan.week.calendar.all_closed(on).cloned(),
        lessons: lessons.collect(),
        periods: plan
            .week
            .periods
            .iter()
            .cloned()
            .map(Period::from)
            .collect(),
    }))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SetSubstitute {
    /// From today on, at most 60 days ahead
    on: NaiveDate,
    section_id: u64,
    period_id: u64,
    /// One of `free` for this lesson. Empty: nobody any more
    user_id: Option<u64>,
}

/// Choose who takes one lesson of a teacher who is away. They get a message, and who took it before
///
/// 422 `teacher_not_free`: away, teaching or taking another lesson at that time.
#[utoipa::path(put, path = "/substitutes", tag = "substitutes",
    responses((status = 204), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn set_substitute(a: Auth, Json(b): Json<SetSubstitute>) -> Res<StatusCode> {
    let db = &a.db;
    // Nobody changes the timetable meanwhile
    let year = shared_year(db).await?;
    check_day(b.on, &year)?;
    if b.on < today_in_india() {
        return Err(bad("date_past"));
    }
    let find = |plan: &Plan| {
        let mut all = plan.week.on(b.on);
        let lesson = all.find(|l| (l.section_id, l.period_id) == (b.section_id, b.period_id));
        let lesson = lesson.cloned().ok_or(NOT_FOUND)?;
        Ok::<_, ApiError>((lesson.user_id.ok_or(NOT_FOUND)?, lesson))
    };
    let days = (b.on, b.on);
    let (absent, _) = find(&Plan::load(db, year.id, days).await?)?;
    // Two who choose for the same lesson or the same teacher take turns, and so does whoever changes
    // the leave of one of them. Then once more, as it is now
    let who: Vec<u64> = b.user_id.into_iter().chain([absent]).collect();
    held_staff(db, &who).await?;
    let plan = Plan::load(db, year.id, days).await?;
    let (_, lesson) = find(&plan)?;
    if !plan.away(absent, b.on, b.period_id) {
        return Err(bad("teacher_is_here"));
    }
    let before = plan.taken_by(b.on, &lesson);
    // Twice is no mistake
    if before == b.user_id {
        return Ok(StatusCode::NO_CONTENT);
    }
    let mut chosen = None;
    if let Some(user) = b.user_id {
        let free = Choices::load(db, year.id).await?.free(&plan, b.on, &lesson);
        let teacher = plan.teachers.get(&user);
        let teacher = teacher.filter(|_| free.iter().any(|t| t.user_id == user));
        chosen = Some(teacher.ok_or(bad("teacher_not_free"))?.id);
    }

    // Also what stands in the way and is not needed any more
    let mut gone = plan.stale(Some(&who));
    let here = |r: &&Substitute| (r.section_id, r.period_id) == (b.section_id, b.period_id);
    gone.extend(plan.rows.iter().filter(here).cloned());
    gone.sort_by_key(|r| r.id);
    gone.dedup_by_key(|r| r.id);
    let told = gone.iter().filter_map(|r| plan.user_of(r.teacher_id));
    let told: BTreeSet<u64> = told.chain(b.user_id).chain([a.user.id]).collect();
    share_users(db, told).await?;
    plan.take_back(db, a.user.id, &gone).await?;
    if let Some(teacher) = chosen {
        let row = Substitute {
            id: 0,
            school_id: db.school_id(),
            on_date: b.on,
            academic_year_id: year.id,
            section_id: b.section_id,
            period_id: b.period_id,
            absent_teacher_id: plan.teachers[&absent].id,
            teacher_id: teacher,
            created_by: a.user.id,
        };
        let message = plan.message(&row, a.user.id, true);
        let new = lesson_substitutes::ActiveModel {
            id: NotSet,
            ..row.clone().into()
        };
        db.insert(new).await?;
        tell(db, message.into_iter().collect()).await?;
    }
    let period = plan.week.periods.iter().find(|p| p.id == b.period_id);
    let data = |takes: Option<u64>| {
        Some(
            json!({ "date": b.on, "section": format!("{}-{}", lesson.class_name, lesson.section_name),
            "period": period.map(|p| &p.name), "teacher": plan.name(absent),
            "taken_by": takes.map(|user| plan.name(user)) }),
        )
    };
    let (before, after) = (data(before), data(b.user_id));
    let (action, entity) = ("substitute_set", "section");
    let id = Some(b.section_id);
    db.audit(&a.actor, action, entity, id, before, after)
        .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_middle_of_the_day_parts_the_periods() {
        let time = |s: &str| NaiveTime::parse_from_str(s, "%H:%M").unwrap();
        let period = |from: &str, to: &str| timetable_periods::Model {
            id: 0,
            school_id: 1,
            name: "x".into(),
            starts_at: time(from),
            ends_at: time(to),
            is_break: false,
        };
        // The middle is at 11:00
        let all = [
            period("10:20", "11:00"),
            period("08:00", "08:40"),
            period("11:00", "11:40"),
            period("13:20", "14:00"),
        ];
        for (from, half) in [
            ("08:00", Half::First),
            ("10:20", Half::First),
            ("11:00", Half::Second),
            ("13:20", Half::Second),
        ] {
            assert_eq!(half_of(time(from), &all), half, "{from}");
        }
    }
}
