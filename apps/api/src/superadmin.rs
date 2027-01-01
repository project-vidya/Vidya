//! The platform owner: schools, their first admin, and what each school has bought.

use crate::{
    auth::SuperAuth,
    crypto,
    db::{Change, Page, PlatformDb, SchoolId},
    error::*,
    models::*,
    modules::{Module, Modules, active_students},
    people::{NewPassword, new_passwords},
    setup::Made,
    staff::{roles_now, roles_today},
};
use axum::{
    Json,
    extract::{Path, Query},
    http::StatusCode,
};
use chrono::{Datelike, NaiveDate, TimeDelta, Utc};
use sea_orm::{
    sea_query::{Condition, Expr},
    *,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{BTreeSet, HashMap};
use utoipa::{IntoParams, ToSchema};

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct SchoolQuery {
    page: Option<u64>,
    size: Option<u64>,
    /// Start of a name or code.
    search: Option<String>,
}

#[derive(Serialize, FromQueryResult, ToSchema)]
pub struct SchoolRow {
    pub id: u64,
    pub code: String,
    pub slug: String,
    pub name: String,
    pub board: String,
    pub district: Option<String>,
    pub status: String,
    /// Empty when the school is on no plan
    pub plan: Option<String>,
    /// Empty: no limit
    pub student_limit: Option<u32>,
    /// Without those who have left
    #[sea_orm(skip)]
    pub students: u64,
}

/// All schools
#[utoipa::path(get, path = "/super/schools", tag = "super admin", params(SchoolQuery),
    responses((status = 200, body = Page<SchoolRow>)))]
pub async fn list_schools(
    a: SuperAuth,
    Query(q): Query<SchoolQuery>,
) -> Res<Json<Page<SchoolRow>>> {
    use {plans::Column as P, schools::Column as S, subscriptions::Column as Sub};
    let subscription: RelationDef = schools::Entity::belongs_to(subscriptions::Entity)
        .from(S::Id)
        .to(Sub::SchoolId)
        .into();
    let plan: RelationDef = subscriptions::Entity::belongs_to(plans::Entity)
        .from(Sub::PlanId)
        .to(P::Id)
        .into();
    let mut s = schools::Entity::find()
        .join(JoinType::LeftJoin, subscription)
        .join(JoinType::LeftJoin, plan)
        .column_as(P::Name, "plan")
        .column_as(P::MaxStudents, "student_limit")
        .order_by_asc(S::Name)
        .order_by_asc(S::Id);
    if let Some(t) = q.search.filter(|t| !t.trim().is_empty()) {
        let t = t.trim();
        // MySQL fails when a code, in English letters, is compared with Hindi
        let code = t.is_ascii().then(|| S::Code.starts_with(t));
        s = s.filter(
            Condition::any()
                .add(S::Name.starts_with(t))
                .add_option(code),
        );
    }
    let mut page: Page<SchoolRow> =
        a.db.page(s, q.page.unwrap_or(1), q.size.unwrap_or(25))
            .await?;
    let ids = page.rows.iter().map(|r| r.id).collect();
    let students = a.db.students_by_school(ids).await?;
    for row in &mut page.rows {
        row.students = students.get(&row.id).copied().unwrap_or(0);
    }
    Ok(Json(page))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NewSchool {
    #[schema(example = "ABC01")]
    pub code: String,
    /// Small letters, digits and hyphens. Names the folder of the school's app.
    #[schema(example = "abc-school")]
    pub slug: String,
    pub name: String,
    pub name_hi: Option<String>,
    /// HBSE, CBSE or OTHER.
    pub board: String,
    pub district: Option<String>,
    pub admin_name: String,
    #[schema(example = "ADMIN1")]
    pub admin_login_id: String,
    /// The office head's mobile, kept as a contact. Nothing is sent to it
    pub admin_phone: Option<String>,
    /// Leave out for the plan that includes everything
    pub plan_id: Option<u64>,
}

#[derive(Serialize, ToSchema)]
pub struct SchoolCreated {
    pub id: u64,
    pub admin: NewPassword,
}

/// 2026-27, from 1 April to 31 March.
pub fn year_of(day: NaiveDate) -> Option<(String, NaiveDate, NaiveDate)> {
    let y = day.year() - i32::from(day.month() < 4);
    Some((
        format!("{y}-{:02}", (y + 1) % 100),
        NaiveDate::from_ymd_opt(y, 4, 1)?,
        NaiveDate::from_ymd_opt(y + 1, 3, 31)?,
    ))
}

pub fn today_in_india() -> NaiveDate {
    (Utc::now() + TimeDelta::minutes(330)).date_naive()
}

/// Add a school with its first admin
#[utoipa::path(post, path = "/super/schools", tag = "super admin",
    responses((status = 200, body = SchoolCreated), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn create_school(a: SuperAuth, Json(b): Json<NewSchool>) -> Res<Json<SchoolCreated>> {
    let code = b.code.trim().to_uppercase();
    let (slug, name) = (b.slug.trim(), b.name.trim());
    let word = |s: &str, max: usize, extra: &str| {
        (2..=max).contains(&s.len())
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || extra.contains(c))
    };
    if !word(&code, 20, "") {
        return Err(bad("code_wrong"));
    }
    if !word(slug, 40, "-") || slug != slug.to_lowercase() || slug.starts_with('-') {
        return Err(bad("slug_wrong"));
    }
    let admin_login = crate::import::clean_id(&b.admin_login_id).ok_or(bad("login_id_wrong"))?;
    let admin_name = b.admin_name.trim();
    let admin_phone = match b.admin_phone.as_deref().map(str::trim) {
        None | Some("") => None,
        Some(p) => Some(crate::import::clean_phone(p).ok_or(bad("phone_wrong"))?),
    };
    if name.is_empty()
        || admin_name.is_empty()
        || name.chars().count() > 150
        || admin_name.chars().count() > 100
    {
        return Err(bad("name_wrong"));
    }
    if !["HBSE", "CBSE", "OTHER"].contains(&b.board.as_str()) {
        return Err(bad("board_wrong"));
    }
    // Not `hash`, which waits in line behind logins that wait for the connection held here
    let password = crypto::FirstPassword::random();
    let hash = crypto::hash_all(vec![password.clone()]).await?.concat();

    let plan = plan_to_give(&a.db, b.plan_id).await?;
    let id =
        a.db.insert(schools::ActiveModel {
            code: Set(code.clone()),
            slug: Set(slug.into()),
            name: Set(name.into()),
            name_hi: Set(b.name_hi.filter(|n| !n.trim().is_empty())),
            board: Set(b.board),
            district: Set(b.district.filter(|n| !n.trim().is_empty())),
            status: Set("ACTIVE".into()),
            ..Default::default()
        })
        .await?;
    subscribe(&a.db, id, plan.id).await?;
    let after = json!({ "code": code, "name": name, "plan": plan.name });
    a.db.audit(
        &a.actor,
        "school_created",
        "school",
        Some(id),
        Some(id),
        Change {
            before: None,
            after: Some(after),
        },
    )
    .await?;
    let db = a.db.into_school(SchoolId::trusted(id));
    db.insert(school_branding::ActiveModel {
        app_name: Set(name.chars().take(50).collect()),
        primary_color: Set("#CC4A00".into()),
        secondary_color: Set("#000000".into()),
        ..Default::default()
    })
    .await?;
    let (year, starts_on, ends_on) = year_of(today_in_india()).ok_or(NOT_FOUND)?;
    db.insert(academic_years::ActiveModel {
        name: Set(year),
        starts_on: Set(starts_on),
        ends_on: Set(ends_on),
        is_current: Set(true),
        ..Default::default()
    })
    .await?;
    let number = crate::numbers::free(&db, 1).await?.concat();
    let user_id = db
        .insert(users::ActiveModel {
            name: Set(admin_name.into()),
            login_id: Set(admin_login.clone()),
            login_number: Set(Some(number.clone())),
            password_hash: Set(Some(hash)),
            phone: Set(admin_phone),
            must_change_password: Set(true),
            is_active: Set(true),
            ..Default::default()
        })
        .await?;
    db.insert(user_roles::ActiveModel {
        user_id: Set(user_id),
        role: Set(Role::SchoolAdmin),
        ..Default::default()
    })
    .await?;
    db.insert(staff_members::ActiveModel {
        user_id: Set(user_id),
        ..Default::default()
    })
    .await?;
    db.commit().await?;
    Ok(Json(SchoolCreated {
        id,
        admin: NewPassword {
            user_id,
            name: admin_name.into(),
            login_id: admin_login,
            login_number: number,
            password: password.text,
        },
    }))
}

#[derive(Serialize, ToSchema)]
pub struct AdminRow {
    pub user_id: u64,
    pub name: String,
    pub login_id: String,
    /// What this admin logs in with
    pub login_number: Option<String>,
    pub is_active: bool,
}

/// Admins of one school
#[utoipa::path(get, path = "/super/schools/{id}/admins", tag = "super admin", params(("id" = u64, Path)),
    responses((status = 200, body = Vec<AdminRow>)))]
pub async fn list_admins(a: SuperAuth, Path(id): Path<u64>) -> Res<Json<Vec<AdminRow>>> {
    let db = a.db.into_school(SchoolId::trusted(id));
    let ids = roles_now(&db).filter(user_roles::Column::Role.eq(Role::SchoolAdmin));
    let ids = db.all(ids).await?.into_iter().map(|r| r.user_id);
    let admins = users::Entity::find()
        .filter(users::Column::Id.is_in(ids))
        .order_by_asc(users::Column::Name);
    let rows = db.all(admins).await?.into_iter().map(|u| AdminRow {
        user_id: u.id,
        name: u.name,
        login_id: u.login_id,
        login_number: u.login_number,
        is_active: u.is_active,
    });
    Ok(Json(rows.collect()))
}

/// New first password for a school admin who is locked out
#[utoipa::path(post, path = "/super/schools/{id}/admins/{user_id}/reset-password", tag = "super admin",
    params(("id" = u64, Path), ("user_id" = u64, Path)),
    responses((status = 200, body = NewPassword), (status = 404, body = ApiError)))]
pub async fn reset_admin(
    a: SuperAuth,
    Path((id, user_id)): Path<(u64, u64)>,
) -> Res<Json<NewPassword>> {
    // The log needs a real school. A refusal below undoes it, as it is one transaction
    a.db.one(schools::Entity::find_by_id(id))
        .await?
        .ok_or(NOT_FOUND)?;
    a.db.audit(
        &a.actor,
        "admin_password_reset",
        "user",
        Some(user_id),
        Some(id),
        Change::default(),
    )
    .await?;
    let db = a.db.into_school(SchoolId::trusted(id));
    if !roles_today(&db, user_id)
        .await?
        .is_some_and(|r| r.contains(&Role::SchoolAdmin))
    {
        return Err(NOT_FOUND);
    }
    let new = new_passwords(&db, &[user_id])
        .await?
        .pop()
        .ok_or(NOT_FOUND)?;
    db.commit().await?;
    Ok(Json(new))
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct AuditQuery {
    before_id: Option<u64>,
}

#[derive(Serialize, FromQueryResult, ToSchema)]
pub struct SuperAuditRow {
    pub id: u64,
    pub action: String,
    pub entity: String,
    pub entity_id: Option<u64>,
    pub about_school_id: Option<u64>,
    #[schema(value_type = Option<Object>)]
    pub before_data: Option<serde_json::Value>,
    #[schema(value_type = Option<Object>)]
    pub after_data: Option<serde_json::Value>,
    pub ip: Option<String>,
    pub created_at: chrono::DateTime<Utc>,
}

/// What the platform owner did, newest first, 50 at a time
#[utoipa::path(get, operation_id = "list_super_audit", path = "/super/audit-logs", tag = "super admin", params(AuditQuery),
    responses((status = 200, body = Vec<SuperAuditRow>)))]
pub async fn list_audit(
    a: SuperAuth,
    Query(q): Query<AuditQuery>,
) -> Res<Json<Vec<SuperAuditRow>>> {
    use super_audit_logs::Column as L;
    let mut s = super_audit_logs::Entity::find()
        .order_by_desc(L::Id)
        .limit(50);
    if let Some(id) = q.before_id {
        s = s.filter(L::Id.lt(id));
    }
    Ok(Json(a.db.rows(s).await?))
}

// ── Plans ───────────────────────────────────────────────────────────────────

/// The plan, held until the end of the transaction. Whoever changes a plan or puts a school on it
/// takes it first, so a plan never changes at the moment a school gets it.
async fn locked_plan(db: &PlatformDb, id: u64) -> Res<plans::Model> {
    let plan = plans::Entity::find_by_id(id).lock_exclusive();
    db.one(plan).await?.ok_or(NOT_FOUND)
}

/// The plan for a school, locked. Without an ID the one that includes everything.
async fn plan_to_give(db: &PlatformDb, id: Option<u64>) -> Res<plans::Model> {
    let plan = match id {
        Some(id) => locked_plan(db, id).await?,
        None => {
            let everything = plans::Entity::find()
                .filter(plans::Column::IncludesAll.eq(true))
                .lock_exclusive();
            let missing = || internal("no plan includes everything");
            db.one(everything).await?.ok_or_else(missing)?
        }
    };
    match plan.is_active {
        true => Ok(plan),
        false => Err(bad("plan_retired")),
    }
}

async fn subscribe(db: &PlatformDb, school: u64, plan: u64) -> Res<()> {
    db.insert(subscriptions::ActiveModel {
        school_id: Set(school),
        plan_id: Set(plan),
        status: Set("ACTIVE".into()),
        period_start: Set(today_in_india()),
        ..Default::default()
    })
    .await?;
    Ok(())
}

/// Puts a new school on the plan that includes everything.
pub async fn subscribe_to_all(db: &PlatformDb, school: u64) -> Res<()> {
    let plan = plan_to_give(db, None).await?;
    subscribe(db, school, plan.id).await
}

/// What each plan names: whole groups, and single parts of others. Of the plan that includes
/// everything nothing is stored, and what is in every plan is not stored either.
async fn modules_of_plans(db: &PlatformDb, plan: Option<u64>) -> Res<HashMap<u64, Vec<Module>>> {
    use plan_features::Column as F;
    // Only names this version knows: another one would fail
    let mut q = plan_features::Entity::find().filter(F::Feature.is_in(Module::iter()));
    if let Some(id) = plan {
        q = q.filter(F::PlanId.eq(id));
    }
    let mut all: HashMap<u64, Vec<Module>> = HashMap::new();
    for f in db.all(q).await? {
        all.entry(f.plan_id).or_default().push(f.feature);
    }
    all.values_mut().for_each(|modules| modules.sort_unstable());
    Ok(all)
}

#[derive(Serialize, ToSchema)]
pub struct ModuleInfo {
    pub module: Module,
    /// The group of a part. Empty for a group, which stands before its parts
    pub group: Option<Module>,
    /// A plan can already name one that is not built, but no school has it yet
    pub built: bool,
}

#[derive(Serialize, ToSchema)]
pub struct PlanRow {
    pub id: u64,
    pub name: String,
    /// Empty: no limit
    pub max_students: Option<u32>,
    /// Every group, also those of later versions. Cannot be changed or retired
    pub includes_all: bool,
    /// A retired plan stays with its schools and is not given to others
    pub is_active: bool,
    /// Whole groups, also with parts added later, and single parts of other groups
    pub modules: Vec<Module>,
    /// How many schools are on it
    pub schools: u64,
}

#[derive(Serialize, ToSchema)]
pub struct Plans {
    pub modules: Vec<ModuleInfo>,
    pub plans: Vec<PlanRow>,
}

/// All plans, and the modules they can have
#[utoipa::path(get, path = "/super/plans", tag = "super admin", responses((status = 200, body = Plans)))]
pub async fn list_plans(a: SuperAuth) -> Res<Json<Plans>> {
    use {plans::Column as P, subscriptions::Column as Sub};
    #[derive(FromQueryResult)]
    struct Count {
        plan_id: u64,
        schools: i64,
    }
    // shortcut: at most 200 plans, those in use first. Add pages when there are more
    let plans = plans::Entity::find()
        .order_by_desc(P::IsActive)
        .order_by_asc(P::Name)
        .limit(200);
    let plans = a.db.all(plans).await?;
    let mut modules = modules_of_plans(&a.db, None).await?;
    let counts = subscriptions::Entity::find()
        .select_only()
        .column(Sub::PlanId)
        .column_as(Sub::SchoolId.count(), "schools")
        .group_by(Sub::PlanId);
    let counts: HashMap<u64, i64> =
        a.db.rows::<_, Count>(counts)
            .await?
            .into_iter()
            .map(|c| (c.plan_id, c.schools))
            .collect();
    let plans = plans.into_iter().map(|p| PlanRow {
        modules: match p.includes_all {
            true => Module::groups().collect(),
            false => std::iter::once(Module::Everyday)
                .chain(modules.remove(&p.id).unwrap_or_default())
                .collect(),
        },
        schools: counts.get(&p.id).map_or(0, |n| *n as u64),
        id: p.id,
        name: p.name,
        max_students: p.max_students,
        includes_all: p.includes_all,
        is_active: p.is_active,
    });
    let infos = Module::iter().map(|module| ModuleInfo {
        module,
        group: module.group(),
        built: module.built(),
    });
    Ok(Json(Plans {
        modules: infos.collect(),
        plans: plans.collect(),
    }))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SavePlan {
    /// Up to 80 letters
    name: String,
    /// At least 1. Empty: no limit
    max_students: Option<u32>,
    modules: BTreeSet<Module>,
}

impl SavePlan {
    fn check(&mut self) -> Res<()> {
        self.name = self.name.trim().into();
        if !(1..=80).contains(&self.name.chars().count()) {
            return Err(bad("name_wrong"));
        }
        if self.max_students == Some(0) {
            return Err(bad("student_limit_wrong"));
        }
        self.modules = tidy(&self.modules);
        Ok(())
    }

    async fn save_modules(&self, db: &PlatformDb, plan: u64) -> Res<()> {
        let rows = self.modules.iter().map(|m| plan_features::ActiveModel {
            plan_id: Set(plan),
            feature: Set(*m),
        });
        Ok(db.insert_many(rows.collect()).await?)
    }

    fn data(&self) -> serde_json::Value {
        plan_data(&self.name, self.max_students, &self.modules)
    }
}

/// How a plan is stored: a whole group under its own name, also when each of its parts was named, and
/// nothing of what is in every plan.
fn tidy(named: &BTreeSet<Module>) -> BTreeSet<Module> {
    let whole =
        |group: Module| named.contains(&group) || group.members().all(|part| named.contains(&part));
    let modules = Module::iter().filter(|m| match m.group() {
        None => whole(*m),
        Some(group) => named.contains(m) && !whole(group),
    });
    modules.filter(|m| !m.in_every_plan()).collect()
}

fn plan_data(name: &str, limit: Option<u32>, modules: impl Serialize) -> serde_json::Value {
    json!({ "plan": name, "student_limit": limit, "modules": modules })
}

/// Add a plan
#[utoipa::path(post, path = "/super/plans", tag = "super admin",
    responses((status = 200, body = Made), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn add_plan(a: SuperAuth, Json(mut b): Json<SavePlan>) -> Res<Json<Made>> {
    b.check()?;
    let id =
        a.db.insert(plans::ActiveModel {
            name: Set(b.name.clone()),
            max_students: Set(b.max_students),
            is_active: Set(true),
            ..Default::default()
        })
        .await?;
    b.save_modules(&a.db, id).await?;
    let change = Change {
        before: None,
        after: Some(b.data()),
    };
    a.db.audit(&a.actor, "plan_added", "plan", Some(id), None, change)
        .await?;
    a.db.commit().await?;
    Ok(Json(Made { id }))
}

/// Change a plan that no school uses. For the others make a new one and move the schools
#[utoipa::path(put, path = "/super/plans/{id}", tag = "super admin", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn change_plan(
    a: SuperAuth,
    Path(id): Path<u64>,
    Json(mut b): Json<SavePlan>,
) -> Res<StatusCode> {
    b.check()?;
    let old = locked_plan(&a.db, id).await?;
    if old.includes_all {
        return Err(bad("plan_fixed"));
    }
    let users = subscriptions::Entity::find().filter(subscriptions::Column::PlanId.eq(id));
    if a.db.count(users).await? > 0 {
        return Err(bad("plan_in_use"));
    }
    let modules = modules_of_plans(&a.db, Some(id)).await?.remove(&id);
    let before = plan_data(&old.name, old.max_students, modules.unwrap_or_default());
    let q = plans::Entity::update_many()
        .col_expr(plans::Column::Name, Expr::value(b.name.clone()))
        .col_expr(plans::Column::MaxStudents, Expr::value(b.max_students))
        .filter(plans::Column::Id.eq(id));
    a.db.update(q).await?;
    let q = plan_features::Entity::delete_many().filter(plan_features::Column::PlanId.eq(id));
    a.db.delete(q).await?;
    b.save_modules(&a.db, id).await?;
    let change = Change {
        before: Some(before),
        after: Some(b.data()),
    };
    a.db.audit(&a.actor, "plan_edited", "plan", Some(id), None, change)
        .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RetirePlan {
    is_active: bool,
}

/// Retire a plan, or offer it again. Schools that are on it stay on it
#[utoipa::path(put, path = "/super/plans/{id}/active", tag = "super admin", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn retire_plan(
    a: SuperAuth,
    Path(id): Path<u64>,
    Json(b): Json<RetirePlan>,
) -> Res<StatusCode> {
    let old = locked_plan(&a.db, id).await?;
    if old.includes_all {
        return Err(bad("plan_fixed"));
    }
    // Twice is no mistake
    if old.is_active == b.is_active {
        return Ok(StatusCode::NO_CONTENT);
    }
    let q = plans::Entity::update_many()
        .col_expr(plans::Column::IsActive, Expr::value(b.is_active))
        .filter(plans::Column::Id.eq(id));
    a.db.update(q).await?;
    let data = |active: bool| Some(json!({ "plan": old.name, "active": active }));
    let change = Change {
        before: data(old.is_active),
        after: data(b.is_active),
    };
    a.db.audit(
        &a.actor,
        "plan_retired_or_returned",
        "plan",
        Some(id),
        None,
        change,
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// ── What one school has bought ──────────────────────────────────────────────

/// Set for one school, in place of what its plan says
#[derive(Clone, PartialEq, Serialize, ToSchema)]
pub struct Switch {
    pub on: bool,
    /// The last day it holds
    pub ends_on: Option<NaiveDate>,
    pub reason: Option<String>,
}

impl From<&school_features::Model> for Switch {
    fn from(row: &school_features::Model) -> Self {
        Switch {
            on: row.is_enabled,
            ends_on: row.ends_on,
            reason: row.reason.clone(),
        }
    }
}

#[derive(Serialize, ToSchema)]
pub struct SchoolModule {
    pub module: Module,
    /// The group of a part. Empty for a group, which stands before its parts
    pub group: Option<Module>,
    pub built: bool,
    /// The plan names it or its group. Of a group: all of it, also parts added later
    pub by_plan: bool,
    /// Set under exactly this name: that of a part goes before that of its group. Empty when nothing
    /// was set, or when it has ended
    pub switch: Option<Switch>,
    /// The school does not want to see it, or not its group
    pub hidden: bool,
    /// What holds now. Of a group: at least one part is on
    pub on: bool,
}

#[derive(Serialize, ToSchema)]
pub struct SchoolPlan {
    /// Empty when the school is on no plan. Then it has no module either
    pub plan_id: Option<u64>,
    pub plan: Option<String>,
    /// Empty: no limit
    pub student_limit: Option<u32>,
    /// Without those who have left
    pub students: u64,
    pub modules: Vec<SchoolModule>,
}

async fn must_exist(db: &PlatformDb, school: u64) -> Res<()> {
    let school = db.one(schools::Entity::find_by_id(school)).await?;
    school.map(|_| ()).ok_or(NOT_FOUND)
}

/// The subscription, held until the end of the transaction, so that changes to what one school has
/// bought take turns.
async fn locked_subscription(db: &PlatformDb, school: u64) -> Res<Option<subscriptions::Model>> {
    let q = subscriptions::Entity::find_by_id(school).lock_exclusive();
    Ok(db.one(q).await?)
}

/// The plan of a school, and what each module is there and why
#[utoipa::path(get, path = "/super/schools/{id}/plan", tag = "super admin", params(("id" = u64, Path)),
    responses((status = 200, body = SchoolPlan), (status = 404, body = ApiError)))]
pub async fn school_plan(a: SuperAuth, Path(id): Path<u64>) -> Res<Json<SchoolPlan>> {
    must_exist(&a.db, id).await?;
    let db = a.db.into_school(SchoolId::trusted(id));
    let all = Modules::load(&db).await?;
    let modules = Module::iter().map(|module| SchoolModule {
        module,
        group: module.group(),
        built: module.built(),
        by_plan: all.by_plan(module),
        switch: all.switch(module).map(Switch::from),
        hidden: all.hidden(module),
        on: all.on(module),
    });
    let plan = all.plan();
    Ok(Json(SchoolPlan {
        plan_id: plan.map(|p| p.plan_id),
        plan: plan.map(|p| p.plan.clone()),
        student_limit: plan.and_then(|p| p.student_limit),
        students: active_students(&db).await?,
        modules: modules.collect(),
    }))
}

/// Ends a change to what a school has bought: it stands in the log of the owner and of the school.
async fn log_and_commit(
    a: SuperAuth,
    school: u64,
    action: &str,
    entity: &str,
    change: Change,
) -> Res<StatusCode> {
    let about = Some(school);
    a.db.audit(&a.actor, action, entity, None, about, change.clone())
        .await?;
    let db = a.db.into_school(SchoolId::trusted(school));
    db.audit_of_owner(action, entity, change).await?;
    db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct MoveSchool {
    plan_id: u64,
}

/// Put a school on another plan. What was switched for this school alone stays
#[utoipa::path(put, path = "/super/schools/{id}/plan", tag = "super admin", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn move_school(
    a: SuperAuth,
    Path(id): Path<u64>,
    Json(b): Json<MoveSchool>,
) -> Res<StatusCode> {
    use subscriptions::Column as Sub;
    // The plan first, as everywhere, then the school
    let new = locked_plan(&a.db, b.plan_id).await?;
    must_exist(&a.db, id).await?;
    let now = locked_subscription(&a.db, id).await?;
    // Twice is no mistake, also when the plan has been retired since
    if now.as_ref().is_some_and(|s| s.plan_id == new.id) {
        return Ok(StatusCode::NO_CONTENT);
    }
    if !new.is_active {
        return Err(bad("plan_retired"));
    }
    let data =
        |plan: plans::Model| json!({ "plan": plan.name, "student_limit": plan.max_students });
    let mut before = None;
    match now {
        Some(now) => {
            let old = plans::Entity::find_by_id(now.plan_id);
            before = a.db.one(old).await?.map(data);
            let q = subscriptions::Entity::update_many()
                .col_expr(Sub::PlanId, Expr::value(new.id))
                .filter(Sub::SchoolId.eq(id));
            a.db.update(q).await?;
        }
        None => subscribe(&a.db, id, new.id).await?,
    }
    let after = Some(data(new));
    log_and_commit(a, id, "plan_changed", "plan", Change { before, after }).await
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SetSwitch {
    /// Empty: as the plan says again
    on: Option<bool>,
    /// The last day it holds. Empty: without an end
    ends_on: Option<NaiveDate>,
    /// Up to 300 letters. The school can read it in its log
    reason: Option<String>,
}

/// Give one school a part or a whole group outside its plan, or take one away. What is set for a
/// part goes before what is set for its group
#[utoipa::path(put, path = "/super/schools/{id}/modules/{module}", tag = "super admin",
    params(("id" = u64, Path), ("module" = Module, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn switch_module(
    a: SuperAuth,
    Path((id, module)): Path<(u64, Module)>,
    Json(b): Json<SetSwitch>,
) -> Res<StatusCode> {
    use school_features::Column as F;
    if b.ends_on.is_some_and(|day| day < today_in_india()) {
        return Err(bad("date_past"));
    }
    let reason = b.reason.map(|r| r.trim().to_string());
    let reason = reason.filter(|r| !r.is_empty());
    if reason.as_ref().is_some_and(|r| r.chars().count() > 300) {
        return Err(bad("message_too_long"));
    }
    let new = b.on.map(|on| Switch {
        on,
        ends_on: b.ends_on,
        reason,
    });
    must_exist(&a.db, id).await?;
    locked_subscription(&a.db, id).await?;
    // As stored, also when it has ended
    let row = school_features::Entity::find_by_id((id, module));
    let old = a.db.one(row).await?.as_ref().map(Switch::from);
    // Twice is no mistake
    if old == new {
        return Ok(StatusCode::NO_CONTENT);
    }
    let q = school_features::Entity::delete_many()
        .filter(F::SchoolId.eq(id))
        .filter(F::Feature.eq(module));
    a.db.delete(q).await?;
    if let Some(switch) = &new {
        a.db.insert(school_features::ActiveModel {
            school_id: Set(id),
            feature: Set(module),
            is_enabled: Set(switch.on),
            ends_on: Set(switch.ends_on),
            reason: Set(switch.reason.clone()),
            set_by: Set(Some(a.admin.id)),
            ..Default::default()
        })
        .await?;
    }
    // `on` is empty where the plan decides
    let data = |s: Option<&Switch>| {
        Some(json!({
            "module": module,
            "on": s.map(|s| s.on),
            "ends_on": s.and_then(|s| s.ends_on),
            "reason": s.and_then(|s| s.reason.as_ref()),
        }))
    };
    let change = Change {
        before: data(old.as_ref()),
        after: data(new.as_ref()),
    };
    log_and_commit(a, id, "module_switched", "module", change).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_school_year_starts_in_april() {
        let name = |y, m, d| {
            year_of(NaiveDate::from_ymd_opt(y, m, d).unwrap())
                .unwrap()
                .0
        };
        assert_eq!(name(2026, 12, 25), "2026-27");
        assert_eq!(name(2027, 3, 31), "2026-27");
        assert_eq!(name(2027, 4, 1), "2027-28");
        assert_eq!(name(2099, 5, 1), "2099-00");
    }
}
