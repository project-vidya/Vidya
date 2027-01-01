//! Students, staff, their logins, and the lists in the admin panel.

use crate::{
    App,
    auth::{Auth, MyStudent, WRONG_CODE, an_hour_ago, roles_of, sign_out_everywhere},
    codes::CodeSections,
    crypto,
    db::{Page, SchoolDb},
    error::*,
    models::*,
    modules::active_students,
    rights::{Permission, Sections, locked_admins, not_the_last_admin},
    staff::{is_staff, roles_now},
    staff_leave::held_staff,
    substitutes,
    superadmin::today_in_india,
};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::StatusCode,
};
use chrono::Utc;
use sea_orm::{
    sea_query::{Condition, Expr, IntoCondition},
    *,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{collections::HashMap, time::Duration};
use utoipa::{IntoParams, ToSchema};

pub async fn current_year(db: &SchoolDb) -> Res<academic_years::Model> {
    let q = academic_years::Entity::find().filter(academic_years::Column::IsCurrent.eq(true));
    db.one(q).await?.ok_or(bad("no_current_year"))
}

/// The school year a day lies in, also an earlier one or the next. Compared here and not in MySQL,
/// which does not take every day that somebody can type.
pub(crate) async fn year_on(
    db: &SchoolDb,
    day: chrono::NaiveDate,
) -> Res<Option<academic_years::Model>> {
    let mut all = db.all(academic_years::Entity::find()).await?.into_iter();
    Ok(all.find(|y| (y.starts_on..=y.ends_on).contains(&day)))
}

/// Adds this year's class, section and roll number. Every join carries `school_id`.
pub async fn with_class(
    db: &SchoolDb,
    q: Select<students::Entity>,
) -> Res<Select<students::Entity>> {
    use {
        classes::Column as Cl, sections::Column as Se, student_enrollments::Column as En,
        students::Column as St,
    };
    let year = current_year(db).await?.id;
    let enrolled: RelationDef = students::Entity::belongs_to(student_enrollments::Entity)
        .from((St::SchoolId, St::Id))
        .to((En::SchoolId, En::StudentId))
        .into();
    let class: RelationDef = student_enrollments::Entity::belongs_to(classes::Entity)
        .from((En::SchoolId, En::ClassId))
        .to((Cl::SchoolId, Cl::Id))
        .into();
    let section: RelationDef = student_enrollments::Entity::belongs_to(sections::Entity)
        .from((En::SchoolId, En::SectionId))
        .to((Se::SchoolId, Se::Id))
        .into();
    Ok(q.join(
        JoinType::LeftJoin,
        enrolled.on_condition(move |_, _| En::AcademicYearId.eq(year).into_condition()),
    )
    .join(JoinType::LeftJoin, class)
    .join(JoinType::LeftJoin, section)
    .select_only()
    .columns([St::Id, St::Name, St::NameHi])
    .column_as(St::AdmissionNo, "student_id")
    .column_as(Cl::Name, "class_name")
    .column_as(Se::Name, "section_name")
    .column(En::RollNo)
    .column_as(St::PhotoFileId, "photo")
    .order_by_asc(Cl::SortOrder)
    .order_by_asc(Se::Name)
    .order_by_asc(En::RollNo)
    .order_by_asc(St::Id))
}

/// Enrolments of one year, of students who are still in the school.
pub fn active_enrolled(year: u64) -> Select<student_enrollments::Entity> {
    use {student_enrollments::Column as En, students::Column as St};
    let student: RelationDef = student_enrollments::Entity::belongs_to(students::Entity)
        .from((En::SchoolId, En::StudentId))
        .to((St::SchoolId, St::Id))
        .into();
    student_enrollments::Entity::find()
        .filter(En::AcademicYearId.eq(year))
        .join(JoinType::InnerJoin, student)
        .filter(St::Status.eq("ACTIVE"))
}

/// IDs and phones are in English letters, and MySQL fails when they are compared with Hindi.
pub(crate) fn also(column: impl ColumnTrait, text: &str) -> Option<sea_query::SimpleExpr> {
    text.is_ascii().then(|| column.like(contains(text)))
}

/// `%` and `_` typed by a person are ordinary characters.
pub(crate) fn contains(text: &str) -> sea_query::LikeExpr {
    let safe = text
        .replace('!', "!!")
        .replace('%', "!%")
        .replace('_', "!_");
    sea_query::LikeExpr::new(format!("%{safe}%")).escape('!')
}

pub(crate) fn search_text(s: Option<String>) -> Option<String> {
    s.map(|s| s.trim().chars().take(60).collect::<String>())
        .filter(|s| !s.is_empty())
}

// ── Students ────────────────────────────────────────────────────────────────

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct StudentQuery {
    /// From 1.
    page: Option<u64>,
    /// Up to 100, normally 25.
    size: Option<u64>,
    /// Part of a name, or of a student ID.
    search: Option<String>,
    class_id: Option<u64>,
    section_id: Option<u64>,
    /// true: those who have left or passed out, instead of the present students.
    left: Option<bool>,
}

#[derive(Serialize, ToSchema)]
pub struct StudentRow {
    #[serde(flatten)]
    pub student: MyStudent,
    pub user_id: Option<u64>,
    pub is_active: bool,
    /// False until the code has been used, or the password from before there were codes
    pub has_logged_in: bool,
    /// First contact first
    pub parents: Vec<ParentRow>,
}

#[derive(Clone, Serialize, ToSchema)]
pub struct ParentRow {
    pub name: String,
    /// Empty also for those who may not see it
    pub phone: Option<String>,
    pub relation: String,
    pub first_contact: bool,
    pub user_id: Option<u64>,
    pub login_id: Option<String>,
    /// What this parent logs in with
    pub login_number: Option<String>,
    pub is_active: bool,
    pub has_logged_in: bool,
}

/// Students, with class and parents. A teacher sees those of the own sections.
#[utoipa::path(get, path = "/students", tag = "people", params(StudentQuery),
    responses((status = 200, body = Page<StudentRow>)))]
pub async fn list_students(a: Auth, Query(q): Query<StudentQuery>) -> Res<Json<Page<StudentRow>>> {
    let status = match q.left {
        Some(true) => vec!["LEFT", "ALUMNI"],
        _ => vec!["ACTIVE"],
    };
    let mut s = students::Entity::find().filter(students::Column::Status.is_in(status));
    if let Some(text) = search_text(q.search) {
        s = s.filter(
            Condition::any()
                .add(students::Column::Name.like(contains(&text)))
                .add(students::Column::NameHi.like(contains(&text)))
                .add_option(also(students::Column::AdmissionNo, &text)),
        );
    }
    if let Some(id) = q.class_id {
        s = s.filter(student_enrollments::Column::ClassId.eq(id));
    }
    if let Some(id) = q.section_id {
        s = s.filter(student_enrollments::Column::SectionId.eq(id));
    }
    let year = current_year(&a.db).await?.id;
    if let Sections::Only(ids) = a.sections(Permission::SeeStudents, year).await? {
        s = s.filter(student_enrollments::Column::SectionId.is_in(ids));
    }
    let s = with_class(&a.db, s).await?;
    let page: Page<MyStudent> =
        a.db.page(s, q.page.unwrap_or(1), q.size.unwrap_or(25))
            .await?;

    let ids: Vec<u64> = page.rows.iter().map(|r| r.id).collect();
    let links = student_guardians::Entity::find()
        .filter(student_guardians::Column::StudentId.is_in(ids.clone()))
        .order_by_desc(student_guardians::Column::IsPrimary)
        .order_by_asc(student_guardians::Column::GuardianId);
    let links = a.db.all(links).await?;
    let people = guardians::Entity::find()
        .filter(guardians::Column::Id.is_in(links.iter().map(|l| l.guardian_id)));
    let people = by_id(a.db.all(people).await?, |g| g.id);
    let phones = a.sections(Permission::SeeParentPhones, year).await?;
    let mut section_of = HashMap::new();
    if phones != Sections::All {
        let q = student_enrollments::Entity::find()
            .filter(student_enrollments::Column::AcademicYearId.eq(year))
            .filter(student_enrollments::Column::StudentId.is_in(ids.clone()));
        let rows = a.db.all(q).await?.into_iter();
        section_of = rows.map(|e| (e.student_id, e.section_id)).collect();
    }
    let own = students::Entity::find().filter(students::Column::Id.is_in(ids));
    let own = by_id(a.db.all(own).await?, |s| s.id);
    let logins = own
        .values()
        .filter_map(|s| s.user_id)
        .chain(people.values().filter_map(|g| g.user_id));
    let logins = users::Entity::find().filter(users::Column::Id.is_in(logins));
    let logins = by_id(a.db.all(logins).await?, |u| u.id);

    let rows = page.rows.into_iter().map(|student| {
        let user = own.get(&student.id).and_then(|s| logins.get(&s.user_id?));
        let with_phone = phones.has(section_of.get(&student.id).copied());
        let parents = links
            .iter()
            .filter(|l| l.student_id == student.id)
            .filter_map(|l| {
                let g = people.get(&l.guardian_id)?;
                let u = g.user_id.and_then(|id| logins.get(&id));
                Some(ParentRow {
                    name: g.name.clone(),
                    phone: g.phone.clone().filter(|_| with_phone),
                    relation: l.relation.clone(),
                    first_contact: l.is_primary,
                    user_id: g.user_id,
                    login_id: u.map(|u| u.login_id.clone()),
                    login_number: u.and_then(|u| u.login_number.clone()),
                    is_active: u.is_some_and(|u| u.is_active),
                    has_logged_in: u.is_some_and(|u| !u.must_change_password),
                })
            })
            .collect();
        StudentRow {
            user_id: user.map(|u| u.id),
            is_active: user.is_some_and(|u| u.is_active),
            has_logged_in: user.is_some_and(|u| u.last_login_at.is_some()),
            student,
            parents,
        }
    });
    Ok(Json(Page {
        rows: rows.collect(),
        total: page.total,
    }))
}

fn by_id<T>(rows: Vec<T>, id: impl Fn(&T) -> u64) -> HashMap<u64, T> {
    rows.into_iter().map(|r| (id(&r), r)).collect()
}

// ── Staff ───────────────────────────────────────────────────────────────────

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct StaffQuery {
    page: Option<u64>,
    size: Option<u64>,
    search: Option<String>,
    #[param(inline)]
    role: Option<Role>,
    /// true: those whose last working day is over, instead of those who work here
    left: Option<bool>,
}

#[derive(Serialize, ToSchema)]
pub struct StaffRow {
    pub user_id: u64,
    /// What the school calls this person
    pub login_id: String,
    /// What this person logs in with
    pub login_number: Option<String>,
    pub name: String,
    pub job_title: Option<String>,
    /// The last working day, also one ahead
    pub left_on: Option<chrono::NaiveDate>,
    pub phone: Option<String>,
    pub email: Option<String>,
    pub roles: Vec<Role>,
    pub is_active: bool,
    pub has_logged_in: bool,
    pub last_login_at: Option<chrono::DateTime<Utc>>,
    /// Changes with the photo, see `files.rs`. None without one
    pub photo: Option<u64>,
}

#[derive(FromQueryResult)]
struct StaffPart {
    id: u64,
    login_id: String,
    login_number: Option<String>,
    name: String,
    job_title: Option<String>,
    left_on: Option<chrono::NaiveDate>,
    phone: Option<String>,
    email: Option<String>,
    is_active: bool,
    must_change_password: bool,
    last_login_at: Option<chrono::DateTime<Utc>>,
    photo_file_id: Option<u64>,
}

/// Everybody who works here, or who has left
#[utoipa::path(get, path = "/staff", tag = "people", params(StaffQuery),
    responses((status = 200, body = Page<StaffRow>)))]
pub async fn list_staff(a: Auth, Query(q): Query<StaffQuery>) -> Res<Json<Page<StaffRow>>> {
    use {staff_members::Column as M, users::Column as U};
    let wanted = match q.role {
        Some(r) => vec![r],
        None => STAFF.to_vec(),
    };
    if wanted.iter().any(|r| !STAFF.contains(r)) {
        return Err(bad("not_a_staff_role"));
    }
    let holders = user_roles::Entity::find()
        .filter(user_roles::Column::Role.is_in(wanted))
        .filter(user_roles::Column::SchoolId.eq(a.db.school_id()))
        .select_only()
        .column(user_roles::Column::UserId);
    let work: RelationDef = users::Entity::belongs_to(staff_members::Entity)
        .from((U::SchoolId, U::Id))
        .to((M::SchoolId, M::UserId))
        .into();
    let today = today_in_india();
    let mut s = users::Entity::find()
        .filter(U::Id.in_subquery(holders.into_query()))
        .join(JoinType::LeftJoin, work)
        .columns([M::JobTitle, M::LeftOn])
        .filter(match q.left {
            Some(true) => Condition::all().add(M::LeftOn.lt(today)),
            _ => Condition::any()
                .add(M::LeftOn.is_null())
                .add(M::LeftOn.gte(today)),
        });
    if let Some(text) = search_text(q.search) {
        s = s.filter(
            Condition::any()
                .add(U::Name.like(contains(&text)))
                .add_option(also(U::LoginId, &text))
                .add_option(also(U::LoginNumber, &text))
                .add_option(also(U::Phone, &text)),
        );
    }
    let s = s.order_by_asc(U::Name).order_by_asc(U::Id);
    let page: Page<StaffPart> =
        a.db.page(s, q.page.unwrap_or(1), q.size.unwrap_or(25))
            .await?;
    let ids = page.rows.iter().map(|r| r.id);
    let roles = user_roles::Entity::find().filter(user_roles::Column::UserId.is_in(ids));
    let roles = a.db.all(roles).await?;
    let rows = page.rows.into_iter().map(|u| StaffRow {
        roles: roles
            .iter()
            .filter(|r| r.user_id == u.id)
            .map(|r| r.role)
            .collect(),
        user_id: u.id,
        login_id: u.login_id,
        login_number: u.login_number,
        name: u.name,
        job_title: u.job_title,
        left_on: u.left_on,
        phone: u.phone,
        email: u.email,
        is_active: u.is_active,
        has_logged_in: !u.must_change_password,
        last_login_at: u.last_login_at,
        photo: u.photo_file_id,
    });
    Ok(Json(Page {
        rows: rows.collect(),
        total: page.total,
    }))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SetRoles {
    roles: Vec<Role>,
}

/// Change what a staff member may do
#[utoipa::path(put, path = "/staff/{user_id}/roles", tag = "people", params(("user_id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn set_roles(
    a: Auth,
    Path(user_id): Path<u64>,
    Json(b): Json<SetRoles>,
) -> Res<StatusCode> {
    let mut new = b.roles;
    new.sort_by_key(|r| *r as u8);
    new.dedup();
    if new.is_empty() || new.iter().any(|r| !STAFF.contains(r)) {
        return Err(bad("not_a_staff_role"));
    }
    if user_id == a.user.id && !new.contains(&Role::SchoolAdmin) {
        return Err(bad("not_yourself"));
    }
    // First, so that what is read below is what the one before has left
    let admins = locked_admins(&a.db).await?;
    held_staff(&a.db, &[user_id]).await?;
    let user =
        a.db.one(users::Entity::find_by_id(user_id))
            .await?
            .ok_or(NOT_FOUND)?;
    let old = roles_of(&a.db, user_id).await?;
    // Only between staff roles: a parent or student does not become staff from here
    if !is_staff(&old) {
        return Err(NOT_FOUND);
    }
    if !new.contains(&Role::SchoolAdmin) {
        not_the_last_admin(&a.db, &admins, user_id).await?;
    }
    substitutes::hold_covering(&a, user_id).await?;
    let staff_only = user_roles::Entity::delete_many()
        .filter(user_roles::Column::UserId.eq(user_id))
        .filter(user_roles::Column::Role.is_in(STAFF.iter().copied()));
    a.db.delete(staff_only).await?;
    let rows = new.iter().map(|r| user_roles::ActiveModel {
        user_id: Set(user_id),
        role: Set(*r),
        ..Default::default()
    });
    a.db.insert_many(rows.collect()).await?;
    // An admin has everything, and what was set for this person before would come back unseen
    if new.contains(&Role::SchoolAdmin) && !old.contains(&Role::SchoolAdmin) {
        let q = user_permissions::Entity::delete_many()
            .filter(user_permissions::Column::UserId.eq(user_id));
        a.db.delete(q).await?;
    }
    let is_teacher = teachers::Entity::find().filter(teachers::Column::UserId.eq(user_id));
    if new.contains(&Role::Teacher) && a.db.one(is_teacher).await?.is_none() {
        a.db.insert(teachers::ActiveModel {
            user_id: Set(user_id),
            employee_no: Set(user.login_id),
            ..Default::default()
        })
        .await?;
    }
    // Who is no teacher any more takes no lesson for others
    substitutes::tidy(&a, substitutes::from_today(), Some(user_id)).await?;
    let (before, after) = (json!({ "roles": old }), json!({ "roles": new }));
    a.db.audit(
        &a.actor,
        "roles_changed",
        "user",
        Some(user_id),
        Some(before),
        Some(after),
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// ── Logins ──────────────────────────────────────────────────────────────────

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SetActive {
    is_active: bool,
}

/// Block or allow a login
#[utoipa::path(put, path = "/users/{user_id}/active", tag = "people", params(("user_id" = u64, Path)),
    responses((status = 204), (status = 403, body = ApiError), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn set_active(
    a: Auth,
    Path(user_id): Path<u64>,
    Json(b): Json<SetActive>,
) -> Res<StatusCode> {
    if user_id == a.user.id {
        return Err(bad("not_yourself"));
    }
    let admins = locked_admins(&a.db).await?;
    held_staff(&a.db, &[user_id]).await?;
    let user =
        a.db.one(users::Entity::find_by_id(user_id))
            .await?
            .ok_or(NOT_FOUND)?;
    a.must_cover(&[user_id]).await?;
    if !b.is_active {
        not_the_last_admin(&a.db, &admins, user_id).await?;
    }
    substitutes::hold_covering(&a, user_id).await?;
    a.db.update(
        users::Entity::update_many()
            .col_expr(users::Column::IsActive, Expr::value(b.is_active))
            // Also when it is blocked already: then no child that comes opens it any more
            .col_expr(users::Column::BlockedByHand, Expr::value(!b.is_active))
            .filter(users::Column::Id.eq(user_id)),
    )
    .await?;
    sign_out_everywhere(&a.db, &[user_id]).await?;
    // Nobody can tell a blocked login that it has a lesson to take
    substitutes::tidy(&a, substitutes::from_today(), Some(user_id)).await?;
    let (before, after) = (
        json!({ "is_active": user.is_active, "blocked_by_hand": user.blocked_by_hand }),
        json!({ "is_active": b.is_active, "blocked_by_hand": !b.is_active }),
    );
    a.db.audit(
        &a.actor,
        "login_blocked_or_allowed",
        "user",
        Some(user_id),
        Some(before),
        Some(after),
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ResetPasswords {
    /// Up to 200 at a time.
    user_ids: Vec<u64>,
}

#[derive(Serialize, ToSchema)]
pub struct NewPassword {
    pub user_id: u64,
    pub name: String,
    pub login_id: String,
    /// What this person logs in with
    pub login_number: String,
    /// Shown this once. The server keeps only a hash.
    pub password: String,
}

/// Give new first passwords. Also switches off two-step login, for a lost phone.
pub async fn new_passwords(db: &SchoolDb, ids: &[u64]) -> Res<Vec<NewPassword>> {
    let found = users::Entity::find().filter(users::Column::Id.is_in(ids.iter().copied()));
    let found = db.all(found).await?;
    let mut distinct = ids.to_vec();
    distinct.sort_unstable();
    distinct.dedup();
    if found.is_empty() || found.len() != distinct.len() {
        return Err(NOT_FOUND);
    }
    // A password would be a second way in, one that tells the parents nothing
    if found.iter().any(|u| u.password_hash.is_none()) {
        return Err(bad("students_have_codes"));
    }
    let passwords: Vec<_> = found
        .iter()
        .map(|_| crypto::FirstPassword::random())
        .collect();
    let hashes = crypto::hash_all(passwords.clone()).await?;
    for (user, hash) in found.iter().zip(hashes) {
        db.update(
            users::Entity::update_many()
                .col_expr(users::Column::PasswordHash, Expr::value(hash))
                .col_expr(users::Column::MustChangePassword, Expr::value(true))
                .col_expr(users::Column::TotpEnabled, Expr::value(false))
                .filter(users::Column::Id.eq(user.id)),
        )
        .await?;
    }
    sign_out_everywhere(db, &distinct).await?;
    Ok(found
        .into_iter()
        .zip(passwords)
        .map(|(u, password)| NewPassword {
            user_id: u.id,
            name: u.name,
            login_id: u.login_id,
            login_number: u.login_number.unwrap_or_default(),
            password: password.text,
        })
        .collect())
}

/// Give new first passwords. Not to students, who have a code
#[utoipa::path(post, path = "/users/reset-passwords", tag = "people",
    responses((status = 200, body = Vec<NewPassword>), (status = 403, body = ApiError), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn reset_passwords(
    a: Auth,
    Json(b): Json<ResetPasswords>,
) -> Res<Json<Vec<NewPassword>>> {
    if b.user_ids.len() > 200 {
        return Err(bad("too_many_rows"));
    }
    if b.user_ids.contains(&a.user.id) {
        return Err(bad("not_yourself"));
    }
    a.must_cover(&b.user_ids).await?;
    let new = new_passwords(&a.db, &b.user_ids).await?;
    let ids = b.user_ids.iter().copied();
    a.db.update(
        password_requests::Entity::update_many()
            .col_expr(password_requests::Column::DoneAt, Expr::value(Utc::now()))
            .col_expr(password_requests::Column::DoneBy, Expr::value(a.user.id))
            .filter(password_requests::Column::UserId.is_in(ids))
            .filter(password_requests::Column::DoneAt.is_null()),
    )
    .await?;
    for u in &new {
        a.db.audit(
            &a.actor,
            "password_reset",
            "user",
            Some(u.user_id),
            None,
            None,
        )
        .await?;
    }
    a.db.commit().await?;
    Ok(Json(new))
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct PageQuery {
    pub page: Option<u64>,
    pub size: Option<u64>,
}

#[derive(Serialize, FromQueryResult, ToSchema)]
pub struct RequestRow {
    pub id: u64,
    pub user_id: u64,
    pub name: String,
    pub login_id: String,
    pub login_number: Option<String>,
    pub phone: Option<String>,
    pub created_at: chrono::DateTime<Utc>,
}

/// People waiting for a new password
#[utoipa::path(get, path = "/password-requests", tag = "people", params(PageQuery),
    responses((status = 200, body = Page<RequestRow>)))]
pub async fn list_requests(a: Auth, Query(q): Query<PageQuery>) -> Res<Json<Page<RequestRow>>> {
    use {password_requests::Column as P, users::Column as U};
    let user: RelationDef = password_requests::Entity::belongs_to(users::Entity)
        .from((P::SchoolId, P::UserId))
        .to((U::SchoolId, U::Id))
        .into();
    let s = password_requests::Entity::find()
        .filter(P::DoneAt.is_null())
        .join(JoinType::InnerJoin, user)
        .select_only()
        .columns([P::Id, P::UserId, P::CreatedAt])
        .columns([U::Name, U::LoginId, U::LoginNumber, U::Phone])
        .order_by_asc(P::Id);
    Ok(Json(
        a.db.page(s, q.page.unwrap_or(1), q.size.unwrap_or(25))
            .await?,
    ))
}

// ── Classes and dashboard ───────────────────────────────────────────────────

#[derive(Serialize, ToSchema)]
pub struct ClassRow {
    pub id: u64,
    pub name: String,
    pub sections: Vec<SectionRow>,
}
#[derive(Serialize, ToSchema)]
pub struct SectionRow {
    pub id: u64,
    pub name: String,
    pub students: u64,
    /// This person may see and renew the codes of its students
    pub codes: bool,
}

/// With `Sections::Only`, a class shows only those, and only when it has one.
async fn classes_of(a: &Auth, year: u64, only: &Sections) -> Res<Vec<ClassRow>> {
    let db = &a.db;
    let codes = CodeSections::of(a, year).await?;
    #[derive(FromQueryResult)]
    struct Count {
        section_id: u64,
        n: i64,
    }
    use student_enrollments::Column as En;
    let counts = active_enrolled(year)
        .select_only()
        .column(En::SectionId)
        .column_as(En::Id.count(), "n")
        .group_by(En::SectionId);
    let counts: HashMap<u64, u64> = db
        .rows::<_, Count>(counts)
        .await?
        .into_iter()
        .map(|c| (c.section_id, c.n as u64))
        .collect();
    let sections = db
        .all(sections::Entity::find().order_by_asc(sections::Column::Name))
        .await?;
    let classes = classes::Entity::find()
        .order_by_asc(classes::Column::SortOrder)
        .order_by_asc(classes::Column::Id);
    Ok(db
        .all(classes)
        .await?
        .into_iter()
        .map(|c| ClassRow {
            sections: sections
                .iter()
                .filter(|s| s.class_id == c.id && only.has(Some(s.id)))
                .map(|s| SectionRow {
                    id: s.id,
                    name: s.name.clone(),
                    students: counts.get(&s.id).copied().unwrap_or(0),
                    codes: codes.has(Some(s.id)),
                })
                .collect(),
            id: c.id,
            name: c.name,
        })
        .filter(|c: &ClassRow| *only == Sections::All || !c.sections.is_empty())
        .collect())
}

/// Classes and sections, with the number of students this year. A teacher sees the own ones.
#[utoipa::path(get, path = "/classes", tag = "people", responses((status = 200, body = Vec<ClassRow>)))]
pub async fn list_classes(a: Auth) -> Res<Json<Vec<ClassRow>>> {
    let year = current_year(&a.db).await?.id;
    let sections = match a.rights.has(Permission::SeeSchool) {
        true => Sections::All,
        false => a.sections(Permission::SeeStudents, year).await?,
    };
    Ok(Json(classes_of(&a, year, &sections).await?))
}

#[derive(Serialize, ToSchema)]
pub struct Dashboard {
    pub year: String,
    pub students: u64,
    /// How many the plan of the school is for. Empty: no limit. Nobody is refused above it
    pub student_limit: Option<u32>,
    pub teachers: u64,
    pub staff: u64,
    pub parents: u64,
    /// Logins still on their first password, and students who never used their code.
    pub never_logged_in: u64,
    pub password_requests: u64,
    /// So many wrong student codes in the last hour that somebody is guessing. Until they stop,
    /// students need their ID too
    pub code_guessing: bool,
    pub classes: Vec<ClassRow>,
}

/// Numbers for the first page
#[utoipa::path(get, path = "/dashboard", tag = "people", responses((status = 200, body = Dashboard)))]
pub async fn dashboard(State(app): State<App>, a: Auth) -> Res<Json<Dashboard>> {
    let db = &a.db;
    let role = |r: Role| roles_now(db).filter(user_roles::Column::Role.eq(r));
    let office = STAFF.iter().copied().filter(|r| *r != Role::Teacher);
    let office = roles_now(db)
        .filter(user_roles::Column::Role.is_in(office))
        .select_only()
        .column(user_roles::Column::UserId)
        .distinct();
    let with_role = roles_now(db)
        .select_only()
        .column(user_roles::Column::UserId);
    let never_with_code = Condition::all()
        .add(users::Column::PasswordHash.is_null())
        .add(users::Column::LastLoginAt.is_null());
    let fresh = users::Entity::find()
        .filter(
            Condition::any()
                .add(users::Column::MustChangePassword.eq(true))
                .add(never_with_code),
        )
        // Not staff who have left
        .filter(users::Column::Id.in_subquery(with_role.into_query()))
        .filter(users::Column::IsActive.eq(true));
    let waiting =
        password_requests::Entity::find().filter(password_requests::Column::DoneAt.is_null());
    let year = current_year(db).await?;
    let plan = db.bought().await?;
    let wrong_codes = db.wrong_tries(WRONG_CODE, an_hour_ago()).await?;
    Ok(Json(Dashboard {
        code_guessing: wrong_codes >= app.wrong_codes_all,
        students: active_students(db).await?,
        student_limit: plan.and_then(|p| p.student_limit),
        teachers: db.count(role(Role::Teacher)).await?,
        staff: db.count(office).await?,
        parents: db.count(role(Role::Parent)).await?,
        never_logged_in: db.count(fresh).await?,
        password_requests: db.count(waiting).await?,
        classes: classes_of(&a, year.id, &Sections::All).await?,
        year: year.name,
    }))
}

// ── Audit log ───────────────────────────────────────────────────────────────

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct AuditQuery {
    /// Show entries older than this ID. Stays fast however long the log is.
    before_id: Option<u64>,
}

#[derive(Serialize, FromQueryResult, ToSchema)]
pub struct AuditRow {
    pub id: u64,
    pub who: Option<String>,
    pub who_login: Option<String>,
    pub open_as_id: Option<u64>,
    pub target_id: Option<u64>,
    pub target_name: Option<String>,
    pub target_login: Option<String>,
    pub action: String,
    pub entity: String,
    pub entity_id: Option<u64>,
    #[schema(value_type = Option<Object>)]
    pub before_data: Option<Json_>,
    #[schema(value_type = Option<Object>)]
    pub after_data: Option<Json_>,
    /// As typed by the person, for what needs one
    pub reason: Option<String>,
    pub ip: Option<String>,
    pub created_at: chrono::DateTime<Utc>,
}
type Json_ = serde_json::Value;

/// Who changed what, newest first, 50 at a time
#[utoipa::path(get, path = "/audit-logs", tag = "people", params(AuditQuery),
    responses((status = 200, body = Vec<AuditRow>)))]
pub async fn list_audit(a: Auth, Query(q): Query<AuditQuery>) -> Res<Json<Vec<AuditRow>>> {
    use {audit_logs::Column as L, users::Column as U};
    let user: RelationDef = audit_logs::Entity::belongs_to(users::Entity)
        .from((L::SchoolId, L::UserId))
        .to((U::SchoolId, U::Id))
        .into();
    let target: RelationDef = audit_logs::Entity::belongs_to(users::Entity)
        .from((L::SchoolId, L::TargetId))
        .to((U::SchoolId, U::Id))
        .into();
    let mut s = audit_logs::Entity::find()
        .join_as(JoinType::LeftJoin, target, "target")
        .column_as(Expr::col(("target", U::Name)), "target_name")
        .column_as(Expr::col(("target", U::LoginId)), "target_login")
        .join(JoinType::LeftJoin, user)
        .column_as(U::Name, "who")
        .column_as(U::LoginId, "who_login")
        .order_by_desc(L::Id)
        .limit(50);
    if let Some(id) = q.before_id {
        s = s.filter(L::Id.lt(id));
    }
    Box::pin(crate::open_as::expired(&a.db)).await?;
    let rows = a.db.rows(s).await?;
    a.db.commit().await?;
    Ok(Json(rows))
}

/// Is the server up. Does not ask the database: a slow one must not get the server restarted.
#[utoipa::path(get, path = "/health", tag = "login", security(()), responses((status = 200)))]
pub async fn health() -> StatusCode {
    StatusCode::OK
}

/// Can the server answer: it reaches its database
#[utoipa::path(get, path = "/ready", tag = "login", security(()), responses((status = 200), (status = 503)))]
pub async fn ready(State(app): State<App>) -> StatusCode {
    match tokio::time::timeout(Duration::from_secs(2), app.db.healthy()).await {
        Ok(true) => StatusCode::OK,
        _ => StatusCode::SERVICE_UNAVAILABLE,
    }
}
