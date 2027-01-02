//! Homework: a teacher sets work for the own subject in the own
//! sections with a last day, and notes who has done it. The families of the section see both, of
//! other children nothing. Homework of an optional subject is only for the students who take it, and
//! their families. The same rules apply to the photos of a homework.

pub(crate) mod photos;

use crate::{
    auth::{Auth, my_children, my_students},
    class_subjects::{self, Taken},
    codes::{family_of_each, parents_of_each},
    db::{Page, SchoolDb, held_in_order},
    error::*,
    models::*,
    notify::{About, TITLE_MAX, cut_both, tell},
    people::{active_enrolled, current_year},
    rights::{Permission, Sections, Subjects},
    setup::{name_of, shared_year},
    superadmin::today_in_india,
    timetable::{SectionName, all_sections, class_of_section, section_named, version_of},
};
use axum::{
    Json,
    extract::{Path, Query},
    http::StatusCode,
};
use chrono::{DateTime, NaiveDate, NaiveTime, TimeDelta, Utc};
use homework::Column as H;
use homework_said_done::Column as D;
use homework_submissions::Column as C;
use sea_orm::{
    sea_query::{Condition, Expr, ExprTrait, IntoCondition},
    *,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use student_enrollments::Column as En;
use students::Column as St;
use utoipa::{IntoParams, ToSchema};

/// Letters
const HOMEWORK_TITLE_MAX: usize = 150;
const HOMEWORK_BODY_MAX: usize = 2000;
const REMARKS_MAX: usize = 300;
/// At once
const SECTIONS_MAX: usize = 20;
const CHECKS_MAX: usize = 200;
/// For families
const PAGE: u64 = 50;

// ── Who may do what, and where ──────────────────────────────────────────────

/// Where somebody sees homework, sets it, and sees the children who do it.
pub(crate) struct Places {
    see: Sections,
    set: Subjects,
    students: Sections,
}

impl Places {
    pub(crate) async fn of(a: &Auth, year: u64) -> Res<Self> {
        Ok(Self {
            see: a.sections(Permission::SeeHomework, year).await?,
            // While the module is off nobody sets anything
            set: match a.looking_back {
                true => Subjects::Only(vec![]),
                false => a.subjects(Permission::SetHomework, year).await?,
            },
            students: a.sections(Permission::SeeStudents, year).await?,
        })
    }

    pub(crate) fn see(&self, section: u64) -> bool {
        self.see.has(Some(section))
    }

    /// Also to change and take back what somebody else has set there: a new teacher takes over.
    fn set(&self, section: u64, subject: u64) -> bool {
        self.see(section) && self.set.has(section, subject)
    }

    /// In at least one subject.
    pub(crate) fn set_any(&self, section: u64) -> bool {
        self.see(section) && self.set.any(section)
    }

    /// The children of the section by name.
    fn students(&self, section: u64) -> bool {
        self.see(section) && self.students.has(Some(section))
    }
}

// ── Looking ─────────────────────────────────────────────────────────────────

fn section_of_homework() -> RelationDef {
    use sections::Column as Se;
    homework::Entity::belongs_to(sections::Entity)
        .from((H::SchoolId, H::SectionId))
        .to((Se::SchoolId, Se::Id))
        .into()
}

pub(crate) fn subject_of_homework() -> RelationDef {
    use subjects::Column as Su;
    homework::Entity::belongs_to(subjects::Entity)
        .from((H::SchoolId, H::SubjectId))
        .to((Su::SchoolId, Su::Id))
        .into()
}

pub(crate) fn teacher_of_homework() -> RelationDef {
    use users::Column as U;
    homework::Entity::belongs_to(users::Entity)
        .from((H::SchoolId, H::CreatedBy))
        .to((U::SchoolId, U::Id))
        .into()
}

/// What was found about homework, for a join that already names the child or the homework: `also`
/// names the other one.
fn found(link: RelationDef, also: impl IntoCondition) -> RelationDef {
    let also = Condition::all()
        .add(C::Status.is_in(HomeworkCheck::iter()))
        .add(also.into_condition());
    link.on_condition(move |_, _| also.clone())
}

/// From homework to what was found about it.
fn found_about_homework(also: impl IntoCondition) -> RelationDef {
    let link: RelationDef = homework::Entity::belongs_to(homework_submissions::Entity)
        .from((H::SchoolId, H::Id))
        .to((C::SchoolId, C::HomeworkId))
        .into();
    found(link, also)
}

/// The homework of a year that was not taken back.
pub(crate) fn of_year(year: u64) -> Select<homework::Entity> {
    homework::Entity::find()
        .filter(H::AcademicYearId.eq(year))
        .filter(H::DeletedAt.is_null())
}

#[derive(Serialize, FromQueryResult, ToSchema)]
pub struct HomeworkRow {
    pub id: u64,
    pub section_id: u64,
    pub class_name: String,
    pub section_name: String,
    pub subject_id: u64,
    pub subject: String,
    pub subject_hi: Option<String>,
    pub title: String,
    pub body: Option<String>,
    /// The last day
    pub due_on: NaiveDate,
    /// Who set it
    pub by: String,
    pub created_at: DateTime<Utc>,
    /// How many children have done it, also those who are not in the section any more
    #[sea_orm(skip)]
    pub checked: u64,
    #[sea_orm(skip)]
    pub redo: u64,
    #[sea_orm(skip)]
    pub not_done: u64,
    /// Children who are in the section now and about whom nothing was noted
    #[sea_orm(skip)]
    pub without: u64,
    /// The person asking may change, check and take it back
    #[sea_orm(skip)]
    pub may_change: bool,
    /// In the order attached. Open each through the homework.
    #[sea_orm(skip)]
    pub photo_ids: Vec<u64>,
    /// Of title, text, last day and photos. To send back with a change
    #[sea_orm(skip)]
    pub version: String,
}

/// Two who have the same assignment open must not wipe out what the other wrote.
fn version(title: &str, body: Option<&str>, due_on: NaiveDate, photos: &[u64]) -> String {
    if photos.is_empty() {
        version_of(&(title, body, due_on))
    } else {
        version_of(&(title, body, due_on, photos))
    }
}

/// With every name. Every join carries `school_id`.
fn named(q: Select<homework::Entity>) -> Select<homework::Entity> {
    use {classes::Column as Cl, sections::Column as Se, subjects::Column as Su};
    q.join(JoinType::InnerJoin, section_of_homework())
        .join(JoinType::InnerJoin, class_of_section())
        .join(JoinType::InnerJoin, subject_of_homework())
        .join(JoinType::InnerJoin, teacher_of_homework())
        .select_only()
        .columns([H::Id, H::SectionId, H::SubjectId])
        .columns([H::Title, H::Body, H::DueOn, H::CreatedAt])
        .column_as(Cl::Name, "class_name")
        .column_as(Se::Name, "section_name")
        .column_as(Su::Name, "subject")
        .column_as(Su::NameHi, "subject_hi")
        .column_as(users::Column::Name, "by")
}

/// Adds the numbers of each, and what the person asking may do.
async fn counted(db: &SchoolDb, year: u64, places: &Places, rows: &mut [HomeworkRow]) -> Res<()> {
    #[derive(FromQueryResult)]
    struct Found {
        homework_id: u64,
        status: HomeworkCheck,
        n: i64,
    }
    /// A child of the section about whom nothing was noted
    #[derive(FromQueryResult)]
    struct Open {
        id: u64,
        subject_id: u64,
        enrolment: u64,
        class_id: u64,
    }
    let ids: Vec<u64> = rows.iter().map(|r| r.id).collect();
    let mut photos = photos::of(db, &ids).await?;
    let q = homework_submissions::Entity::find()
        .filter(C::HomeworkId.is_in(ids.clone()))
        .filter(C::Status.is_in(HomeworkCheck::iter()))
        .select_only()
        .columns([C::HomeworkId, C::Status])
        .column_as(C::Id.count(), "n")
        .group_by(C::HomeworkId)
        .group_by(C::Status);
    let all = db.rows::<_, Found>(q).await?.into_iter();
    let found: HashMap<_, _> = all.map(|f| ((f.homework_id, f.status), f.n)).collect();

    let enrolled: RelationDef = homework::Entity::belongs_to(student_enrollments::Entity)
        .from((H::SchoolId, H::AcademicYearId, H::SectionId))
        .to((En::SchoolId, En::AcademicYearId, En::SectionId))
        .into();
    let student: RelationDef = student_enrollments::Entity::belongs_to(students::Entity)
        .from((En::SchoolId, En::StudentId))
        .to((St::SchoolId, St::Id))
        .into();
    let same = Expr::col((homework_submissions::Entity, C::StudentId))
        .equals((student_enrollments::Entity, En::StudentId));
    let q = homework::Entity::find()
        .filter(H::Id.is_in(ids))
        .join(JoinType::InnerJoin, enrolled)
        .join(JoinType::InnerJoin, student)
        .filter(St::Status.eq("ACTIVE"))
        .join(JoinType::LeftJoin, found_about_homework(same))
        .filter(C::Id.is_null())
        .select_only()
        .columns([H::Id, H::SubjectId])
        .column_as(En::Id, "enrolment")
        .column(En::ClassId);
    let open = db.rows::<_, Open>(q).await?;
    let ids: BTreeSet<u64> = open.iter().map(|o| o.enrolment).collect();
    let taken = Taken::of(db, year, &ids.into_iter().collect::<Vec<_>>()).await?;
    let mut without: HashMap<u64, u64> = HashMap::new();
    let theirs = |o: &&Open| taken.takes(o.enrolment, o.class_id, o.subject_id);
    for o in open.iter().filter(theirs) {
        *without.entry(o.id).or_default() += 1;
    }
    for r in rows {
        let of = |status| found.get(&(r.id, status)).copied().unwrap_or(0) as u64;
        r.checked = of(HomeworkCheck::Checked);
        r.redo = of(HomeworkCheck::Redo);
        r.not_done = of(HomeworkCheck::NotDone);
        r.without = without.get(&r.id).copied().unwrap_or(0);
        r.may_change = places.set(r.section_id, r.subject_id);
        r.photo_ids = photos.remove(&r.id).unwrap_or_default();
        r.version = version(&r.title, r.body.as_deref(), r.due_on, &r.photo_ids);
    }
    Ok(())
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct HomeworkQuery {
    section: Option<u64>,
    subject: Option<u64>,
    page: Option<u64>,
    size: Option<u64>,
}

/// The assignments of this school year, newest first. A teacher sees those of the own sections
#[utoipa::path(get, path = "/homework", tag = "homework", params(HomeworkQuery),
    responses((status = 200, body = Page<HomeworkRow>), (status = 404, body = ApiError)))]
pub async fn list(a: Auth, Query(q): Query<HomeworkQuery>) -> Res<Json<Page<HomeworkRow>>> {
    let db = &a.db;
    let year = current_year(db).await?.id;
    let places = Places::of(&a, year).await?;
    let mut all = of_year(year);
    if let Some(section) = q.section {
        let there = db.one(sections::Entity::find_by_id(section)).await?;
        if there.is_none() || !places.see(section) {
            return Err(NOT_FOUND);
        }
        all = all.filter(H::SectionId.eq(section));
    }
    if let Sections::Only(own) = &places.see {
        all = all.filter(H::SectionId.is_in(own.iter().copied()));
    }
    if let Some(subject) = q.subject {
        all = all.filter(H::SubjectId.eq(subject));
    }
    let all = named(all).order_by_desc(H::Id);
    let (page, size) = (q.page.unwrap_or(1), q.size.unwrap_or(25));
    let mut page: Page<HomeworkRow> = db.page(all, page, size).await?;
    counted(db, year, &places, &mut page.rows).await?;
    Ok(Json(page))
}

#[derive(Serialize, FromQueryResult, ToSchema)]
pub struct HomeworkStudent {
    pub id: u64,
    pub student_id: String,
    pub name: String,
    pub name_hi: Option<String>,
    pub roll_no: Option<u16>,
    /// Empty: nothing was noted yet
    pub status: Option<HomeworkCheck>,
    /// The family of the child sees it too
    pub remarks: Option<String>,
    /// When the student said "I've done it". Only a sign: what the teacher notes counts
    pub said_done_at: Option<DateTime<Utc>>,
    #[serde(skip)]
    enrolment: u64,
    #[serde(skip)]
    class_id: u64,
}

#[derive(Serialize, ToSchema)]
pub struct HomeworkDetail {
    #[serde(flatten)]
    pub homework: HomeworkRow,
    /// By roll number: who is in the section now, and who is not any more but was checked. Empty for
    /// somebody who may not see the students of the section
    pub students: Vec<HomeworkStudent>,
}

/// The children who are in the section now and take the subject, and those who were checked and are
/// not any more, also when they have left the school.
async fn children(
    db: &SchoolDb,
    year: u64,
    section: u64,
    homework: u64,
    subject: u64,
) -> Res<Vec<HomeworkStudent>> {
    let student: RelationDef = student_enrollments::Entity::belongs_to(students::Entity)
        .from((En::SchoolId, En::StudentId))
        .to((St::SchoolId, St::Id))
        .into();
    let check = || {
        let link: RelationDef =
            student_enrollments::Entity::belongs_to(homework_submissions::Entity)
                .from((En::SchoolId, En::StudentId))
                .to((C::SchoolId, C::StudentId))
                .into();
        found(link, C::HomeworkId.eq(homework))
    };
    // What the student said about it, beside the check
    let said = || {
        let link: RelationDef = student_enrollments::Entity::belongs_to(homework_said_done::Entity)
            .from((En::SchoolId, En::StudentId))
            .to((D::SchoolId, D::StudentId))
            .into();
        link.on_condition(move |_, _| D::HomeworkId.eq(homework).into_condition())
    };
    let checked = student_enrollments::Entity::find()
        .filter(En::AcademicYearId.eq(year))
        .join(JoinType::InnerJoin, student)
        .join(JoinType::InnerJoin, check())
        .join(JoinType::LeftJoin, said());
    let open = active_enrolled(year)
        .filter(En::SectionId.eq(section))
        .join(JoinType::LeftJoin, check())
        .filter(C::Id.is_null())
        .join(JoinType::LeftJoin, said());
    let columns = |q: Select<student_enrollments::Entity>| {
        q.select_only()
            .columns([St::Id, St::Name, St::NameHi])
            .column_as(St::AdmissionNo, "student_id")
            .column_as(En::Id, "enrolment")
            .columns([En::RollNo, En::ClassId])
            .columns([C::Status, C::Remarks])
            .column_as(D::SaidAt, "said_done_at")
    };
    let mut all: Vec<HomeworkStudent> = db.rows(columns(checked)).await?;
    let mut open: Vec<HomeworkStudent> = db.rows(columns(open)).await?;
    let ids: Vec<u64> = open.iter().map(|c| c.enrolment).collect();
    let taken = Taken::of(db, year, &ids).await?;
    open.retain(|c| taken.takes(c.enrolment, c.class_id, subject));
    all.append(&mut open);
    all.sort_by_key(|c| (c.roll_no.is_none(), c.roll_no, c.id));
    Ok(all)
}

/// One assignment, and who has done it
#[utoipa::path(get, path = "/homework/{id}", tag = "homework", params(("id" = u64, Path)),
    responses((status = 200, body = HomeworkDetail), (status = 404, body = ApiError)))]
pub async fn one(a: Auth, Path(id): Path<u64>) -> Res<Json<HomeworkDetail>> {
    let db = &a.db;
    let year = current_year(db).await?.id;
    let places = Places::of(&a, year).await?;
    let mut rows: Vec<HomeworkRow> = db.rows(named(of_year(year).filter(H::Id.eq(id)))).await?;
    rows.retain(|r| places.see(r.section_id));
    counted(db, year, &places, &mut rows).await?;
    let homework = rows.pop().ok_or(NOT_FOUND)?;
    let students = match places.students(homework.section_id) {
        true => children(db, year, homework.section_id, id, homework.subject_id).await?,
        false => vec![],
    };
    Ok(Json(HomeworkDetail { homework, students }))
}

#[derive(Serialize, ToSchema)]
pub struct HomeworkSubject {
    pub id: u64,
    pub name: String,
    pub name_hi: Option<String>,
}

#[derive(Serialize, ToSchema)]
pub struct HomeworkSection {
    pub section_id: u64,
    pub class_name: String,
    pub section_name: String,
    /// Those of `subjects` I may set work in here
    pub subject_ids: Vec<u64>,
}

#[derive(Serialize, ToSchema)]
pub struct HomeworkPlaces {
    /// In India. The first day that can be the last day of an assignment
    pub today: NaiveDate,
    /// The latest one
    pub year_ends_on: NaiveDate,
    /// By name, only those I may set work in somewhere
    pub subjects: Vec<HomeworkSubject>,
    /// In the order of the classes, only those where I may set work
    pub sections: Vec<HomeworkSection>,
}

/// Where I may set assignments, and in which subjects
#[utoipa::path(get, path = "/homework/places", tag = "homework",
    responses((status = 200, body = HomeworkPlaces)))]
pub async fn places(a: Auth) -> Res<Json<HomeworkPlaces>> {
    let db = &a.db;
    let year = current_year(db).await?;
    let places = Places::of(&a, year.id).await?;
    let q = subjects::Entity::find()
        .order_by_asc(subjects::Column::Name)
        .order_by_asc(subjects::Column::Id);
    let mut subjects = db.all(q).await?;
    let offered = class_subjects::of_sections(db, year.id, None).await?;
    let sections = all_sections(db).await?.into_iter().map(|s| {
        let here = subjects.iter().map(|subject| subject.id);
        let here = here.filter(|id| offered.contains(&(s.section_id, *id)));
        HomeworkSection {
            subject_ids: here.filter(|id| places.set(s.section_id, *id)).collect(),
            section_id: s.section_id,
            class_name: s.class_name,
            section_name: s.section_name,
        }
    });
    let mut sections: Vec<HomeworkSection> = sections.collect();
    sections.retain(|s| !s.subject_ids.is_empty());
    let used: HashSet<u64> = sections
        .iter()
        .flat_map(|s| &s.subject_ids)
        .copied()
        .collect();
    subjects.retain(|s| used.contains(&s.id));
    Ok(Json(HomeworkPlaces {
        today: today_in_india(),
        year_ends_on: year.ends_on,
        subjects: subjects
            .into_iter()
            .map(|s| HomeworkSubject {
                id: s.id,
                name: s.name,
                name_hi: s.name_hi,
            })
            .collect(),
        sections,
    }))
}

// ── The message to the families ─────────────────────────────────────────────

/// Title and text. In both languages, because the server does not know which one somebody reads.
fn message_text(
    title: &str,
    due_on: NaiveDate,
    section: &SectionName,
    subject: &subjects::Model,
) -> (String, String) {
    let place = section.label();
    let name = &subject.name;
    let name_hi = subject.name_hi.as_ref().unwrap_or(name);
    let fixed = format!("Homework {place}:  / होमवर्क: ").chars().count();
    let (first, second) = cut_both(name, name_hi, TITLE_MAX - fixed);
    let head = format!("Homework {place}: {first} / होमवर्क: {second}");
    let day = due_on.format("%d/%m/%Y");
    let body = format!(
        "कक्षा {place} के लिए {name_hi} का होमवर्क: “{title}”। इसे {day} तक पूरा करना है।\n\n\
         Homework in {name} for class {place}: “{title}”. The last day is {day}."
    );
    (head, body)
}

/// Who hears of homework of a subject in these sections: the children who are in each of them now
/// and take it, and their parents. Only active logins. These and the own one are held until the end, in the order of
/// `lock_users`, so call it before the first row that names one of them. Shared, because nothing of
/// them changes.
async fn families(
    a: &Auth,
    year: u64,
    sections: &[SectionName],
    subject: u64,
) -> Res<HashMap<u64, BTreeSet<u64>>> {
    let db = &a.db;
    let q =
        active_enrolled(year).filter(En::SectionId.is_in(sections.iter().map(|s| s.section_id)));
    let mut enrolled = db.all(q).await?;
    let ids: Vec<u64> = enrolled.iter().map(|e| e.id).collect();
    let taken = Taken::of(db, year, &ids).await?;
    enrolled.retain(|e| taken.takes(e.id, e.class_id, subject));
    let children: Vec<u64> = enrolled.iter().map(|e| e.student_id).collect();
    let mut logins = family_of_each(db, &children).await?;
    let all = logins.values().flatten().copied();
    let all: BTreeSet<u64> = all.chain([a.user.id]).collect();
    let q = users::Entity::find()
        .filter(users::Column::Id.is_in(all))
        .filter(users::Column::IsActive.eq(true))
        .order_by_asc(users::Column::Id);
    let held = db.all(held_in_order(q.lock_shared())).await?.into_iter();
    let active: HashSet<u64> = held.map(|u| u.id).collect();
    let mut of: HashMap<u64, BTreeSet<u64>> = HashMap::new();
    for e in enrolled {
        let family = logins.remove(&e.student_id).unwrap_or_default();
        let family = family.into_iter().filter(|login| active.contains(login));
        of.entry(e.section_id).or_default().extend(family);
    }
    Ok(of)
}

// ── Setting ─────────────────────────────────────────────────────────────────

/// The title and the text, trimmed.
fn said(title: &str, body: Option<String>) -> Res<(String, Option<String>)> {
    let title = name_of(title, HOMEWORK_TITLE_MAX)?;
    Ok((title, text_of(body, HOMEWORK_BODY_MAX)?))
}

/// Trimmed, at most `max` letters. Nothing when nobody has written anything.
fn text_of(typed: Option<String>, max: usize) -> Res<Option<String>> {
    let text = typed.map(|t| t.trim().to_string());
    let text = text.filter(|t| !t.is_empty());
    match text.as_ref().is_some_and(|t| t.chars().count() > max) {
        true => Err(bad("message_too_long")),
        false => Ok(text),
    }
}

/// A last day that can still be kept: it is not over, and lies in the current year.
fn check_due(due_on: NaiveDate, today: NaiveDate, year: &academic_years::Model) -> Res<()> {
    if due_on < today {
        return Err(bad("due_in_past"));
    }
    match (year.starts_on..=year.ends_on).contains(&due_on) {
        true => Ok(()),
        false => Err(bad("day_outside_year")),
    }
}

/// For the log.
fn logged(section: &SectionName, subject: &str, title: &str, due_on: NaiveDate) -> Value {
    json!({ "section": section.label(), "subject": subject, "title": title, "due_on": due_on })
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SetHomework {
    /// By `id`, 1 to 20. Each gets an assignment of its own
    sections: Vec<u64>,
    subject_id: u64,
    /// Up to 150 letters
    title: String,
    /// Up to 2000 letters. It can hold links
    body: Option<String>,
    /// The last day, from today to the end of the school year
    due_on: NaiveDate,
    /// Also send a message to the students of the sections and their parents. It needs no other right
    tell: bool,
}

#[derive(Serialize, ToSchema)]
pub struct HomeworkSet {
    /// One for each section, in the order in which they were named
    pub ids: Vec<u64>,
    /// How many people got a message
    pub told: u64,
}

/// Set an assignment for one or more sections
///
/// 409 `homework_exists`: the same one was set there already. Then nothing is saved for any section,
/// and nobody gets a second message.
#[utoipa::path(post, path = "/homework", tag = "homework",
    responses((status = 200, body = HomeworkSet), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn set(a: Auth, Json(b): Json<SetHomework>) -> Res<Json<HomeworkSet>> {
    let made = save_set(&a, b, &[]).await?;
    a.db.commit().await?;
    Ok(made)
}

async fn save_set(a: &Auth, b: SetHomework, photos: &[photos::New]) -> Res<Json<HomeworkSet>> {
    let db = &a.db;
    let (title, body) = said(&b.title, b.body)?;
    if b.sections.len() > SECTIONS_MAX {
        return Err(bad("too_many_rows"));
    }
    let wanted: BTreeSet<u64> = b.sections.iter().copied().collect();
    if wanted.is_empty() || wanted.len() != b.sections.len() {
        return Err(bad("not_understood"));
    }
    let year = shared_year(db).await?;
    // The sections, so that the same one sent twice at once takes turns, and then the subject, which
    // nobody removes in this moment
    let q = sections::Entity::find()
        .filter(sections::Column::Id.is_in(wanted.iter().copied()))
        .order_by_asc(sections::Column::Id)
        .lock_exclusive();
    if db.all(held_in_order(q)).await?.len() != wanted.len() {
        return Err(NOT_FOUND);
    }
    let q = subjects::Entity::find_by_id(b.subject_id).lock_shared();
    let subject = db.one(q).await?.ok_or(NOT_FOUND)?;
    let places = Places::of(a, year.id).await?;
    if !wanted.iter().all(|s| places.set(*s, subject.id)) {
        return Err(NOT_FOUND);
    }
    let offered = class_subjects::of_sections(db, year.id, None).await?;
    if !wanted.iter().all(|s| offered.contains(&(*s, subject.id))) {
        return Err(bad("not_in_class"));
    }
    check_due(b.due_on, today_in_india(), &year)?;
    // Sent again because the first answer was lost
    let q = of_year(year.id)
        .filter(H::SectionId.is_in(wanted.iter().copied()))
        .filter(H::DueOn.eq(b.due_on))
        .filter(H::SubjectId.eq(subject.id))
        .filter(H::CreatedBy.eq(a.user.id));
    // Not by MySQL, for which "Page 5a" and "page 5A" are the same
    let same = |h: &homework::Model| h.title == title && h.body == body;
    if db.all(q).await?.iter().any(same) {
        return Err(err(StatusCode::CONFLICT, "homework_exists"));
    }

    let mut sections = all_sections(db).await?;
    sections.retain(|s| wanted.contains(&s.section_id));
    let place = |s: &SectionName| b.sections.iter().position(|id| *id == s.section_id);
    sections.sort_by_key(place);
    // Only when the teacher wants it. A class gets up to eight a day: if each of them told by itself,
    // the message about an absent child would be lost among them
    let mut to = match b.tell {
        true => families(a, year.id, &sections, subject.id).await?,
        false => HashMap::new(),
    };
    let (mut ids, mut told, mut messages) = (vec![], BTreeSet::new(), vec![]);
    for s in &sections {
        let row = homework::ActiveModel {
            academic_year_id: Set(year.id),
            section_id: Set(s.section_id),
            subject_id: Set(subject.id),
            created_by: Set(a.user.id),
            title: Set(title.clone()),
            body: Set(body.clone()),
            due_on: Set(b.due_on),
            ..Default::default()
        };
        let id = db.insert(row).await?;
        ids.push(id);
        let mut after = logged(s, &subject.name, &title, b.due_on);
        if !photos.is_empty() {
            after["photos_added"] = json!(photos.len());
        }
        let to = to.remove(&s.section_id).unwrap_or_default();
        if !to.is_empty() {
            after["told"] = json!(to.len());
            told.extend(to.iter().copied());
            let (head, text) = message_text(&title, b.due_on, s, &subject);
            messages.push(About {
                kind: "homework",
                title: head,
                body: text,
                student: None,
                by: Some(a.user.id),
                to: to.into_iter().collect(),
            });
        }
        let (action, about) = ("homework_set", "homework");
        db.audit(&a.actor, action, about, Some(id), None, Some(after))
            .await?;
    }
    photos::attach(a, &ids, photos).await?;
    tell(db, messages).await?;
    Ok(Json(HomeworkSet {
        ids,
        told: told.len() as u64,
    }))
}

// ── Changing, taking back, checking ─────────────────────────────────────────

/// One assignment of the current year, held until the end of the transaction.
struct Held {
    year: academic_years::Model,
    row: homework::Model,
    places: Places,
    section: SectionName,
    subject: String,
}

impl Held {
    /// The year, then the assignment: those who change, check and take back the same one take turns.
    /// 404 for whoever may not set work in this subject there.
    async fn take(a: &Auth, id: u64) -> Res<Self> {
        let db = &a.db;
        let year = shared_year(db).await?;
        let q = of_year(year.id).filter(H::Id.eq(id)).lock_exclusive();
        let row = db.one(q).await?.ok_or(NOT_FOUND)?;
        let places = Places::of(a, year.id).await?;
        if !places.set(row.section_id, row.subject_id) {
            return Err(NOT_FOUND);
        }
        let section = section_named(db, row.section_id).await?;
        let subject = db.one(subjects::Entity::find_by_id(row.subject_id)).await?;
        Ok(Self {
            year,
            section,
            subject: subject.ok_or(NOT_FOUND)?.name,
            places,
            row,
        })
    }

    fn logged(&self, title: &str, due_on: NaiveDate) -> Value {
        logged(&self.section, &self.subject, title, due_on)
    }
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ChangeHomework {
    /// Up to 150 letters
    title: String,
    /// Up to 2000 letters. It can hold links
    body: Option<String>,
    /// From today to the end of the school year. The day that stands there now may be over
    due_on: NaiveDate,
    /// Only photos of this homework can be removed. Omit to keep all of them.
    #[serde(default)]
    #[schema(required = false)]
    remove_photos: Vec<u64>,
    /// Of what was changed. 409 `homework_changed` when it is not the newest
    version: String,
}

/// Change an assignment, also one that somebody else has set
#[utoipa::path(put, path = "/homework/{id}", tag = "homework", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn change(
    axum::extract::State(app): axum::extract::State<crate::App>,
    a: Auth,
    Path(id): Path<u64>,
    Json(b): Json<ChangeHomework>,
) -> Res<StatusCode> {
    let gone = save_change(&a, id, b, &[]).await?;
    photos::finish(app, a, gone).await
}

async fn save_change(
    a: &Auth,
    id: u64,
    b: ChangeHomework,
    photos: &[photos::New],
) -> Res<Vec<String>> {
    let db = &a.db;
    let (title, body) = said(&b.title, b.body)?;
    let held = Held::take(a, id).await?;
    let old = &held.row;
    // Saved again as it is, also because the answer was lost, is no change
    if photos.is_empty()
        && b.remove_photos.is_empty()
        && (&title, &body, b.due_on) == (&old.title, &old.body, old.due_on)
    {
        return Ok(vec![]);
    }
    photos::check(db, old, &b.version, &b.remove_photos, photos.len()).await?;
    let offered = class_subjects::of_sections(db, held.year.id, Some(old.section_id)).await?;
    if !offered.contains(&(old.section_id, old.subject_id)) {
        return Err(bad("not_in_class"));
    }
    if b.due_on != old.due_on {
        check_due(b.due_on, today_in_india(), &held.year)?;
    }
    let q = homework::Entity::update_many()
        .col_expr(H::Title, Expr::value(title.clone()))
        .col_expr(H::Body, Expr::value(body.clone()))
        .col_expr(H::DueOn, Expr::value(b.due_on))
        .filter(H::Id.eq(id));
    db.update(q).await?;
    let before = held.logged(&old.title, old.due_on);
    let mut after = held.logged(&title, b.due_on);
    // The text itself is too long for the log
    if body != old.body {
        after["text_changed"] = json!(true);
    }
    let gone = photos::detach(db, id, &b.remove_photos).await?;
    photos::attach(a, &[id], photos).await?;
    if !photos.is_empty() || !b.remove_photos.is_empty() {
        after["photos_added"] = json!(photos.len());
        after["photos_removed"] = json!(b.remove_photos.len());
    }
    let (action, about) = ("homework_changed", "homework");
    db.audit(&a.actor, action, about, Some(id), Some(before), Some(after))
        .await?;
    Ok(gone)
}

/// Take an assignment back. Nobody sees it any more
#[utoipa::path(delete, operation_id = "take_back_homework", path = "/homework/{id}", tag = "homework", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError)))]
pub async fn take_back(a: Auth, Path(id): Path<u64>) -> Res<StatusCode> {
    let db = &a.db;
    let held = Held::take(&a, id).await?;
    // What was noted about the children stays in the table
    let q = homework::Entity::update_many()
        .col_expr(H::DeletedAt, Expr::value(Utc::now()))
        .filter(H::Id.eq(id));
    db.update(q).await?;
    let before = held.logged(&held.row.title, held.row.due_on);
    let (action, about) = ("homework_taken_back", "homework");
    db.audit(&a.actor, action, about, Some(id), Some(before), None)
        .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct OneCheck {
    /// The student, by `id`
    id: u64,
    /// Empty: takes away what was noted, the remarks too
    status: Option<HomeworkCheck>,
    /// In place of those that stand there now. Up to 300 letters. The family sees them
    remarks: Option<String>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CheckHomework {
    /// Up to 200. Children who are not named keep what they have
    students: Vec<OneCheck>,
}

/// What stands about a child: the status and the remarks.
type Check = (HomeworkCheck, Option<String>);

impl OneCheck {
    fn read(self) -> Res<(u64, Option<Check>)> {
        let remarks = text_of(self.remarks, REMARKS_MAX)?;
        Ok((self.id, self.status.map(|status| (status, remarks))))
    }
}

/// Note who has done an assignment. Needs the right to see the students of the section too
///
/// 404 also when one of the students is not in the section and was not checked there. Then nothing
/// is saved.
#[utoipa::path(put, path = "/homework/{id}/checks", tag = "homework", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn check(a: Auth, Path(id): Path<u64>, Json(b): Json<CheckHomework>) -> Res<StatusCode> {
    let db = &a.db;
    if b.students.len() > CHECKS_MAX {
        return Err(bad("too_many_rows"));
    }
    let named = b.students.len();
    let wanted: Res<HashMap<u64, Option<Check>>> =
        b.students.into_iter().map(OneCheck::read).collect();
    let mut wanted = wanted?;
    if wanted.len() != named {
        return Err(bad("not_understood"));
    }
    let held = Held::take(&a, id).await?;
    let section = held.row.section_id;
    if !held.places.students(section) {
        return Err(NOT_FOUND);
    }
    // Added, written over, and taken away
    let (mut new, mut other, mut gone) = (vec![], HashMap::<Check, Vec<u64>>::new(), vec![]);
    let mut counts: HashMap<HomeworkCheck, u64> = HashMap::new();
    let subject = held.row.subject_id;
    for c in children(db, held.year.id, section, id, subject).await? {
        let Some(now) = wanted.remove(&c.id) else {
            continue;
        };
        let was = c.status.map(|status| (status, c.remarks));
        if now == was {
            continue;
        }
        if let Some((status, _)) = &now {
            *counts.entry(*status).or_default() += 1;
        }
        match (now, was) {
            (None, _) => gone.push(c.id),
            (Some(now), None) => new.push((c.id, now)),
            (Some(now), Some(_)) => other.entry(now).or_default().push(c.id),
        }
    }
    if !wanted.is_empty() {
        return Err(NOT_FOUND);
    }
    // Saved again as it was is no change
    if new.is_empty() && other.is_empty() && gone.is_empty() {
        return Ok(StatusCode::NO_CONTENT);
    }

    // Before the first row that names one of them. A child who logs in on a new phone holds itself
    // and then its parents, and the teacher can be one of them
    let q = students::Entity::find()
        .filter(St::Id.is_in(new.iter().map(|(id, _)| *id)))
        .order_by_asc(St::Id);
    db.all(held_in_order(q.lock_shared())).await?;
    let now = Utc::now();
    let rows =
        new.into_iter().map(
            |(student, (status, remarks))| homework_submissions::ActiveModel {
                homework_id: Set(id),
                student_id: Set(student),
                status: Set(status),
                remarks: Set(remarks),
                checked_by: Set(Some(a.user.id)),
                checked_at: Set(Some(now)),
                ..Default::default()
            },
        );
    db.insert_many(rows.collect()).await?;
    for ((status, remarks), students) in other {
        let q = homework_submissions::Entity::update_many()
            .col_expr(C::Status, Expr::value(status))
            .col_expr(C::Remarks, Expr::value(remarks))
            .col_expr(C::CheckedBy, Expr::value(a.user.id))
            .col_expr(C::CheckedAt, Expr::value(now))
            .filter(C::HomeworkId.eq(id))
            .filter(C::StudentId.is_in(students));
        db.update(q).await?;
    }
    if !gone.is_empty() {
        let q = homework_submissions::Entity::delete_many()
            .filter(C::HomeworkId.eq(id))
            .filter(C::StudentId.is_in(gone.iter().copied()));
        db.delete(q).await?;
    }
    // How many children this save has changed. Never who, and never the remarks
    let mut after = held.logged(&held.row.title, held.row.due_on);
    let of = |status| counts.get(&status).copied().unwrap_or(0);
    for (key, n) in [
        ("checked", of(HomeworkCheck::Checked)),
        ("redo", of(HomeworkCheck::Redo)),
        ("not_done", of(HomeworkCheck::NotDone)),
        ("check_removed", gone.len() as u64),
    ] {
        if n > 0 {
            after[key] = json!(n);
        }
    }
    let (action, about) = ("homework_checked", "homework");
    db.audit(&a.actor, action, about, Some(id), None, Some(after))
        .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// ── Families ────────────────────────────────────────────────────────────────

/// The day in India on which a homework was given: the diary goes by it.
fn given_on(at: DateTime<Utc>) -> NaiveDate {
    (at + TimeDelta::minutes(330)).date_naive()
}

/// When a day in India begins, in UTC.
fn day_begins(day: NaiveDate) -> DateTime<Utc> {
    day.and_time(NaiveTime::MIN).and_utc() - TimeDelta::minutes(330)
}

fn on_day(day: NaiveDate) -> Condition {
    let start = day_begins(day);
    Condition::all()
        .add(H::CreatedAt.gte(start))
        .add(H::CreatedAt.lt(start + TimeDelta::days(1)))
}

/// What a child has this year: the homework of the section it is in now, in the subjects it takes.
/// Nothing for a child in no section, or who has left.
async fn of_child(
    db: &SchoolDb,
    year: u64,
    student: u64,
) -> Res<Option<(student_enrollments::Model, Select<homework::Entity>)>> {
    let enrolled = active_enrolled(year).filter(En::StudentId.eq(student));
    let Some(e) = db.one(enrolled).await? else {
        return Ok(None);
    };
    let taken = Taken::of(db, year, &[e.id]).await?;
    let all = of_year(year)
        .filter(H::SectionId.eq(e.section_id))
        .filter(H::SubjectId.is_in(taken.subjects(e.id, e.class_id)));
    Ok(Some((e, all)))
}

/// A current parent must have seen the last assignment of the day, even if it is on another page.
async fn seen_days(
    db: &SchoolDb,
    student: u64,
    days: BTreeSet<NaiveDate>,
    visible: Select<homework::Entity>,
) -> Res<Vec<NaiveDate>> {
    use homework_seen::Column as Seen;
    // The office may have taken a wrong parent away.
    let parents = parents_of_each(db, &[student]).await?;
    let parents = parents.get(&student).cloned().unwrap_or_default();
    let q = homework_seen::Entity::find()
        .filter(Seen::StudentId.eq(student))
        .filter(Seen::SetOn.is_in(days))
        .filter(Seen::UserId.is_in(parents));
    let mut seen = BTreeMap::new();
    for row in db.all(q).await? {
        let at = seen.entry(row.set_on).or_insert(row.seen_at);
        *at = std::cmp::max(*at, row.seen_at);
    }
    if seen.is_empty() {
        return Ok(vec![]);
    }
    // Look for later work on all these days in one query, with the same section and subjects.
    let mut later = Condition::any();
    for (&day, &at) in &seen {
        later = later.add(on_day(day).add(H::CreatedAt.gt(at)));
    }
    #[derive(FromQueryResult)]
    struct Later {
        created_at: DateTime<Utc>,
    }
    let q = visible.filter(later).select_only().column(H::CreatedAt);
    for row in db.rows::<_, Later>(q).await? {
        seen.remove(&given_on(row.created_at));
    }
    Ok(seen.into_keys().rev().collect())
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct MyHomeworkQuery {
    /// The student, by `id`
    student: u64,
    /// 50 at a time
    page: Option<u64>,
}

#[derive(Serialize, FromQueryResult, ToSchema)]
pub struct MyHomeworkRow {
    pub id: u64,
    pub subject: String,
    pub subject_hi: Option<String>,
    pub title: String,
    pub body: Option<String>,
    /// The last day
    pub due_on: NaiveDate,
    pub created_at: DateTime<Utc>,
    /// In the order attached. Open each through this child's diary.
    #[sea_orm(skip)]
    pub photo_ids: Vec<u64>,
    /// The day it was given, in India. The diary goes by it
    #[sea_orm(skip)]
    pub given_on: NaiveDate,
    /// The name of the teacher who set it
    pub by: String,
    /// Empty: the teacher has noted nothing yet
    pub status: Option<HomeworkCheck>,
    pub remarks: Option<String>,
    /// When the child said "I've done it". Only a sign until the teacher has noted something
    pub said_done_at: Option<DateTime<Utc>>,
}

#[derive(Serialize, ToSchema)]
pub struct MyHomework {
    /// In India
    pub today: NaiveDate,
    /// Of the section the child is in now, the newest first
    pub rows: Page<MyHomeworkRow>,
    /// Of the days in `rows`, those a parent has marked as seen
    pub seen: Vec<NaiveDate>,
    /// I am a parent of the child and may mark a day as seen
    pub may_mark_seen: bool,
    /// I am the child and may say "I've done it"
    pub may_say_done: bool,
}

/// The homework of a child of mine, or of myself as a student: a diary, the newest first
#[utoipa::path(get, path = "/me/homework", tag = "homework", params(MyHomeworkQuery),
    responses((status = 200, body = MyHomework), (status = 404, body = ApiError)))]
pub async fn my_homework(a: Auth, Query(q): Query<MyHomeworkQuery>) -> Res<Json<MyHomework>> {
    use subjects::Column as Su;
    let db = &a.db;
    let mine = students::Entity::find_by_id(q.student).filter(my_students(&a).await?);
    let student = db.one(mine).await?.ok_or(NOT_FOUND)?.id;
    let year = current_year(db).await?.id;
    let visible = of_child(db, year, student).await?.map(|(_, all)| all);
    let mut rows: Page<MyHomeworkRow> = match visible.clone() {
        Some(all) => {
            let said: RelationDef = homework::Entity::belongs_to(homework_said_done::Entity)
                .from((H::SchoolId, H::Id))
                .to((D::SchoolId, D::HomeworkId))
                .into();
            let said = said.on_condition(move |_, _| D::StudentId.eq(student).into_condition());
            let all = all
                .join(JoinType::InnerJoin, subject_of_homework())
                .join(JoinType::InnerJoin, teacher_of_homework())
                // Of this child only
                .join(
                    JoinType::LeftJoin,
                    found_about_homework(C::StudentId.eq(student)),
                )
                .join(JoinType::LeftJoin, said)
                .select_only()
                .columns([H::Id, H::Title, H::Body, H::DueOn, H::CreatedAt])
                .column_as(Su::Name, "subject")
                .column_as(Su::NameHi, "subject_hi")
                .column_as(users::Column::Name, "by")
                .columns([C::Status, C::Remarks])
                .column_as(D::SaidAt, "said_done_at")
                .order_by_desc(H::Id);
            db.page(all, q.page.unwrap_or(1), PAGE).await?
        }
        // In no section, or has left
        None => Page {
            rows: vec![],
            total: 0,
        },
    };
    let ids: Vec<_> = rows.rows.iter().map(|r| r.id).collect();
    let mut photos = photos::of(db, &ids).await?;
    for r in &mut rows.rows {
        r.photo_ids = photos.remove(&r.id).unwrap_or_default();
        r.given_on = given_on(r.created_at);
    }
    let days: BTreeSet<NaiveDate> = rows.rows.iter().map(|r| r.given_on).collect();
    let seen = match visible {
        Some(all) if !days.is_empty() => seen_days(db, student, days, all).await?,
        _ => vec![],
    };
    let student_self = a.roles.contains(&Role::Student);
    Ok(Json(MyHomework {
        today: today_in_india(),
        rows,
        seen,
        may_mark_seen: a.preview.is_none() && !student_self,
        may_say_done: a.preview.is_none() && student_self,
    }))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SeenDay {
    /// The child, by `id`
    student: u64,
    /// A day on which the child got homework, in India
    day: NaiveDate,
}

/// As a parent, say that I have seen the homework a child of mine got on a day
///
/// 404 for a child who is not mine, for a student, and for a day without homework. Marked twice is
/// marked once.
#[utoipa::path(put, path = "/me/homework/seen", tag = "homework",
    responses((status = 204), (status = 404, body = ApiError)))]
pub async fn mark_seen(a: Auth, Json(b): Json<SeenDay>) -> Res<StatusCode> {
    use homework_seen::Column as Seen;
    let db = &a.db;
    // Do not count assignments arriving between reading the diary and writing the acknowledgement.
    let tapped = Utc::now();
    // A student does not say this about themself
    if a.roles.contains(&Role::Student) {
        return Err(NOT_FOUND);
    }
    let year = shared_year(db).await?;
    // Also no day that a date cannot reach in India
    if !(year.starts_on..=year.ends_on).contains(&b.day) {
        return Err(NOT_FOUND);
    }
    // The child, so that two taps at once of the same parent take turns
    let mine = students::Entity::find_by_id(b.student)
        .filter(my_children(&a).await?)
        .lock_exclusive();
    let student = db.one(mine).await?.ok_or(NOT_FOUND)?.id;
    let (_, all) = of_child(db, year.id, student).await?.ok_or(NOT_FOUND)?;
    let that_day = all.filter(on_day(b.day)).order_by_desc(H::CreatedAt);
    let latest = db.one(that_day).await?.ok_or(NOT_FOUND)?.created_at;
    let seen_at = std::cmp::max(tapped, latest);
    let q = homework_seen::Entity::find()
        .filter(Seen::StudentId.eq(student))
        .filter(Seen::SetOn.eq(b.day))
        .filter(Seen::UserId.eq(a.user.id));
    if let Some(row) = db.one(q).await? {
        if row.seen_at < latest {
            let q = homework_seen::Entity::update_many()
                .col_expr(Seen::SeenAt, Expr::value(seen_at))
                .filter(Seen::Id.eq(row.id));
            db.update(q).await?;
        }
    } else {
        let row = homework_seen::ActiveModel {
            student_id: Set(student),
            set_on: Set(b.day),
            user_id: Set(a.user.id),
            seen_at: Set(seen_at),
            ..Default::default()
        };
        db.insert(row).await?;
    }
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SayDone {
    /// False takes it back
    done: bool,
}

/// As a student, say "I've done it" about my homework, or take that back
///
/// Only while the teacher has noted nothing: 409 `homework_checked` after that, because the check
/// counts. 404 for homework of another section or of a subject I do not take, and for a parent.
#[utoipa::path(put, path = "/me/homework/{id}/done", tag = "homework", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 409, body = ApiError)))]
pub async fn say_done(a: Auth, Path(id): Path<u64>, Json(b): Json<SayDone>) -> Res<StatusCode> {
    let db = &a.db;
    if !a.roles.contains(&Role::Student) {
        return Err(NOT_FOUND);
    }
    let year = shared_year(db).await?;
    let me = students::Entity::find().filter(my_students(&a).await?);
    let me = db.one(me).await?.ok_or(NOT_FOUND)?.id;
    // Only my own homework, before anything is held
    let (_, mine) = of_child(db, year.id, me).await?.ok_or(NOT_FOUND)?;
    if db.one(mine.filter(H::Id.eq(id))).await?.is_none() {
        return Err(NOT_FOUND);
    }
    // Then the homework, after the year, as for a teacher who checks it: the two take turns
    let q = of_year(year.id).filter(H::Id.eq(id)).lock_exclusive();
    db.one(q).await?.ok_or(NOT_FOUND)?;
    let checked = homework_submissions::Entity::find()
        .filter(C::HomeworkId.eq(id))
        .filter(C::StudentId.eq(me))
        .filter(C::Status.is_in(HomeworkCheck::iter()));
    if db.one(checked).await?.is_some() {
        return Err(err(StatusCode::CONFLICT, "homework_checked"));
    }
    let said = || {
        homework_said_done::Entity::find()
            .filter(D::HomeworkId.eq(id))
            .filter(D::StudentId.eq(me))
    };
    match (b.done, db.one(said()).await?) {
        (true, None) => {
            let row = homework_said_done::ActiveModel {
                homework_id: Set(id),
                student_id: Set(me),
                ..Default::default()
            };
            db.insert(row).await?;
        }
        (false, Some(_)) => {
            let q = homework_said_done::Entity::delete_many()
                .filter(D::HomeworkId.eq(id))
                .filter(D::StudentId.eq(me));
            db.delete(q).await?;
        }
        // Said again as it is
        _ => return Ok(StatusCode::NO_CONTENT),
    }
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_message_has_both_languages_and_fits() {
        let section = |class: &str, name: &str| SectionName {
            section_id: 1,
            class_id: 1,
            class_name: class.into(),
            section_name: name.into(),
        };
        let subject = |name: &str, name_hi: Option<&str>| subjects::Model {
            id: 1,
            school_id: 1,
            name: name.into(),
            name_hi: name_hi.map(Into::into),
            code: None,
            is_active: true,
        };
        let day: NaiveDate = "2026-12-28".parse().unwrap();
        let maths = subject("Maths", Some("गणित"));
        assert_eq!(
            message_text("Page 5", day, &section("5", "A"), &maths),
            (
                "Homework 5-A: Maths / होमवर्क: गणित".into(),
                "कक्षा 5-A के लिए गणित का होमवर्क: “Page 5”। इसे 28/12/2026 तक पूरा करना है।\n\n\
                 Homework in Maths for class 5-A: “Page 5”. The last day is 28/12/2026."
                    .into()
            )
        );
        // As long as the columns let everything be
        let (long, title) = ("ज".repeat(80), "ख".repeat(HOMEWORK_TITLE_MAX));
        let place = section(&"क".repeat(40), &"ग".repeat(20));
        for (name, hi) in [
            (&*long, None),
            (&long, Some(&*long)),
            (&long, Some("गणित")),
            ("Maths", Some(&long)),
        ] {
            let (head, body) = message_text(&title, day, &place, &subject(name, hi));
            assert!(head.chars().count() <= TITLE_MAX, "{head}");
            assert!(head.contains(&place.label()), "{head}");
            assert!(head.contains(hi.filter(|h| *h != long).unwrap_or("")));
            assert!(name == long || head.contains("Maths"), "{head}");
            assert!(body.chars().count() <= crate::notify::BODY_MAX, "{body}");
            assert_eq!(body.matches(&title).count(), 2);
            assert_eq!(body.matches("28/12/2026").count(), 2);
        }
    }

    #[test]
    fn a_last_day_lies_between_today_and_the_end_of_the_year() {
        let day = |s: &str| s.parse::<NaiveDate>().unwrap();
        let year = academic_years::Model {
            id: 1,
            school_id: 1,
            name: String::new(),
            starts_on: day("2026-04-01"),
            ends_on: day("2027-03-31"),
            days_off: "------E".into(),
            is_current: true,
        };
        let code = |due: &str, today: &str| {
            let answer = check_due(day(due), day(today), &year);
            answer.err().map(|e| e.code)
        };
        assert_eq!(code("2026-12-28", "2026-12-28"), None);
        assert_eq!(code("2027-03-31", "2026-12-28"), None);
        assert_eq!(code("2026-12-27", "2026-12-28"), Some("due_in_past"));
        assert_eq!(code("2027-04-01", "2026-12-28"), Some("day_outside_year"));
        // The office has not started the next year yet
        assert_eq!(code("2027-04-02", "2027-04-01"), Some("day_outside_year"));
    }
}
