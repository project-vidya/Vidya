//! The syllabus: for each class (not section), subject and exam of the class's gradebook, the chapters in
//! their order, in English and in Hindi (docs/SYLLABUS.md). Without an exam a list is for the whole year.
//! The office keeps it on the panel (`ChangeSyllabus`); staff of the class and the families of its students
//! read it. A family sees only its own children's class, and only the subjects a child takes.
//!
//! What is held, in this order: the year (shared), then the class. A list is saved whole, with the
//! `version` of the class's syllabus it was changed from.

use crate::{
    auth::{Auth, my_students},
    class_subjects::Taken,
    db::SchoolDb,
    error::*,
    models::*,
    people::current_year,
    requests::typed,
    rights::{Permission, Reach},
    setup::shared_year,
    timetable::version_of,
};
use axum::{
    Json,
    extract::{Path, Query},
    http::StatusCode,
};
use sea_orm::*;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{BTreeMap, HashMap, HashSet};
use syllabus_chapters::Column as Ch;
use utoipa::{IntoParams, ToSchema};

/// Letters of a chapter's name
const TITLE_MAX: usize = 200;
/// Chapters of one list
const CHAPTERS_MAX: usize = 60;

#[derive(Serialize, ToSchema)]
pub struct SyllabusExam {
    pub id: u64,
    pub name: String,
    pub name_hi: Option<String>,
}

#[derive(Serialize, ToSchema)]
pub struct Chapter {
    /// From 1
    pub position: u16,
    pub title: String,
    pub title_hi: Option<String>,
}

#[derive(Serialize, ToSchema)]
pub struct ChapterList {
    /// Empty: for the whole year
    pub exam_id: Option<u64>,
    pub chapters: Vec<Chapter>,
}

#[derive(Serialize, ToSchema)]
pub struct SubjectSyllabus {
    pub subject_id: u64,
    pub name: String,
    pub name_hi: Option<String>,
    pub optional: bool,
    /// Only those with chapters
    pub lists: Vec<ChapterList>,
}

#[derive(Serialize, ToSchema)]
pub struct ClassSyllabus {
    pub class_id: u64,
    pub class_name: String,
    /// Such as 2026-27
    pub year: String,
    /// The exams of the class's gradebook, in their order. Empty without a gradebook
    pub exams: Vec<SyllabusExam>,
    /// The subjects of the class this year, in the order of the school's subjects
    pub subjects: Vec<SubjectSyllabus>,
    /// To send back with a change
    pub version: String,
    pub may_change: bool,
}

/// The exams of the class's gradebook in this year.
async fn exams_of(db: &SchoolDb, year: u64, class: u64) -> Res<Vec<exams::Model>> {
    use gradebooks::Column as G;
    let q = gradebooks::Entity::find()
        .filter(G::AcademicYearId.eq(year))
        .filter(G::ClassId.eq(class));
    let Some(book) = db.one(q).await? else {
        return Ok(vec![]);
    };
    let q = exams::Entity::find()
        .filter(exams::Column::GradebookId.eq(book.id))
        .order_by_asc(exams::Column::Position)
        .order_by_asc(exams::Column::Id);
    Ok(db.all(q).await?)
}

async fn chapters_of(db: &SchoolDb, year: u64, class: u64) -> Res<Vec<syllabus_chapters::Model>> {
    let q = syllabus_chapters::Entity::find()
        .filter(Ch::AcademicYearId.eq(year))
        .filter(Ch::ClassId.eq(class))
        .order_by_asc(Ch::SubjectId)
        .order_by_asc(Ch::ExamId)
        .order_by_asc(Ch::Position);
    Ok(db.all(q).await?)
}

/// Stands for every chapter of the class in the year.
fn version(rows: &[syllabus_chapters::Model]) -> String {
    let all: Vec<_> = rows
        .iter()
        .map(|r| {
            (
                r.id,
                r.subject_id,
                r.exam_id,
                r.position,
                &r.title,
                &r.title_hi,
            )
        })
        .collect();
    version_of(&all)
}

/// The syllabus of a class in a year, with only these subjects when `only` says so.
async fn build(
    db: &SchoolDb,
    year: &academic_years::Model,
    class: &classes::Model,
    only: Option<&[u64]>,
) -> Res<ClassSyllabus> {
    use class_subjects::Column as Cs;
    let q = class_subjects::Entity::find()
        .filter(Cs::AcademicYearId.eq(year.id))
        .filter(Cs::ClassId.eq(class.id));
    let mut offered = db.all(q).await?;
    if let Some(only) = only {
        offered.retain(|c| only.contains(&c.subject_id));
    }
    let q = subjects::Entity::find()
        .filter(subjects::Column::Id.is_in(offered.iter().map(|c| c.subject_id)))
        .order_by_asc(subjects::Column::Name);
    let named = db.all(q).await?;
    let optional: HashMap<u64, bool> = offered.iter().map(|c| (c.subject_id, c.optional)).collect();
    let exams = exams_of(db, year.id, class.id).await?;
    let rows = chapters_of(db, year.id, class.id).await?;
    let mut lists: BTreeMap<(u64, Option<u64>), Vec<Chapter>> = BTreeMap::new();
    for r in &rows {
        lists
            .entry((r.subject_id, r.exam_id))
            .or_default()
            .push(Chapter {
                position: r.position,
                title: r.title.clone(),
                title_hi: r.title_hi.clone(),
            });
    }
    let exam_order: HashMap<u64, usize> =
        exams.iter().enumerate().map(|(i, e)| (e.id, i)).collect();
    let subjects = named.into_iter().map(|s| {
        let mut own: Vec<ChapterList> = lists
            .iter()
            .filter(|((subject, exam), _)| {
                *subject == s.id && exam.is_none_or(|e| exam_order.contains_key(&e))
            })
            .map(|((_, exam), chapters)| ChapterList {
                exam_id: *exam,
                chapters: chapters
                    .iter()
                    .map(|c| Chapter {
                        position: c.position,
                        title: c.title.clone(),
                        title_hi: c.title_hi.clone(),
                    })
                    .collect(),
            })
            .collect();
        // The exams in their order, the whole year last
        own.sort_by_key(|l| l.exam_id.map_or(usize::MAX, |e| exam_order[&e]));
        SubjectSyllabus {
            optional: optional.get(&s.id).copied().unwrap_or_default(),
            subject_id: s.id,
            name: s.name,
            name_hi: s.name_hi,
            lists: own,
        }
    });
    Ok(ClassSyllabus {
        class_id: class.id,
        class_name: class.name.clone(),
        year: year.name.clone(),
        exams: exams
            .into_iter()
            .map(|e| SyllabusExam {
                id: e.id,
                name: e.name,
                name_hi: e.name_hi,
            })
            .collect(),
        subjects: subjects.collect(),
        version: version(&rows),
        may_change: false,
    })
}

// ── Staff ───────────────────────────────────────────────────────────────────

/// Whoever changes it, or sees the whole school, reads every class; a teacher the classes they teach.
async fn may_see(a: &Auth, year: u64, class: u64) -> Res<bool> {
    use teacher_assignments::Column as Ta;
    let whole = [Permission::ChangeSyllabus, Permission::SeeSchool];
    if whole.iter().any(|p| a.rights.reach(*p) == Reach::School) {
        return Ok(true);
    }
    let q = teachers::Entity::find().filter(teachers::Column::UserId.eq(a.user.id));
    let Some(me) = a.db.one(q).await? else {
        return Ok(false);
    };
    let q = sections::Entity::find().filter(sections::Column::ClassId.eq(class));
    let sections: Vec<u64> = a.db.all(q).await?.into_iter().map(|s| s.id).collect();
    let q = teacher_assignments::Entity::find()
        .filter(Ta::AcademicYearId.eq(year))
        .filter(Ta::TeacherId.eq(me.id))
        .filter(Ta::SectionId.is_in(sections));
    Ok(a.db.count(q).await? > 0)
}

async fn class(db: &SchoolDb, id: u64) -> Res<classes::Model> {
    db.one(classes::Entity::find_by_id(id))
        .await?
        .ok_or(NOT_FOUND)
}

/// The syllabus of a class in the current year
///
/// For who changes it and who sees the whole school, and for the teachers of the class.
#[utoipa::path(get, operation_id = "class_syllabus", path = "/classes/{id}/syllabus", tag = "syllabus", params(("id" = u64, Path)),
    responses((status = 200, body = ClassSyllabus), (status = 404, body = ApiError)))]
pub async fn of_class(a: Auth, Path(id): Path<u64>) -> Res<Json<ClassSyllabus>> {
    let db = &a.db;
    let year = current_year(db).await?;
    let class = class(db, id).await?;
    if !may_see(&a, year.id, id).await? {
        return Err(NOT_FOUND);
    }
    let mut all = build(db, &year, &class, None).await?;
    all.may_change = !a.looking_back && a.rights.reach(Permission::ChangeSyllabus) == Reach::School;
    Ok(Json(all))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NewChapter {
    /// Up to 200 letters
    title: String,
    title_hi: Option<String>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SetChapters {
    subject_id: u64,
    /// One of the class's gradebook. Empty: for the whole year
    exam_id: Option<u64>,
    /// In their order, up to 60. Empty: none any more
    chapters: Vec<NewChapter>,
    /// `version` of the class's syllabus that was changed. 409 `syllabus_changed` when it is not the newest
    version: String,
}

#[derive(Serialize, ToSchema)]
pub struct SyllabusSaved {
    /// The new `version` of the class's syllabus
    pub version: String,
}

/// Save the chapters of one subject for one exam of a class, as a whole list
#[utoipa::path(put, operation_id = "set_syllabus", path = "/classes/{id}/syllabus", tag = "syllabus", params(("id" = u64, Path)),
    responses((status = 200, body = SyllabusSaved), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn set_chapters(
    a: Auth,
    Path(id): Path<u64>,
    Json(b): Json<SetChapters>,
) -> Res<Json<SyllabusSaved>> {
    use class_subjects::Column as Cs;
    let db = &a.db;
    let year = shared_year(db).await?;
    let q = classes::Entity::find_by_id(id).lock_exclusive();
    db.one(q).await?.ok_or(NOT_FOUND)?;
    let q = class_subjects::Entity::find()
        .filter(Cs::AcademicYearId.eq(year.id))
        .filter(Cs::ClassId.eq(id))
        .filter(Cs::SubjectId.eq(b.subject_id));
    if db.count(q).await? == 0 {
        return Err(bad("not_in_class"));
    }
    if let Some(exam) = b.exam_id {
        let exams = exams_of(db, year.id, id).await?;
        if !exams.iter().any(|e| e.id == exam) {
            return Err(NOT_FOUND);
        }
    }
    if b.chapters.len() > CHAPTERS_MAX {
        return Err(bad("too_many_chapters"));
    }
    let mut rows = vec![];
    for (i, c) in b.chapters.iter().enumerate() {
        let title = typed(&c.title, TITLE_MAX, "chapter_needed")?;
        let title_hi = match c.title_hi.as_deref().map(str::trim) {
            None | Some("") => None,
            Some(hi) => Some(typed(hi, TITLE_MAX, "chapter_needed")?),
        };
        rows.push(syllabus_chapters::ActiveModel {
            academic_year_id: Set(year.id),
            class_id: Set(id),
            subject_id: Set(b.subject_id),
            exam_id: Set(b.exam_id),
            position: Set(i as u16 + 1),
            title: Set(title),
            title_hi: Set(title_hi),
            ..Default::default()
        });
    }
    let before = chapters_of(db, year.id, id).await?;
    if version(&before) != b.version {
        return Err(err(StatusCode::CONFLICT, "syllabus_changed"));
    }
    let count = |rows: &[syllabus_chapters::Model]| {
        let of = rows
            .iter()
            .filter(|r| r.subject_id == b.subject_id && r.exam_id == b.exam_id);
        of.count()
    };
    let old = count(&before);
    let q = syllabus_chapters::Entity::delete_many()
        .filter(Ch::AcademicYearId.eq(year.id))
        .filter(Ch::ClassId.eq(id))
        .filter(Ch::SubjectId.eq(b.subject_id));
    let q = match b.exam_id {
        Some(exam) => q.filter(Ch::ExamId.eq(exam)),
        None => q.filter(Ch::ExamId.is_null()),
    };
    db.delete(q).await?;
    let new = rows.len();
    if !rows.is_empty() {
        db.insert_many(rows).await?;
    }
    let saved = chapters_of(db, year.id, id).await?;
    // The log names the list and how many chapters it has, not the chapters
    let list = json!({ "class_id": id, "subject_id": b.subject_id, "exam_id": b.exam_id });
    let (before, after) = (
        json!({ "list": list, "chapters": old }),
        json!({ "list": list, "chapters": new }),
    );
    db.audit(
        &a.actor,
        "syllabus_saved",
        "syllabus",
        Some(id),
        Some(before),
        Some(after),
    )
    .await?;
    let version = version(&saved);
    a.db.commit().await?;
    Ok(Json(SyllabusSaved { version }))
}

// ── Families ────────────────────────────────────────────────────────────────

#[derive(Serialize, ToSchema)]
pub struct ChildSyllabus {
    /// The student, by `id`
    pub id: u64,
    pub name: String,
    pub name_hi: Option<String>,
    #[serde(flatten)]
    pub syllabus: ClassSyllabus,
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct MySyllabusQuery {
    /// One of my children, by `id`. Empty: all of them
    student_id: Option<u64>,
}

/// The syllabus of my children's classes, or for a student the own one, with only the subjects each takes
#[utoipa::path(get, operation_id = "my_syllabus", path = "/me/syllabus", tag = "syllabus", params(MySyllabusQuery),
    responses((status = 200, body = Vec<ChildSyllabus>)))]
pub async fn mine(a: Auth, Query(q): Query<MySyllabusQuery>) -> Res<Json<Vec<ChildSyllabus>>> {
    use student_enrollments::Column as En;
    let db = &a.db;
    let year = current_year(db).await?;
    let mut find = students::Entity::find()
        .filter(my_students(&a).await?)
        .filter(students::Column::Status.eq("ACTIVE"))
        .order_by_asc(students::Column::Id);
    if let Some(one) = q.student_id {
        find = find.filter(students::Column::Id.eq(one));
    }
    let own = db.all(find).await?;
    let q = student_enrollments::Entity::find()
        .filter(En::AcademicYearId.eq(year.id))
        .filter(En::StudentId.is_in(own.iter().map(|s| s.id)));
    let enrolled = db.all(q).await?;
    let ids: Vec<u64> = enrolled.iter().map(|e| e.id).collect();
    let taken = Taken::of(db, year.id, &ids).await?;
    let mut classes: HashMap<u64, classes::Model> = HashMap::new();
    let mut all = vec![];
    for s in own {
        let Some(e) = enrolled.iter().find(|e| e.student_id == s.id) else {
            continue;
        };
        if let std::collections::hash_map::Entry::Vacant(v) = classes.entry(e.class_id) {
            v.insert(class(db, e.class_id).await?);
        }
        let subjects = taken.subjects(e.id, e.class_id);
        let syllabus = build(db, &year, &classes[&e.class_id], Some(&subjects)).await?;
        all.push(ChildSyllabus {
            id: s.id,
            name: s.name,
            name_hi: s.name_hi,
            syllabus,
        });
    }
    Ok(Json(all))
}

// ── A new year ──────────────────────────────────────────────────────────────

/// Copy missing lists only for subjects offered in the target year. Match exams by name so another
/// run after setting up a gradebook can add its lists without replacing earlier work. The caller
/// holds the year lock.
pub(crate) async fn copy_to(db: &SchoolDb, from: u64, to: u64) -> Res<u64> {
    let offered = crate::class_subjects::offerings(db, to).await?;
    let q = syllabus_chapters::Entity::find().filter(Ch::AcademicYearId.eq(from));
    let mut old = db.all(q).await?;
    old.retain(|r| offered.contains(&(r.class_id, r.subject_id)));
    let q = syllabus_chapters::Entity::find().filter(Ch::AcademicYearId.eq(to));
    let there: HashSet<_> = db
        .all(q)
        .await?
        .into_iter()
        .map(|r| (r.class_id, r.subject_id, r.exam_id))
        .collect();
    let classes: HashSet<u64> = old.iter().map(|r| r.class_id).collect();
    let mut rows = vec![];
    for class in classes {
        let before: HashMap<u64, String> = exams_of(db, from, class)
            .await?
            .into_iter()
            .map(|e| (e.id, e.name))
            .collect();
        let after: HashMap<String, u64> = exams_of(db, to, class)
            .await?
            .into_iter()
            .map(|e| (e.name, e.id))
            .collect();
        for r in old.iter().filter(|r| r.class_id == class) {
            let exam = match r.exam_id {
                None => None,
                Some(e) => match before.get(&e).and_then(|name| after.get(name)) {
                    Some(new) => Some(*new),
                    // No such exam in the new gradebook: nothing to hang it on
                    None => continue,
                },
            };
            if there.contains(&(class, r.subject_id, exam)) {
                continue;
            }
            rows.push(syllabus_chapters::ActiveModel {
                academic_year_id: Set(to),
                class_id: Set(class),
                subject_id: Set(r.subject_id),
                exam_id: Set(exam),
                position: Set(r.position),
                title: Set(r.title.clone()),
                title_hi: Set(r.title_hi.clone()),
                ..Default::default()
            });
        }
    }
    let copied = rows.len() as u64;
    db.insert_many(rows).await?;
    Ok(copied)
}
