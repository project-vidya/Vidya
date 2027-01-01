//! Setting up the school: years, classes, sections, subjects, who teaches what, and moving up.

use crate::{
    auth::Auth,
    byhand::block_leaving,
    class_subjects,
    db::SchoolDb,
    error::*,
    import::{bare_class, class_key, class_order},
    models::*,
    people::{active_enrolled, current_year},
    rights::Permission,
    staff::roles_now,
    student_leave::close_waiting,
    substitutes,
    superadmin::{today_in_india, year_of},
    timetable,
};
use axum::{Json, extract::Path, http::StatusCode};
use chrono::NaiveDate;
use sea_orm::{sea_query::Expr, *};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{HashMap, HashSet};
use student_enrollments::Column as En;
use teacher_assignments::Column as Ta;
use utoipa::ToSchema;

const MOVE_MAX: usize = 200;
const TEACHING_MAX: usize = 60;

#[derive(Serialize, ToSchema)]
pub struct Made {
    pub id: u64,
}

// ── Years ───────────────────────────────────────────────────────────────────

/// The current year, held until the end of the transaction. Starting a year, moving up and leaving
/// all take it first, so two admins cannot cross each other.
pub(crate) async fn locked_year(db: &SchoolDb) -> Res<academic_years::Model> {
    locked_year_by_id(db, current_year(db).await?.id).await
}

/// Lock the requested year exclusively if it is still current.
pub(crate) async fn locked_year_by_id(db: &SchoolDb, id: u64) -> Res<academic_years::Model> {
    let q = academic_years::Entity::find_by_id(id).lock_exclusive();
    // Another admin may have started the next year while we waited
    db.one(q)
        .await?
        .filter(|y| y.is_current)
        .ok_or(bad("year_order"))
}

/// The current year, held for what must not cross a new year, a child who moves or leaves, or a
/// change of links, but may cross the others of its kind: at eight in the morning all teachers save
/// at once. Whoever takes `locked_year` waits for these, and they for it.
pub(crate) async fn shared_year(db: &SchoolDb) -> Res<academic_years::Model> {
    loop {
        let id = current_year(db).await?.id;
        let q = academic_years::Entity::find_by_id(id).lock_shared();
        // Otherwise the next year was started while we waited, and is the one that counts
        if let Some(year) = db.one(q).await?.filter(|y| y.is_current) {
            return Ok(year);
        }
    }
}

pub(crate) async fn next_year(
    db: &SchoolDb,
    current: &academic_years::Model,
) -> Res<Option<academic_years::Model>> {
    use academic_years::Column as Y;
    let q = academic_years::Entity::find()
        .filter(Y::StartsOn.gt(current.starts_on))
        .order_by_asc(Y::StartsOn);
    Ok(db.one(q.limit(1)).await?)
}

/// Present students for whom nothing is decided, those without a class this year among them. A child
/// admitted from an enquiry for the next year has a class there and nothing to decide here.
pub(crate) async fn not_moved(db: &SchoolDb, year: &academic_years::Model) -> Res<u64> {
    let present = students::Entity::find().filter(students::Column::Status.eq("ACTIVE"));
    let decided = active_enrolled(year.id).filter(En::Outcome.ne("STUDYING"));
    let present = db.count(present).await?;
    let mut later = 0;
    if let Some(next) = next_year(db, year).await? {
        use admission_enquiries::Column as E;
        let q = admission_enquiries::Entity::find()
            .filter(E::AcademicYearId.eq(next.id))
            .filter(E::StudentId.is_not_null());
        let admitted: Vec<u64> = db
            .all(q)
            .await?
            .iter()
            .filter_map(|e| e.student_id)
            .collect();
        if !admitted.is_empty() {
            let of = async |year| {
                let q = active_enrolled(year).filter(En::StudentId.is_in(admitted.clone()));
                let rows = db.all(q).await?.into_iter().map(|e| e.student_id);
                Res::Ok(rows.collect::<HashSet<u64>>())
            };
            let (here, there) = (of(year.id).await?, of(next.id).await?);
            later = there.difference(&here).count() as u64;
        }
    }
    let decided = db.count(decided).await? + later;
    Ok(present.saturating_sub(decided))
}

#[derive(Serialize, ToSchema)]
pub struct YearRow {
    pub id: u64,
    pub name: String,
    pub starts_on: NaiveDate,
    pub ends_on: NaiveDate,
    pub is_current: bool,
    /// Enrolled in this year
    pub students: u64,
    /// Of the current year: students for whom nothing has been decided yet
    pub not_moved: u64,
}

/// School years, oldest first
#[utoipa::path(get, path = "/years", tag = "school set-up", responses((status = 200, body = Vec<YearRow>)))]
pub async fn list_years(a: Auth) -> Res<Json<Vec<YearRow>>> {
    #[derive(FromQueryResult)]
    struct Count {
        academic_year_id: u64,
        n: i64,
    }
    let q = student_enrollments::Entity::find()
        .select_only()
        .column(En::AcademicYearId)
        .column_as(En::Id.count(), "n")
        .group_by(En::AcademicYearId);
    let counts: HashMap<u64, i64> =
        a.db.rows::<_, Count>(q)
            .await?
            .into_iter()
            .map(|c| (c.academic_year_id, c.n))
            .collect();
    let q = academic_years::Entity::find().order_by_asc(academic_years::Column::StartsOn);
    let mut rows = vec![];
    for y in a.db.all(q).await? {
        rows.push(YearRow {
            students: counts.get(&y.id).map_or(0, |n| *n as u64),
            not_moved: match y.is_current {
                true => not_moved(&a.db, &y).await?,
                false => 0,
            },
            id: y.id,
            name: y.name,
            starts_on: y.starts_on,
            ends_on: y.ends_on,
            is_current: y.is_current,
        });
    }
    Ok(Json(rows))
}

/// Add the next school year
#[utoipa::path(post, path = "/years", tag = "school set-up",
    responses((status = 200, body = Made), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn add_year(a: Auth) -> Res<Json<Made>> {
    let current = current_year(&a.db).await?;
    if next_year(&a.db, &current).await?.is_some() {
        return Err(bad("next_year_exists"));
    }
    let day = current.ends_on.succ_opt().ok_or(NOT_FOUND)?;
    let (name, starts_on, ends_on) = year_of(day).ok_or(NOT_FOUND)?;
    let id =
        a.db.insert(academic_years::ActiveModel {
            name: Set(name.clone()),
            starts_on: Set(starts_on),
            ends_on: Set(ends_on),
            days_off: Set(current.days_off),
            is_current: Set(false),
            ..Default::default()
        })
        .await?;
    let after = json!({ "name": name });
    a.db.audit(
        &a.actor,
        "year_added",
        "academic_year",
        Some(id),
        None,
        Some(after),
    )
    .await?;
    a.db.commit().await?;
    Ok(Json(Made { id }))
}

/// Make the next year the current one
#[utoipa::path(post, path = "/years/{id}/start", tag = "school set-up", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn start_year(a: Auth, Path(id): Path<u64>) -> Res<StatusCode> {
    use academic_years::Column as Y;
    let db = &a.db;
    let old = locked_year(db).await?;
    let new = db
        .one(academic_years::Entity::find_by_id(id))
        .await?
        .ok_or(NOT_FOUND)?;
    if next_year(db, &old).await?.map(|y| y.id) != Some(new.id) {
        return Err(bad("year_order"));
    }
    if not_moved(db, &old).await? > 0 {
        return Err(bad("students_not_moved"));
    }
    if !crate::new_year::all_done(db, new.id).await? {
        return Err(bad("year_steps_open"));
    }
    // Clear the old one first: a school has one current year
    for (year, current) in [(old.id, false), (new.id, true)] {
        let q = academic_years::Entity::update_many()
            .col_expr(Y::IsCurrent, Expr::value(current))
            .filter(Y::Id.eq(year));
        db.update(q).await?;
    }

    let mut gone = vec![];
    for (outcome, status) in [("PASSED_OUT", "ALUMNI"), ("LEFT", "LEFT")] {
        let q = student_enrollments::Entity::find()
            .filter(En::AcademicYearId.eq(old.id))
            .filter(En::Outcome.eq(outcome));
        let ids: Vec<u64> = db.all(q).await?.into_iter().map(|e| e.student_id).collect();
        for part in ids.chunks(1000) {
            use students::Column as St;
            let q = students::Entity::update_many()
                .col_expr(St::Status, Expr::value(status))
                .filter(St::Id.is_in(part.to_vec()));
            db.update(q).await?;
            let q = students::Entity::update_many()
                .col_expr(St::LeftOn, Expr::value(today_in_india()))
                .filter(St::Id.is_in(part.to_vec()))
                .filter(St::LeftOn.is_null());
            db.update(q).await?;
        }
        gone.extend(ids);
    }
    // What waits for an answer was about the old year
    close_waiting(db, None).await?;
    crate::certificates::close_waiting(db, &gone).await?;
    block_leaving(db, &gone).await?;

    // First the subjects of the classes: teachers and lessons are taken only for those
    class_subjects::take_over(db, old.id, new.id).await?;
    let of = |year| teacher_assignments::Entity::find().filter(Ta::AcademicYearId.eq(year));
    if db.count(of(new.id)).await? == 0 {
        let rows = db.all(of(old.id)).await?;
        let q = teachers::Entity::find()
            .filter(teachers::Column::Id.is_in(rows.iter().map(|r| r.teacher_id)));
        let users = db.all(q).await?.into_iter().map(|t| t.user_id).collect();
        let still: HashSet<u64> = teaching(db, users).await?.into_values().collect();
        let offered = class_subjects::of_sections(db, new.id, None).await?;
        let rows = rows.into_iter().filter(|t| still.contains(&t.teacher_id));
        let rows = rows.filter(|t| {
            t.subject_id
                .is_none_or(|s| offered.contains(&(t.section_id, s)))
        });
        let rows = rows.map(|t| teacher_assignments::ActiveModel {
            academic_year_id: Set(new.id),
            teacher_id: Set(t.teacher_id),
            section_id: Set(t.section_id),
            subject_id: Set(t.subject_id),
            ..Default::default()
        });
        db.insert_many(rows.collect()).await?;
    }
    let fitted = timetable::take_over(db, old.id, new.id).await?;
    let (before, after) = (
        json!({ "year": old.name }),
        fitted.noted(json!({ "year": new.name, "students_gone": gone.len() })),
    );
    db.audit(
        &a.actor,
        "year_started",
        "academic_year",
        Some(id),
        Some(before),
        Some(after),
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// ── Classes and sections ────────────────────────────────────────────────────

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NewClass {
    name: String,
    sections: Vec<String>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Named {
    name: String,
}

/// Trimmed, 1 to `max` characters.
pub(crate) fn name_of(s: &str, max: usize) -> Res<String> {
    let s = s.trim();
    match (1..=max).contains(&s.chars().count()) {
        true => Ok(s.into()),
        false => Err(bad("name_wrong")),
    }
}

/// As the Excel import writes a section.
fn section_name(s: &str) -> Res<String> {
    Ok(name_of(s, 20)?.to_uppercase())
}

/// The Excel import takes two names with the same letters and digits for one class.
async fn class_name(db: &SchoolDb, name: &str, own: Option<u64>) -> Res<String> {
    let name = bare_class(&name_of(name, 40)?);
    if class_key(&name).is_empty() {
        return Err(bad("name_wrong"));
    }
    let all = db.all(classes::Entity::find()).await?;
    if all
        .iter()
        .any(|c| Some(c.id) != own && class_key(&c.name) == class_key(&name))
    {
        return Err(err(StatusCode::CONFLICT, "already_exists"));
    }
    Ok(name)
}

async fn add_to_class(db: &SchoolDb, class_id: u64, name: String) -> Res<u64> {
    Ok(db
        .insert(sections::ActiveModel {
            class_id: Set(class_id),
            name: Set(name),
            is_active: Set(true),
            ..Default::default()
        })
        .await?)
}

/// Add a class with its sections
#[utoipa::path(post, path = "/classes", tag = "school set-up",
    responses((status = 200, body = Made), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn add_class(a: Auth, Json(b): Json<NewClass>) -> Res<Json<Made>> {
    let name = class_name(&a.db, &b.name, None).await?;
    let sections = b
        .sections
        .iter()
        .map(|s| section_name(s))
        .collect::<Res<Vec<_>>>()?;
    let id =
        a.db.insert(classes::ActiveModel {
            name: Set(name.clone()),
            sort_order: Set(class_order(&name)),
            is_active: Set(true),
            ..Default::default()
        })
        .await?;
    for s in &sections {
        add_to_class(&a.db, id, s.clone()).await?;
    }
    let after = json!({ "name": name, "sections": sections });
    a.db.audit(
        &a.actor,
        "class_added",
        "class",
        Some(id),
        None,
        Some(after),
    )
    .await?;
    a.db.commit().await?;
    Ok(Json(Made { id }))
}

/// Rename a class
#[utoipa::path(put, path = "/classes/{id}", tag = "school set-up", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 409, body = ApiError)))]
pub async fn rename_class(a: Auth, Path(id): Path<u64>, Json(b): Json<Named>) -> Res<StatusCode> {
    use classes::Column as C;
    let old =
        a.db.one(classes::Entity::find_by_id(id))
            .await?
            .ok_or(NOT_FOUND)?;
    let name = class_name(&a.db, &b.name, Some(id)).await?;
    let q = classes::Entity::update_many()
        .col_expr(C::Name, Expr::value(name.clone()))
        .col_expr(C::SortOrder, Expr::value(class_order(&name)))
        .filter(C::Id.eq(id));
    a.db.update(q).await?;
    let (before, after) = (json!({ "name": old.name }), json!({ "name": name }));
    a.db.audit(
        &a.actor,
        "class_renamed",
        "class",
        Some(id),
        Some(before),
        Some(after),
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Remove a class that has no sections
#[utoipa::path(delete, path = "/classes/{id}", tag = "school set-up", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 409, body = ApiError)))]
pub async fn delete_class(a: Auth, Path(id): Path<u64>) -> Res<StatusCode> {
    let old =
        a.db.one(classes::Entity::find_by_id(id))
            .await?
            .ok_or(NOT_FOUND)?;
    // Its subjects go with it
    use crate::models::class_subjects as its;
    let q = its::Entity::delete_many().filter(its::Column::ClassId.eq(id));
    a.db.delete(q).await?;
    // MySQL refuses while a section or anything else needs it: `in_use`
    a.db.delete(classes::Entity::delete_many().filter(classes::Column::Id.eq(id)))
        .await?;
    let before = json!({ "name": old.name });
    a.db.audit(
        &a.actor,
        "class_deleted",
        "class",
        Some(id),
        Some(before),
        None,
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Add a section to a class
#[utoipa::path(post, path = "/classes/{id}/sections", tag = "school set-up", params(("id" = u64, Path)),
    responses((status = 200, body = Made), (status = 404, body = ApiError), (status = 409, body = ApiError)))]
pub async fn add_section(a: Auth, Path(id): Path<u64>, Json(b): Json<Named>) -> Res<Json<Made>> {
    let class =
        a.db.one(classes::Entity::find_by_id(id))
            .await?
            .ok_or(NOT_FOUND)?;
    let name = section_name(&b.name)?;
    let section = add_to_class(&a.db, id, name.clone()).await?;
    let after = json!({ "class": class.name, "name": name });
    a.db.audit(
        &a.actor,
        "section_added",
        "section",
        Some(section),
        None,
        Some(after),
    )
    .await?;
    a.db.commit().await?;
    Ok(Json(Made { id: section }))
}

pub(crate) async fn section(db: &SchoolDb, id: u64) -> Res<sections::Model> {
    db.one(sections::Entity::find_by_id(id))
        .await?
        .ok_or(NOT_FOUND)
}

/// Rename a section
#[utoipa::path(put, path = "/sections/{id}", tag = "school set-up", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 409, body = ApiError)))]
pub async fn rename_section(a: Auth, Path(id): Path<u64>, Json(b): Json<Named>) -> Res<StatusCode> {
    let old = section(&a.db, id).await?;
    let name = section_name(&b.name)?;
    let q = sections::Entity::update_many()
        .col_expr(sections::Column::Name, Expr::value(name.clone()))
        .filter(sections::Column::Id.eq(id));
    a.db.update(q).await?;
    let (before, after) = (json!({ "name": old.name }), json!({ "name": name }));
    a.db.audit(
        &a.actor,
        "section_renamed",
        "section",
        Some(id),
        Some(before),
        Some(after),
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Remove a section that nobody was ever in and nobody teaches
#[utoipa::path(delete, path = "/sections/{id}", tag = "school set-up", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 409, body = ApiError)))]
pub async fn delete_section(a: Auth, Path(id): Path<u64>) -> Res<StatusCode> {
    let old = section(&a.db, id).await?;
    // MySQL refuses while an enrolment, a teacher or anything else needs it: `in_use`
    a.db.delete(sections::Entity::delete_many().filter(sections::Column::Id.eq(id)))
        .await?;
    let before = json!({ "name": old.name });
    a.db.audit(
        &a.actor,
        "section_deleted",
        "section",
        Some(id),
        Some(before),
        None,
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// ── Subjects ────────────────────────────────────────────────────────────────

#[derive(Serialize, ToSchema)]
pub struct SubjectRow {
    pub id: u64,
    pub name: String,
    pub name_hi: Option<String>,
    pub code: Option<String>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SaveSubject {
    name: String,
    name_hi: Option<String>,
    /// Up to 20 characters
    code: Option<String>,
}

impl SaveSubject {
    fn clean(self) -> Res<(String, Option<String>, Option<String>)> {
        let some = |s: Option<String>| s.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        let name = name_of(&self.name, 80)?;
        let name_hi = some(self.name_hi).map(|s| name_of(&s, 80)).transpose()?;
        let code = some(self.code);
        if code.as_ref().is_some_and(|c| c.chars().count() > 20) {
            return Err(bad("too_long"));
        }
        Ok((name, name_hi, code))
    }
}

/// Subjects, by name
#[utoipa::path(get, path = "/subjects", tag = "school set-up", responses((status = 200, body = Vec<SubjectRow>)))]
pub async fn list_subjects(a: Auth) -> Res<Json<Vec<SubjectRow>>> {
    let q = subjects::Entity::find().order_by_asc(subjects::Column::Name);
    let rows = a.db.all(q).await?.into_iter().map(|s| SubjectRow {
        id: s.id,
        name: s.name,
        name_hi: s.name_hi,
        code: s.code,
    });
    Ok(Json(rows.collect()))
}

/// Add a subject
#[utoipa::path(post, path = "/subjects", tag = "school set-up",
    responses((status = 200, body = Made), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn add_subject(a: Auth, Json(b): Json<SaveSubject>) -> Res<Json<Made>> {
    let (name, name_hi, code) = b.clean()?;
    let after = json!({ "name": name, "name_hi": name_hi, "code": code });
    let id =
        a.db.insert(subjects::ActiveModel {
            name: Set(name),
            name_hi: Set(name_hi),
            code: Set(code),
            ..Default::default()
        })
        .await?;
    a.db.audit(
        &a.actor,
        "subject_added",
        "subject",
        Some(id),
        None,
        Some(after),
    )
    .await?;
    a.db.commit().await?;
    Ok(Json(Made { id }))
}

async fn subject(db: &SchoolDb, id: u64) -> Res<subjects::Model> {
    db.one(subjects::Entity::find_by_id(id))
        .await?
        .ok_or(NOT_FOUND)
}

/// Change a subject
#[utoipa::path(put, path = "/subjects/{id}", tag = "school set-up", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 409, body = ApiError)))]
pub async fn change_subject(
    a: Auth,
    Path(id): Path<u64>,
    Json(b): Json<SaveSubject>,
) -> Res<StatusCode> {
    use subjects::Column as S;
    let old = subject(&a.db, id).await?;
    let (name, name_hi, code) = b.clean()?;
    let before = json!({ "name": old.name, "name_hi": old.name_hi, "code": old.code });
    let after = json!({ "name": name, "name_hi": name_hi, "code": code });
    let q = subjects::Entity::update_many()
        .col_expr(S::Name, Expr::value(name))
        .col_expr(S::NameHi, Expr::value(name_hi))
        .col_expr(S::Code, Expr::value(code))
        .filter(S::Id.eq(id));
    a.db.update(q).await?;
    a.db.audit(
        &a.actor,
        "subject_changed",
        "subject",
        Some(id),
        Some(before),
        Some(after),
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Remove a subject that no class has and nobody teaches
#[utoipa::path(delete, path = "/subjects/{id}", tag = "school set-up", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 409, body = ApiError)))]
pub async fn delete_subject(a: Auth, Path(id): Path<u64>) -> Res<StatusCode> {
    // In turn with whoever is naming teachers or saving lessons: MySQL would stop one of them half way.
    // A school without a year has neither
    if current_year(&a.db).await.is_ok() {
        locked_year(&a.db).await?;
    }
    let old = subject(&a.db, id).await?;
    // A class that has it keeps it, also one of a past year
    use crate::models::class_subjects as its;
    let listed = its::Entity::find().filter(its::Column::SubjectId.eq(id));
    if a.db.count(listed).await? > 0 {
        return Err(err(StatusCode::CONFLICT, "in_use"));
    }
    // What a student once chose counts for nobody when no class has the subject
    let q =
        student_subjects::Entity::delete_many().filter(student_subjects::Column::SubjectId.eq(id));
    a.db.delete(q).await?;
    // MySQL refuses while a teacher, a lesson or anything else needs it: `in_use`. Then nothing goes
    a.db.delete(subjects::Entity::delete_many().filter(subjects::Column::Id.eq(id)))
        .await?;
    let before = json!({ "name": old.name });
    a.db.audit(
        &a.actor,
        "subject_deleted",
        "subject",
        Some(id),
        Some(before),
        None,
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// ── Who teaches what ────────────────────────────────────────────────────────

/// Those of these users who may teach: an active login with the TEACHER role, who has not left. User ID to teacher ID.
pub(crate) async fn teaching(db: &SchoolDb, users: Vec<u64>) -> Res<HashMap<u64, u64>> {
    let q = roles_now(db)
        .filter(user_roles::Column::UserId.is_in(users))
        .filter(user_roles::Column::Role.eq(Role::Teacher));
    let have_role: Vec<u64> = db.all(q).await?.into_iter().map(|r| r.user_id).collect();
    let q = users::Entity::find()
        .filter(users::Column::Id.is_in(have_role))
        .filter(users::Column::IsActive.eq(true));
    let active: Vec<u64> = db.all(q).await?.into_iter().map(|u| u.id).collect();
    let q = teachers::Entity::find().filter(teachers::Column::UserId.is_in(active));
    let rows = db.all(q).await?.into_iter();
    Ok(rows.map(|t| (t.user_id, t.id)).collect())
}

#[derive(Serialize, ToSchema)]
pub struct ClassTeacher {
    pub user_id: u64,
    pub name: String,
}

#[derive(Serialize, ToSchema)]
pub struct Teaching {
    pub subject_id: u64,
    pub subject: String,
    pub user_id: u64,
    pub teacher: String,
}

#[derive(Serialize, ToSchema)]
pub struct SectionTeachers {
    pub class_teacher: Option<ClassTeacher>,
    pub subjects: Vec<Teaching>,
}

/// Who teaches a section this year
#[utoipa::path(get, path = "/sections/{id}/teachers", tag = "school set-up", params(("id" = u64, Path)),
    responses((status = 200, body = SectionTeachers), (status = 404, body = ApiError)))]
pub async fn section_teachers(a: Auth, Path(id): Path<u64>) -> Res<Json<SectionTeachers>> {
    let db = &a.db;
    section(db, id).await?;
    let year = current_year(db).await?.id;
    let q = teacher_assignments::Entity::find()
        .filter(Ta::AcademicYearId.eq(year))
        .filter(Ta::SectionId.eq(id));
    let rows = db.all(q).await?;
    let q = teachers::Entity::find()
        .filter(teachers::Column::Id.is_in(rows.iter().map(|r| r.teacher_id)));
    let user_of: HashMap<u64, u64> = db
        .all(q)
        .await?
        .into_iter()
        .map(|t| (t.id, t.user_id))
        .collect();
    let q = users::Entity::find().filter(users::Column::Id.is_in(user_of.values().copied()));
    let names: HashMap<u64, String> = db
        .all(q)
        .await?
        .into_iter()
        .map(|u| (u.id, u.name))
        .collect();
    let q = subjects::Entity::find().order_by_asc(subjects::Column::Name);
    let all = db.all(q).await?;

    let teacher = |r: &teacher_assignments::Model| {
        let user_id = *user_of.get(&r.teacher_id)?;
        Some((user_id, names.get(&user_id)?.clone()))
    };
    let class_teacher = rows
        .iter()
        .filter(|r| r.subject_id.is_none())
        .find_map(teacher)
        .map(|(user_id, name)| ClassTeacher { user_id, name });
    let subjects = all.iter().flat_map(|s| {
        rows.iter()
            .filter(|r| r.subject_id == Some(s.id))
            .filter_map(teacher)
            .map(|(user_id, teacher)| Teaching {
                subject_id: s.id,
                subject: s.name.clone(),
                user_id,
                teacher,
            })
    });
    Ok(Json(SectionTeachers {
        class_teacher,
        subjects: subjects.collect(),
    }))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SubjectTeacher {
    subject_id: u64,
    user_id: u64,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SetTeachers {
    class_teacher: Option<u64>,
    /// Up to 60
    subjects: Vec<SubjectTeacher>,
}

/// Say who teaches a section this year. Replaces what was there. Lessons whose teacher does not teach
/// the subject here any more get the new one, or nobody when that one is busy or there are several.
/// So do lessons without a teacher, of a subject that nobody taught here until now
#[utoipa::path(put, path = "/sections/{id}/teachers", tag = "school set-up", params(("id" = u64, Path)),
    responses((status = 200, body = timetable::Fitted), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn set_section_teachers(
    a: Auth,
    Path(id): Path<u64>,
    Json(b): Json<SetTeachers>,
) -> Res<Json<timetable::Fitted>> {
    let db = &a.db;
    // Also makes two admins who save the same section take turns
    let year = locked_year(db).await?.id;
    section(db, id).await?;
    if b.subjects.len() > TEACHING_MAX {
        return Err(bad("too_many_rows"));
    }
    let wanted: HashSet<u64> = b
        .subjects
        .iter()
        .map(|s| s.user_id)
        .chain(b.class_teacher)
        .collect();
    let teacher_of = teaching(db, wanted.iter().copied().collect()).await?;
    if wanted.iter().any(|u| !teacher_of.contains_key(u)) {
        return Err(bad("not_a_teacher"));
    }
    let asked: HashSet<u64> = b.subjects.iter().map(|s| s.subject_id).collect();
    let q = subjects::Entity::find().filter(subjects::Column::Id.is_in(asked.iter().copied()));
    if db.all(q).await?.len() != asked.len() {
        return Err(NOT_FOUND);
    }
    let offered = class_subjects::of_sections(db, year, Some(id)).await?;
    if !asked.iter().all(|s| offered.contains(&(id, *s))) {
        return Err(bad("not_in_class"));
    }
    let mut pairs = HashSet::new();
    if !b
        .subjects
        .iter()
        .all(|s| pairs.insert((s.subject_id, s.user_id)))
    {
        return Err(err(StatusCode::CONFLICT, "already_exists"));
    }

    let of_section = || {
        teacher_assignments::Entity::find()
            .filter(Ta::AcademicYearId.eq(year))
            .filter(Ta::SectionId.eq(id))
    };
    let old = db.all(of_section()).await?;
    let q = teacher_assignments::Entity::delete_many()
        .filter(Ta::AcademicYearId.eq(year))
        .filter(Ta::SectionId.eq(id));
    db.delete(q).await?;
    let rows = b
        .class_teacher
        .map(|user| (None, user))
        .into_iter()
        .chain(b.subjects.iter().map(|s| (Some(s.subject_id), s.user_id)))
        .map(|(subject_id, user)| teacher_assignments::ActiveModel {
            academic_year_id: Set(year),
            teacher_id: Set(teacher_of[&user]),
            section_id: Set(id),
            subject_id: Set(subject_id),
            ..Default::default()
        });
    db.insert_many(rows.collect()).await?;
    let had: HashSet<u64> = old.iter().filter_map(|r| r.subject_id).collect();
    let first = b.subjects.iter().map(|s| s.subject_id);
    let first = first.filter(|s| !had.contains(s)).collect();
    let fitted = timetable::fit_teachers(db, year, Some(id), &first).await?;
    substitutes::tidy(&a, substitutes::from_today(), None).await?;
    let before: Vec<_> = old.iter().map(|r| (r.subject_id, r.teacher_id)).collect();
    let after: Vec<_> = db
        .all(of_section())
        .await?
        .iter()
        .map(|r| (r.subject_id, r.teacher_id))
        .collect();
    db.audit(
        &a.actor,
        "teachers_set",
        "section",
        Some(id),
        Some(json!({ "subject_and_teacher": before })),
        Some(fitted.noted(json!({ "subject_and_teacher": after }))),
    )
    .await?;
    a.db.commit().await?;
    Ok(Json(fitted))
}

// ── Moving up ───────────────────────────────────────────────────────────────

/// What becomes of a student at the end of the year
#[derive(Clone, Copy, PartialEq, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Outcome {
    Studying,
    Promoted,
    Repeated,
    Left,
    PassedOut,
}

impl Outcome {
    fn text(self) -> &'static str {
        match self {
            Outcome::Studying => "STUDYING",
            Outcome::Promoted => "PROMOTED",
            Outcome::Repeated => "REPEATED",
            Outcome::Left => "LEFT",
            Outcome::PassedOut => "PASSED_OUT",
        }
    }
}

#[derive(Serialize, ToSchema)]
pub struct MoveUpRow {
    pub id: u64,
    pub student_id: String,
    pub name: String,
    pub roll_no: Option<u16>,
    /// STUDYING (nothing decided), PROMOTED, REPEATED, LEFT or PASSED_OUT
    pub outcome: String,
    pub to_section_id: Option<u64>,
    pub to_class: Option<String>,
    pub to_section: Option<String>,
}

#[derive(FromQueryResult)]
struct Mover {
    id: u64,
    student_id: String,
    name: String,
    roll_no: Option<u16>,
    outcome: String,
}

#[derive(Serialize, ToSchema)]
pub struct MoveUpPlan {
    /// Empty until the next year has been added
    pub next_year: Option<String>,
    pub students: Vec<MoveUpRow>,
}

/// The present students of a section, and what is planned for them
#[utoipa::path(get, path = "/sections/{id}/move-up", tag = "school set-up", params(("id" = u64, Path)),
    responses((status = 200, body = MoveUpPlan), (status = 404, body = ApiError)))]
pub async fn move_up_plan(a: Auth, Path(id): Path<u64>) -> Res<Json<MoveUpPlan>> {
    use students::Column as St;
    let db = &a.db;
    section(db, id).await?;
    let year = current_year(db).await?;
    let may_see = a.sections(Permission::SeeStudents, year.id).await?;
    if !may_see.has(Some(id)) {
        return Err(NOT_FOUND);
    }
    let next = next_year(db, &year).await?;
    let q = active_enrolled(year.id)
        .filter(En::SectionId.eq(id))
        .select_only()
        .column_as(St::Id, "id")
        .column_as(St::AdmissionNo, "student_id")
        .column_as(St::Name, "name")
        .column(En::RollNo)
        .column(En::Outcome)
        .order_by_asc(En::RollNo)
        .order_by_asc(St::Id);
    let rows: Vec<Mover> = db.rows(q).await?;

    let mut goes_to: HashMap<u64, u64> = HashMap::new();
    if let Some(next) = &next {
        let q = student_enrollments::Entity::find()
            .filter(En::AcademicYearId.eq(next.id))
            .filter(En::StudentId.is_in(rows.iter().map(|r| r.id)));
        goes_to = db
            .all(q)
            .await?
            .into_iter()
            .map(|e| (e.student_id, e.section_id))
            .collect();
    }
    let q = sections::Entity::find()
        .filter(sections::Column::Id.is_in(goes_to.values().copied().collect::<Vec<_>>()));
    let sections: HashMap<u64, _> = db.all(q).await?.into_iter().map(|s| (s.id, s)).collect();
    let classes: HashMap<u64, String> = db
        .all(classes::Entity::find())
        .await?
        .into_iter()
        .map(|c| (c.id, c.name))
        .collect();

    let students = rows.into_iter().map(|r| {
        let to = goes_to.get(&r.id).and_then(|s| sections.get(s));
        MoveUpRow {
            to_section_id: to.map(|s| s.id),
            to_class: to.and_then(|s| classes.get(&s.class_id).cloned()),
            to_section: to.map(|s| s.name.clone()),
            id: r.id,
            student_id: r.student_id,
            name: r.name,
            roll_no: r.roll_no,
            outcome: r.outcome,
        }
    });
    Ok(Json(MoveUpPlan {
        next_year: next.map(|y| y.name),
        students: students.collect(),
    }))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Move {
    /// The student
    id: u64,
    outcome: Outcome,
    /// Where to, for PROMOTED and REPEATED only
    section_id: Option<u64>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct MoveUp {
    /// Up to 200
    students: Vec<Move>,
}

/// Plan where students of a section go next year. Nothing else changes until that year starts.
#[utoipa::path(put, path = "/sections/{id}/move-up", tag = "school set-up", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn move_up(a: Auth, Path(id): Path<u64>, Json(b): Json<MoveUp>) -> Res<StatusCode> {
    let db = &a.db;
    let year = locked_year(db).await?;
    let from = section(db, id).await?;
    let next = next_year(db, &year).await?.ok_or(bad("no_next_year"))?;
    if b.students.len() > MOVE_MAX {
        return Err(bad("too_many_rows"));
    }
    let ids: Vec<u64> = b.students.iter().map(|s| s.id).collect();
    if ids.iter().collect::<HashSet<_>>().len() != ids.len() {
        return Err(bad("move_up_wrong"));
    }
    let q = active_enrolled(year.id)
        .filter(En::SectionId.eq(id))
        .filter(En::StudentId.is_in(ids.clone()));
    let here: HashSet<u64> = db.all(q).await?.into_iter().map(|e| e.student_id).collect();
    if ids.iter().any(|s| !here.contains(s)) {
        return Err(NOT_FOUND);
    }
    let class_of: HashMap<u64, u64> = db
        .all(sections::Entity::find())
        .await?
        .into_iter()
        .map(|s| (s.id, s.class_id))
        .collect();

    let q = student_enrollments::Entity::find()
        .filter(En::AcademicYearId.eq(next.id))
        .filter(En::StudentId.is_in(ids));
    let planned: HashMap<_, _> = db
        .all(q)
        .await?
        .into_iter()
        .map(|e| (e.student_id, e))
        .collect();
    let mut remove = vec![];
    let mut rows = vec![];
    for s in &b.students {
        let to = match s.section_id {
            Some(section) => Some((section, *class_of.get(&section).ok_or(NOT_FOUND)?)),
            None => None,
        };
        let right = match (s.outcome, to) {
            (Outcome::Promoted, Some((_, class))) => class != from.class_id,
            (Outcome::Repeated, Some((_, class))) => class == from.class_id,
            (Outcome::Left | Outcome::PassedOut | Outcome::Studying, None) => true,
            _ => false,
        };
        if !right {
            return Err(bad("move_up_wrong"));
        }
        if let Some(had) = planned.get(&s.id) {
            if to == Some((had.section_id, had.class_id)) {
                continue;
            }
            remove.push(had.id);
        }
        if let Some((section_id, class_id)) = to {
            rows.push(student_enrollments::ActiveModel {
                student_id: Set(s.id),
                academic_year_id: Set(next.id),
                class_id: Set(class_id),
                section_id: Set(section_id),
                ..Default::default()
            });
        }
    }

    crate::fees::check_enrollment_removal(db, &remove).await?;
    for outcome in [
        Outcome::Studying,
        Outcome::Promoted,
        Outcome::Repeated,
        Outcome::Left,
        Outcome::PassedOut,
    ] {
        let these = b.students.iter().filter(|s| s.outcome == outcome);
        let q = student_enrollments::Entity::update_many()
            .col_expr(En::Outcome, Expr::value(outcome.text()))
            .filter(En::AcademicYearId.eq(year.id))
            .filter(En::StudentId.is_in(these.map(|s| s.id).collect::<Vec<_>>()));
        db.update(q).await?;
    }
    let q = student_enrollments::Entity::delete_many().filter(En::Id.is_in(remove));
    db.delete(q).await?;
    db.insert_many(rows).await?;
    let plan: Vec<_> = b
        .students
        .iter()
        .map(|s| (s.id, s.outcome.text(), s.section_id))
        .collect();
    db.audit(
        &a.actor,
        "move_up_planned",
        "section",
        Some(id),
        None,
        Some(json!({ "student_outcome_section": plan })),
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
