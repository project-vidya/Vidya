//! Class tests (module Exams), see `docs/CLASS_TESTS.md`. A subject teacher plans a test for a section
//! from the page of the class, enters its marks like a register (a number or absent), and shares them:
//! then each family gets the own child's mark in one message, and the marks change no more. Only the
//! teachers and the office see the marks of the whole class. Class tests never count on the report card.

use crate::{
    auth::{Auth, my_students, share_users},
    class_subjects::{self, Taken},
    codes::family_of_each,
    db::SchoolDb,
    error::*,
    gradebook::{Pupil, Year, pupils, subject_names, year_of},
    homework::HomeworkSubject,
    models::*,
    notify::{About, TITLE_MAX, cut_both, tell},
    people::current_year,
    rights::Permission,
    setup::{Made, shared_year},
    superadmin::today_in_india,
    timetable::section_named,
};
use axum::{
    Json,
    extract::{Path, Query},
    http::StatusCode,
};
use chrono::{DateTime, NaiveDate, Utc};
use class_test_marks::Column as Cm;
use class_tests::Column as Ct;
use rust_decimal::Decimal;
use sea_orm::{sea_query::Expr, *};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{BTreeMap, HashMap, HashSet};
use utoipa::{IntoParams, ToSchema};

const TOPIC_MAX: usize = 150;
const MAX_MARKS: u32 = 1000;
/// Marks of one save: a section
const MARKS_MAX: usize = 500;

fn topic_of(typed: &str) -> Res<String> {
    let topic = typed.split_whitespace().collect::<Vec<_>>().join(" ");
    match (1..=TOPIC_MAX).contains(&topic.chars().count()) {
        true => Ok(topic),
        false => Err(bad("topic_wrong")),
    }
}

/// Above zero up to 1000, at most two places after the point.
fn max_of(max: Decimal) -> Res<Decimal> {
    match max > Decimal::ZERO && max <= Decimal::from(MAX_MARKS) && max.round_dp(2) == max {
        true => Ok(max),
        false => Err(bad("max_marks_wrong")),
    }
}

/// Such as 16 or 16.5: no zeros after the point.
fn shown(d: Decimal) -> String {
    d.normalize().to_string()
}

/// The average of the marks, absent left out. None without any.
fn average(all: &[class_test_marks::Model]) -> Option<Decimal> {
    let marks: Vec<Decimal> = all.iter().filter_map(|m| m.marks).collect();
    match marks.is_empty() {
        true => None,
        false => Some((marks.iter().sum::<Decimal>() / Decimal::from(marks.len())).round_dp(2)),
    }
}

async fn marks_of(db: &SchoolDb, tests: &[u64]) -> Res<HashMap<u64, Vec<class_test_marks::Model>>> {
    if tests.is_empty() {
        return Ok(HashMap::new());
    }
    let q = class_test_marks::Entity::find().filter(Cm::ClassTestId.is_in(tests.to_vec()));
    let mut of: HashMap<u64, Vec<class_test_marks::Model>> = HashMap::new();
    for m in db.all(q).await? {
        of.entry(m.class_test_id).or_default().push(m);
    }
    Ok(of)
}

/// Those of the section who take the subject: in the current year only those still at school.
async fn takers(db: &SchoolDb, year: &Year, section: u64, subject: u64) -> Res<Vec<Pupil>> {
    let all = pupils(db, year, section).await?;
    let enrolments: Vec<u64> = all.iter().map(|p| p.enrolment).collect();
    let taken = Taken::of(db, year.model.id, &enrolments).await?;
    Ok(all
        .into_iter()
        .filter(|p| taken.takes(p.enrolment, p.class_id, subject))
        .collect())
}

/// The logins of the families of these children that are not blocked: held, with the own one, in the
/// order of `lock_users`, before the first row that names them.
async fn families(a: &Auth, children: &[u64]) -> Res<HashMap<u64, Vec<u64>>> {
    let db = &a.db;
    let logins = family_of_each(db, children).await?;
    let all = logins.values().flatten().copied().chain([a.user.id]);
    let held = share_users(db, all.collect::<Vec<_>>()).await?;
    let active: HashSet<u64> = held.iter().filter(|u| u.is_active).map(|u| u.id).collect();
    Ok(logins
        .into_iter()
        .map(|(child, family)| {
            (
                child,
                family.into_iter().filter(|u| active.contains(u)).collect(),
            )
        })
        .collect())
}

fn subject_pair(names: &HashMap<u64, subjects::Model>, id: u64) -> (String, Option<String>) {
    let s = names.get(&id);
    (
        s.map_or(String::new(), |s| s.name.clone()),
        s.and_then(|s| s.name_hi.clone()),
    )
}

// ── The tests of a section ──────────────────────────────────────────────────

#[derive(Serialize, ToSchema)]
pub struct ClassTestRow {
    pub id: u64,
    pub subject_id: u64,
    pub subject: String,
    pub subject_hi: Option<String>,
    pub held_on: NaiveDate,
    pub topic: String,
    #[schema(value_type = f64)]
    pub max_marks: Decimal,
    /// The families heard of the plan
    pub told: bool,
    /// Each family got the own child's mark: nothing changes any more
    pub shared_at: Option<DateTime<Utc>>,
    /// Who take the subject
    pub students: usize,
    /// Of them, with a mark or absent
    pub entered: usize,
    /// This person may enter marks, share them, or take the test back
    pub may_enter: bool,
}

#[derive(Serialize, ToSchema)]
pub struct SectionTests {
    pub section_id: u64,
    pub class_name: String,
    pub section_name: String,
    /// The subjects this person may plan a test in here, by name
    pub may_plan: Vec<HomeworkSubject>,
    /// This year's tests of the subjects that this person sees, the latest day first
    pub tests: Vec<ClassTestRow>,
}

/// The class tests of a section this year
#[utoipa::path(get, path = "/sections/{id}/class-tests", tag = "class tests", params(("id" = u64, Path)),
    responses((status = 200, body = SectionTests), (status = 404, body = ApiError)))]
pub async fn section_tests(a: Auth, Path(section): Path<u64>) -> Res<Json<SectionTests>> {
    let db = &a.db;
    let year = year_of(db, current_year(db).await?.id).await?;
    let y = year.model.id;
    let seen = a.subjects(Permission::SeeMarks, y).await?;
    let named = section_named(db, section).await?;
    if !seen.any(section) {
        return Err(NOT_FOUND);
    }
    let enter = a.subjects(Permission::EnterMarks, y).await?;
    let names = subject_names(db).await?;
    let offered = class_subjects::of_sections(db, y, Some(section)).await?;
    let mut may_plan: Vec<HomeworkSubject> = offered
        .iter()
        .filter(|(s, subject)| *s == section && enter.has(section, *subject))
        .map(|(_, subject)| {
            let (name, name_hi) = subject_pair(&names, *subject);
            HomeworkSubject {
                id: *subject,
                name,
                name_hi,
            }
        })
        .collect();
    may_plan.sort_by(|a, b| (&a.name, a.id).cmp(&(&b.name, b.id)));
    let q = class_tests::Entity::find()
        .filter(Ct::AcademicYearId.eq(y))
        .filter(Ct::SectionId.eq(section))
        .order_by_desc(Ct::HeldOn)
        .order_by_desc(Ct::Id);
    let all: Vec<class_tests::Model> = db.all(q).await?;
    let all: Vec<_> = all
        .into_iter()
        .filter(|t| seen.has(section, t.subject_id))
        .collect();
    let ids: Vec<u64> = all.iter().map(|t| t.id).collect();
    let mut marks = marks_of(db, &ids).await?;
    let pupils = pupils(db, &year, section).await?;
    let enrolments: Vec<u64> = pupils.iter().map(|p| p.enrolment).collect();
    let taken = Taken::of(db, y, &enrolments).await?;
    let tests = all.into_iter().map(|t| {
        let takers: HashSet<u64> = pupils
            .iter()
            .filter(|p| taken.takes(p.enrolment, p.class_id, t.subject_id))
            .map(|p| p.enrolment)
            .collect();
        let own = marks.remove(&t.id).unwrap_or_default();
        let (subject, subject_hi) = subject_pair(&names, t.subject_id);
        ClassTestRow {
            entered: own
                .iter()
                .filter(|m| takers.contains(&m.enrollment_id))
                .count(),
            students: takers.len(),
            may_enter: t.shared_at.is_none() && enter.has(section, t.subject_id),
            told: t.told_at.is_some(),
            id: t.id,
            subject_id: t.subject_id,
            subject,
            subject_hi,
            held_on: t.held_on,
            topic: t.topic,
            max_marks: t.max_marks,
            shared_at: t.shared_at,
        }
    });
    Ok(Json(SectionTests {
        section_id: section,
        class_name: named.class_name,
        section_name: named.section_name,
        may_plan,
        tests: tests.collect(),
    }))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NewClassTest {
    subject_id: u64,
    /// In this school year
    held_on: NaiveDate,
    /// Up to 150 letters, such as Fractions
    topic: String,
    /// Above 0, up to 1000
    #[schema(value_type = f64)]
    max_marks: Decimal,
    /// Tell the students and their parents now
    tell: bool,
}

fn plan_text(t: &class_tests::Model, subject: &(String, Option<String>)) -> (String, String) {
    let (name, name_hi) = (&subject.0, subject.1.as_ref().unwrap_or(&subject.0));
    let fixed = "Class test:  / कक्षा टेस्ट: ".chars().count();
    let (first, second) = cut_both(name, name_hi, TITLE_MAX - fixed);
    let head = format!("Class test: {first} / कक्षा टेस्ट: {second}");
    let day = t.held_on.format("%d/%m/%Y");
    let (topic, max) = (&t.topic, shown(t.max_marks));
    let body = format!(
        "{name_hi} का टेस्ट {day} को: “{topic}”, {max} अंकों का।\n\n\
         {name} test on {day}: “{topic}”, out of {max}."
    );
    (head, body)
}

/// Plan a class test of an own subject
///
/// With `tell`, the students who take the subject and their parents get one message now, and see the
/// test in the app until its day.
/// 422 `not_in_class`, `not_in_year`, `topic_wrong`, `max_marks_wrong`.
#[utoipa::path(post, path = "/sections/{id}/class-tests", tag = "class tests", params(("id" = u64, Path)),
    responses((status = 200, body = Made), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn plan(
    a: Auth,
    Path(section): Path<u64>,
    Json(b): Json<NewClassTest>,
) -> Res<Json<Made>> {
    let db = &a.db;
    let year = shared_year(db).await?;
    let y = year.id;
    let enter = a.subjects(Permission::EnterMarks, y).await?;
    let named = section_named(db, section).await?;
    if !enter.has(section, b.subject_id) {
        return Err(NOT_FOUND);
    }
    let offered = class_subjects::of_sections(db, y, Some(section)).await?;
    if !offered.contains(&(section, b.subject_id)) {
        return Err(bad("not_in_class"));
    }
    if b.held_on < year.starts_on || b.held_on > year.ends_on {
        return Err(bad("not_in_year"));
    }
    let topic = topic_of(&b.topic)?;
    let max_marks = max_of(b.max_marks)?;
    let year = year_of(db, y).await?;
    let to = match b.tell {
        true => {
            let takers = takers(db, &year, section, b.subject_id).await?;
            let children: Vec<u64> = takers.iter().map(|p| p.id).collect();
            let families = families(&a, &children).await?;
            let all: std::collections::BTreeSet<u64> = families.into_values().flatten().collect();
            all.into_iter().collect()
        }
        false => vec![],
    };
    let told = (!to.is_empty()).then(Utc::now);
    let row = class_tests::ActiveModel {
        academic_year_id: Set(y),
        section_id: Set(section),
        subject_id: Set(b.subject_id),
        held_on: Set(b.held_on),
        topic: Set(topic),
        max_marks: Set(max_marks),
        version: Set(0),
        created_by: Set(a.user.id),
        told_at: Set(told),
        ..Default::default()
    };
    let id = db.insert(row).await?;
    let names = subject_names(db).await?;
    let subject = subject_pair(&names, b.subject_id);
    if !to.is_empty() {
        let test = db
            .one(class_tests::Entity::find_by_id(id))
            .await?
            .ok_or(NOT_FOUND)?;
        let (title, body) = plan_text(&test, &subject);
        tell(
            db,
            vec![About {
                kind: "class_test",
                title,
                body,
                student: None,
                by: Some(a.user.id),
                to,
            }],
        )
        .await?;
    }
    let after = json!({ "section": named.label(), "subject": subject.0, "held_on": b.held_on,
        "told": told.is_some() });
    db.audit(
        &a.actor,
        "class_test_planned",
        "class_test",
        Some(id),
        None,
        Some(after),
    )
    .await?;
    a.db.commit().await?;
    Ok(Json(Made { id }))
}

// ── One test ────────────────────────────────────────────────────────────────

/// A test and what is around it. `hold`: the year and then the test, until the end of the
/// transaction, so that saves take turns.
struct Held {
    test: class_tests::Model,
    year: Year,
    takers: Vec<Pupil>,
}

impl Held {
    /// 404 when this person does not see the subject in the section.
    async fn take(a: &Auth, id: u64, hold: bool) -> Res<Self> {
        let db = &a.db;
        if hold {
            shared_year(db).await?;
        }
        let q = class_tests::Entity::find_by_id(id);
        let q = match hold {
            true => q.lock_exclusive(),
            false => q,
        };
        let test = db.one(q).await?.ok_or(NOT_FOUND)?;
        let year = year_of(db, test.academic_year_id).await?;
        let seen = a.subjects(Permission::SeeMarks, year.model.id).await?;
        if !seen.has(test.section_id, test.subject_id) {
            return Err(NOT_FOUND);
        }
        let takers = takers(db, &year, test.section_id, test.subject_id).await?;
        Ok(Self { test, year, takers })
    }

    async fn may_enter(&self, a: &Auth) -> Res<bool> {
        let enter = a
            .subjects(Permission::EnterMarks, self.year.model.id)
            .await?;
        let open = !self.year.closed && self.test.shared_at.is_none();
        Ok(open && enter.has(self.test.section_id, self.test.subject_id))
    }

    /// Refuses whatever this person may not change now.
    async fn to_change(&self, a: &Auth, version: u32) -> Res<()> {
        if self.year.closed {
            return Err(bad("year_closed"));
        }
        if self.test.shared_at.is_some() {
            return Err(bad("test_shared"));
        }
        if !self.may_enter(a).await? {
            return Err(NOT_FOUND);
        }
        match version == self.test.version {
            true => Ok(()),
            false => Err(err(StatusCode::CONFLICT, "marks_changed")),
        }
    }
}

#[derive(Serialize, ToSchema)]
pub struct ClassTestStudent {
    pub id: u64,
    pub student_id: String,
    pub name: String,
    pub name_hi: Option<String>,
    pub roll_no: Option<u16>,
    #[schema(value_type = Option<f64>)]
    pub marks: Option<Decimal>,
    pub absent: bool,
}

#[derive(Serialize, ToSchema)]
pub struct ClassTest {
    pub id: u64,
    pub section_id: u64,
    pub class_name: String,
    pub section_name: String,
    pub subject_id: u64,
    pub subject: String,
    pub subject_hi: Option<String>,
    pub held_on: NaiveDate,
    pub topic: String,
    #[schema(value_type = f64)]
    pub max_marks: Decimal,
    pub told: bool,
    pub shared_at: Option<DateTime<Utc>>,
    /// Send it back with a save
    pub version: u32,
    /// This person may enter marks, share them, or take the test back
    pub may_enter: bool,
    /// Of the marks, absent left out
    #[schema(value_type = Option<f64>)]
    pub average: Option<Decimal>,
    /// Who takes the subject, by roll number
    pub students: Vec<ClassTestStudent>,
}

/// One class test with the marks of the class
#[utoipa::path(get, path = "/class-tests/{id}", tag = "class tests", params(("id" = u64, Path)),
    responses((status = 200, body = ClassTest), (status = 404, body = ApiError)))]
pub async fn one_test(a: Auth, Path(id): Path<u64>) -> Res<Json<ClassTest>> {
    let db = &a.db;
    let held = Held::take(&a, id, false).await?;
    let t = &held.test;
    let named = section_named(db, t.section_id).await?;
    let all = marks_of(db, &[id]).await?.remove(&id).unwrap_or_default();
    let by: HashMap<u64, &class_test_marks::Model> =
        all.iter().map(|m| (m.enrollment_id, m)).collect();
    let names = subject_names(db).await?;
    let (subject, subject_hi) = subject_pair(&names, t.subject_id);
    let students = held.takers.iter().map(|p| ClassTestStudent {
        id: p.id,
        student_id: p.student_id.clone(),
        name: p.name.clone(),
        name_hi: p.name_hi.clone(),
        roll_no: p.roll_no,
        marks: by.get(&p.enrolment).and_then(|m| m.marks),
        absent: by.get(&p.enrolment).is_some_and(|m| m.is_absent),
    });
    Ok(Json(ClassTest {
        may_enter: held.may_enter(&a).await?,
        students: students.collect(),
        average: average(&all),
        id,
        section_id: t.section_id,
        class_name: named.class_name,
        section_name: named.section_name,
        subject_id: t.subject_id,
        subject,
        subject_hi,
        held_on: t.held_on,
        topic: t.topic.clone(),
        max_marks: t.max_marks,
        told: t.told_at.is_some(),
        shared_at: t.shared_at,
        version: t.version,
    }))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct OneTestMark {
    /// The student, by `id`
    pub student_id: u64,
    /// Neither: the mark is taken away
    #[schema(value_type = Option<f64>)]
    #[serde(default)]
    pub marks: Option<Decimal>,
    #[serde(default)]
    pub absent: bool,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SaveTestMarks {
    /// Of the test that was loaded. 409 `marks_changed` when somebody saved meanwhile
    version: u32,
    /// Students not named keep what they have
    marks: Vec<OneTestMark>,
}

#[derive(Serialize, ToSchema)]
pub struct TestSaved {
    /// The test's version now
    pub version: u32,
}

/// Save marks of a class test
///
/// Only its teacher sees them, and the office, until they are shared.
/// 409 `marks_changed`. 422 `test_shared`, `year_closed`, `marks_too_high`, `not_taking_subject`.
#[utoipa::path(put, path = "/class-tests/{id}/marks", tag = "class tests", params(("id" = u64, Path)),
    responses((status = 200, body = TestSaved), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn save_marks(
    a: Auth,
    Path(id): Path<u64>,
    Json(b): Json<SaveTestMarks>,
) -> Res<Json<TestSaved>> {
    let db = &a.db;
    let held = Held::take(&a, id, true).await?;
    let t = &held.test;
    if b.marks.len() > MARKS_MAX {
        return Err(bad("too_many_rows"));
    }
    let takers: HashMap<u64, u64> = held.takers.iter().map(|p| (p.id, p.enrolment)).collect();
    let old: HashMap<u64, (Option<Decimal>, bool)> = marks_of(db, &[id])
        .await?
        .remove(&id)
        .unwrap_or_default()
        .into_iter()
        .map(|m| (m.enrollment_id, (m.marks, m.is_absent)))
        .collect();
    let mut asked: BTreeMap<u64, (Option<Decimal>, bool)> = BTreeMap::new();
    for m in b.marks {
        let e = *takers.get(&m.student_id).ok_or(bad("not_taking_subject"))?;
        if m.absent && m.marks.is_some() {
            return Err(bad("not_understood"));
        }
        if let Some(n) = m.marks {
            if n < Decimal::ZERO || n.round_dp(2) != n {
                return Err(bad("not_understood"));
            }
            if n > t.max_marks {
                return Err(bad("marks_too_high"));
            }
        }
        if asked.insert(e, (m.marks, m.absent)).is_some() {
            return Err(bad("not_understood"));
        }
    }
    let none = (None, false);
    let changed: Vec<(u64, (Option<Decimal>, bool))> = asked
        .into_iter()
        .filter(|(e, m)| old.get(e).unwrap_or(&none) != m)
        .collect();
    // Saved again as it is, also because the answer was lost, is no change
    if changed.is_empty() {
        return Ok(Json(TestSaved { version: t.version }));
    }
    held.to_change(&a, b.version).await?;
    let gone: Vec<u64> = changed.iter().map(|(e, _)| *e).collect();
    let q = class_test_marks::Entity::delete_many()
        .filter(Cm::ClassTestId.eq(id))
        .filter(Cm::EnrollmentId.is_in(gone));
    db.delete(q).await?;
    let rows = changed.iter().filter(|(_, m)| *m != none);
    let rows = rows.map(|(e, (marks, absent))| class_test_marks::ActiveModel {
        class_test_id: Set(id),
        enrollment_id: Set(*e),
        marks: Set(*marks),
        is_absent: Set(*absent),
        entered_by: Set(a.user.id),
        ..Default::default()
    });
    db.insert_many(rows.collect()).await?;
    let version = t.version + 1;
    let q = class_tests::Entity::update_many()
        .col_expr(Ct::Version, Expr::value(version))
        .filter(Ct::Id.eq(id));
    db.update(q).await?;
    let after = json!({ "changed": changed.len() });
    db.audit(
        &a.actor,
        "class_test_marks_saved",
        "class_test",
        Some(id),
        None,
        Some(after),
    )
    .await?;
    a.db.commit().await?;
    Ok(Json(TestSaved { version }))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ShareTest {
    /// Of the test that was looked at
    version: u32,
}

fn result_text(
    t: &class_tests::Model,
    subject: &(String, Option<String>),
    mark: (Option<Decimal>, bool),
) -> (String, String) {
    let (name, name_hi) = (&subject.0, subject.1.as_ref().unwrap_or(&subject.0));
    let max = shown(t.max_marks);
    let (en, hi) = match mark {
        (Some(m), _) => (
            format!("{name} test result: {} out of {max}", shown(m)),
            format!("{name_hi} टेस्ट: {max} में से {}", shown(m)),
        ),
        _ => (
            format!("{name} test: absent"),
            format!("{name_hi} टेस्ट: अनुपस्थित"),
        ),
    };
    let fixed = " / ".chars().count();
    let (first, second) = cut_both(&en, &hi, TITLE_MAX - fixed);
    let day = t.held_on.format("%d/%m/%Y");
    let topic = &t.topic;
    let body = format!("{hi}। {day}, “{topic}”।\n\n{en}. {day}, “{topic}”.");
    (format!("{first} / {second}"), body)
}

/// Share the marks of a class test with the families
///
/// Each student who takes the subject and the parents get one message with the own mark, or that the
/// child was absent. After this the marks do not change.
/// 409 `marks_changed`. 422 `marks_missing`: every student needs a mark or absent. `test_shared`.
#[utoipa::path(post, path = "/class-tests/{id}/share", tag = "class tests", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn share(a: Auth, Path(id): Path<u64>, Json(b): Json<ShareTest>) -> Res<StatusCode> {
    let db = &a.db;
    let held = Held::take(&a, id, true).await?;
    held.to_change(&a, b.version).await?;
    let t = &held.test;
    let marks: HashMap<u64, (Option<Decimal>, bool)> = marks_of(db, &[id])
        .await?
        .remove(&id)
        .unwrap_or_default()
        .into_iter()
        .map(|m| (m.enrollment_id, (m.marks, m.is_absent)))
        .collect();
    if held.takers.is_empty()
        || held
            .takers
            .iter()
            .any(|p| !marks.contains_key(&p.enrolment))
    {
        return Err(bad("marks_missing"));
    }
    let children: Vec<u64> = held.takers.iter().map(|p| p.id).collect();
    let mut families = families(&a, &children).await?;
    let names = subject_names(db).await?;
    let subject = subject_pair(&names, t.subject_id);
    let mut messages = vec![];
    for p in &held.takers {
        let to = families.remove(&p.id).unwrap_or_default();
        if to.is_empty() {
            continue;
        }
        let (title, body) = result_text(t, &subject, marks[&p.enrolment]);
        messages.push(About {
            kind: "class_test_result",
            title,
            body,
            student: Some(p.id),
            by: Some(a.user.id),
            to,
        });
    }
    let q = class_tests::Entity::update_many()
        .col_expr(Ct::SharedAt, Expr::value(Utc::now()))
        .col_expr(Ct::SharedBy, Expr::value(a.user.id))
        .filter(Ct::Id.eq(id));
    db.update(q).await?;
    tell(db, messages).await?;
    let after = json!({ "students": held.takers.len() });
    db.audit(
        &a.actor,
        "class_test_shared",
        "class_test",
        Some(id),
        None,
        Some(after),
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct VersionQuery {
    /// Of the test that was looked at
    version: u32,
}

/// Take back a class test that was not shared, with its marks
///
/// 409 `marks_changed`. 422 `test_shared`.
#[utoipa::path(delete, operation_id = "delete_class_test", path = "/class-tests/{id}", tag = "class tests",
    params(("id" = u64, Path), VersionQuery),
    responses((status = 204), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn take_back(
    a: Auth,
    Path(id): Path<u64>,
    Query(q): Query<VersionQuery>,
) -> Res<StatusCode> {
    let db = &a.db;
    let held = Held::take(&a, id, true).await?;
    held.to_change(&a, q.version).await?;
    db.delete(class_test_marks::Entity::delete_many().filter(Cm::ClassTestId.eq(id)))
        .await?;
    db.delete(class_tests::Entity::delete_many().filter(Ct::Id.eq(id)))
        .await?;
    let before = json!({ "section": held.test.section_id, "subject": held.test.subject_id,
        "held_on": held.test.held_on });
    db.audit(
        &a.actor,
        "class_test_taken_back",
        "class_test",
        Some(id),
        Some(before),
        None,
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// ── For families ────────────────────────────────────────────────────────────

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct ChildQuery {
    /// The child, by `id`. A student leaves it out
    student: Option<u64>,
}

#[derive(Serialize, ToSchema)]
pub struct ComingTest {
    pub subject: String,
    pub subject_hi: Option<String>,
    pub held_on: NaiveDate,
    pub topic: String,
    #[schema(value_type = f64)]
    pub max_marks: Decimal,
}

#[derive(Serialize, ToSchema)]
pub struct TestResult {
    pub subject: String,
    pub subject_hi: Option<String>,
    pub held_on: NaiveDate,
    pub topic: String,
    #[schema(value_type = f64)]
    pub max_marks: Decimal,
    /// The own child's
    #[schema(value_type = Option<f64>)]
    pub marks: Option<Decimal>,
    pub absent: bool,
    /// Of the class, absent left out
    #[schema(value_type = Option<f64>)]
    pub average: Option<Decimal>,
}

#[derive(Serialize, ToSchema)]
pub struct MyClassTests {
    /// The day in India
    pub today: NaiveDate,
    /// Tests the families were told of, from today, the nearest first
    pub coming: Vec<ComingTest>,
    /// Tests whose marks were shared, the latest first
    pub results: Vec<TestResult>,
}

/// The class tests of a child of mine, or of myself as a student, this year: what is coming, and the
/// own marks with the class average
#[utoipa::path(get, path = "/me/class-tests", tag = "class tests", params(ChildQuery),
    responses((status = 200, body = MyClassTests), (status = 404, body = ApiError)))]
pub async fn my_tests(a: Auth, Query(q): Query<ChildQuery>) -> Res<Json<MyClassTests>> {
    use student_enrollments::Column as En;
    let db = &a.db;
    let mine = students::Entity::find().filter(my_students(&a).await?);
    let mine = match q.student {
        Some(id) => mine.filter(students::Column::Id.eq(id)),
        None => mine,
    };
    let all = db.all(mine).await?;
    let student = match (q.student, all.len()) {
        (_, 1) => all.into_iter().next().ok_or(NOT_FOUND)?,
        _ => return Err(NOT_FOUND),
    };
    let today = today_in_india();
    let mut out = MyClassTests {
        today,
        coming: vec![],
        results: vec![],
    };
    let year = current_year(db).await?.id;
    let q = student_enrollments::Entity::find()
        .filter(En::StudentId.eq(student.id))
        .filter(En::AcademicYearId.eq(year));
    let Some(e) = db.one(q).await?.filter(|_| student.status == "ACTIVE") else {
        return Ok(Json(out));
    };
    let taken = Taken::of(db, year, &[e.id]).await?;
    let q = class_tests::Entity::find()
        .filter(Ct::AcademicYearId.eq(year))
        .filter(Ct::SectionId.eq(e.section_id))
        .order_by_desc(Ct::HeldOn)
        .order_by_desc(Ct::Id);
    let tests: Vec<_> = db.all(q).await?;
    let tests: Vec<_> = tests
        .into_iter()
        .filter(|t| taken.takes(e.id, e.class_id, t.subject_id))
        .collect();
    let shared: Vec<u64> = tests
        .iter()
        .filter(|t| t.shared_at.is_some())
        .map(|t| t.id)
        .collect();
    let mut marks = marks_of(db, &shared).await?;
    let names = subject_names(db).await?;
    for t in tests {
        let (subject, subject_hi) = subject_pair(&names, t.subject_id);
        match t.shared_at {
            Some(_) => {
                let all = marks.remove(&t.id).unwrap_or_default();
                let own = all.iter().find(|m| m.enrollment_id == e.id);
                out.results.push(TestResult {
                    marks: own.and_then(|m| m.marks),
                    absent: own.is_some_and(|m| m.is_absent),
                    average: average(&all),
                    subject,
                    subject_hi,
                    held_on: t.held_on,
                    topic: t.topic,
                    max_marks: t.max_marks,
                });
            }
            None if t.told_at.is_some() && t.held_on >= today => out.coming.push(ComingTest {
                subject,
                subject_hi,
                held_on: t.held_on,
                topic: t.topic,
                max_marks: t.max_marks,
            }),
            None => {}
        }
    }
    out.coming.reverse();
    Ok(Json(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn marks_read_as_written() {
        assert_eq!(shown(Decimal::new(1600, 2)), "16");
        assert_eq!(shown(Decimal::new(165, 1)), "16.5");
    }

    #[test]
    fn the_average_leaves_absent_out() {
        let m = |marks: Option<i64>| class_test_marks::Model {
            id: 0,
            school_id: 0,
            class_test_id: 0,
            enrollment_id: 0,
            marks: marks.map(Decimal::from),
            is_absent: marks.is_none(),
            entered_by: 0,
        };
        assert_eq!(
            average(&[m(Some(10)), m(None), m(Some(15))]),
            Some(Decimal::new(1250, 2))
        );
        assert_eq!(average(&[m(None)]), None);
    }

    #[test]
    fn a_result_fits_a_title() {
        let t = class_tests::Model {
            id: 0,
            school_id: 0,
            academic_year_id: 0,
            section_id: 0,
            subject_id: 0,
            held_on: NaiveDate::from_ymd_opt(2027, 1, 5).unwrap_or_default(),
            topic: "Fractions".into(),
            max_marks: Decimal::from(20),
            version: 0,
            created_by: 0,
            told_at: None,
            shared_at: None,
            shared_by: None,
        };
        let s = ("Mathematics".to_string(), Some("गणित".to_string()));
        let (title, body) = result_text(&t, &s, (Some(Decimal::from(16)), false));
        assert_eq!(
            title,
            "Mathematics test result: 16 out of 20 / गणित टेस्ट: 20 में से 16"
        );
        assert!(body.contains("05/01/2027"));
        let (title, _) = result_text(&t, &s, (None, true));
        assert_eq!(title, "Mathematics test: absent / गणित टेस्ट: अनुपस्थित");
        let (title, _) = plan_text(&t, &s);
        assert!(title.chars().count() <= TITLE_MAX);
    }
}
