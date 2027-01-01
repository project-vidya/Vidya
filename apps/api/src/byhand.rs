//! One student or staff member typed by hand, and a student leaving or coming back.
//!
//! A typed person is one row through the checks of the Excel import, so every rule lives once.

use crate::{
    App,
    auth::{Auth, lock_users, roles_of, sign_out_everywhere},
    certificates,
    codes::{self, StudentCode},
    db::SchoolDb,
    error::*,
    import::{
        Column, NewStaff, Row, RowError, STAFF_COLUMNS, STUDENT_COLUMNS, SavedStudents, Sheet,
        check_against_school, check_staff, check_staff_against_school, clean_phone, known_id,
        relation_of, save_staff, save_students,
    },
    models::*,
    parents::Person,
    payroll_month::joining_is_paid,
    people::{NewPassword, current_year},
    rights::Permission,
    setup::{locked_year, next_year},
    staff::{StillNamed, is_staff, roles_now, still_named},
    student_leave::close_waiting,
    superadmin::today_in_india,
};
use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use chrono::NaiveDate;
use sea_orm::{sea_query::Expr, *};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use student_enrollments::Column as En;
use utoipa::ToSchema;

// ── Logins of those who leave ───────────────────────────────────────────────

/// Of these parent logins, those with no child in the school and no work in it.
pub(crate) async fn lonely_parents(db: &SchoolDb, user_ids: &[u64]) -> Res<HashSet<u64>> {
    let mut lonely: HashSet<u64> = user_ids.iter().copied().collect();
    for part in user_ids.chunks(1000) {
        let q = guardians::Entity::find().filter(guardians::Column::UserId.is_in(part.to_vec()));
        let user_of: HashMap<u64, u64> = db
            .all(q)
            .await?
            .into_iter()
            .filter_map(|g| Some((g.id, g.user_id?)))
            .collect();
        let q = student_guardians::Entity::find()
            .filter(student_guardians::Column::GuardianId.is_in(user_of.keys().copied()));
        let links = db.all(q).await?;
        let q = students::Entity::find()
            .filter(students::Column::Id.is_in(links.iter().map(|l| l.student_id)))
            .filter(students::Column::Status.eq("ACTIVE"));
        let present: HashSet<u64> = db.all(q).await?.into_iter().map(|s| s.id).collect();
        for l in links.iter().filter(|l| present.contains(&l.student_id)) {
            lonely.remove(&user_of[&l.guardian_id]);
        }
        let q = roles_now(db)
            .filter(user_roles::Column::UserId.is_in(part.to_vec()))
            .filter(user_roles::Column::Role.is_in(STAFF.iter().copied()));
        for r in db.all(q).await? {
            lonely.remove(&r.user_id);
        }
    }
    Ok(lonely)
}

/// Blocks (and signs out) or allows many logins, because children leave or come. One that the office
/// has blocked by hand stays so.
pub(crate) async fn set_logins(db: &SchoolDb, user_ids: &[u64], allowed: bool) -> Res<()> {
    for part in user_ids.chunks(1000) {
        let mut q = users::Entity::update_many()
            .col_expr(users::Column::IsActive, Expr::value(allowed))
            .filter(users::Column::Id.is_in(part.to_vec()));
        if allowed {
            q = q.filter(users::Column::BlockedByHand.eq(false));
        }
        db.update(q).await?;
        if !allowed {
            sign_out_everywhere(db, part).await?;
        }
    }
    Ok(())
}

/// The student logins of these students, and their parents' logins.
async fn logins_of(db: &SchoolDb, student_ids: &[u64]) -> Res<(Vec<u64>, Vec<u64>)> {
    let (mut own, mut parents) = (vec![], vec![]);
    for part in student_ids.chunks(1000) {
        let q = students::Entity::find().filter(students::Column::Id.is_in(part.to_vec()));
        own.extend(db.all(q).await?.into_iter().filter_map(|s| s.user_id));
        let q = student_guardians::Entity::find()
            .filter(student_guardians::Column::StudentId.is_in(part.to_vec()));
        let links = db.all(q).await?.into_iter().map(|l| l.guardian_id);
        let q = guardians::Entity::find().filter(guardians::Column::Id.is_in(links));
        parents.extend(db.all(q).await?.into_iter().filter_map(|g| g.user_id));
    }
    parents.sort_unstable();
    parents.dedup();
    Ok((own, parents))
}

/// Call after their status has been changed: a parent keeps the login for a child who stays.
pub(crate) async fn block_leaving(db: &SchoolDb, student_ids: &[u64]) -> Res<()> {
    let (mut block, parents) = logins_of(db, student_ids).await?;
    block.extend(lonely_parents(db, &parents).await?);
    set_logins(db, &block, false).await
}

// ── The form ────────────────────────────────────────────────────────────────

/// A form is a sheet with one row: trimmed, and nothing where nothing was typed.
fn one_row(
    known: &'static [Column],
    form: &impl Serialize,
    fixed: &[(&'static str, &str)],
) -> Res<Sheet> {
    let form = serde_json::to_value(form).map_err(internal)?;
    let typed = known
        .iter()
        .filter_map(|c| Some((c.key, form.get(c.key)?.as_str()?)));
    let cells = typed
        .chain(fixed.iter().copied())
        .map(|(key, v)| (key, v.trim().to_string()))
        .filter(|(_, v)| !v.is_empty())
        .collect();
    Ok(Sheet {
        rows: vec![(0, cells)],
        columns: known.iter().collect(),
    })
}

#[derive(Serialize, ToSchema)]
pub struct FieldError {
    /// The key of the import column, such as `roll`
    pub field: &'static str,
    pub code: &'static str,
    /// The `guardian_id`, when the error is about one parent of the form
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent: Option<u64>,
}

fn field_error(field: &'static str, code: &'static str) -> FieldError {
    FieldError {
        field,
        code,
        parent: None,
    }
}

#[derive(Serialize, ToSchema)]
pub struct Saved {
    /// Nothing is saved while there is one
    pub errors: Vec<FieldError>,
    /// Of a new student: the parent is here already, and `parent_is` does not say what to do. Nothing
    /// is saved then either
    pub same: Vec<Person>,
    /// First passwords of new logins, shown this once. Students have none
    pub logins: Vec<NewPassword>,
    /// Of a new student
    pub code: Option<StudentCode>,
}

fn refused(errors: Vec<FieldError>) -> Res<Json<Saved>> {
    Ok(Json(Saved {
        errors,
        same: vec![],
        logins: vec![],
        code: None,
    }))
}

pub(crate) fn by_field(known: &'static [Column], errors: &[RowError]) -> Vec<FieldError> {
    errors
        .iter()
        .map(|e| {
            let column = known.iter().find(|c| c.title == e.column);
            field_error(column.map_or("", |c| c.key), e.code)
        })
        .collect()
}

/// By hand, a class or section is never made by the way.
fn unknown_class(checked: &crate::import::Students) -> Option<FieldError> {
    let field = checked.unknown_class(checked.new.first()?)?;
    Some(field_error(field, "not_found"))
}

/// Before and after for the audit log. Personal details and government numbers are only named,
/// never written.
fn changes(old: Value, new: Value) -> (Value, Value) {
    const SECRET: [&str; 10] = [
        "phone", "email", "address", "dob", "blood", "srn", "ppp", "pen", "apaar", "parents",
    ];
    let changed: Vec<&String> = match new.as_object() {
        Some(new) => new.keys().filter(|k| old[k.as_str()] != new[*k]).collect(),
        None => vec![],
    };
    let shown = |from: &Value| {
        let keys = changed.iter().filter(|k| !SECRET.contains(&k.as_str()));
        keys.map(|k| ((*k).clone(), from[k.as_str()].clone()))
            .collect::<serde_json::Map<_, _>>()
    };
    let before = shown(&old);
    let mut after = shown(&new);
    after.insert("changed".into(), json!(changed));
    (before.into(), after.into())
}

// ── Students ────────────────────────────────────────────────────────────────

/// The columns of the student Excel file
#[derive(Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct StudentForm {
    id: Option<String>,
    name: Option<String>,
    name_hi: Option<String>,
    /// By name, as the school has it
    class: Option<String>,
    section: Option<String>,
    roll: Option<String>,
    dob: Option<String>,
    gender: Option<String>,
    blood: Option<String>,
    address: Option<String>,
    parent: Option<String>,
    relation: Option<String>,
    phone: Option<String>,
    srn: Option<String>,
    ppp: Option<String>,
    pen: Option<String>,
    apaar: Option<String>,
    parent_password: Option<String>,
    /// Only after an answer with `same`: `apart` for a new parent with a login of their own, or
    /// `known:` and the user ID of one of those named there
    parent_is: Option<String>,
}

/// Add one student, with the parent
#[utoipa::path(post, path = "/students", tag = "people",
    responses((status = 200, body = Saved), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn add_student(
    State(app): State<App>,
    a: Auth,
    Json(b): Json<StudentForm>,
) -> Res<Json<Saved>> {
    let year = locked_year(&a.db).await?.id;
    let (saved, added) = add_one(&app, &a, year, &b).await?;
    if added.is_some() {
        a.db.commit().await?;
    }
    Ok(Json(saved))
}

/// One student with the parent into this year, with what the office sees then, and the new student's
/// `id`. Without an `id` nothing was saved: the answer says what is wrong, or asks who the parent is.
/// Whoever calls it holds the current year first, and commits.
pub(crate) async fn add_one(
    app: &App,
    a: &Auth,
    year: u64,
    b: &StudentForm,
) -> Res<(Saved, Option<u64>)> {
    let db = &a.db;
    let parent_is = b.parent_is.as_deref();
    let known = parent_is.and_then(known_id);
    lock_users(db, known.into_iter().collect()).await?;
    let sheet = one_row(STUDENT_COLUMNS, b, &[])?;
    let checked = check_against_school(a, year, &sheet, None).await?;
    let mut errors = by_field(STUDENT_COLUMNS, &checked.errors);
    errors.extend(unknown_class(&checked));
    let Some(s) = checked.new.first().filter(|_| errors.is_empty()) else {
        return Ok((refused(errors)?.0, None));
    };
    let mut matches = checked.matches();
    let same = matches.next();
    // Meant somebody who is not here under this name and phone now
    if same.is_none() && known.is_some() {
        return Err(NOT_FOUND);
    }
    let (parents, unanswered) = checked.parents(|_| parent_is);
    if let Some(same) = same.filter(|_| unanswered > 0) {
        let asked = Saved {
            errors: vec![],
            same: same.known.clone(),
            logins: vec![],
            code: None,
        };
        return Ok((asked, None));
    }
    let SavedStudents { parents, .. } =
        save_students(a, &app.data_key, year, &checked, parents).await?;
    let q = students::Entity::find().filter(students::Column::AdmissionNo.eq(s.id.clone()));
    let id = db.one(q).await?.ok_or(NOT_FOUND)?.id;

    let who: Vec<&String> = parents.iter().map(|p| &p.login_id).collect();
    let code = codes::list(db, &app.data_key, &[id]).await?.pop();
    let after = json!({ "student_id": s.id, "name": s.name, "class": s.class,
        "section": s.section, "roll": s.roll, "parents": who });
    // None for a parent who was here already
    let logins = parents.into_iter().filter_map(|p| p.new_password());
    let logins = logins.collect();
    db.audit(
        &a.actor,
        "student_added",
        "student",
        Some(id),
        None,
        Some(after),
    )
    .await?;
    let saved = Saved {
        errors: vec![],
        same: vec![],
        logins,
        code,
    };
    Ok((saved, Some(id)))
}

#[derive(Serialize, ToSchema)]
pub struct GuardianRow {
    pub guardian_id: u64,
    pub name: String,
    /// Empty also for those who may not see it
    pub phone: Option<String>,
    /// MOTHER, FATHER or GUARDIAN
    pub relation: String,
    pub first_contact: bool,
}

#[derive(Serialize, ToSchema)]
pub struct StudentDetail {
    pub id: u64,
    pub student_id: String,
    pub name: String,
    pub name_hi: Option<String>,
    pub dob: Option<NaiveDate>,
    pub gender: Option<String>,
    /// Empty also for those who may not see it, as are the address and the numbers below
    pub blood: Option<String>,
    pub address: Option<String>,
    pub srn: Option<String>,
    pub ppp: Option<String>,
    pub pen: Option<String>,
    pub apaar: Option<String>,
    /// ACTIVE, LEFT or ALUMNI
    pub status: String,
    pub admitted_on: Option<NaiveDate>,
    pub left_on: Option<NaiveDate>,
    /// Changes with the photo, see `files.rs`. None without one
    pub photo: Option<u64>,
    /// Of this year, as are the section and roll number
    pub class_id: Option<u64>,
    pub section_id: Option<u64>,
    pub class_name: Option<String>,
    pub section_name: Option<String>,
    pub roll_no: Option<u16>,
    /// First contact first
    pub parents: Vec<GuardianRow>,
}

async fn student(db: &SchoolDb, id: u64) -> Res<students::Model> {
    db.one(students::Entity::find_by_id(id))
        .await?
        .ok_or(NOT_FOUND)
}

pub(crate) async fn enrolment(
    db: &SchoolDb,
    year: u64,
    student: u64,
) -> Res<Option<student_enrollments::Model>> {
    let q = student_enrollments::Entity::find()
        .filter(En::AcademicYearId.eq(year))
        .filter(En::StudentId.eq(student));
    Ok(db.one(q).await?)
}

/// First contact first.
async fn parents_of(db: &SchoolDb, student: u64) -> Res<Vec<GuardianRow>> {
    let q = student_guardians::Entity::find()
        .filter(student_guardians::Column::StudentId.eq(student))
        .order_by_desc(student_guardians::Column::IsPrimary)
        .order_by_asc(student_guardians::Column::GuardianId);
    let links = db.all(q).await?;
    let q = guardians::Entity::find()
        .filter(guardians::Column::Id.is_in(links.iter().map(|l| l.guardian_id)));
    let people: HashMap<u64, _> = db.all(q).await?.into_iter().map(|g| (g.id, g)).collect();
    let rows = links.into_iter().filter_map(|l| {
        let g = people.get(&l.guardian_id)?;
        Some(GuardianRow {
            guardian_id: g.id,
            name: g.name.clone(),
            phone: g.phone.clone(),
            relation: l.relation,
            first_contact: l.is_primary,
        })
    });
    Ok(rows.collect())
}

/// Everything about one student
#[utoipa::path(get, path = "/students/{id}", tag = "people", params(("id" = u64, Path)),
    responses((status = 200, body = StudentDetail), (status = 404, body = ApiError)))]
pub async fn get_student(a: Auth, Path(id): Path<u64>) -> Res<Json<StudentDetail>> {
    let db = &a.db;
    let s = student(db, id).await?;
    let year = current_year(db).await?.id;
    let e = enrolment(db, year, id).await?;
    let section_id = e.as_ref().map(|e| e.section_id);
    let covers = async |p| Res::Ok(a.sections(p, year).await?.has(section_id));
    if !covers(Permission::SeeStudents).await? {
        return Err(NOT_FOUND);
    }
    let mut parents = parents_of(db, id).await?;
    if !covers(Permission::SeeParentPhones).await? {
        parents.iter_mut().for_each(|p| p.phone = None);
    }
    let private = covers(Permission::SeePrivateDetails).await?;
    let shown = |detail: Option<String>| detail.filter(|_| private);
    let (mut class_name, mut section_name) = (None, None);
    if let Some(e) = &e {
        let q = classes::Entity::find_by_id(e.class_id);
        class_name = db.one(q).await?.map(|c| c.name);
        let q = sections::Entity::find_by_id(e.section_id);
        section_name = db.one(q).await?.map(|s| s.name);
    }
    Ok(Json(StudentDetail {
        parents,
        class_id: e.as_ref().map(|e| e.class_id),
        section_id,
        roll_no: e.and_then(|e| e.roll_no),
        class_name,
        section_name,
        id: s.id,
        student_id: s.admission_no,
        name: s.name,
        name_hi: s.name_hi,
        dob: s.date_of_birth,
        gender: s.gender,
        blood: shown(s.blood_group),
        address: shown(s.address),
        srn: shown(s.srn),
        ppp: shown(s.ppp_family_id),
        pen: shown(s.pen),
        apaar: shown(s.apaar_id),
        status: s.status,
        admitted_on: s.admitted_on,
        left_on: s.left_on,
        photo: s.photo_file_id,
    }))
}

#[derive(Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ParentChange {
    /// A parent already linked to the student
    guardian_id: u64,
    name: Option<String>,
    phone: Option<String>,
    relation: Option<String>,
}

/// The student form without the ID and the password
#[derive(Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct StudentChange {
    name: Option<String>,
    name_hi: Option<String>,
    class: Option<String>,
    section: Option<String>,
    roll: Option<String>,
    dob: Option<String>,
    gender: Option<String>,
    blood: Option<String>,
    address: Option<String>,
    srn: Option<String>,
    ppp: Option<String>,
    pen: Option<String>,
    apaar: Option<String>,
    #[serde(default)]
    parents: Vec<ParentChange>,
}

/// A parent typed by hand, by the rules of the Excel file.
pub(crate) fn check_parent(
    name: &Option<String>,
    phone: &Option<String>,
    relation: &Option<String>,
    errors: &mut Vec<RowError>,
) -> Res<(String, Option<String>, &'static str)> {
    #[derive(Serialize)]
    struct Cells<'a> {
        parent: &'a Option<String>,
        phone: &'a Option<String>,
        relation: &'a Option<String>,
    }
    let typed = Cells {
        parent: name,
        phone,
        relation,
    };
    let sheet = one_row(STUDENT_COLUMNS, &typed, &[])?;
    let mut r = Row {
        number: 0,
        cells: &sheet.rows[0].1,
        columns: STUDENT_COLUMNS,
        errors,
    };
    Ok((
        r.need("parent", 100),
        r.parse("phone", clean_phone),
        r.parse("relation", relation_of).unwrap_or("GUARDIAN"),
    ))
}

/// Change a student. The student ID is the login and never changes.
#[utoipa::path(put, path = "/students/{id}", tag = "people", params(("id" = u64, Path)),
    responses((status = 200, body = Saved), (status = 403, body = ApiError), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn change_student(
    a: Auth,
    Path(id): Path<u64>,
    Json(b): Json<StudentChange>,
) -> Res<Json<Saved>> {
    use students::Column as St;
    let db = &a.db;
    let year = locked_year(db).await?;
    let old = student(db, id).await?;
    let enrolled = enrolment(db, year.id, id).await?;
    let linked = parents_of(db, id).await?;
    let sheet = one_row(STUDENT_COLUMNS, &b, &[("id", &old.admission_no)])?;
    let checked = check_against_school(&a, year.id, &sheet, Some(id)).await?;

    // Somebody who has gone and has no class this year needs none
    let no_class = enrolled.is_none() && old.status != "ACTIVE";
    let mut errors = by_field(STUDENT_COLUMNS, &checked.errors);
    // Parents are checked one by one below
    errors.retain(|e| e.field != "parent" && !(no_class && e.field == "class"));
    errors.extend(unknown_class(&checked));
    // The default section of a new student would quietly move this one
    if !no_class && !sheet.rows[0].1.contains_key("section") {
        errors.retain(|e| e.field != "section" && (e.field, e.code) != ("roll", "already_exists"));
        errors.push(field_error("section", "empty"));
    }
    let mut parents = vec![];
    for p in &b.parents {
        let now = linked
            .iter()
            .find(|g| g.guardian_id == p.guardian_id)
            .ok_or(NOT_FOUND)?;
        let mut wrong = vec![];
        let checked = check_parent(&p.name, &p.phone, &p.relation, &mut wrong)?;
        parents.push((now, checked));
        let wrong = by_field(STUDENT_COLUMNS, &wrong).into_iter();
        errors.extend(wrong.map(|e| FieldError {
            parent: Some(p.guardian_id),
            ..e
        }));
    }
    let Some(s) = checked.new.first().filter(|_| errors.is_empty()) else {
        return refused(errors);
    };

    let q = students::Entity::update_many()
        .col_expr(St::Name, Expr::value(s.name.clone()))
        .col_expr(St::NameHi, Expr::value(s.name_hi.clone()))
        .col_expr(St::DateOfBirth, Expr::value(s.dob))
        .col_expr(St::Gender, Expr::value(s.gender))
        .col_expr(St::BloodGroup, Expr::value(s.blood.clone()))
        .col_expr(St::Address, Expr::value(s.address.clone()))
        .col_expr(St::Srn, Expr::value(s.srn.clone()))
        .col_expr(St::PppFamilyId, Expr::value(s.ppp.clone()))
        .col_expr(St::Pen, Expr::value(s.pen.clone()))
        .col_expr(St::ApaarId, Expr::value(s.apaar.clone()))
        .filter(St::Id.eq(id));
    db.update(q).await?;

    // The logins this writes to, taken before the first of them
    let is_new = |now: &GuardianRow, name: &str, phone: &Option<String>| {
        name != now.name || *phone != now.phone
    };
    let people = parents
        .iter()
        .filter(|(now, (name, phone, _))| is_new(now, name, phone));
    let people = people.map(|(now, _)| now.guardian_id);
    let q = guardians::Entity::find().filter(guardians::Column::Id.is_in(people));
    let login_of: HashMap<u64, u64> = db
        .all(q)
        .await?
        .into_iter()
        .filter_map(|g| Some((g.id, g.user_id?)))
        .collect();
    let logins = login_of.values().copied().chain(old.user_id);
    lock_users(db, logins.collect()).await?;

    if let Some(user) = old.user_id {
        let q = users::Entity::update_many()
            .col_expr(users::Column::Name, Expr::value(s.name.clone()))
            .filter(users::Column::Id.eq(user));
        db.update(q).await?;
    }

    let place = checked.section_of(s);
    if let Some((class_id, section_id)) = place {
        match &enrolled {
            Some(e) => {
                let q = student_enrollments::Entity::update_many()
                    .col_expr(En::ClassId, Expr::value(class_id))
                    .col_expr(En::SectionId, Expr::value(section_id))
                    .col_expr(En::RollNo, Expr::value(s.roll))
                    .filter(En::Id.eq(e.id));
                db.update(q).await?;
                // A plan made for the old class no longer fits
                if e.class_id != class_id && e.outcome != "STUDYING" && old.status == "ACTIVE" {
                    set_outcome(db, &year, id, "STUDYING").await?;
                }
            }
            // Somebody who has gone gets a class only by coming back
            None if old.status != "ACTIVE" => {}
            None => {
                db.insert(student_enrollments::ActiveModel {
                    student_id: Set(id),
                    academic_year_id: Set(year.id),
                    class_id: Set(class_id),
                    section_id: Set(section_id),
                    roll_no: Set(s.roll),
                    ..Default::default()
                })
                .await?;
            }
        }
    }

    let mut parents_changed = false;
    for (now, (name, phone, relation)) in &parents {
        let person = is_new(now, name, phone);
        if person {
            use guardians::Column as G;
            let q = guardians::Entity::update_many()
                .col_expr(G::Name, Expr::value(name.clone()))
                .col_expr(G::Phone, Expr::value(phone.clone()))
                .filter(G::Id.eq(now.guardian_id));
            db.update(q).await?;
            if let Some(user) = login_of.get(&now.guardian_id).copied() {
                // A parent can work here too
                a.must_cover(&[user]).await?;
                let q = users::Entity::update_many()
                    .col_expr(users::Column::Name, Expr::value(name.clone()))
                    .col_expr(users::Column::Phone, Expr::value(phone.clone()))
                    .filter(users::Column::Id.eq(user));
                db.update(q).await?;
            }
        }
        if *relation != now.relation {
            use student_guardians::Column as L;
            let q = student_guardians::Entity::update_many()
                .col_expr(L::Relation, Expr::value(*relation))
                .filter(L::StudentId.eq(id))
                .filter(L::GuardianId.eq(now.guardian_id));
            db.update(q).await?;
        }
        parents_changed |= person || *relation != now.relation;
    }

    let e = enrolled.as_ref();
    let (before, after) = changes(
        json!({ "name": old.name, "name_hi": old.name_hi, "dob": old.date_of_birth,
            "gender": old.gender, "blood": old.blood_group, "address": old.address, "srn": old.srn,
            "ppp": old.ppp_family_id, "pen": old.pen, "apaar": old.apaar_id,
            "section_id": e.map(|e| e.section_id), "roll": e.and_then(|e| e.roll_no),
            "parents": false }),
        json!({ "name": s.name, "name_hi": s.name_hi, "dob": s.dob, "gender": s.gender,
            "blood": s.blood, "address": s.address, "srn": s.srn, "ppp": s.ppp, "pen": s.pen,
            "apaar": s.apaar, "section_id": place.map(|p| p.1), "roll": place.and(s.roll),
            "parents": parents_changed }),
    );
    db.audit(
        &a.actor,
        "student_changed",
        "student",
        Some(id),
        Some(before),
        Some(after),
    )
    .await?;
    a.db.commit().await?;
    refused(vec![])
}

/// What this year ended in for the student. STUDYING and LEFT have no place in the next year.
async fn set_outcome(
    db: &SchoolDb,
    year: &academic_years::Model,
    student: u64,
    outcome: &str,
) -> Res<()> {
    let q = student_enrollments::Entity::update_many()
        .col_expr(En::Outcome, Expr::value(outcome))
        .filter(En::AcademicYearId.eq(year.id))
        .filter(En::StudentId.eq(student));
    db.update(q).await?;
    if let Some(next) = next_year(db, year).await? {
        let q = student_enrollments::Entity::find()
            .filter(En::AcademicYearId.eq(next.id))
            .filter(En::StudentId.eq(student));
        if let Some(enrollment) = db.one(q).await? {
            crate::fees::check_enrollment_removal(db, &[enrollment.id]).await?;
            db.delete(student_enrollments::Entity::delete_many().filter(En::Id.eq(enrollment.id)))
                .await?;
        }
    }
    Ok(())
}

#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "UPPERCASE")]
pub enum StudentStatus {
    Active,
    Left,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SetStatus {
    status: StudentStatus,
    /// For one who comes back and has no class this year. Otherwise ignored.
    section_id: Option<u64>,
}

/// The one way a student leaves, from the list or with a transfer certificate: LEFT from today, this
/// year ended as LEFT and no place in the next, what waits closed, and the logins blocked. The caller
/// holds the year with `locked_year`, and `old` is the student as it was, ACTIVE.
pub(crate) async fn leaves(
    a: &Auth,
    year: &academic_years::Model,
    old: &students::Model,
) -> Res<()> {
    use students::Column as St;
    let db = &a.db;
    let left_on = Some(today_in_india());
    let q = students::Entity::update_many()
        .col_expr(St::Status, Expr::value("LEFT"))
        .col_expr(St::LeftOn, Expr::value(left_on))
        .filter(St::Id.eq(old.id));
    db.update(q).await?;
    set_outcome(db, year, old.id, "LEFT").await?;
    close_waiting(db, Some(old.id)).await?;
    certificates::close_waiting(db, &[old.id]).await?;
    block_leaving(db, &[old.id]).await?;
    let (before, after) = (
        json!({ "status": old.status, "left_on": old.left_on }),
        json!({ "status": "LEFT", "left_on": left_on }),
    );
    db.audit(
        &a.actor,
        "student_left",
        "student",
        Some(old.id),
        Some(before),
        Some(after),
    )
    .await?;
    Ok(())
}

/// A student leaves, or comes back
#[utoipa::path(put, path = "/students/{id}/status", tag = "people", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn set_status(a: Auth, Path(id): Path<u64>, Json(b): Json<SetStatus>) -> Res<StatusCode> {
    use students::Column as St;
    let db = &a.db;
    let year = locked_year(db).await?;
    let old = student(db, id).await?;
    let status = match b.status {
        StudentStatus::Left => "LEFT",
        StudentStatus::Active => "ACTIVE",
    };
    // Twice is no mistake
    if old.status == status {
        return Ok(StatusCode::NO_CONTENT);
    }
    if matches!(b.status, StudentStatus::Left) {
        if old.status != "ACTIVE" {
            return Err(bad("already_gone"));
        }
        leaves(&a, &year, &old).await?;
        a.db.commit().await?;
        return Ok(StatusCode::NO_CONTENT);
    }
    // Asked before the status changes: afterwards this child counts as present
    let (own, parents) = logins_of(db, &[id]).await?;
    let mut allow = own;
    allow.extend(lonely_parents(db, &parents).await?);
    if enrolment(db, year.id, id).await?.is_none() {
        let section = b.section_id.ok_or(bad("class_needed"))?;
        let q = sections::Entity::find_by_id(section);
        let section = db.one(q).await?.ok_or(NOT_FOUND)?;
        db.insert(student_enrollments::ActiveModel {
            student_id: Set(id),
            academic_year_id: Set(year.id),
            class_id: Set(section.class_id),
            section_id: Set(section.id),
            ..Default::default()
        })
        .await?;
    }
    let q = students::Entity::update_many()
        .col_expr(St::Status, Expr::value(status))
        .col_expr(St::LeftOn, Expr::value(None::<NaiveDate>))
        .filter(St::Id.eq(id));
    db.update(q).await?;
    set_outcome(db, &year, id, "STUDYING").await?;
    set_logins(db, &allow, true).await?;
    let (before, after) = (
        json!({ "status": old.status, "left_on": old.left_on }),
        json!({ "status": status, "left_on": None::<NaiveDate> }),
    );
    db.audit(
        &a.actor,
        "student_returned",
        "student",
        Some(id),
        Some(before),
        Some(after),
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// ── Staff ───────────────────────────────────────────────────────────────────

/// The columns of the staff Excel file
#[derive(Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct StaffForm {
    id: Option<String>,
    name: Option<String>,
    /// Such as Teacher, or "Teacher, Driver"
    role: Option<String>,
    /// What this person does, such as Maths teacher. Up to 60 letters
    job: Option<String>,
    phone: Option<String>,
    email: Option<String>,
    qualification: Option<String>,
    joined: Option<String>,
    password: Option<String>,
}

/// The qualification is kept for teachers only, so it is refused for others.
fn teachers_only(roles: &[Role], s: &NewStaff) -> Option<FieldError> {
    let refused = s.qualification.is_some() && !roles.contains(&Role::Teacher);
    refused.then(|| field_error("qualification", "teachers_only"))
}

/// Add somebody who works here
#[utoipa::path(post, path = "/staff", tag = "people",
    responses((status = 200, body = Saved), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn add_staff(a: Auth, Json(b): Json<StaffForm>) -> Res<Json<Saved>> {
    let db = &a.db;
    // An ID such as P1001 is only for a parent: no student gets the ID behind the P at this moment
    locked_year(db).await?;
    let sheet = one_row(STAFF_COLUMNS, &b, &[])?;
    let (new, errors) = check_staff_against_school(db, &sheet, &a.rights).await?;
    let mut errors = by_field(STAFF_COLUMNS, &errors);
    for s in new.iter().filter(|s| !s.login.roles.is_empty()) {
        errors.extend(teachers_only(&s.login.roles, s));
    }
    if !errors.is_empty() {
        return refused(errors);
    }
    let (logins, users) = save_staff(db, new).await?;
    let new: Vec<NewPassword> = logins
        .iter()
        .map(|l| NewPassword {
            user_id: users[&l.login_id].user_id,
            name: l.name.clone(),
            login_id: l.login_id.clone(),
            login_number: users[&l.login_id].number.clone().unwrap_or_default(),
            password: l.password_text(),
        })
        .collect();
    for l in &logins {
        let after = json!({ "staff_id": l.login_id, "name": l.name, "roles": l.roles });
        db.audit(
            &a.actor,
            "staff_added",
            "user",
            Some(users[&l.login_id].user_id),
            None,
            Some(after),
        )
        .await?;
    }
    a.db.commit().await?;
    Ok(Json(Saved {
        errors: vec![],
        same: vec![],
        logins: new,
        code: None,
    }))
}

#[derive(Serialize, ToSchema)]
pub struct StaffDetail {
    pub user_id: u64,
    pub login_id: String,
    /// What this person logs in with
    pub login_number: Option<String>,
    pub name: String,
    pub phone: Option<String>,
    pub email: Option<String>,
    pub job_title: Option<String>,
    /// Kept for teachers only
    pub qualification: Option<String>,
    pub joined_on: Option<NaiveDate>,
    /// The last working day, also one ahead. After it the login shows only the own children
    pub left_on: Option<NaiveDate>,
    pub roles: Vec<Role>,
    /// The lessons and subjects of this year that name this person
    pub still_named: StillNamed,
    /// Changes with the photo, see `files.rs`. None without one
    pub photo: Option<u64>,
}

/// 404 for anybody who neither works here nor has worked here.
async fn staff(db: &SchoolDb, user_id: u64) -> Res<StaffDetail> {
    let roles = roles_of(db, user_id).await?;
    if !is_staff(&roles) {
        return Err(NOT_FOUND);
    }
    let u = db
        .one(users::Entity::find_by_id(user_id))
        .await?
        .ok_or(NOT_FOUND)?;
    // A former teacher's row is kept, but it is not part of the form any more
    let t = match roles.contains(&Role::Teacher) {
        true => {
            let q = teachers::Entity::find().filter(teachers::Column::UserId.eq(user_id));
            db.one(q).await?
        }
        false => None,
    };
    let q = staff_members::Entity::find().filter(staff_members::Column::UserId.eq(user_id));
    let work = db.one(q).await?.ok_or(NOT_FOUND)?;
    Ok(StaffDetail {
        user_id,
        login_id: u.login_id,
        login_number: u.login_number,
        name: u.name,
        phone: u.phone,
        email: u.email,
        job_title: work.job_title,
        qualification: t.and_then(|t| t.qualification),
        joined_on: work.joined_on,
        left_on: work.left_on,
        still_named: still_named(db, user_id).await?,
        roles,
        photo: u.photo_file_id,
    })
}

/// One staff member
#[utoipa::path(get, path = "/staff/{user_id}", tag = "people", params(("user_id" = u64, Path)),
    responses((status = 200, body = StaffDetail), (status = 404, body = ApiError)))]
pub async fn get_staff(a: Auth, Path(user_id): Path<u64>) -> Res<Json<StaffDetail>> {
    Ok(Json(staff(&a.db, user_id).await?))
}

/// The staff form without the ID, the roles and the password
#[derive(Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct StaffChange {
    name: Option<String>,
    job: Option<String>,
    phone: Option<String>,
    email: Option<String>,
    qualification: Option<String>,
    joined: Option<String>,
}

/// Change a staff member
#[utoipa::path(put, path = "/staff/{user_id}", tag = "people", params(("user_id" = u64, Path)),
    responses((status = 200, body = Saved), (status = 403, body = ApiError), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn change_staff(
    a: Auth,
    Path(user_id): Path<u64>,
    Json(b): Json<StaffChange>,
) -> Res<Json<Saved>> {
    use staff_members::Column as M;
    let db = &a.db;
    // First, so that nobody leaves in between. And before the login: a save of the staff attendance
    // holds these rows too, and names logins after them
    let q = staff_members::Entity::find().filter(M::UserId.eq(user_id));
    let work = db.one(q.lock_exclusive()).await?;
    // The log names the own login: two people who change each other at the same moment would wait in a
    // circle
    lock_users(db, vec![a.user.id, user_id]).await?;
    let old = staff(db, user_id).await?;
    a.must_cover(&[user_id]).await?;
    // The check wants an ID and a role. Neither changes here
    let fixed = [("id", old.login_id.as_str()), ("role", "teacher")];
    let (new, errors) = check_staff(&one_row(STAFF_COLUMNS, &b, &fixed)?);
    let mut errors = by_field(STAFF_COLUMNS, &errors);
    for s in &new {
        errors.extend(teachers_only(&old.roles, s));
        if s.joined
            .zip(old.left_on)
            .is_some_and(|(joined, left)| joined > left)
        {
            errors.push(field_error("joined", "joined_after_leaving"));
        }
        // An upload and a new person need no such check: neither changes somebody who is here already
        if let Some(work) = &work
            && joining_is_paid(db, work, s.joined).await?
        {
            errors.push(field_error("joined", "month_is_paid"));
        }
    }
    let Some(s) = new.into_iter().next().filter(|_| errors.is_empty()) else {
        return refused(errors);
    };
    let (name, phone, email) = (s.login.name, s.login.phone, s.login.email);
    let q = staff_members::Entity::update_many()
        .col_expr(M::JobTitle, Expr::value(s.job.clone()))
        .col_expr(M::JoinedOn, Expr::value(s.joined))
        .filter(M::UserId.eq(user_id));
    db.update(q).await?;
    let q = users::Entity::update_many()
        .col_expr(users::Column::Name, Expr::value(name.clone()))
        .col_expr(users::Column::Phone, Expr::value(phone.clone()))
        .col_expr(users::Column::Email, Expr::value(email.clone()))
        .filter(users::Column::Id.eq(user_id));
    db.update(q).await?;
    // The same person as a parent. Only when changed: the two phones may differ on purpose
    if name != old.name || phone != old.phone {
        use guardians::Column as G;
        let q = guardians::Entity::update_many()
            .col_expr(G::Name, Expr::value(name.clone()))
            .col_expr(G::Phone, Expr::value(phone.clone()))
            .filter(G::UserId.eq(user_id));
        db.update(q).await?;
    }
    let q = teachers::Entity::find().filter(teachers::Column::UserId.eq(user_id));
    let teaches = old.roles.contains(&Role::Teacher);
    if teaches && db.one(q).await?.is_some() {
        use teachers::Column as T;
        let q = teachers::Entity::update_many()
            .col_expr(T::Qualification, Expr::value(s.qualification.clone()))
            .filter(T::UserId.eq(user_id));
        db.update(q).await?;
    } else if teaches {
        db.insert(teachers::ActiveModel {
            user_id: Set(user_id),
            employee_no: Set(old.login_id.clone()),
            qualification: Set(s.qualification.clone()),
            ..Default::default()
        })
        .await?;
    }
    let (before, after) = changes(
        json!({ "name": old.name, "job": old.job_title, "phone": old.phone, "email": old.email,
            "qualification": old.qualification, "joined": old.joined_on }),
        json!({ "name": name, "job": s.job, "phone": phone, "email": email,
            "qualification": s.qualification, "joined": s.joined }),
    );
    db.audit(
        &a.actor,
        "staff_changed",
        "user",
        Some(user_id),
        Some(before),
        Some(after),
    )
    .await?;
    a.db.commit().await?;
    refused(vec![])
}
