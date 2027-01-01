//! The timetable: the periods of the day, the same for every section and year, and the lessons of
//! each section in a week. The teacher of a lesson is always named for this subject in this section
//! and year in the school set-up (`teacher_assignments`): `save_section` refuses anybody else, and
//! `fit_teachers` keeps it so when the set-up changes. The timetable itself gives no rights.

use crate::{
    auth::{Auth, my_students},
    calendar::{Calendar, Closed},
    class_subjects, crypto,
    db::SchoolDb,
    error::*,
    models::*,
    people::{active_enrolled, current_year},
    rights::Permission,
    setup::{locked_year, name_of},
    staff::{roles_now, roles_today, who_left},
    substitutes::{self, Covering},
    superadmin::today_in_india,
};
use axum::{
    Json,
    extract::{Path, Query},
    http::StatusCode,
};
use chrono::{NaiveDate, NaiveTime};
use sea_orm::{
    sea_query::{Expr, SimpleExpr},
    *,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use teacher_assignments::Column as Ta;
use timetable_entries::Column as T;
use timetable_periods::Column as P;
use utoipa::{IntoParams, ToSchema};

const PERIODS_MAX: usize = 20;
/// Every period on every day
const LESSONS_MAX: usize = 140;
/// Letters
const PERIOD_NAME_MAX: usize = 30;
const ROOM_MAX: usize = 20;

/// Stands for what was looked at. Whoever saves sends it back, and is refused when somebody else
/// changed it in the meantime.
pub(crate) fn version_of(what: &impl Serialize) -> String {
    let text = serde_json::to_string(what).expect("plain numbers and texts");
    crypto::sha256(&text)[..16].to_string()
}

fn changed_meanwhile() -> ApiError {
    err(StatusCode::CONFLICT, "timetable_changed")
}

// ── What every page shows ───────────────────────────────────────────────────

#[derive(Serialize, ToSchema)]
pub struct Period {
    pub id: u64,
    pub name: String,
    /// Such as 08:30
    pub starts_at: String,
    pub ends_at: String,
    /// Nobody has a lesson then
    pub is_break: bool,
}

impl From<timetable_periods::Model> for Period {
    fn from(p: timetable_periods::Model) -> Self {
        Period {
            id: p.id,
            name: p.name,
            starts_at: clock(p.starts_at),
            ends_at: clock(p.ends_at),
            is_break: p.is_break,
        }
    }
}

pub(crate) fn clock(time: NaiveTime) -> String {
    time.format("%H:%M").to_string()
}

#[derive(Clone, PartialEq, Serialize, FromQueryResult, ToSchema)]
pub struct Lesson {
    /// 1 for Monday, 7 for Sunday
    pub weekday: u8,
    pub period_id: u64,
    pub section_id: u64,
    pub class_name: String,
    pub section_name: String,
    pub subject_id: u64,
    pub subject: String,
    pub subject_hi: Option<String>,
    /// The teacher. Families get only the name
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user_id: Option<u64>,
    /// Empty: nobody teaches it yet
    pub teacher: Option<String>,
    pub room: Option<String>,
    /// Only in the own timetable of who works here: in the next 7 days this person takes it instead
    #[sea_orm(skip)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub covered_by: Option<String>,
}

pub(crate) async fn all_periods(db: &SchoolDb) -> Res<Vec<timetable_periods::Model>> {
    let q = timetable_periods::Entity::find()
        .order_by_asc(P::StartsAt)
        .order_by_asc(P::Id);
    Ok(db.all(q).await?)
}

pub(crate) async fn shown_periods(db: &SchoolDb) -> Res<Vec<Period>> {
    let all = all_periods(db).await?.into_iter();
    Ok(all.map(Period::from).collect())
}

/// Weekday, period, subject, teacher and room, as they are stored
type Stored = (u8, u64, u64, Option<u64>, Option<String>);

/// The year belongs to it: a page that was open while a new year began is out of date.
fn week_version(year: u64, mut lessons: Vec<Stored>) -> String {
    lessons.sort();
    version_of(&(year, lessons))
}

async fn stored_week(db: &SchoolDb, year: u64, section: u64) -> Res<Vec<Stored>> {
    let q = timetable_entries::Entity::find()
        .filter(T::AcademicYearId.eq(year))
        .filter(T::SectionId.eq(section));
    let rows = db.all(q).await?.into_iter();
    let stored =
        |l: timetable_entries::Model| (l.weekday, l.period_id, l.subject_id, l.teacher_id, l.room);
    Ok(rows.map(stored).collect())
}

/// The weekdays a page shows: those of the calendar, and any other on which somebody has a lesson.
async fn weekdays(
    db: &SchoolDb,
    calendar: &Calendar,
    year: &academic_years::Model,
) -> Res<Vec<u8>> {
    #[derive(FromQueryResult)]
    struct Day {
        weekday: u8,
    }
    let q = timetable_entries::Entity::find()
        .filter(T::AcademicYearId.eq(year.id))
        .select_only()
        .column(T::Weekday)
        .group_by(T::Weekday);
    let mut days: BTreeSet<u8> = calendar.weekdays(year).into_iter().collect();
    days.extend(db.rows::<_, Day>(q).await?.into_iter().map(|d| d.weekday));
    Ok(days.into_iter().collect())
}

fn teacher_of_lesson() -> RelationDef {
    use teachers::Column as Te;
    timetable_entries::Entity::belongs_to(teachers::Entity)
        .from((T::SchoolId, T::TeacherId))
        .to((Te::SchoolId, Te::Id))
        .into()
}

fn user_of_teacher() -> RelationDef {
    use {teachers::Column as Te, users::Column as U};
    teachers::Entity::belongs_to(users::Entity)
        .from((Te::SchoolId, Te::UserId))
        .to((U::SchoolId, U::Id))
        .into()
}

pub(crate) fn class_of_section() -> RelationDef {
    use {classes::Column as Cl, sections::Column as Se};
    sections::Entity::belongs_to(classes::Entity)
        .from((Se::SchoolId, Se::ClassId))
        .to((Cl::SchoolId, Cl::Id))
        .into()
}

/// These lessons of a year with every name, by weekday, then the time of the period. Every join
/// carries `school_id`.
pub(crate) async fn lessons(db: &SchoolDb, year: u64, which: SimpleExpr) -> Res<Vec<Lesson>> {
    use {classes::Column as Cl, sections::Column as Se, subjects::Column as Su};
    let period: RelationDef = timetable_entries::Entity::belongs_to(timetable_periods::Entity)
        .from((T::SchoolId, T::PeriodId))
        .to((P::SchoolId, P::Id))
        .into();
    let section: RelationDef = timetable_entries::Entity::belongs_to(sections::Entity)
        .from((T::SchoolId, T::SectionId))
        .to((Se::SchoolId, Se::Id))
        .into();
    let subject: RelationDef = timetable_entries::Entity::belongs_to(subjects::Entity)
        .from((T::SchoolId, T::SubjectId))
        .to((Su::SchoolId, Su::Id))
        .into();
    let q = timetable_entries::Entity::find()
        .filter(T::AcademicYearId.eq(year))
        .filter(which)
        .join(JoinType::InnerJoin, period)
        .join(JoinType::InnerJoin, section)
        .join(JoinType::InnerJoin, class_of_section())
        .join(JoinType::InnerJoin, subject)
        .join(JoinType::LeftJoin, teacher_of_lesson())
        .join(JoinType::LeftJoin, user_of_teacher())
        .select_only()
        .columns([T::Weekday, T::PeriodId, T::SectionId, T::SubjectId, T::Room])
        .column_as(Cl::Name, "class_name")
        .column_as(Se::Name, "section_name")
        .column_as(Su::Name, "subject")
        .column_as(Su::NameHi, "subject_hi")
        .column_as(users::Column::Id, "user_id")
        .column_as(users::Column::Name, "teacher")
        .order_by_asc(T::Weekday)
        .order_by_asc(P::StartsAt)
        .order_by_asc(T::PeriodId)
        .order_by_asc(T::SectionId);
    Ok(db.rows(q).await?)
}

#[derive(Clone, Serialize, FromQueryResult, ToSchema)]
pub struct SectionName {
    pub section_id: u64,
    #[serde(skip)]
    pub class_id: u64,
    pub class_name: String,
    pub section_name: String,
}

impl SectionName {
    /// Such as 5-A.
    pub(crate) fn label(&self) -> String {
        format!("{}-{}", self.class_name, self.section_name)
    }
}

/// Every section, in the order of the classes.
pub(crate) async fn all_sections(db: &SchoolDb) -> Res<Vec<SectionName>> {
    use {classes::Column as Cl, sections::Column as Se};
    let q = sections::Entity::find()
        .join(JoinType::InnerJoin, class_of_section())
        .select_only()
        .column_as(Se::Id, "section_id")
        .column(Se::ClassId)
        .column_as(Cl::Name, "class_name")
        .column_as(Se::Name, "section_name")
        .order_by_asc(Cl::SortOrder)
        .order_by_asc(Cl::Id)
        .order_by_asc(Se::Name);
    Ok(db.rows(q).await?)
}

pub(crate) async fn section_named(db: &SchoolDb, id: u64) -> Res<SectionName> {
    let mut all = all_sections(db).await?.into_iter();
    all.find(|s| s.section_id == id).ok_or(NOT_FOUND)
}

/// Somebody who teaches a subject in a section, says the school set-up.
#[derive(FromQueryResult)]
struct Named {
    section_id: u64,
    subject_id: u64,
    teacher_id: u64,
    user_id: u64,
    name: String,
    /// The login is open, and this teacher has not left
    is_active: bool,
}

/// Who teaches which subject in this year, by name. In one section, or in all.
async fn named(db: &SchoolDb, year: u64, section: Option<u64>) -> Res<Vec<Named>> {
    use {teachers::Column as Te, users::Column as U};
    let teacher: RelationDef = teacher_assignments::Entity::belongs_to(teachers::Entity)
        .from((Ta::SchoolId, Ta::TeacherId))
        .to((Te::SchoolId, Te::Id))
        .into();
    let mut q = teacher_assignments::Entity::find()
        .filter(Ta::AcademicYearId.eq(year))
        .filter(Ta::SubjectId.is_not_null());
    if let Some(section) = section {
        q = q.filter(Ta::SectionId.eq(section));
    }
    let q = q
        .join(JoinType::InnerJoin, teacher)
        .join(JoinType::InnerJoin, user_of_teacher())
        .select_only()
        .columns([Ta::SectionId, Ta::SubjectId, Ta::TeacherId])
        .column_as(U::Id, "user_id")
        .column_as(U::Name, "name")
        .column_as(U::IsActive, "is_active")
        .order_by_asc(U::Name)
        .order_by_asc(U::Id);
    let mut rows: Vec<Named> = db.rows(q).await?;
    let left = who_left(db).await?;
    rows.iter_mut()
        .for_each(|n| n.is_active &= !left.contains(&n.user_id));
    Ok(rows)
}

// ── The office looks ────────────────────────────────────────────────────────

#[derive(Serialize, ToSchema)]
pub struct SectionLessons {
    pub section_id: u64,
    pub class_name: String,
    pub section_name: String,
    /// In a week
    pub lessons: u64,
    /// Of these, those that nobody teaches yet
    pub without_teacher: u64,
}

#[derive(Serialize, ToSchema)]
pub struct TeacherLessons {
    pub user_id: u64,
    pub name: String,
    /// In a week
    pub lessons: u64,
}

#[derive(Serialize, ToSchema)]
pub struct TimetableOverview {
    /// By time
    pub periods: Vec<Period>,
    /// To send back with changed periods
    pub periods_version: String,
    /// Weekdays with school, and any other with a lesson. 1 for Monday
    pub days: Vec<u8>,
    /// In the order of the classes
    pub sections: Vec<SectionLessons>,
    /// Who teaches here now and has an open login, and whoever still has lessons, by name
    pub teachers: Vec<TeacherLessons>,
}

/// The periods, and how many lessons each section and each teacher has this year
#[utoipa::path(get, path = "/timetable", tag = "timetable", responses((status = 200, body = TimetableOverview)))]
pub async fn overview(a: Auth) -> Res<Json<TimetableOverview>> {
    use {user_roles::Column as R, users::Column as U};
    let db = &a.db;
    let year = current_year(db).await?;
    let q = timetable_entries::Entity::find().filter(T::AcademicYearId.eq(year.id));
    let (mut in_section, mut of_teacher) = (HashMap::new(), HashMap::new());
    for l in db.all(q).await? {
        let (lessons, without) = in_section.entry(l.section_id).or_insert((0, 0));
        *lessons += 1;
        match l.teacher_id {
            Some(teacher) => *of_teacher.entry(teacher).or_insert(0) += 1,
            None => *without += 1,
        }
    }
    let q = teachers::Entity::find().filter(teachers::Column::Id.is_in(of_teacher.keys().copied()));
    let teachers = db.all(q).await?.into_iter();
    let lessons: HashMap<u64, u64> = teachers.map(|t| (t.user_id, of_teacher[&t.id])).collect();
    let q = roles_now(db).filter(R::Role.eq(Role::Teacher));
    let role: HashSet<u64> = db.all(q).await?.into_iter().map(|r| r.user_id).collect();
    let q = users::Entity::find()
        .filter(U::Id.is_in(role.iter().chain(lessons.keys()).copied()))
        .order_by_asc(U::Name)
        .order_by_asc(U::Id);
    let teachers = db.all(q).await?.into_iter().filter_map(|u| {
        let lessons = lessons.get(&u.id).copied().unwrap_or(0);
        let shown = lessons > 0 || (u.is_active && role.contains(&u.id));
        shown.then_some(TeacherLessons {
            user_id: u.id,
            name: u.name,
            lessons,
        })
    });
    let sections = all_sections(db).await?.into_iter().map(|s| {
        let (lessons, without_teacher) = in_section.get(&s.section_id).copied().unwrap_or((0, 0));
        SectionLessons {
            section_id: s.section_id,
            class_name: s.class_name,
            section_name: s.section_name,
            lessons,
            without_teacher,
        }
    });
    let today = today_in_india();
    let calendar = Calendar::load(db, today, today).await?;
    let periods = shown_periods(db).await?;
    Ok(Json(TimetableOverview {
        periods_version: version_of(&periods),
        periods,
        days: weekdays(db, &calendar, &year).await?,
        sections: sections.collect(),
        teachers: teachers.collect(),
    }))
}

#[derive(Serialize, ToSchema)]
pub struct ChoiceTeacher {
    pub user_id: u64,
    pub name: String,
    /// The login is open, and this teacher has not left. Nobody else is chosen without being asked for
    pub is_active: bool,
}

/// A subject, and who may be chosen for it in this section
#[derive(Serialize, ToSchema)]
pub struct Choice {
    pub subject_id: u64,
    pub subject: String,
    pub subject_hi: Option<String>,
    /// Those named for it in the school set-up, by name
    pub teachers: Vec<ChoiceTeacher>,
}

/// A teacher has a lesson in another section
#[derive(Serialize, ToSchema)]
pub struct Busy {
    pub user_id: u64,
    pub weekday: u8,
    pub period_id: u64,
    pub class_name: String,
    pub section_name: String,
}

#[derive(Serialize, ToSchema)]
pub struct SectionTimetable {
    pub section_id: u64,
    pub class_name: String,
    pub section_name: String,
    /// By time
    pub periods: Vec<Period>,
    /// Weekdays with school, and any other with a lesson. 1 for Monday
    pub days: Vec<u8>,
    /// By weekday, then the time of the period
    pub lessons: Vec<Lesson>,
    /// Every subject of the school, those with a teacher first
    pub choices: Vec<Choice>,
    /// Where the teachers of `choices` teach in other sections
    pub busy: Vec<Busy>,
    /// To send back with the changed week
    pub version: String,
}

/// The week of a section this year, and what can be chosen for it
#[utoipa::path(get, path = "/timetable/sections/{id}", tag = "timetable", params(("id" = u64, Path)),
    responses((status = 200, body = SectionTimetable), (status = 404, body = ApiError)))]
pub async fn of_section(a: Auth, Path(id): Path<u64>) -> Res<Json<SectionTimetable>> {
    let db = &a.db;
    let section = section_named(db, id).await?;
    let year = current_year(db).await?;
    // Before the lessons: when they change in between, it is too old and not too new
    let version = week_version(year.id, stored_week(db, year.id, id).await?);
    let named = named(db, year.id, Some(id)).await?;
    let elsewhere = T::SectionId
        .ne(id)
        .and(teachers::Column::Id.is_in(named.iter().map(|n| n.teacher_id)));
    let busy = lessons(db, year.id, elsewhere).await?;
    let busy = busy.into_iter().filter_map(|l| {
        Some(Busy {
            user_id: l.user_id?,
            weekday: l.weekday,
            period_id: l.period_id,
            class_name: l.class_name,
            section_name: l.section_name,
        })
    });
    let offered = class_subjects::of_sections(db, year.id, Some(id)).await?;
    let q = subjects::Entity::find()
        .filter(subjects::Column::Id.is_in(offered.into_iter().map(|(_, subject)| subject)))
        .order_by_asc(subjects::Column::Name)
        .order_by_asc(subjects::Column::Id);
    let choices = db.all(q).await?.into_iter().map(|s| Choice {
        teachers: named
            .iter()
            .filter(|n| n.subject_id == s.id)
            .map(|n| ChoiceTeacher {
                user_id: n.user_id,
                name: n.name.clone(),
                is_active: n.is_active,
            })
            .collect(),
        subject_id: s.id,
        subject: s.name,
        subject_hi: s.name_hi,
    });
    let mut choices: Vec<Choice> = choices.collect();
    choices.sort_by_key(|c| c.teachers.is_empty());
    let today = today_in_india();
    let calendar = Calendar::load(db, today, today).await?;
    Ok(Json(SectionTimetable {
        section_id: id,
        class_name: section.class_name,
        section_name: section.section_name,
        periods: shown_periods(db).await?,
        days: weekdays(db, &calendar, &year).await?,
        lessons: lessons(db, year.id, T::SectionId.eq(id)).await?,
        choices,
        busy: busy.collect(),
        version,
    }))
}

#[derive(Serialize, ToSchema)]
pub struct TeacherTimetable {
    pub user_id: u64,
    pub name: String,
    /// By time
    pub periods: Vec<Period>,
    /// Weekdays with school, and any other with a lesson. 1 for Monday
    pub days: Vec<u8>,
    /// In every section, by weekday, then the time of the period
    pub lessons: Vec<Lesson>,
}

/// The week of a teacher this year. 404 for anybody who is not in the list of `/timetable`
#[utoipa::path(get, path = "/timetable/teachers/{user_id}", tag = "timetable", params(("user_id" = u64, Path)),
    responses((status = 200, body = TeacherTimetable), (status = 404, body = ApiError)))]
pub async fn of_teacher(a: Auth, Path(user_id): Path<u64>) -> Res<Json<TeacherTimetable>> {
    let db = &a.db;
    let user = db.one(users::Entity::find_by_id(user_id)).await?;
    let user = user.ok_or(NOT_FOUND)?;
    let year = current_year(db).await?;
    let lessons = lessons(db, year.id, users::Column::Id.eq(user_id)).await?;
    let teaches = user.is_active
        && roles_today(db, user_id)
            .await?
            .is_some_and(|r| r.contains(&Role::Teacher));
    if lessons.is_empty() && !teaches {
        return Err(NOT_FOUND);
    }
    let today = today_in_india();
    let calendar = Calendar::load(db, today, today).await?;
    Ok(Json(TeacherTimetable {
        user_id,
        name: user.name,
        periods: shown_periods(db).await?,
        days: weekdays(db, &calendar, &year).await?,
        lessons,
    }))
}

// ── My own ──────────────────────────────────────────────────────────────────

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct MyTimetableQuery {
    /// A child of mine, or myself as a student, by `id`: the week of the section. Empty: my own
    /// lessons as a teacher
    student: Option<u64>,
    /// The whole week of a section where I teach, or of any with SEE_TIMETABLE. Not together with
    /// `student`
    section: Option<u64>,
}

#[derive(Serialize, ToSchema)]
pub struct MyTimetable {
    /// In India
    pub today: NaiveDate,
    /// By time
    pub periods: Vec<Period>,
    /// Weekdays with school, and any other with a lesson. 1 for Monday
    pub days: Vec<u8>,
    /// By weekday, then the time of the period
    pub lessons: Vec<Lesson>,
    /// Without `student` and `section`: what I take for others who are away, in the next 7 days, by
    /// time. The lesson shows here only
    pub covering: Vec<Covering>,
    /// No school today, for this class. For a teacher's own lessons: for the whole school
    pub closed_today: Option<Closed>,
    /// With `student`: the section of the child, or none. Otherwise those where I teach a subject or
    /// am class teacher, which can be asked for, and the one that was asked for
    pub sections: Vec<SectionName>,
}

/// Where this person teaches a subject or is class teacher. Nothing for who is no teacher any more.
async fn my_sections(a: &Auth, year: u64) -> Res<HashSet<u64>> {
    if !a.roles.contains(&Role::Teacher) {
        return Ok(HashSet::new());
    }
    let me = teachers::Entity::find().filter(teachers::Column::UserId.eq(a.user.id));
    let Some(me) = a.db.one(me).await? else {
        return Ok(HashSet::new());
    };
    let q = teacher_assignments::Entity::find()
        .filter(Ta::TeacherId.eq(me.id))
        .filter(Ta::AcademicYearId.eq(year));
    let rows = a.db.all(q).await?.into_iter();
    Ok(rows.map(|r| r.section_id).collect())
}

/// The week of a child of mine, of myself as a student, or of myself as a teacher
#[utoipa::path(get, path = "/me/timetable", tag = "timetable", params(MyTimetableQuery),
    responses((status = 200, body = MyTimetable), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn my_timetable(a: Auth, Query(q): Query<MyTimetableQuery>) -> Res<Json<MyTimetable>> {
    let db = &a.db;
    if q.student.is_some() && q.section.is_some() {
        return Err(bad("not_understood"));
    }
    let year = current_year(db).await?;
    let today = today_in_india();
    let calendar = Calendar::load(db, today, today).await?;
    let mine: HashSet<u64> = match q.student {
        Some(student) => {
            let child = students::Entity::find_by_id(student).filter(my_students(&a).await?);
            let child = db.one(child).await?.ok_or(NOT_FOUND)?;
            let q = active_enrolled(year.id)
                .filter(student_enrollments::Column::StudentId.eq(child.id));
            db.one(q).await?.into_iter().map(|e| e.section_id).collect()
        }
        None => my_sections(&a, year.id).await?,
    };
    let sees_all = a.rights.has(Permission::SeeTimetable);
    if q.section.is_some_and(|s| !sees_all && !mine.contains(&s)) {
        return Err(NOT_FOUND);
    }
    let mut sections = all_sections(db).await?;
    sections.retain(|s| mine.contains(&s.section_id) || Some(s.section_id) == q.section);

    // The one section that is shown whole. A child is in one at most
    let shown = match q.student {
        Some(_) => sections.first(),
        None => sections.iter().find(|s| Some(s.section_id) == q.section),
    };
    if q.section.is_some() && shown.is_none() {
        return Err(NOT_FOUND);
    }
    let teacher = q.student.is_none() && a.roles.contains(&Role::Teacher);
    let mut lessons = match shown {
        Some(s) => lessons(db, year.id, T::SectionId.eq(s.section_id)).await?,
        None if teacher => lessons(db, year.id, users::Column::Id.eq(a.user.id)).await?,
        None => vec![],
    };
    // Families do not see who is away
    let mut covering = vec![];
    if q.student.is_some() {
        lessons.iter_mut().for_each(|l| l.user_id = None);
    } else if teacher || q.section.is_some() {
        covering = substitutes::next_days(db, year.id, a.user.id, &mut lessons).await?;
        covering.retain(|_| q.section.is_none());
    }
    let closed_today = match (shown, q.student) {
        (None, None) => calendar.all_closed(today),
        (shown, _) => calendar.closed(today, shown.map(|s| s.class_id)),
    };
    Ok(Json(MyTimetable {
        today,
        periods: shown_periods(db).await?,
        days: weekdays(db, &calendar, &year).await?,
        lessons,
        covering,
        closed_today: closed_today.cloned(),
        sections,
    }))
}

// ── The periods change ──────────────────────────────────────────────────────

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SavePeriod {
    /// Empty for a new one
    id: Option<u64>,
    /// Up to 30 letters
    name: String,
    /// Such as 08:30
    starts_at: String,
    /// The next one may begin at this time
    ends_at: String,
    is_break: bool,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SavePeriods {
    /// `periods_version` of what was changed. 409 `timetable_changed` when it is not the newest
    version: String,
    /// The whole day, up to 20
    periods: Vec<SavePeriod>,
}

#[derive(Serialize, ToSchema)]
pub struct SavedPeriods {
    /// By time
    pub periods: Vec<Period>,
    pub periods_version: String,
}

/// For the log.
fn logged_periods(all: &[timetable_periods::Model]) -> Value {
    let list = |is_break: bool| -> Vec<String> {
        let of = all.iter().filter(|p| p.is_break == is_break);
        of.map(|p| format!("{} {}-{}", p.name, clock(p.starts_at), clock(p.ends_at)))
            .collect()
    };
    json!({ "periods": list(false), "breaks": list(true) })
}

/// Set the periods of the day. One that is left out is removed. The answer is the new list
#[utoipa::path(put, path = "/timetable/periods", tag = "timetable",
    responses((status = 200, body = SavedPeriods), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn save_periods(a: Auth, Json(b): Json<SavePeriods>) -> Res<Json<SavedPeriods>> {
    let db = &a.db;
    // Whoever changes periods or lessons takes turns
    locked_year(db).await?;
    if b.periods.len() > PERIODS_MAX {
        return Err(bad("too_many_rows"));
    }
    let old = all_periods(db).await?;
    let time = |s: &str| {
        NaiveTime::parse_from_str(s.trim(), "%H:%M").map_err(|_| bad("period_times_wrong"))
    };
    let (mut kept, mut added) = (HashMap::new(), vec![]);
    let (mut wanted, mut unknown) = (vec![], false);
    for p in b.periods {
        let name = name_of(&p.name, PERIOD_NAME_MAX)?;
        let (from, to) = (time(&p.starts_at)?, time(&p.ends_at)?);
        let new = (name, from, to, p.is_break);
        wanted.push(new.clone());
        match p.id {
            Some(id) if !old.iter().any(|o| o.id == id) => unknown = true,
            Some(id) if kept.contains_key(&id) => {
                return Err(err(StatusCode::CONFLICT, "already_exists"));
            }
            Some(id) => {
                kept.insert(id, new);
            }
            None => added.push(new),
        }
    }
    wanted.sort_by_key(|(_, from, to, _)| (*from, *to));
    if wanted.iter().any(|(_, from, to, _)| to <= from)
        || wanted.windows(2).any(|t| t[1].1 < t[0].2)
    {
        return Err(bad("period_times_wrong"));
    }
    let shown = |all: &[timetable_periods::Model]| {
        let periods: Vec<Period> = all.iter().cloned().map(Period::from).collect();
        SavedPeriods {
            periods_version: version_of(&periods),
            periods,
        }
    };
    let there = shown(&old);
    if there.periods_version != b.version {
        // Sent again because the answer was lost: it is saved already
        let same = old
            .iter()
            .map(|p| (p.name.clone(), p.starts_at, p.ends_at, p.is_break));
        if same.eq(wanted) {
            return Ok(Json(there));
        }
        return Err(changed_meanwhile());
    }
    if unknown {
        return Err(NOT_FOUND);
    }
    // Removed, or a break from now on: no lesson of any year may be there
    let no_lessons = old.iter().filter(|o| match kept.get(&o.id) {
        Some((.., is_break)) => *is_break && !o.is_break,
        None => true,
    });
    let q = timetable_entries::Entity::find().filter(T::PeriodId.is_in(no_lessons.map(|o| o.id)));
    if db.one(q.limit(1)).await?.is_some() {
        return Err(err(StatusCode::CONFLICT, "period_has_lessons"));
    }

    let gone = old.iter().map(|o| o.id).filter(|id| !kept.contains_key(id));
    let gone: Vec<u64> = gone.collect();
    // Nobody could see any more who took a lesson then: that comes from the lessons, and no year has one
    // in this period. The log keeps it, with the day, the period and both names
    let q = lesson_substitutes::Entity::delete_many()
        .filter(lesson_substitutes::Column::PeriodId.is_in(gone.iter().copied()));
    db.delete(q).await?;
    let q = timetable_periods::Entity::delete_many().filter(P::Id.is_in(gone));
    db.delete(q).await?;
    for (id, (name, from, to, is_break)) in kept {
        let q = timetable_periods::Entity::update_many()
            .col_expr(P::Name, Expr::value(name))
            .col_expr(P::StartsAt, Expr::value(from))
            .col_expr(P::EndsAt, Expr::value(to))
            .col_expr(P::IsBreak, Expr::value(is_break))
            .filter(P::Id.eq(id));
        db.update(q).await?;
    }
    let added =
        added.into_iter().map(
            |(name, from, to, is_break)| timetable_periods::ActiveModel {
                name: Set(name),
                starts_at: Set(from),
                ends_at: Set(to),
                is_break: Set(is_break),
                ..Default::default()
            },
        );
    db.insert_many(added.collect()).await?;
    // Another time can put a period into the other half of the day
    substitutes::tidy(&a, substitutes::from_today(), None).await?;
    let now = all_periods(db).await?;
    // Saved again as it was is no change
    if now != old {
        let (before, after) = (logged_periods(&old), logged_periods(&now));
        db.audit(
            &a.actor,
            "timetable_periods_changed",
            "timetable",
            None,
            Some(before),
            Some(after),
        )
        .await?;
    }
    a.db.commit().await?;
    Ok(Json(shown(&now)))
}

// ── A section changes ───────────────────────────────────────────────────────

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SaveLesson {
    /// 1 for Monday, 7 for Sunday
    weekday: u8,
    period_id: u64,
    subject_id: u64,
    /// Named for this subject in this section in the school set-up. Empty: nobody teaches it yet
    user_id: Option<u64>,
    /// Up to 20 letters
    room: Option<String>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SaveTimetable {
    /// That of the week that was changed. 409 `timetable_changed` when it is not the newest
    version: String,
    /// The whole week, up to 140
    lessons: Vec<SaveLesson>,
}

/// The teacher already has a lesson in another section at this time
#[derive(Serialize, ToSchema)]
pub struct Clash {
    pub weekday: u8,
    pub period_id: u64,
    pub user_id: u64,
    pub teacher: String,
    /// The other section
    pub class_name: String,
    pub section_name: String,
}

#[derive(Serialize, ToSchema)]
pub struct SavedTimetable {
    /// Empty: it is saved. Otherwise nothing was saved
    pub clashes: Vec<Clash>,
    /// Of the week as it is now
    pub version: String,
}

/// Set the week of a section in the current year. Replaces what was there
#[utoipa::path(put, path = "/timetable/sections/{id}", tag = "timetable", params(("id" = u64, Path)),
    responses((status = 200, body = SavedTimetable), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn save_section(
    a: Auth,
    Path(id): Path<u64>,
    Json(b): Json<SaveTimetable>,
) -> Res<Json<SavedTimetable>> {
    let db = &a.db;
    // Also makes two admins who give lessons to the same teacher take turns
    let year = locked_year(db).await?.id;
    if b.lessons.len() > LESSONS_MAX {
        return Err(bad("too_many_rows"));
    }
    // The section and its subjects are held, so that nobody removes them in this moment
    let held = sections::Entity::find_by_id(id).lock_shared();
    db.one(held).await?.ok_or(NOT_FOUND)?;
    let taught: BTreeSet<u64> = b.lessons.iter().map(|l| l.subject_id).collect();
    let held = subjects::Entity::find()
        .filter(subjects::Column::Id.is_in(taught.iter().copied()))
        .order_by_asc(subjects::Column::Id)
        .lock_shared();
    if db.all(held).await?.len() != taught.len() {
        return Err(NOT_FOUND);
    }
    let periods = all_periods(db).await?;
    let named = named(db, year, Some(id)).await?;
    let offered = class_subjects::of_sections(db, year, Some(id)).await?;
    let mut places = HashMap::new();
    let (mut rows, mut wanted) = (vec![], vec![]);
    for l in b.lessons {
        if !(1..=7).contains(&l.weekday) {
            return Err(bad("not_understood"));
        }
        let period = periods.iter().find(|p| p.id == l.period_id);
        if period.ok_or(NOT_FOUND)?.is_break {
            return Err(bad("period_is_break"));
        }
        if !offered.contains(&(id, l.subject_id)) {
            return Err(bad("not_in_class"));
        }
        let teacher = match l.user_id {
            Some(user) => {
                let fits = |n: &&Named| (n.subject_id, n.user_id) == (l.subject_id, user);
                Some(named.iter().find(fits).ok_or(bad("not_their_subject"))?)
            }
            None => None,
        };
        let room = l.room.map(|r| r.trim().to_string());
        let room = room.filter(|r| !r.is_empty());
        if room.as_ref().is_some_and(|r| r.chars().count() > ROOM_MAX) {
            return Err(bad("too_long"));
        }
        let place = (l.weekday, l.period_id);
        if places.insert(place, l.user_id).is_some() {
            return Err(err(StatusCode::CONFLICT, "already_exists"));
        }
        let teacher = teacher.map(|t| t.teacher_id);
        wanted.push((l.weekday, l.period_id, l.subject_id, teacher, room.clone()));
        rows.push(timetable_entries::ActiveModel {
            academic_year_id: Set(year),
            section_id: Set(id),
            weekday: Set(l.weekday),
            period_id: Set(l.period_id),
            subject_id: Set(l.subject_id),
            teacher_id: Set(teacher),
            room: Set(room),
            ..Default::default()
        });
    }

    let there = week_version(year, stored_week(db, year, id).await?);
    let wanted = week_version(year, wanted);
    // Sent again because the answer was lost, it is as wanted already
    if there != b.version && there != wanted {
        return Err(changed_meanwhile());
    }

    let elsewhere = T::SectionId
        .ne(id)
        .and(teachers::Column::Id.is_in(named.iter().map(|n| n.teacher_id)));
    let elsewhere = lessons(db, year, elsewhere).await?.into_iter();
    let clashes = elsewhere.filter_map(|l| {
        let (user_id, teacher) = (l.user_id?, l.teacher?);
        let here = places.get(&(l.weekday, l.period_id)).copied().flatten();
        (here == Some(user_id)).then_some(Clash {
            weekday: l.weekday,
            period_id: l.period_id,
            user_id,
            teacher,
            class_name: l.class_name,
            section_name: l.section_name,
        })
    });
    let clashes: Vec<Clash> = clashes.collect();
    if !clashes.is_empty() {
        return Ok(Json(SavedTimetable {
            clashes,
            version: there,
        }));
    }

    let before = lessons(db, year, T::SectionId.eq(id)).await?;
    let q = timetable_entries::Entity::delete_many()
        .filter(T::AcademicYearId.eq(year))
        .filter(T::SectionId.eq(id));
    db.delete(q).await?;
    db.insert_many(rows).await?;
    substitutes::tidy(&a, substitutes::from_today(), None).await?;
    let after = lessons(db, year, T::SectionId.eq(id)).await?;
    // Saved again as it was is no change
    if after != before {
        let section = section_named(db, id).await?;
        let section = section.label();
        let logged = |now: &[Lesson], other: &[Lesson]| {
            let changed = now.iter().filter(|l| !other.contains(l));
            let changed = changed.map(|l| logged_lesson(l, &periods));
            json!({ "section": section, "lessons": now.len(), "changed": changed.collect::<Vec<_>>() })
        };
        let (old, new) = (logged(&before, &after), logged(&after, &before));
        db.audit(
            &a.actor,
            "timetable_changed",
            "section",
            Some(id),
            Some(old),
            Some(new),
        )
        .await?;
    }
    a.db.commit().await?;
    Ok(Json(SavedTimetable {
        clashes,
        version: wanted,
    }))
}

/// Without what is empty.
fn logged_lesson(l: &Lesson, periods: &[timetable_periods::Model]) -> Value {
    let period = periods.iter().find(|p| p.id == l.period_id);
    let mut o =
        json!({ "weekday": l.weekday, "period": period.map(|p| &p.name), "subject": l.subject });
    for (key, value) in [("teacher", &l.teacher), ("room", &l.room)] {
        if let Some(value) = value {
            o[key] = json!(value);
        }
    }
    o
}

// ── The school set-up changes ───────────────────────────────────────────────

/// What became of the lessons whose teacher did not fit any more, and of those that waited for one.
#[derive(Serialize, ToSchema)]
pub struct Fitted {
    /// Got the new teacher of the subject
    #[serde(rename = "lessons_to_new_teacher")]
    given: usize,
    /// Nobody teaches them now: the new teacher is busy then, or there are several, or none
    #[serde(rename = "lessons_without_teacher")]
    without: usize,
}

impl Fitted {
    /// Adds it to an entry of the log, where there is something to say.
    pub(crate) fn noted(&self, mut entry: Value) -> Value {
        for (key, n) in [
            ("lessons_to_new_teacher", self.given),
            ("lessons_without_teacher", self.without),
        ] {
            if n > 0 {
                entry[key] = json!(n);
            }
        }
        entry
    }
}

/// Call under `locked_year`, after the set-up of who teaches what in a year has changed: in one
/// section, or in all. A lesson whose teacher is not named for it any more gets the new teacher of
/// the subject when there is exactly one with an open login, who is free at that time, and otherwise
/// nobody. The same for lessons without a teacher in `first`: subjects for which nobody was named
/// before in this section. Where somebody was, the office left the teacher out on purpose.
pub(crate) async fn fit_teachers(
    db: &SchoolDb,
    year: u64,
    section: Option<u64>,
    first: &HashSet<u64>,
) -> Res<Fitted> {
    let mut of: HashMap<(u64, u64), Vec<(u64, bool)>> = HashMap::new();
    for n in named(db, year, section).await? {
        let teachers = of.entry((n.section_id, n.subject_id)).or_default();
        teachers.push((n.teacher_id, n.is_active));
    }
    let of = |l: &timetable_entries::Model| {
        let named = of.get(&(l.section_id, l.subject_id));
        named.map(Vec::as_slice).unwrap_or_default()
    };
    let q = timetable_entries::Entity::find()
        .filter(T::AcademicYearId.eq(year))
        .order_by_asc(T::Id);
    let (mut busy, mut lost) = (HashSet::new(), vec![]);
    for l in db.all(q).await? {
        let elsewhere = section.is_some_and(|s| s != l.section_id);
        match l.teacher_id {
            // Other sections did not change
            Some(t) if elsewhere || of(&l).iter().any(|(named, _)| *named == t) => {
                busy.insert((t, l.weekday, l.period_id));
            }
            Some(_) => lost.push(l),
            None if !elsewhere && first.contains(&l.subject_id) => lost.push(l),
            None => {}
        }
    }
    let mut given: BTreeMap<u64, Vec<u64>> = BTreeMap::new();
    for l in &lost {
        let mut open = of(l).iter().filter(|(_, is_active)| *is_active);
        if let (Some((only, _)), None) = (open.next(), open.next())
            && busy.insert((*only, l.weekday, l.period_id))
        {
            given.entry(*only).or_default().push(l.id);
        }
    }
    // First nobody has them: two teachers may have changed places, and none can be in two rooms
    let all = [(None, lost.iter().map(|l| l.id).collect())];
    let to = given
        .iter()
        .map(|(teacher, ids)| (Some(*teacher), ids.clone()));
    for (teacher, ids) in all.into_iter().chain(to) {
        for part in ids.chunks(1000) {
            let q = timetable_entries::Entity::update_many()
                .col_expr(T::TeacherId, Expr::value(teacher))
                .filter(T::Id.is_in(part.to_vec()));
            db.update(q).await?;
        }
    }
    let given = given.values().map(Vec::len).sum();
    Ok(Fitted {
        given,
        without: lost.len() - given,
    })
}

/// A new year begins with the weeks of the one before, for the teachers it has.
pub(crate) async fn take_over(db: &SchoolDb, old: u64, new: u64) -> Res<Fitted> {
    let of = |year: u64| timetable_entries::Entity::find().filter(T::AcademicYearId.eq(year));
    if db.count(of(new)).await? == 0 {
        // Not the lessons of a subject that the class does not have in the new year
        let offered = class_subjects::of_sections(db, new, None).await?;
        let rows = db.all(of(old).order_by_asc(T::Id)).await?.into_iter();
        let rows = rows.filter(|l| offered.contains(&(l.section_id, l.subject_id)));
        let rows = rows.map(|l| timetable_entries::ActiveModel {
            academic_year_id: Set(new),
            section_id: Set(l.section_id),
            weekday: Set(l.weekday),
            period_id: Set(l.period_id),
            subject_id: Set(l.subject_id),
            teacher_id: Set(l.teacher_id),
            room: Set(l.room),
            ..Default::default()
        });
        db.insert_many(rows.collect()).await?;
    }
    fit_teachers(db, new, None, &HashSet::new()).await
}
