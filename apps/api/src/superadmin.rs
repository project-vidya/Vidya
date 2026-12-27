//! The platform owner: schools and their first admin.

use crate::{
    auth::SuperAuth,
    crypto,
    db::{Page, SchoolId},
    error::*,
    models::*,
    people::{NewPassword, new_passwords},
};
use axum::{
    Json,
    extract::{Path, Query},
};
use chrono::{Datelike, NaiveDate, TimeDelta, Utc};
use sea_orm::{sea_query::Condition, *};
use serde::{Deserialize, Serialize};
use serde_json::json;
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
}

/// All schools
#[utoipa::path(get, path = "/super/schools", tag = "super admin", params(SchoolQuery),
    responses((status = 200, body = Page<SchoolRow>)))]
pub async fn list_schools(
    a: SuperAuth,
    Query(q): Query<SchoolQuery>,
) -> Res<Json<Page<SchoolRow>>> {
    use schools::Column as S;
    let mut s = schools::Entity::find()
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
    Ok(Json(
        a.db.page(s, q.page.unwrap_or(1), q.size.unwrap_or(25))
            .await?,
    ))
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
    responses((status = 200, body = SchoolCreated), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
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
    let after = json!({ "code": code, "name": name });
    a.db.audit(
        &a.actor,
        "school_created",
        "school",
        Some(id),
        Some(id),
        Some(after),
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
    let user_id = db
        .insert(users::ActiveModel {
            name: Set(admin_name.into()),
            login_id: Set(admin_login.clone()),
            password_hash: Set(hash),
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
    db.commit().await?;
    Ok(Json(SchoolCreated {
        id,
        admin: NewPassword {
            user_id,
            name: admin_name.into(),
            login_id: admin_login,
            password: password.text,
        },
    }))
}

#[derive(Serialize, ToSchema)]
pub struct AdminRow {
    pub user_id: u64,
    pub name: String,
    pub login_id: String,
    pub is_active: bool,
}

/// Admins of one school
#[utoipa::path(get, path = "/super/schools/{id}/admins", tag = "super admin", params(("id" = u64, Path)),
    responses((status = 200, body = Vec<AdminRow>)))]
pub async fn list_admins(a: SuperAuth, Path(id): Path<u64>) -> Res<Json<Vec<AdminRow>>> {
    let db = a.db.into_school(SchoolId::trusted(id));
    let ids = user_roles::Entity::find().filter(user_roles::Column::Role.eq(Role::SchoolAdmin));
    let ids = db.all(ids).await?.into_iter().map(|r| r.user_id);
    let admins = users::Entity::find()
        .filter(users::Column::Id.is_in(ids))
        .order_by_asc(users::Column::Name);
    let rows = db.all(admins).await?.into_iter().map(|u| AdminRow {
        user_id: u.id,
        name: u.name,
        login_id: u.login_id,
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
        None,
    )
    .await?;
    let db = a.db.into_school(SchoolId::trusted(id));
    if !crate::auth::roles_of(&db, user_id)
        .await?
        .contains(&Role::SchoolAdmin)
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
    pub after_data: Option<serde_json::Value>,
    pub ip: Option<String>,
    pub created_at: chrono::DateTime<Utc>,
}

/// What the platform owner did, newest first, 50 at a time
#[utoipa::path(get, path = "/super/audit-logs", tag = "super admin", params(AuditQuery),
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
