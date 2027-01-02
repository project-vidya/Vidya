//! Subjects of a class: each class has its own for each school year. Some are optional, and the office
//! says which students take one of those. Teachers, lessons and assignments of a section are only
//! about subjects of its class.

use crate::{
    auth::Auth,
    db::SchoolDb,
    error::*,
    models::*,
    people::{active_enrolled, current_year},
    rights::Permission,
    setup::{locked_year, section},
};
use axum::{
    Json,
    extract::{Path, Query},
    http::StatusCode,
};
use class_subjects::Column as Cs;
use sea_orm::*;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use student_enrollments::Column as En;
use student_subjects::Column as Ss;
use utoipa::{IntoParams, ToSchema};

const SUBJECTS_MAX: usize = 100;
/// At once
const STUDENTS_MAX: usize = 200;

// ── What counts ─────────────────────────────────────────────────────────────

/// What a class has in a year: subject, and whether it is optional.
type OfClass = BTreeMap<u64, bool>;

/// The one place that says whether a student takes a subject: every compulsory one of the class of
/// the enrolment in that year, and an optional one only when the office has said so. `class`: what
/// that class has in that year. `chosen`: what is stored for the enrolment.
fn takes(class: &OfClass, chosen: &BTreeSet<u64>, subject: u64) -> bool {
    let optional = class.get(&subject);
    optional.is_some_and(|optional| !optional || chosen.contains(&subject))
}

/// The optional subjects of the class that the student takes.
fn optional_taken(class: &OfClass, chosen: &BTreeSet<u64>) -> BTreeSet<u64> {
    let optional = class.iter().filter(|(_, optional)| **optional);
    let ids = optional.map(|(subject, _)| *subject);
    ids.filter(|s| takes(class, chosen, *s)).collect()
}

/// Which subjects the class of each section has in a year, as section and subject: of one section, or
/// of all. The one place that says whether a subject is one of a section.
pub(crate) async fn of_sections(
    db: &SchoolDb,
    year: u64,
    section: Option<u64>,
) -> Res<HashSet<(u64, u64)>> {
    use sections::Column as Se;
    #[derive(FromQueryResult)]
    struct Row {
        id: u64,
        subject_id: u64,
    }
    let link: RelationDef = sections::Entity::belongs_to(class_subjects::Entity)
        .from((Se::SchoolId, Se::ClassId))
        .to((Cs::SchoolId, Cs::ClassId))
        .into();
    let mut q = sections::Entity::find()
        .join(JoinType::InnerJoin, link)
        .filter(Cs::AcademicYearId.eq(year))
        .select_only()
        .column(Se::Id)
        .column(Cs::SubjectId);
    if let Some(section) = section {
        q = q.filter(Se::Id.eq(section));
    }
    let rows = db.rows::<_, Row>(q).await?.into_iter();
    Ok(rows.map(|r| (r.id, r.subject_id)).collect())
}

fn of_year(year: u64) -> Select<class_subjects::Entity> {
    class_subjects::Entity::find().filter(Cs::AcademicYearId.eq(year))
}

/// The class and subject pairs that a syllabus can refer to in the target year.
pub(crate) async fn offerings(db: &SchoolDb, year: u64) -> Res<HashSet<(u64, u64)>> {
    let rows = db.all(of_year(year)).await?;
    let pairs = rows.into_iter().map(|r| (r.class_id, r.subject_id));
    Ok(pairs.collect())
}

/// What each class has in a year.
fn by_class(rows: &[class_subjects::Model]) -> HashMap<u64, OfClass> {
    let mut all: HashMap<u64, OfClass> = HashMap::new();
    for r in rows {
        let class = all.entry(r.class_id).or_default();
        class.insert(r.subject_id, r.optional);
    }
    all
}

async fn of_class(db: &SchoolDb, year: u64, class: u64) -> Res<OfClass> {
    let rows = db.all(of_year(year).filter(Cs::ClassId.eq(class))).await?;
    Ok(by_class(&rows).remove(&class).unwrap_or_default())
}

/// What is stored for these enrolments, whether it counts or not.
async fn stored(db: &SchoolDb, enrolments: &[u64]) -> Res<HashMap<u64, BTreeSet<u64>>> {
    let mut all: HashMap<u64, BTreeSet<u64>> = HashMap::new();
    for part in enrolments.chunks(1000) {
        let q = student_subjects::Entity::find().filter(Ss::EnrollmentId.is_in(part.to_vec()));
        for r in db.all(q).await? {
            all.entry(r.enrollment_id).or_default().insert(r.subject_id);
        }
    }
    Ok(all)
}

/// Which subjects the students of a year take: of those whose enrolments were asked for.
pub(crate) struct Taken {
    classes: HashMap<u64, OfClass>,
    chosen: HashMap<u64, BTreeSet<u64>>,
}

impl Taken {
    pub(crate) async fn of(db: &SchoolDb, year: u64, enrolments: &[u64]) -> Res<Self> {
        Ok(Self {
            classes: by_class(&db.all(of_year(year)).await?),
            chosen: stored(db, enrolments).await?,
        })
    }

    /// Whether the student with this enrolment in this class takes the subject.
    pub(crate) fn takes(&self, enrolment: u64, class: u64, subject: u64) -> bool {
        let none = BTreeSet::new();
        let chosen = self.chosen.get(&enrolment).unwrap_or(&none);
        let class = self.classes.get(&class);
        class.is_some_and(|class| takes(class, chosen, subject))
    }

    /// All that this student takes.
    pub(crate) fn subjects(&self, enrolment: u64, class: u64) -> Vec<u64> {
        let all = self.classes.get(&class).into_iter().flat_map(|c| c.keys());
        let all = all.copied();
        all.filter(|s| self.takes(enrolment, class, *s)).collect()
    }
}

fn chosen_row(enrolment: u64, subject: u64) -> student_subjects::ActiveModel {
    student_subjects::ActiveModel {
        enrollment_id: Set(enrolment),
        subject_id: Set(subject),
        ..Default::default()
    }
}

/// Copy the offerings of classes that have none yet in the new year.
pub(crate) async fn copy_offerings(db: &SchoolDb, old: u64, new: u64) -> Res<u64> {
    let before = db.all(of_year(old)).await?;
    let there = db.all(of_year(new)).await?;
    let there: HashSet<u64> = there.into_iter().map(|c| c.class_id).collect();
    let rows = before.iter().filter(|c| !there.contains(&c.class_id));
    let rows = rows.map(|c| class_subjects::ActiveModel {
        academic_year_id: Set(new),
        class_id: Set(c.class_id),
        subject_id: Set(c.subject_id),
        optional: Set(c.optional),
        ..Default::default()
    });
    let rows: Vec<_> = rows.collect();
    let copied = rows.len() as u64;
    db.insert_many(rows).await?;
    Ok(copied)
}

/// When the new year starts, a student goes on with what they take now, where the new class offers
/// it as optional.
pub(crate) async fn take_over(db: &SchoolDb, old: u64, new: u64) -> Res<()> {
    copy_offerings(db, old, new).await?;
    let before = db.all(of_year(old)).await?;
    let enrolled = |year| student_enrollments::Entity::find().filter(En::AcademicYearId.eq(year));
    let was = db.all(enrolled(old)).await?;
    let now = db.all(enrolled(new)).await?;
    let ids: Vec<u64> = was.iter().chain(&now).map(|e| e.id).collect();
    let chosen = stored(db, &ids).await?;
    let was: HashMap<u64, _> = was.into_iter().map(|e| (e.student_id, e)).collect();
    let (old_classes, new_classes) = (by_class(&before), by_class(&db.all(of_year(new)).await?));
    let none = BTreeSet::new();
    let mut rows = vec![];
    for e in now {
        let Some(was) = was.get(&e.student_id) else {
            continue;
        };
        let before = old_classes.get(&was.class_id);
        let class = new_classes.get(&e.class_id);
        let (Some(before), Some(class)) = (before, class) else {
            continue;
        };
        let had = chosen.get(&was.id).unwrap_or(&none);
        // Stored already, when the subject became optional in the new year
        let has = chosen.get(&e.id).unwrap_or(&none);
        let optional = class.iter().filter(|(_, optional)| **optional);
        let kept = optional.map(|(subject, _)| *subject);
        let kept = kept.filter(|s| takes(before, had, *s) && !has.contains(s));
        rows.extend(kept.map(|s| chosen_row(e.id, s)));
    }
    db.insert_many(rows).await?;
    Ok(())
}

// ── The subjects of a class ─────────────────────────────────────────────────

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct YearQuery {
    /// The school year, by `id`. Empty: the current one
    year: Option<u64>,
}

async fn year_of_query(db: &SchoolDb, year: Option<u64>) -> Res<u64> {
    match year {
        Some(id) => {
            let q = academic_years::Entity::find_by_id(id);
            Ok(db.one(q).await?.ok_or(NOT_FOUND)?.id)
        }
        None => Ok(current_year(db).await?.id),
    }
}

/// A year in which the subjects may still be changed: the current one or a later one.
async fn open_year(db: &SchoolDb, current: &academic_years::Model, id: u64) -> Res<u64> {
    let q = academic_years::Entity::find_by_id(id);
    let year = db.one(q).await?.ok_or(NOT_FOUND)?;
    match year.starts_on < current.starts_on {
        true => Err(bad("year_closed")),
        false => Ok(year.id),
    }
}

async fn class(db: &SchoolDb, id: u64) -> Res<()> {
    let q = classes::Entity::find_by_id(id);
    db.one(q).await?.map(|_| ()).ok_or(NOT_FOUND)
}

#[derive(Serialize, FromQueryResult, ToSchema)]
pub struct ClassSubject {
    pub subject_id: u64,
    pub name: String,
    pub name_hi: Option<String>,
    /// Only the students for whom the office says so take it
    pub optional: bool,
}

/// With names, by name.
async fn named(db: &SchoolDb, year: u64, class: u64) -> Res<Vec<ClassSubject>> {
    use subjects::Column as Su;
    let link: RelationDef = class_subjects::Entity::belongs_to(subjects::Entity)
        .from((Cs::SchoolId, Cs::SubjectId))
        .to((Su::SchoolId, Su::Id))
        .into();
    let q = of_year(year)
        .filter(Cs::ClassId.eq(class))
        .join(JoinType::InnerJoin, link)
        .select_only()
        .columns([Cs::SubjectId, Cs::Optional])
        .columns([Su::Name, Su::NameHi])
        .order_by_asc(Su::Name)
        .order_by_asc(Su::Id);
    Ok(db.rows(q).await?)
}

/// The subjects of a class in a school year, by name
#[utoipa::path(get, path = "/classes/{id}/subjects", tag = "school set-up", params(("id" = u64, Path), YearQuery),
    responses((status = 200, body = Vec<ClassSubject>), (status = 404, body = ApiError)))]
pub async fn list_class_subjects(
    a: Auth,
    Path(id): Path<u64>,
    Query(q): Query<YearQuery>,
) -> Res<Json<Vec<ClassSubject>>> {
    let db = &a.db;
    class(db, id).await?;
    let year = year_of_query(db, q.year).await?;
    Ok(Json(named(db, year, id).await?))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct OneClassSubject {
    subject_id: u64,
    optional: bool,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SetClassSubjects {
    /// The school year, by `id`
    year: u64,
    /// Up to 100
    subjects: Vec<OneClassSubject>,
}

/// Whether somebody teaches one of these subjects in a section of the class that year, or it is in a
/// timetable or an assignment there.
async fn in_use(db: &SchoolDb, year: u64, class: u64, subjects: &[u64]) -> Res<bool> {
    use {
        homework::Column as H, teacher_assignments::Column as Ta, timetable_entries::Column as T,
    };
    if subjects.is_empty() {
        return Ok(false);
    }
    let q = sections::Entity::find().filter(sections::Column::ClassId.eq(class));
    let sections: Vec<u64> = db.all(q).await?.into_iter().map(|s| s.id).collect();
    let taught = teacher_assignments::Entity::find()
        .filter(Ta::AcademicYearId.eq(year))
        .filter(Ta::SectionId.is_in(sections.clone()))
        .filter(Ta::SubjectId.is_in(subjects.to_vec()));
    let lessons = timetable_entries::Entity::find()
        .filter(T::AcademicYearId.eq(year))
        .filter(T::SectionId.is_in(sections.clone()))
        .filter(T::SubjectId.is_in(subjects.to_vec()));
    let work = homework::Entity::find()
        .filter(H::AcademicYearId.eq(year))
        .filter(H::DeletedAt.is_null())
        .filter(H::SectionId.is_in(sections))
        .filter(H::SubjectId.is_in(subjects.to_vec()));
    Ok(db.one(taught.limit(1)).await?.is_some()
        || db.one(lessons.limit(1)).await?.is_some()
        || db.one(work.limit(1)).await?.is_some())
}

/// Stores these optional subjects for everybody who is in the class that year.
async fn keep_taking(db: &SchoolDb, year: u64, class: u64, subjects: &[u64]) -> Res<()> {
    let q = student_enrollments::Entity::find()
        .filter(En::AcademicYearId.eq(year))
        .filter(En::ClassId.eq(class));
    let enrolments: Vec<u64> = db.all(q).await?.into_iter().map(|e| e.id).collect();
    // Some were stored before, when the subject was optional the last time
    let chosen = stored(db, &enrolments).await?;
    let mut rows = vec![];
    for enrolment in enrolments {
        let has = chosen.get(&enrolment);
        let missing = subjects.iter().copied();
        let missing = missing.filter(|s| !has.is_some_and(|has| has.contains(s)));
        rows.extend(missing.map(|s| chosen_row(enrolment, s)));
    }
    db.insert_many(rows).await?;
    Ok(())
}

/// Say which subjects a class has in a school year. Replaces what was there
///
/// Where a compulsory subject becomes optional, every student of the class that year goes on with it.
///
/// 409 `in_use`: one that would go has a teacher, a lesson or an assignment in this class that year.
/// 422 `year_closed`: the school year is over.
#[utoipa::path(put, path = "/classes/{id}/subjects", tag = "school set-up", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn set_class_subjects(
    a: Auth,
    Path(id): Path<u64>,
    Json(b): Json<SetClassSubjects>,
) -> Res<StatusCode> {
    let db = &a.db;
    // Whoever names teachers, saves lessons or sets an assignment waits, and no new year starts
    let current = locked_year(db).await?;
    class(db, id).await?;
    let year = open_year(db, &current, b.year).await?;
    if b.subjects.len() > SUBJECTS_MAX {
        return Err(bad("too_many_rows"));
    }
    let wanted: OfClass = b
        .subjects
        .iter()
        .map(|s| (s.subject_id, s.optional))
        .collect();
    if wanted.len() != b.subjects.len() {
        return Err(err(StatusCode::CONFLICT, "already_exists"));
    }
    let q = subjects::Entity::find()
        .filter(subjects::Column::Id.is_in(wanted.keys().copied()))
        .filter(subjects::Column::IsActive.eq(true));
    if db.all(q).await?.len() != wanted.len() {
        return Err(NOT_FOUND);
    }
    let old = of_class(db, year, id).await?;
    // Saved again as it was is no change
    if old == wanted {
        return Ok(StatusCode::NO_CONTENT);
    }
    let gone = old.keys().filter(|s| !wanted.contains_key(s));
    let gone: Vec<u64> = gone.copied().collect();
    if in_use(db, year, id, &gone).await? {
        return Err(err(StatusCode::CONFLICT, "in_use"));
    }
    let q = class_subjects::Entity::delete_many()
        .filter(Cs::AcademicYearId.eq(year))
        .filter(Cs::ClassId.eq(id));
    db.delete(q).await?;
    let rows = wanted
        .iter()
        .map(|(subject, optional)| class_subjects::ActiveModel {
            academic_year_id: Set(year),
            class_id: Set(id),
            subject_id: Set(*subject),
            optional: Set(*optional),
            ..Default::default()
        });
    db.insert_many(rows.collect()).await?;
    let loosened = wanted
        .iter()
        .filter(|(subject, optional)| **optional && old.get(*subject) == Some(&false));
    let loosened: Vec<u64> = loosened.map(|(subject, _)| *subject).collect();
    if !loosened.is_empty() {
        keep_taking(db, year, id, &loosened).await?;
    }
    let logged = |all: &OfClass| json!({ "year": year, "subject_and_optional": all.iter().collect::<Vec<_>>() });
    db.audit(
        &a.actor,
        "class_subjects_set",
        "class",
        Some(id),
        Some(logged(&old)),
        Some(logged(&wanted)),
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// ── Who takes an optional one ───────────────────────────────────────────────

#[derive(Serialize, FromQueryResult, ToSchema)]
pub struct StudentChoice {
    pub id: u64,
    pub student_id: String,
    pub name: String,
    pub name_hi: Option<String>,
    pub roll_no: Option<u16>,
    #[serde(skip)]
    enrolment: u64,
    /// The optional subjects of the class that the student takes
    #[sea_orm(skip)]
    pub subject_ids: Vec<u64>,
}

#[derive(Serialize, ToSchema)]
pub struct StudentSubjects {
    /// The school year that is shown, by `id`
    pub year_id: u64,
    /// The optional subjects of the class, by name
    pub subjects: Vec<ClassSubject>,
    /// Who is in the section that year, by roll number
    pub students: Vec<StudentChoice>,
}

/// Which optional subjects the students of a section take in a school year
#[utoipa::path(get, path = "/sections/{id}/student-subjects", tag = "school set-up", params(("id" = u64, Path), YearQuery),
    responses((status = 200, body = StudentSubjects), (status = 404, body = ApiError)))]
pub async fn list_student_subjects(
    a: Auth,
    Path(id): Path<u64>,
    Query(q): Query<YearQuery>,
) -> Res<Json<StudentSubjects>> {
    use students::Column as St;
    let db = &a.db;
    let section = section(db, id).await?;
    let year = year_of_query(db, q.year).await?;
    if !a
        .sections(Permission::SeeStudents, year)
        .await?
        .has(Some(id))
    {
        return Err(NOT_FOUND);
    }
    let q = active_enrolled(year)
        .filter(En::SectionId.eq(id))
        .select_only()
        .column_as(St::Id, "id")
        .column_as(St::AdmissionNo, "student_id")
        .column_as(St::Name, "name")
        .column_as(St::NameHi, "name_hi")
        .column(En::RollNo)
        .column_as(En::Id, "enrolment")
        .order_by_asc(En::RollNo)
        .order_by_asc(St::Id);
    let mut students: Vec<StudentChoice> = db.rows(q).await?;
    let class = of_class(db, year, section.class_id).await?;
    let ids: Vec<u64> = students.iter().map(|s| s.enrolment).collect();
    let chosen = stored(db, &ids).await?;
    let none = BTreeSet::new();
    for s in &mut students {
        let chosen = chosen.get(&s.enrolment).unwrap_or(&none);
        s.subject_ids = optional_taken(&class, chosen).into_iter().collect();
    }
    let mut subjects = named(db, year, section.class_id).await?;
    subjects.retain(|s| s.optional);
    Ok(Json(StudentSubjects {
        year_id: year,
        subjects,
        students,
    }))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct OneChoice {
    /// The student, by `id`
    id: u64,
    /// All the optional subjects the student takes, up to 100
    subject_ids: Vec<u64>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SetStudentSubjects {
    /// The school year, by `id`: only the current one
    year: u64,
    /// Up to 200. Students who are not named keep what they have
    students: Vec<OneChoice>,
}

/// Say which optional subjects students of a section take in the current school year
///
/// 404 also when one of the students is not in the section that year. Then nothing is saved.
/// 422 `only_this_year`: `year` is not the current one.
#[utoipa::path(put, path = "/sections/{id}/student-subjects", tag = "school set-up", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn set_student_subjects(
    a: Auth,
    Path(id): Path<u64>,
    Json(b): Json<SetStudentSubjects>,
) -> Res<StatusCode> {
    let db = &a.db;
    // Nobody moves a student or changes the subjects of the class meanwhile
    let current = locked_year(db).await?;
    let section = section(db, id).await?;
    // A later year gets its choices when it starts: saving the move-up plan again would lose them
    if b.year != current.id {
        return Err(bad("only_this_year"));
    }
    let year = current.id;
    if !a
        .sections(Permission::ChangeStudents, year)
        .await?
        .has(Some(id))
    {
        return Err(NOT_FOUND);
    }
    if b.students.len() > STUDENTS_MAX {
        return Err(bad("too_many_rows"));
    }
    let mut wanted: BTreeMap<u64, BTreeSet<u64>> = BTreeMap::new();
    for s in &b.students {
        if s.subject_ids.len() > SUBJECTS_MAX {
            return Err(bad("too_many_rows"));
        }
        let subjects: BTreeSet<u64> = s.subject_ids.iter().copied().collect();
        if subjects.len() != s.subject_ids.len() || wanted.insert(s.id, subjects).is_some() {
            return Err(bad("not_understood"));
        }
    }
    let class = of_class(db, year, section.class_id).await?;
    let mut asked = wanted.values().flatten();
    if asked.any(|s| class.get(s) != Some(&true)) {
        return Err(bad("not_optional"));
    }
    let q = active_enrolled(year)
        .filter(En::SectionId.eq(id))
        .filter(En::StudentId.is_in(wanted.keys().copied()));
    let enrolled = db.all(q).await?;
    if enrolled.len() != wanted.len() {
        return Err(NOT_FOUND);
    }
    let ids: Vec<u64> = enrolled.iter().map(|e| e.id).collect();
    let chosen = stored(db, &ids).await?;
    let none = BTreeSet::new();
    let changed: Vec<_> = enrolled
        .iter()
        .filter(|e| {
            let chosen = chosen.get(&e.id).unwrap_or(&none);
            optional_taken(&class, chosen) != wanted[&e.student_id]
        })
        .collect();
    // Saved again as it was is no change
    if changed.is_empty() {
        return Ok(StatusCode::NO_CONTENT);
    }
    let q = student_subjects::Entity::delete_many()
        .filter(Ss::EnrollmentId.is_in(changed.iter().map(|e| e.id)));
    db.delete(q).await?;
    let rows = changed.iter().flat_map(|e| {
        let subjects = wanted[&e.student_id].iter();
        subjects.map(|s| chosen_row(e.id, *s))
    });
    db.insert_many(rows.collect()).await?;
    let after: Vec<Value> = changed
        .iter()
        .map(|e| json!([e.student_id, wanted[&e.student_id]]))
        .collect();
    db.audit(
        &a.actor,
        "student_subjects_set",
        "section",
        Some(id),
        None,
        Some(json!({ "year": year, "student_and_subjects": after })),
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
