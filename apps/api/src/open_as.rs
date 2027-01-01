//! Read-only help at one school. Ordinary logins never become another person's login.
//! The gate recognises a preview before any route, including uploads and public routes.
//! Auth checks both people again, then the normal handler still checks the target's own access.

use crate::{
    App,
    auth::{self, Auth, Ip},
    codes,
    db::{Page, SchoolDb},
    error::*,
    limits,
    models::*,
    modules::Module,
    notify::{self, About},
    people::{PageQuery, active_enrolled},
    rights::{Changes, Permission::*, Reach, Rights, locked_admins},
    setup::shared_year,
    staff::{is_staff, roles_today},
};
use axum::{
    Extension, Json,
    extract::{FromRequestParts, MatchedPath, Path, Query, Request, State},
    http::{HeaderMap, Method, StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Response},
};
use chrono::{DateTime, SubsecRound, TimeDelta, Utc};
use open_as_sessions::{Column as S, Entity as Sessions, Model as Session};
use sea_orm::{sea_query::Expr, *};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::time::Duration;
use utoipa::ToSchema;

const MINUTES: i64 = 15;

/// Use only the router's template. A raw address could put a token, a search or a child's
/// details in the log. New routes, HEAD, files, public logins and the owner are closed.
fn safe(method: &Method, route: &str) -> bool {
    method == Method::GET
        && matches!(
            route,
            "/me"
                | "/calendar"
                | "/me/classes"
                | "/me/timetable"
                | "/me/attendance"
                | "/me/homework"
                | "/me/date-sheet"
                | "/me/report-cards"
                | "/me/report-cards/{id}"
                | "/me/class-tests"
        )
}

pub(crate) async fn guard(
    Extension(app): Extension<App>,
    request: Request,
    next: Next,
) -> Res<Response> {
    let Some(preview) = auth::preview(&app, request.headers())? else {
        return Ok(next.run(request).await);
    };
    Box::pin(guard_preview(app, request, next, preview)).await
}

async fn guard_preview(
    app: App,
    request: Request,
    next: Next,
    preview: auth::Preview,
) -> Res<Response> {
    let (mut parts, body) = request.into_parts();
    let Ip(ip) = Ip::from_request_parts(&mut parts, &app).await?;
    let route = parts
        .extensions
        .get::<MatchedPath>()
        .ok_or(FORBIDDEN)?
        .as_str();
    let route = route.strip_prefix("/api/v1").unwrap_or(route);
    let details = json!({"method": parts.method.as_str(), "route": route});
    let response = if safe(&parts.method, route) {
        parts.extensions.insert(preview);
        next.run(Request::from_parts(parts, body)).await
    } else {
        FORBIDDEN.into_response()
    };
    // The handler's read transaction has gone back to the pool. Record even the refusals
    // of an extractor or handler, and give out nothing if the log cannot be written.
    let status = response.status();
    let record = async move {
        let db = app.db.school(preview.school).await?;
        let row = db
            .one(Sessions::find_by_id(preview.id))
            .await?
            .ok_or(SIGNED_OUT)?;
        let ended = row.ended_at.is_some() || row.expires_at <= Utc::now();
        let action = if status.is_success() && !ended {
            "open_as_view"
        } else {
            "open_as_refused"
        };
        if row.ended_at.is_none() && (status == StatusCode::UNAUTHORIZED || ended) {
            finish(&db, &row, &ip).await?;
        }
        audit(&db, &row, &ip, action, Some(details)).await?;
        db.commit().await?;
        if ended { Err(SIGNED_OUT) } else { Ok(()) }
    };
    limits::on_its_own(record, Duration::from_secs(30)).await??;
    Ok(response)
}

/// A denied route leaves a preview running. Losing either login, the right to help or
/// the right to open this particular person ends it.
pub(crate) fn revoked(error: ApiError) -> ApiError {
    if error.status.is_client_error() {
        SIGNED_OUT
    } else {
        error
    }
}

pub(crate) struct Scope {
    pub modules: Vec<Module>,
    /// An assignment today never gives access to an earlier year or another section.
    pub section: Option<(u64, u64)>,
}

pub(crate) struct Target {
    pub user: users::Model,
    pub roles: Vec<Role>,
    pub rights: Rights,
    pub scope: Scope,
    student: Option<u64>,
}

/// Checked at start and again for each page. A permission for one's own sections
/// cannot cover another teacher's sections merely because the two reaches have the same name.
pub(crate) async fn target(a: &Auth, id: u64) -> Res<Target> {
    a.needs_two_step()?;
    if id == a.user.id || !is_staff(&a.roles) || !a.rights.has(OpenAs) {
        return Err(FORBIDDEN);
    }
    let db = &a.db;
    let year = shared_year(db).await?.id;
    let user = db
        .one(users::Entity::find_by_id(id))
        .await?
        .filter(|u| u.is_active)
        .ok_or(NOT_FOUND)?;
    if user.must_change_password {
        return Err(FORBIDDEN);
    }
    let stored = auth::roles_of(db, id).await?;
    if stored.contains(&Role::SchoolAdmin) || stored.contains(&Role::Principal) {
        return Err(FORBIDDEN);
    }
    let roles = roles_today(db, id)
        .await?
        .filter(|r| !r.is_empty())
        .ok_or(NOT_FOUND)?;
    a.must_cover(&[id]).await?;
    let changes = Changes::load(db, &[id]).await?;
    let rights = changes.rights(Some(id), &roles);
    let teacher = a.roles.contains(&Role::Teacher) && !a.roles.contains(&Role::SchoolAdmin);
    let mut modules = vec![Module::Calendar];
    let mut section = None;
    let mut student = None;
    if roles.contains(&Role::Student) {
        if roles.len() != 1 {
            return Err(FORBIDDEN);
        }
        let child = db
            .one(students::Entity::find().filter(students::Column::UserId.eq(id)))
            .await?
            .filter(|s| s.status == "ACTIVE")
            .ok_or(NOT_FOUND)?;
        student = Some(child.id);
        let enrollment = db
            .one(active_enrolled(year).filter(student_enrollments::Column::StudentId.eq(child.id)))
            .await?;
        let in_class = enrollment.map(|e| e.section_id);
        let teaches = teacher
            && a.named(year)
                .await?
                .iter()
                .any(|n| Some(n.section_id) == in_class);
        if (teacher && !teaches) || !a.sections(SeeStudents, year).await?.has(in_class) {
            return Err(FORBIDDEN);
        }
        if teacher
            || a.rights.reach(SeeStudents) != Reach::School
            || a.rights.reach(SeeMarks) != Reach::School
            || a.rights.reach(SeeAttendance) != Reach::School
        {
            section = Some((year, in_class.ok_or(FORBIDDEN)?));
        }
        if a.sections(SeeAttendance, year).await?.has(in_class) {
            modules.push(Module::Attendance);
        }
        if a.sections(SeeHomework, year).await?.has(in_class) {
            modules.push(Module::Assignments);
        }
        let marks = a.subjects(SeeMarks, year).await?;
        if a.rights.reach(SeeMarks) == Reach::School || in_class.is_some_and(|s| marks.whole(s)) {
            modules.push(Module::Exams);
        }
        if teaches || a.rights.has(SeeTimetable) {
            modules.push(Module::Timetable);
        }
    } else {
        if teacher {
            return Err(FORBIDDEN);
        }
        // A parent may see several children, including ones who have moved or left.
        if roles.contains(&Role::Parent) && a.rights.reach(SeeStudents) != Reach::School {
            return Err(FORBIDDEN);
        }
        if is_staff(&roles) {
            let most = changes.most(Some(id), &stored);
            if !a.rights.has(SeeStaff)
                || most.covers(&a.rights)
                || most
                    .list()
                    .iter()
                    .any(|r| a.rights.reach(r.permission) != Reach::School)
                || (roles.contains(&Role::Teacher) && !a.rights.has(SeeTimetable))
            {
                return Err(FORBIDDEN);
            }
        }
        for (p, module) in [
            (SeeAttendance, Module::Attendance),
            (SeeHomework, Module::Assignments),
            (SeeMarks, Module::Exams),
            (SeeTimetable, Module::Timetable),
        ] {
            if a.rights.reach(p) == Reach::School {
                modules.push(module);
            }
        }
    }
    Ok(Target {
        user,
        roles,
        rights,
        scope: Scope { modules, section },
        student,
    })
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct OpenAs {
    /// Sent to the person or the student's parents. 1 to 500 characters.
    reason: String,
    /// The opener's own current password.
    password: String,
}

#[derive(Serialize, ToSchema)]
pub struct Opened {
    pub id: u64,
    pub access_token: String,
    pub expires_at: DateTime<Utc>,
    pub name: String,
}

async fn audit(
    db: &SchoolDb,
    row: &Session,
    ip: &str,
    action: &str,
    details: Option<Value>,
) -> Res<()> {
    db.insert(audit_logs::ActiveModel {
        user_id: Set(Some(row.opener_id)),
        target_id: Set(Some(row.target_id)),
        open_as_id: Set(Some(row.id)),
        action: Set(action.into()),
        entity: Set("open_as".into()),
        entity_id: Set(Some(row.id)),
        after_data: Set(details),
        ip: Set(Some(ip.into())),
        ..Default::default()
    })
    .await?;
    Ok(())
}

async fn tell(a: &Auth, row: &Session, target: &Target, to: Vec<u64>) -> Res<()> {
    let when = row.started_at + TimeDelta::minutes(330);
    let when = when.format("%d/%m/%Y, %H:%M");
    let by = notify::cut(&a.user.name, 80);
    let name = notify::cut(&target.user.name, 80);
    let title = format!("Read-only access / केवल देखने की सुविधा · {name}");
    let body = format!(
        "{by} ने {when} बजे यह खाता केवल देखने के लिए अधिकतम {MINUTES} मिनट के लिए खोला।\n\n\
         {by} opened this account at {when} IST for up to {MINUTES} minutes, read-only.\n\n\
         कारण / Reason: {}",
        row.reason
    );
    notify::tell(
        &a.db,
        vec![About {
            kind: "open_as",
            title,
            body,
            student: target.student,
            by: None,
            to,
        }],
    )
    .await
}

/// Open a school login for read-only help. No refresh token or login cookie.
#[utoipa::path(post, operation_id = "start_open_as", path = "/people/{id}/open-as", tag = "open as", params(("id" = u64, Path)),
    responses((status = 200, body = Opened), (status = 403, body = ApiError), (status = 422, body = ApiError)))]
pub async fn start(
    State(app): State<App>,
    a: Auth,
    Path(id): Path<u64>,
    headers: HeaderMap,
    Json(b): Json<OpenAs>,
) -> Res<Json<Opened>> {
    a.needs_two_step()?;
    let reason = b.reason.trim();
    if !(1..=500).contains(&reason.chars().count()) {
        return Err(bad("open_as_reason"));
    }
    let mut a = auth::confirm_password(&app, a, b.password).await?;
    let db = &a.db;
    shared_year(db).await?;
    locked_admins(db).await?;
    // Re-read the grant after any concurrent permission change.
    a.roles = roles_today(db, a.user.id).await?.ok_or(SIGNED_OUT)?;
    a.rights = Changes::load(db, &[a.user.id])
        .await?
        .rights(Some(a.user.id), &a.roles);
    let target = target(&a, id).await?;
    let to = match target.student {
        None => vec![id],
        Some(child) => {
            codes::lock_students(db, &[child]).await?;
            codes::parents_of(db, child).await?
        }
    };
    let ids = to.iter().copied().chain([id, a.user.id]);
    let held = auth::share_users(db, ids).await?;
    if !held.iter().any(|u| {
        u.id == a.user.id
            && u.is_active
            && u.totp_enabled
            && u.session_epoch == a.user.session_epoch
    }) || !held
        .iter()
        .any(|u| u.id == id && u.is_active && u.session_epoch == target.user.session_epoch)
    {
        return Err(SIGNED_OUT);
    }
    if !held.iter().any(|u| to.contains(&u.id) && u.is_active) {
        return Err(bad("open_as_no_parent"));
    }
    let device = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default();
    let started_at = Utc::now().trunc_subsecs(3);
    let expires_at = started_at + TimeDelta::minutes(MINUTES);
    let session = db
        .insert(open_as_sessions::ActiveModel {
            opener_id: Set(a.user.id),
            target_id: Set(id),
            opener_epoch: Set(a.user.session_epoch),
            target_epoch: Set(target.user.session_epoch),
            reason: Set(reason.into()),
            device: Set(notify::cut(device, 200)),
            ip: Set(a.actor.ip.clone()),
            started_at: Set(started_at),
            expires_at: Set(expires_at),
            ..Default::default()
        })
        .await?;
    let row = db
        .one(Sessions::find_by_id(session))
        .await?
        .ok_or(NOT_FOUND)?;
    let access_token = auth::preview_token(&app, &row)?;
    tell(&a, &row, &target, to).await?;
    audit(db, &row, &a.actor.ip, "open_as_start", None).await?;
    a.db.commit().await?;
    Ok(Json(Opened {
        id: session,
        name: target.user.name,
        access_token,
        expires_at,
    }))
}

/// First end wins. A timeout is recorded at the actual expiry, even when noticed much later.
async fn finish(db: &SchoolDb, row: &Session, ip: &str) -> Res<()> {
    let at = std::cmp::min(Utc::now(), row.expires_at);
    let q = Sessions::update_many()
        .col_expr(S::EndedAt, Expr::value(at))
        .filter(S::Id.eq(row.id))
        .filter(S::EndedAt.is_null());
    if db.update(q).await? != 0 {
        audit(db, row, ip, "open_as_end", Some(json!({"ended_at": at}))).await?;
    }
    Ok(())
}

/// A grant restored later must not bring an old token back.
pub(crate) async fn end_by(db: &SchoolDb, opener: u64) -> Res<()> {
    finish_matching(db, S::OpenerId.eq(opener)).await
}

/// Also when the other person was blocked, changed passwords or ended every login.
pub(crate) async fn signed_out(db: &SchoolDb, ids: &[u64]) -> Res<()> {
    for part in ids.chunks(1000) {
        let either = S::OpenerId
            .is_in(part.to_vec())
            .or(S::TargetId.is_in(part.to_vec()));
        finish_matching(db, either).await?;
    }
    Ok(())
}

/// The deadline itself is binding. Persist the exact end and its log entry before
/// either history is read, even when no client was left to press Stop.
pub(crate) async fn expired(db: &SchoolDb) -> Res<()> {
    finish_matching(db, S::ExpiresAt.lte(Utc::now())).await
}

async fn finish_matching(db: &SchoolDb, which: sea_query::SimpleExpr) -> Res<()> {
    let q = Sessions::find()
        .filter(which)
        .filter(S::EndedAt.is_null())
        .order_by_asc(S::Id);
    for row in db.all(q).await? {
        finish(db, &row, &row.ip).await?;
    }
    Ok(())
}

/// Stop one's own opening with the original login.
#[utoipa::path(delete, operation_id = "stop_open_as", path = "/open-as/{id}", tag = "open as", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError)))]
pub async fn stop(a: Auth, Path(id): Path<u64>) -> Res<StatusCode> {
    let q = Sessions::find_by_id(id).filter(S::OpenerId.eq(a.user.id));
    let row = a.db.one(q).await?.ok_or(NOT_FOUND)?;
    finish(&a.db, &row, &a.actor.ip).await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize, FromQueryResult, ToSchema)]
pub struct Opening {
    pub id: u64,
    pub opener_id: u64,
    pub opener_name: String,
    pub opener_login_id: String,
    pub target_id: u64,
    pub target_name: String,
    pub target_login_id: String,
    pub reason: String,
    pub device: String,
    pub ip: String,
    pub started_at: DateTime<Utc>,
    pub expires_at: DateTime<Utc>,
    pub ended_at: Option<DateTime<Utc>>,
}

/// The school's openings, newest first. Only the school administrator and principal.
#[utoipa::path(get, path = "/open-as/sessions", tag = "open as", params(PageQuery),
    responses((status = 200, body = Page<Opening>)))]
pub async fn sessions(a: Auth, Query(q): Query<PageQuery>) -> Res<Json<Page<Opening>>> {
    use users::Column as U;
    let user = |id| -> RelationDef {
        Sessions::belongs_to(users::Entity)
            .from((S::SchoolId, id))
            .to((U::SchoolId, U::Id))
            .into()
    };
    let rows = Sessions::find()
        .join_as(JoinType::InnerJoin, user(S::OpenerId), "opener")
        .join_as(JoinType::InnerJoin, user(S::TargetId), "target")
        .column_as(Expr::col(("opener", U::Name)), "opener_name")
        .column_as(Expr::col(("opener", U::LoginId)), "opener_login_id")
        .column_as(Expr::col(("target", U::Name)), "target_name")
        .column_as(Expr::col(("target", U::LoginId)), "target_login_id")
        .order_by_desc(S::Id);
    expired(&a.db).await?;
    let page: Page<Opening> =
        a.db.page(rows, q.page.unwrap_or(1), q.size.unwrap_or(25))
            .await?;
    a.db.commit().await?;
    Ok(Json(page))
}
