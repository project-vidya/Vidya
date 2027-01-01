//! Admissions: a family asks about a place for a child, visits the school, fills the form, and the
//! office admits the child (docs/ADMISSIONS.md). Parts of the group Admissions: `Enquiries` is the list
//! and its steps, `AdmissionForms` the step "form filled", `Enrolment` admitting.
//!
//! Admitting goes through `byhand::add_one`, the same checks as a student typed by hand or a row of the
//! Excel file, with the admission no. the office types. It links a parent who is here already only with
//! the office's yes (`parent_is`), as there. An enquiry is admitted once: `student_id` says by whom.
//!
//! An enquiry is for the current school year or the next one. A child admitted for the next year is
//! enrolled only there, and counts for moving up as decided (`setup::not_moved`).
//!
//! The phone and the notes of the office never go into the log. What is held, in this order: the current
//! year (when admitting), the enquiry, then the logins.

use crate::{
    App,
    attendance::uuid,
    auth::Auth,
    byhand::{Saved, StudentForm, add_one},
    db::{Page, SchoolDb},
    error::*,
    import::{clean_phone, relation_of},
    models::*,
    people::current_year,
    requests::typed,
    rights::{Permission::ChangeStudents, Reach},
    setup::{Made, locked_year, name_of, next_year},
    superadmin::today_in_india,
};
use admission_enquiries::{Column as E, Model as Enquiry};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::StatusCode,
};
use chrono::{DateTime, Datelike, NaiveDate, Utc};
use sea_orm::*;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use utoipa::{IntoParams, ToSchema};

const NOTES_MAX: usize = 500;

// ── Rules ───────────────────────────────────────────────────────────────────

/// The years an enquiry can be for: the current one, and the next one once it is added.
async fn open_years(db: &SchoolDb) -> Res<Vec<academic_years::Model>> {
    let current = current_year(db).await?;
    let next = next_year(db, &current).await?;
    Ok([Some(current), next].into_iter().flatten().collect())
}

async fn open_year(db: &SchoolDb, id: u64) -> Res<academic_years::Model> {
    let years = open_years(db).await?;
    years
        .into_iter()
        .find(|y| y.id == id)
        .ok_or(bad("year_closed"))
}

/// The stage a closed enquiry goes back to: as far as it had come.
fn reached(e: &Enquiry) -> EnquiryStage {
    match (e.form_on, e.visited_on) {
        (Some(_), _) => EnquiryStage::FormFilled,
        (None, Some(_)) => EnquiryStage::Visited,
        (None, None) => EnquiryStage::New,
    }
}

fn is_open(stage: EnquiryStage) -> bool {
    matches!(
        stage,
        EnquiryStage::New | EnquiryStage::Visited | EnquiryStage::FormFilled
    )
}

/// The admission no. after the one the school gave last: its last digits one up, as wide as before, with
/// what stands in front of them. `2026/045` gives `2026/046`. Without digits: none.
pub(crate) fn after(last: &str) -> Option<String> {
    let digits = last.len() - last.trim_end_matches(|c: char| c.is_ascii_digit()).len();
    if digits == 0 || digits > 18 {
        return None;
    }
    let (front, number) = last.split_at(last.len() - digits);
    let next = number.parse::<u64>().ok()? + 1;
    Some(format!("{front}{next:0digits$}"))
}

/// The next free admission no., from the student added last, and 1 for a school without students. The
/// office sees it as a suggestion and can change it.
async fn suggestion(db: &SchoolDb) -> Res<Option<String>> {
    let q = students::Entity::find().order_by_desc(students::Column::Id);
    let Some(last) = db.one(q.limit(1)).await? else {
        return Ok(Some("1".into()));
    };
    let mut next = after(&last.admission_no);
    // Somebody may have been given that number by hand already
    for _ in 0..20 {
        let Some(n) = next.take() else { break };
        let q = students::Entity::find().filter(students::Column::AdmissionNo.eq(&n));
        if db.one(q).await?.is_none() && n.len() <= 30 {
            return Ok(Some(n));
        }
        next = after(&n);
    }
    Ok(None)
}

async fn held(db: &SchoolDb, id: u64) -> Res<Enquiry> {
    let q = admission_enquiries::Entity::find_by_id(id).lock_exclusive();
    db.one(q).await?.ok_or(NOT_FOUND)
}

/// For the log: which child, which class and year, and where it stands. Never the phone or the notes.
fn logged(e: &Enquiry) -> Value {
    json!({ "name": e.name, "class_id": e.class_id, "academic_year_id": e.academic_year_id,
        "stage": e.stage, "student_id": e.student_id })
}

async fn log(a: &Auth, action: &str, before: Option<&Enquiry>, after: &Enquiry) -> Res<()> {
    let (before, after_data) = (before.map(logged), Some(logged(after)));
    a.db.audit(
        &a.actor,
        action,
        "admission_enquiry",
        Some(after.id),
        before,
        after_data,
    )
    .await?;
    Ok(())
}

/// Writes back every column that can change.
async fn save(db: &SchoolDb, e: &Enquiry) -> Res<()> {
    let mut row = e.clone().into_active_model().reset_all();
    for kept in [
        E::Id,
        E::SchoolId,
        E::ClientId,
        E::AddedBy,
        E::CreatedAt,
        E::UpdatedAt,
    ] {
        row.not_set(kept);
    }
    let q = admission_enquiries::Entity::update_many()
        .set(row)
        .filter(E::Id.eq(e.id));
    db.update(q).await?;
    Ok(())
}

// ── What the office types ───────────────────────────────────────────────────

/// What the office knows after the first call or visit
#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct EnquiryForm {
    /// Of the child
    name: String,
    name_hi: Option<String>,
    /// The class wanted
    class_id: u64,
    /// The school year wanted: the current one or the next one
    academic_year_id: u64,
    parent_name: String,
    /// MOTHER, FATHER or GUARDIAN. Empty: not known yet
    relation: Option<String>,
    phone: String,
    source: EnquirySource,
    /// Up to 500 letters, for the office only
    notes: Option<String>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NewEnquiry {
    /// A UUID made for this enquiry. The same one again changes nothing
    client_id: String,
    #[serde(flatten)]
    form: EnquiryForm,
}

struct Typed {
    name: String,
    name_hi: Option<String>,
    parent_name: String,
    relation: Option<String>,
    phone: String,
    notes: Option<String>,
}

fn maybe(s: &Option<String>) -> Option<&str> {
    s.as_deref().map(str::trim).filter(|s| !s.is_empty())
}

fn relation(s: &Option<String>) -> Res<Option<String>> {
    maybe(s)
        .map(|r| {
            relation_of(r)
                .map(String::from)
                .ok_or(bad("not_understood"))
        })
        .transpose()
}

async fn checked(db: &SchoolDb, f: &EnquiryForm) -> Res<Typed> {
    let q = classes::Entity::find_by_id(f.class_id);
    db.one(q).await?.ok_or(NOT_FOUND)?;
    open_year(db, f.academic_year_id).await?;
    Ok(Typed {
        name: name_of(&f.name, 100)?,
        name_hi: maybe(&f.name_hi).map(|n| name_of(n, 100)).transpose()?,
        parent_name: name_of(&f.parent_name, 100)?,
        relation: relation(&f.relation)?,
        phone: clean_phone(&f.phone).ok_or(bad("phone_wrong"))?,
        notes: maybe(&f.notes)
            .map(|n| typed(n, NOTES_MAX, "empty_message"))
            .transpose()?,
    })
}

/// Add an admission enquiry
#[utoipa::path(post, operation_id = "add_enquiry", path = "/admissions", tag = "admissions",
    responses((status = 200, body = Made), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn add(a: Auth, Json(b): Json<NewEnquiry>) -> Res<Json<Made>> {
    let db = &a.db;
    let client_id = uuid(&b.client_id)?;
    let t = checked(db, &b.form).await?;
    // Sent twice, also at once: the second waits for the first and finds it. A reading that holds sees
    // what the first has committed since
    let (key, name, phone) = (client_id.clone(), t.name.clone(), t.phone.clone());
    let same = async || {
        let q = admission_enquiries::Entity::find().filter(E::ClientId.eq(&key));
        let Some(e) = db.one(q.lock_shared()).await? else {
            return Res::Ok(None);
        };
        match (e.name == name, e.phone == phone) {
            (true, true) => Ok(Some(Made { id: e.id })),
            _ => Err(err(StatusCode::CONFLICT, "already_exists")),
        }
    };
    if let Some(made) = same().await? {
        return Ok(Json(made));
    }
    let now = Utc::now();
    let mut e = Enquiry {
        id: 0,
        school_id: db.school_id(),
        client_id,
        name: t.name,
        name_hi: t.name_hi,
        class_id: b.form.class_id,
        academic_year_id: b.form.academic_year_id,
        parent_name: t.parent_name,
        relation: t.relation,
        phone: t.phone,
        source: b.form.source,
        date_of_birth: None,
        gender: None,
        notes: t.notes,
        stage: EnquiryStage::New,
        enquired_on: today_in_india(),
        visited_on: None,
        form_on: None,
        admitted_on: None,
        closed_on: None,
        student_id: None,
        added_by: a.user.id,
        created_at: now,
        updated_at: now,
    };
    let row = admission_enquiries::ActiveModel {
        id: NotSet,
        created_at: NotSet,
        updated_at: NotSet,
        ..e.clone().into()
    };
    e.id = match db.insert(row).await {
        Ok(id) => id,
        Err(error) => {
            let error = ApiError::from(error);
            match (error.code, same().await?) {
                ("already_exists", Some(made)) => return Ok(Json(made)),
                _ => return Err(error),
            }
        }
    };
    log(&a, "enquiry_added", None, &e).await?;
    a.db.commit().await?;
    Ok(Json(Made { id: e.id }))
}

/// Change what is known about an enquiry that is not admitted
#[utoipa::path(put, operation_id = "change_enquiry", path = "/admissions/{id}", tag = "admissions", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn change(a: Auth, Path(id): Path<u64>, Json(b): Json<EnquiryForm>) -> Res<StatusCode> {
    let db = &a.db;
    let before = held(db, id).await?;
    if before.stage == EnquiryStage::Admitted {
        return Err(bad("already_admitted"));
    }
    let t = checked(db, &b).await?;
    let e = Enquiry {
        name: t.name,
        name_hi: t.name_hi,
        class_id: b.class_id,
        academic_year_id: b.academic_year_id,
        parent_name: t.parent_name,
        relation: t.relation,
        phone: t.phone,
        source: b.source,
        notes: t.notes,
        ..before.clone()
    };
    save(db, &e).await?;
    log(&a, "enquiry_changed", Some(&before), &e).await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// A step that needs nothing else
#[derive(Deserialize, ToSchema, Clone, Copy)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum EnquiryStep {
    /// From a new enquiry: the family has seen the school
    Visited,
    /// The family does not come
    Closed,
    /// A closed one comes back, where it stood
    Open,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct EnquiryStepBody {
    to: EnquiryStep,
}

/// The next step of an enquiry, or closing and opening it again
#[utoipa::path(put, operation_id = "enquiry_step", path = "/admissions/{id}/stage", tag = "admissions", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn step(a: Auth, Path(id): Path<u64>, Json(b): Json<EnquiryStepBody>) -> Res<StatusCode> {
    use EnquiryStage as S;
    let db = &a.db;
    let before = held(db, id).await?;
    let today = today_in_india();
    let mut e = before.clone();
    match (b.to, before.stage) {
        (EnquiryStep::Visited, S::Visited) => return Ok(StatusCode::NO_CONTENT),
        (EnquiryStep::Closed, S::Closed) => return Ok(StatusCode::NO_CONTENT),
        (EnquiryStep::Visited, S::New) => {
            e.stage = S::Visited;
            e.visited_on = Some(today);
        }
        (EnquiryStep::Closed, stage) if is_open(stage) => {
            e.stage = S::Closed;
            e.closed_on = Some(today);
        }
        (EnquiryStep::Open, S::Closed) => {
            e.stage = reached(&before);
            e.closed_on = None;
        }
        (EnquiryStep::Open, stage) if is_open(stage) => return Ok(StatusCode::NO_CONTENT),
        (_, S::Admitted) => return Err(bad("already_admitted")),
        _ => return Err(bad("stage_wrong")),
    }
    save(db, &e).await?;
    let action = match b.to {
        EnquiryStep::Visited => "enquiry_visited",
        EnquiryStep::Closed => "enquiry_closed",
        EnquiryStep::Open => "enquiry_opened",
    };
    log(&a, action, Some(&before), &e).await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// What the admission form adds. Each field as the form has it: empty is not known
#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AdmissionFormBody {
    date_of_birth: Option<NaiveDate>,
    /// FEMALE, MALE or OTHER
    gender: Option<String>,
    /// MOTHER, FATHER or GUARDIAN
    relation: Option<String>,
}

/// The family has filled the admission form
///
/// Also to change what the form said. What is here goes into the student form when the child is admitted.
#[utoipa::path(put, operation_id = "enquiry_form", path = "/admissions/{id}/form", tag = "admissions", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn form(
    a: Auth,
    Path(id): Path<u64>,
    Json(b): Json<AdmissionFormBody>,
) -> Res<StatusCode> {
    let db = &a.db;
    let before = held(db, id).await?;
    match before.stage {
        EnquiryStage::Admitted => return Err(bad("already_admitted")),
        EnquiryStage::Closed => return Err(bad("stage_wrong")),
        _ => {}
    }
    let today = today_in_india();
    if b.date_of_birth
        .is_some_and(|d| d > today || d.year() < 1990)
    {
        return Err(bad("dates_wrong"));
    }
    let gender = match maybe(&b.gender) {
        None => None,
        Some(g @ ("FEMALE" | "MALE" | "OTHER")) => Some(g.to_string()),
        Some(_) => return Err(bad("not_understood")),
    };
    let e = Enquiry {
        stage: EnquiryStage::FormFilled,
        form_on: before.form_on.or(Some(today)),
        date_of_birth: b.date_of_birth,
        gender,
        relation: relation(&b.relation)?,
        ..before.clone()
    };
    save(db, &e).await?;
    log(&a, "enquiry_form", Some(&before), &e).await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// ── Admitting ───────────────────────────────────────────────────────────────

#[derive(Serialize, ToSchema)]
pub struct AdmissionNo {
    /// A free admission no. after the one given last. Empty when none can be worked out
    pub admission_no: Option<String>,
}

/// The admission no. to suggest for the next student
#[utoipa::path(get, operation_id = "next_admission_no", path = "/admissions/next-number", tag = "admissions",
    responses((status = 200, body = AdmissionNo)))]
pub async fn next_number(a: Auth) -> Res<Json<AdmissionNo>> {
    let admission_no = suggestion(&a.db).await?;
    Ok(Json(AdmissionNo { admission_no }))
}

/// Admit the child of an enquiry
///
/// The student form as for one student typed by hand, in the class and year the office chooses there
/// and the year of the enquiry. Nothing is saved while the answer has `errors`, or asks in `same` who
/// the parent is; then the enquiry stays where it was. Needs `CHANGE_STUDENTS` for the whole school too.
#[utoipa::path(post, operation_id = "admit_enquiry", path = "/admissions/{id}/admit", tag = "admissions", params(("id" = u64, Path)),
    responses((status = 200, body = Saved), (status = 403, body = ApiError), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn admit(
    State(app): State<App>,
    a: Auth,
    Path(id): Path<u64>,
    Json(b): Json<StudentForm>,
) -> Res<Json<Saved>> {
    let db = &a.db;
    // As every student who is added: the year first, so that none lands in a year that is just ending
    locked_year(db).await?;
    let before = held(db, id).await?;
    if a.rights.reach(ChangeStudents) != Reach::School {
        return Err(FORBIDDEN);
    }
    match before.stage {
        EnquiryStage::Admitted => return Err(err(StatusCode::CONFLICT, "already_admitted")),
        EnquiryStage::Closed => return Err(bad("stage_wrong")),
        _ => {}
    }
    let year = open_year(db, before.academic_year_id).await?;
    let (saved, student) = add_one(&app, &a, year.id, &b).await?;
    let Some(student) = student else {
        return Ok(Json(saved));
    };
    let e = Enquiry {
        stage: EnquiryStage::Admitted,
        admitted_on: Some(today_in_india()),
        student_id: Some(student),
        ..before.clone()
    };
    save(db, &e).await?;
    log(&a, "enquiry_admitted", Some(&before), &e).await?;
    a.db.commit().await?;
    Ok(Json(saved))
}

// ── The list ────────────────────────────────────────────────────────────────

/// Which enquiries a list shows
#[derive(Deserialize, ToSchema, Clone, Copy, Default, PartialEq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum EnquiryView {
    /// New, visited and form filled
    #[default]
    Open,
    Admitted,
    Closed,
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct EnquiriesQuery {
    /// Empty: the open ones
    #[param(inline)]
    view: Option<EnquiryView>,
    /// Only this stage of the open ones
    stage: Option<EnquiryStage>,
    class_id: Option<u64>,
    page: Option<u64>,
    size: Option<u64>,
}

#[derive(Serialize, ToSchema)]
pub struct AdmittedStudent {
    pub id: u64,
    /// The admission no.
    pub admission_no: String,
}

#[derive(Serialize, ToSchema)]
pub struct EnquiryRow {
    pub id: u64,
    pub name: String,
    pub name_hi: Option<String>,
    pub class_id: u64,
    pub class_name: String,
    pub academic_year_id: u64,
    pub year_name: String,
    pub parent_name: String,
    pub relation: Option<String>,
    pub phone: String,
    pub source: EnquirySource,
    pub date_of_birth: Option<NaiveDate>,
    pub gender: Option<String>,
    pub notes: Option<String>,
    pub stage: EnquiryStage,
    pub enquired_on: NaiveDate,
    pub visited_on: Option<NaiveDate>,
    pub form_on: Option<NaiveDate>,
    pub admitted_on: Option<NaiveDate>,
    pub closed_on: Option<NaiveDate>,
    /// Once admitted
    pub student: Option<AdmittedStudent>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Serialize, ToSchema)]
pub struct YearChoice {
    pub id: u64,
    pub name: String,
    pub is_current: bool,
}

#[derive(Serialize, ToSchema)]
pub struct Enquiries {
    pub rows: Vec<EnquiryRow>,
    pub total: u64,
    /// New enquiries nobody has taken a step on, whatever is filtered
    pub new: u64,
    /// How many are open, whatever is filtered
    pub open: u64,
    /// The years a new enquiry can be for: the current one first
    pub years: Vec<YearChoice>,
}

/// Admission enquiries, the newest first
#[utoipa::path(get, operation_id = "list_admissions", path = "/admissions", tag = "admissions", params(EnquiriesQuery),
    responses((status = 200, body = Enquiries)))]
pub async fn list(a: Auth, Query(q): Query<EnquiriesQuery>) -> Res<Json<Enquiries>> {
    use EnquiryStage as S;
    let db = &a.db;
    let open = [S::New, S::Visited, S::FormFilled];
    let mut find = admission_enquiries::Entity::find();
    find = match q.view.unwrap_or_default() {
        EnquiryView::Open => find.filter(E::Stage.is_in(open)),
        EnquiryView::Admitted => find.filter(E::Stage.eq(S::Admitted)),
        EnquiryView::Closed => find.filter(E::Stage.eq(S::Closed)),
    };
    if let Some(stage) = q.stage {
        find = find.filter(E::Stage.eq(stage));
    }
    if let Some(class) = q.class_id {
        find = find.filter(E::ClassId.eq(class));
    }
    let find = find.order_by_desc(E::Id);
    let page: Page<Enquiry> = db
        .page(find, q.page.unwrap_or(1), q.size.unwrap_or(25))
        .await?;
    let count = async |stages: &[S]| {
        let q = admission_enquiries::Entity::find().filter(E::Stage.is_in(stages.to_vec()));
        db.count(q).await
    };
    let new = count(&[S::New]).await?;
    let open_n = count(&open).await?;
    let classes: HashMap<u64, String> = db
        .all(classes::Entity::find())
        .await?
        .into_iter()
        .map(|c| (c.id, c.name))
        .collect();
    let years_all: HashMap<u64, academic_years::Model> = db
        .all(academic_years::Entity::find())
        .await?
        .into_iter()
        .map(|y| (y.id, y))
        .collect();
    let q = students::Entity::find()
        .filter(students::Column::Id.is_in(page.rows.iter().filter_map(|e| e.student_id)));
    let admitted: HashMap<u64, String> = db
        .all(q)
        .await?
        .into_iter()
        .map(|s| (s.id, s.admission_no))
        .collect();
    let rows = page.rows.into_iter().map(|e| EnquiryRow {
        class_name: classes.get(&e.class_id).cloned().unwrap_or_default(),
        year_name: years_all
            .get(&e.academic_year_id)
            .map(|y| y.name.clone())
            .unwrap_or_default(),
        student: e.student_id.and_then(|id| {
            let admission_no = admitted.get(&id)?.clone();
            Some(AdmittedStudent { id, admission_no })
        }),
        id: e.id,
        name: e.name,
        name_hi: e.name_hi,
        class_id: e.class_id,
        academic_year_id: e.academic_year_id,
        parent_name: e.parent_name,
        relation: e.relation,
        phone: e.phone,
        source: e.source,
        date_of_birth: e.date_of_birth,
        gender: e.gender,
        notes: e.notes,
        stage: e.stage,
        enquired_on: e.enquired_on,
        visited_on: e.visited_on,
        form_on: e.form_on,
        admitted_on: e.admitted_on,
        closed_on: e.closed_on,
        updated_at: e.updated_at,
    });
    let years = open_years(db).await?.into_iter().map(|y| YearChoice {
        id: y.id,
        name: y.name,
        is_current: y.is_current,
    });
    Ok(Json(Enquiries {
        rows: rows.collect(),
        total: page.total,
        new,
        open: open_n,
        years: years.collect(),
    }))
}

#[cfg(test)]
mod tests {
    use super::after;

    #[test]
    fn the_next_admission_no_keeps_its_shape() {
        assert_eq!(after("1001").as_deref(), Some("1002"));
        assert_eq!(after("2026/045").as_deref(), Some("2026/046"));
        assert_eq!(after("S099").as_deref(), Some("S100"));
        assert_eq!(after("A9").as_deref(), Some("A10"));
        assert_eq!(after("ADM-7").as_deref(), Some("ADM-8"));
        assert_eq!(after("RAMU"), None);
        assert_eq!(after(""), None);
    }
}
