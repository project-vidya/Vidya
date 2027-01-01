//! Who is asking, what they may do, and how they sign in.
//!
//! Parents and staff log in with a number and a password, see `numbers.rs`. The first password comes
//! from the school and must be changed at first login. Students log in with a code alone, see
//! `codes.rs`. Both say by themselves which school it is.

use crate::{
    App,
    codes::{self, Code},
    crypto,
    db::{Actor, Change, PlatformDb, SchoolDb, SchoolId, held_in_order},
    error::*,
    import::clean_phone,
    models::*,
    modules::{self, InModule, Module, Modules},
    numbers, open_as,
    rights::{Changes, Permission, Right, Rights},
    staff::{is_staff, roles_today},
};
use axum::{
    Extension, Json,
    extract::{ConnectInfo, FromRequestParts, State},
    http::{HeaderMap, HeaderValue, header, request::Parts},
    response::{IntoResponse, Response},
};
use chrono::{TimeDelta, Utc};
use jsonwebtoken::{Algorithm, DecodingKey, EncodingKey, Header, Validation};
use sea_orm::{
    sea_query::{Condition, Expr},
    *,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    collections::BTreeSet,
    net::{IpAddr, Ipv6Addr, SocketAddr},
};
use tokio::sync::Semaphore;
use utoipa::ToSchema;

const ACCESS_MINUTES: i64 = 15;
const REFRESH_DAYS: i64 = 30;
/// Of a parent who is nothing else: many of them open the app a few times a year. Whoever works at
/// the school sees the data of others. Both are counted anew each time the app is opened.
const PARENT_DAYS: i64 = 180;
const PASSWORD_MIN: usize = 8;

// ── Tokens ──────────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize)]
struct Claims {
    /// "school", "super" or "open_as": none is accepted as another.
    aud: String,
    sub: u64,
    school: u64,
    epoch: u32,
    exp: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    family: Option<String>,
}

fn sign(
    app: &App,
    aud: &str,
    sub: u64,
    school: u64,
    epoch: u32,
    family: Option<String>,
) -> Res<String> {
    let claims = Claims {
        aud: aud.into(),
        sub,
        school,
        epoch,
        exp: (Utc::now() + TimeDelta::minutes(ACCESS_MINUTES)).timestamp(),
        family,
    };
    encode(app, claims)
}

fn encode(app: &App, claims: Claims) -> Res<String> {
    let key = EncodingKey::from_secret(app.jwt_secret.as_bytes()).map_err(internal)?;
    jsonwebtoken::encode(&Header::default(), &claims, &key).map_err(internal)
}

fn claims(app: &App, parts: &Parts, aud: &str) -> Res<Claims> {
    let token = parts
        .headers
        .get(header::AUTHORIZATION)
        .and_then(|h| h.to_str().ok())
        .and_then(|h| h.strip_prefix("Bearer "))
        .ok_or(SIGNED_OUT)?;
    verify_token(app, token, aud)
}

fn verify_token(app: &App, token: &str, aud: &str) -> Res<Claims> {
    let mut rules = Validation::new(Algorithm::HS256);
    rules.set_audience(&[aud]);
    rules.leeway = 5;
    let key = DecodingKey::from_secret(app.jwt_secret.as_bytes()).map_err(internal)?;
    Ok(jsonwebtoken::decode::<Claims>(token, &key, &rules)
        .map_err(|_| SIGNED_OUT)?
        .claims)
}

/// A prefix also recognises an expired preview before a public route (notably refresh with a
/// cookie). Only the signed audience and the live row grant access.
const PREVIEW: &str = "open-as.";

pub(crate) fn preview_token(app: &App, row: &open_as_sessions::Model) -> Res<String> {
    let token = encode(
        app,
        Claims {
            aud: "open_as".into(),
            sub: row.id,
            school: row.school_id,
            epoch: row.opener_epoch,
            exp: row.expires_at.timestamp(),
            family: None,
        },
    )?;
    Ok(format!("{PREVIEW}{token}"))
}

#[derive(Clone, Copy)]
pub(crate) struct Preview {
    pub school: SchoolId,
    pub id: u64,
    pub epoch: u32,
}

pub(crate) fn preview(app: &App, headers: &HeaderMap) -> Res<Option<Preview>> {
    let Some(token) = headers
        .get(header::AUTHORIZATION)
        .and_then(|h| h.to_str().ok())
        .and_then(|h| h.strip_prefix("Bearer "))
        .and_then(|t| t.strip_prefix(PREVIEW))
    else {
        return Ok(None);
    };
    let claims = verify_token(app, token, "open_as")?;
    Ok(Some(Preview {
        school: SchoolId::trusted(claims.school),
        id: claims.sub,
        epoch: claims.epoch,
    }))
}

pub struct Ip(pub String);
impl FromRequestParts<App> for Ip {
    type Rejection = ApiError;
    async fn from_request_parts(parts: &mut Parts, app: &App) -> Res<Self> {
        // The last address is the one our own proxy added. Earlier ones can be made up by the caller.
        let proxied = parts
            .headers
            .get_all("x-forwarded-for")
            .iter()
            .next_back()
            .filter(|_| app.trust_proxy)
            .and_then(|h| h.to_str().ok()?.rsplit(',').next()?.trim().parse().ok());
        let direct = ConnectInfo::<SocketAddr>::from_request_parts(parts, app)
            .await
            .map(|c| c.0.ip());
        let ip: IpAddr = proxied.map_or(direct, Ok).map_err(internal)?;
        Ok(Ip(ip.to_string()))
    }
}

/// What a route asks of the person.
#[derive(Clone, Copy)]
pub enum Need {
    /// Any login with a role
    Anyone,
    /// Any login but one that is only a student's: it has no password, and its code can be read by others
    NotAStudent,
    /// Whoever works here
    Staff,
    ReviewOpenAs,
    Role(Role),
    OneOf(&'static [Permission]),
}

impl Need {
    fn met(self, roles: &[Role], rights: &Rights) -> bool {
        match self {
            Need::Anyone => !roles.is_empty(),
            Need::NotAStudent => roles.iter().any(|r| *r != Role::Student),
            Need::Staff => is_staff(roles),
            Need::ReviewOpenAs => {
                roles.contains(&Role::SchoolAdmin) || roles.contains(&Role::Principal)
            }
            Need::Role(role) => roles.contains(&role),
            Need::OneOf(any) => any.iter().any(|p| rights.has(*p)),
        }
    }
}

/// What a route was given in `lib.rs`. `Auth` refuses a route that was given nothing.
#[derive(Clone, Copy)]
pub struct Allowed(pub Need);
/// Marks the few routes open to someone who still has to replace the first password.
#[derive(Clone, Copy)]
pub struct BeforePasswordChange;

/// A signed-in user of one school, with the database limited to that school.
pub struct Auth {
    pub db: SchoolDb,
    pub user: users::Model,
    pub roles: Vec<Role>,
    pub rights: Rights,
    pub actor: Actor,
    pub(crate) preview: Option<open_as::Scope>,
    pub(crate) session_family: Option<String>,
    /// The module of this route is off, and it only shows what is left from before.
    pub looking_back: bool,
    /// What the route asks, to check again after `away`.
    asks: Asks,
}

/// What a route asks of the person, and the module it belongs to.
#[derive(Clone, Copy)]
struct Asks {
    need: Need,
    module: Option<InModule>,
    /// Open to someone who still has the first password
    first_password: bool,
}

struct Who {
    user: users::Model,
    roles: Vec<Role>,
    rights: Rights,
    looking_back: bool,
}

/// The user, modules, roles and rights as they are now: a module or right taken away or a blocked
/// user stops at once, and so does somebody who has left.
async fn signed_in(db: &SchoolDb, id: u64, epoch: u32, asks: Asks) -> Res<Who> {
    let user = db
        .one(users::Entity::find_by_id(id))
        .await?
        .filter(|u| u.is_active && u.session_epoch == epoch)
        .ok_or(SIGNED_OUT)?;
    let roles = roles_today(db, user.id).await?.ok_or(SIGNED_OUT)?;
    if user.must_change_password && !asks.first_password {
        return Err(err(
            axum::http::StatusCode::FORBIDDEN,
            "change_password_first",
        ));
    }
    let looking_back = match asks.module {
        Some(module) => modules::check(db, module).await?,
        None => false,
    };
    // Families have no rights here, so at eight in the morning they are not asked for
    let changes = match is_staff(&roles) {
        true => Changes::load(db, &[user.id]).await?,
        false => Changes::default(),
    };
    let rights = changes.rights(Some(user.id), &roles);
    if !asks.need.met(&roles, &rights) {
        return Err(FORBIDDEN);
    }
    Ok(Who {
        user,
        roles,
        rights,
        looking_back,
    })
}

impl Auth {
    fn new(db: SchoolDb, who: Who, actor: Actor, asks: Asks) -> Self {
        Auth {
            db,
            user: who.user,
            roles: who.roles,
            rights: who.rights,
            actor,
            preview: None,
            session_family: None,
            looking_back: who.looking_back,
            asks,
        }
    }

    /// Gives the database connection back while something slow runs, because there are only a few.
    /// Nothing may be written before: it would be undone. The user is checked again afterwards.
    pub async fn away<T>(self, app: &App, work: impl Future<Output = Res<T>>) -> Res<(Auth, T)> {
        // Preview routes only read from their original transaction.
        if self.preview.is_some() {
            return Err(FORBIDDEN);
        }
        let Auth {
            db,
            user,
            actor,
            asks,
            session_family,
            ..
        } = self;
        let school = SchoolId::trusted(db.school_id());
        drop(db);
        let done = work.await?;
        let db = app.db.school(school).await?;
        let who = signed_in(&db, user.id, user.session_epoch, asks).await?;
        let mut a = Auth::new(db, who, actor, asks);
        a.session_family = session_family;
        Ok((a, done))
    }
}

impl FromRequestParts<App> for Auth {
    type Rejection = ApiError;
    async fn from_request_parts(parts: &mut Parts, app: &App) -> Res<Self> {
        let Ip(ip) = Ip::from_request_parts(parts, app).await?;
        let Extension(Allowed(need)) = Extension::from_request_parts(parts, app)
            .await
            .map_err(|_| internal("route without rights"))?;
        // Read again on every request
        let asks = Asks {
            need,
            module: parts.extensions.get::<InModule>().copied(),
            first_password: parts.extensions.get::<BeforePasswordChange>().is_some(),
        };
        if let Some(preview) = parts.extensions.get::<Preview>().copied() {
            return Box::pin(opened_auth(app, preview, asks, ip)).await;
        }
        let c = claims(app, parts, "school")?;
        let db = app.db.school(SchoolId::trusted(c.school)).await?;
        let who = signed_in(&db, c.sub, c.epoch, asks).await?;
        let actor = Actor {
            id: who.user.id,
            ip,
        };
        let mut a = Auth::new(db, who, actor, asks);
        a.session_family = c.family;
        Ok(a)
    }
}

async fn opened_auth(app: &App, preview: Preview, asks: Asks, ip: String) -> Res<Auth> {
    let db = app.db.school(preview.school).await?;
    let row = db
        .one(open_as_sessions::Entity::find_by_id(preview.id))
        .await?
        .filter(|r| {
            r.ended_at.is_none() && r.expires_at > Utc::now() && r.opener_epoch == preview.epoch
        })
        .ok_or(SIGNED_OUT)?;
    let opener = Asks {
        need: Need::OneOf(&[Permission::OpenAs]),
        module: None,
        first_password: false,
    };
    let who = signed_in(&db, row.opener_id, row.opener_epoch, opener)
        .await
        .map_err(open_as::revoked)?;
    let actor = Actor {
        id: row.opener_id,
        ip,
    };
    let mut a = Auth::new(db, who, actor, opener);
    let target = open_as::target(&a, row.target_id)
        .await
        .map_err(open_as::revoked)?;
    if target.user.session_epoch != row.target_epoch {
        return Err(SIGNED_OUT);
    }
    if asks
        .module
        .is_some_and(|m| !target.scope.modules.contains(&m.module))
    {
        return Err(FORBIDDEN);
    }
    if let Some(module) = asks.module {
        a.looking_back = modules::check(&a.db, module).await?;
    }
    if !asks.need.met(&target.roles, &target.rights) {
        return Err(FORBIDDEN);
    }
    a.user = target.user;
    a.roles = target.roles;
    a.rights = target.rights;
    a.preview = Some(target.scope);
    Ok(a)
}

/// The platform owner. A separate table, login and token kind.
pub struct SuperAuth {
    pub db: PlatformDb,
    pub admin: super_admins::Model,
    pub actor: Actor,
}

impl FromRequestParts<App> for SuperAuth {
    type Rejection = ApiError;
    async fn from_request_parts(parts: &mut Parts, app: &App) -> Res<Self> {
        let c = claims(app, parts, "super")?;
        let Ip(ip) = Ip::from_request_parts(parts, app).await?;
        let db = app.db.platform().await?;
        let admin = db
            .one(super_admins::Entity::find_by_id(c.sub))
            .await?
            .filter(|a| a.is_active && a.totp_enabled && a.session_epoch == c.epoch)
            .ok_or(SIGNED_OUT)?;
        let actor = Actor { id: admin.id, ip };
        Ok(SuperAuth { db, admin, actor })
    }
}

/// As they are stored, also those of somebody who has left. What counts today: `roles_today`.
pub async fn roles_of(db: &SchoolDb, user_id: u64) -> Res<Vec<Role>> {
    let q = user_roles::Entity::find().filter(user_roles::Column::UserId.eq(user_id));
    Ok(db.all(q).await?.into_iter().map(|r| r.role).collect())
}

/// The login, when it is open. It is not when it is blocked, or when somebody has left who was
/// nothing else here.
pub(crate) async fn if_open(
    db: &SchoolDb,
    user: Option<users::Model>,
) -> Res<Option<users::Model>> {
    let Some(user) = user.filter(|u| u.is_active) else {
        return Ok(None);
    };
    let open = roles_today(db, user.id).await?.is_some();
    Ok(open.then_some(user))
}

// ── Guessing limits ─────────────────────────────────────────────────────────

/// Wrong tries in 15 minutes. One ID from one address is held tightest: a child who types another
/// child's ID can still use up these 5 there, also for its owner on the same Wi-Fi. One ID from
/// everywhere is looser, and does not hold back an address its owner logged in from in the last 30
/// days, so strangers cannot lock them out. The address limit is high because a whole school may
/// share one connection.
const TRIES_ID_AND_IP: u64 = 5;
const TRIES_ID: u64 = 50;
const TRIES_IP: u64 = 200;

/// What tries are counted by. One IPv6 line has billions of addresses, all with the same first half.
fn network(ip: &str) -> String {
    match ip.parse::<IpAddr>().map(|a| a.to_canonical()) {
        Ok(IpAddr::V6(a)) => Ipv6Addr::from_bits(a.to_bits() & (u128::MAX << 64)).to_string(),
        Ok(a) => a.to_string(),
        Err(_) => ip.into(),
    }
}

/// Whether this user logged in from here in the last 30 days. `from` is a `network`: a phone keeps
/// that, but often changes the rest of its address.
async fn logged_in_from(db: PlatformDb, school: Option<u64>, user: u64, from: &str) -> Res<bool> {
    #[derive(FromQueryResult)]
    struct Login {
        ip: Option<String>,
    }
    let since = Utc::now() - TimeDelta::days(30);
    let logins = match school {
        Some(s) => {
            use audit_logs::{Column as C, Entity as E};
            let q = E::find()
                .filter(C::Entity.eq("user"))
                .filter(C::EntityId.eq(user))
                .filter(C::Action.eq("login"))
                .filter(C::CreatedAt.gt(since))
                .select_only()
                .column(C::Ip)
                .distinct();
            let db = db.into_school(SchoolId::trusted(s));
            db.rows::<_, Login>(q).await?
        }
        None => {
            use super_audit_logs::{Column as C, Entity as E};
            let q = E::find()
                .filter(C::SuperAdminId.eq(user))
                .filter(C::Action.eq("login"))
                .filter(C::CreatedAt.gt(since))
                .select_only()
                .column(C::Ip)
                .distinct();
            db.rows::<_, Login>(q).await?
        }
    };
    let mut logins = logins.into_iter().filter_map(|l| l.ip);
    Ok(logins.any(|ip| network(&ip) == from))
}

/// `may_try` without the limit for one ID from everywhere: students of many schools have the same ID,
/// and strangers must not lock all of them out. The code beside it is too long to be guessed.
async fn may_try_here(app: &App, login: &str, ip: &str) -> Res<()> {
    use login_attempts::{Column as C, Entity as E};
    let db = app.db.platform().await?;
    let recent = E::find()
        .filter(C::CreatedAt.gt(Utc::now() - TimeDelta::minutes(15)))
        .filter(C::Ip.eq(network(ip)));
    let of_id = recent.clone().filter(C::LoginId.eq(login));
    match db.count(of_id).await? >= TRIES_ID_AND_IP || db.count(recent).await? >= TRIES_IP {
        true => Err(TOO_MANY),
        false => Ok(()),
    }
}

/// `users` are those the number belongs to: nobody, one, or several with the same mobile number, each
/// with the school. Opens its own connection, so the caller must not hold one.
async fn may_try(
    app: &App,
    school: Option<u64>,
    users: &[(Option<u64>, u64)],
    login: &str,
    ip: &str,
) -> Res<()> {
    use login_attempts::{Column as C, Entity as E};
    let db = app.db.platform().await?;
    let from = network(ip);
    let recent = E::find().filter(C::CreatedAt.gt(Utc::now() - TimeDelta::minutes(15)));
    let of_id = recent
        .clone()
        .filter(C::LoginId.eq(login))
        .filter(match school {
            Some(s) => C::SchoolId.eq(s),
            None => C::SchoolId.is_null(),
        });
    if db.count(of_id.clone().filter(C::Ip.eq(&from))).await? >= TRIES_ID_AND_IP
        || db.count(recent.filter(C::Ip.eq(&from))).await? >= TRIES_IP
    {
        return Err(TOO_MANY);
    }
    if db.count(of_id).await? >= TRIES_ID {
        drop(db);
        for (school, user) in users {
            if logged_in_from(app.db.platform().await?, *school, *user, &from).await? {
                return Ok(());
            }
        }
        return Err(TOO_MANY);
    }
    Ok(())
}

async fn note_try(app: &App, school: Option<u64>, login: &str, ip: &str) -> Res<()> {
    let db = app.db.platform().await?;
    db.insert(login_attempts::ActiveModel {
        school_id: Set(school),
        login_id: Set(login.into()),
        ip: Set(network(ip)),
        created_at: Set(Utc::now()),
        ..Default::default()
    })
    .await?;
    Ok(db.commit().await?)
}

/// Reads first and deletes by ID: a delete that searches would lock rows of other people logging in.
async fn forget_tries(db: &PlatformDb, school: Option<u64>, login: &str, ip: &str) -> Res<()> {
    use login_attempts::{Column as C, Entity as E};
    let mine = Condition::all()
        .add(C::LoginId.eq(login))
        .add(C::Ip.eq(network(ip)))
        .add(match school {
            Some(s) => C::SchoolId.eq(s),
            None => C::SchoolId.is_null(),
        });
    // Rows of days ago have no use. Taking a few along keeps the table small without a timer.
    let gone = E::find()
        .filter(
            Condition::any()
                .add(mine)
                .add(C::CreatedAt.lt(Utc::now() - TimeDelta::days(1))),
        )
        .limit(100);
    let gone: Vec<u64> = db.all(gone).await?.into_iter().map(|t| t.id).collect();
    if !gone.is_empty() {
        db.delete(E::delete_many().filter(C::Id.is_in(gone)))
            .await?;
    }
    Ok(())
}

// ── Guessing codes ──────────────────────────────────────────────────────────

/// Wrong tries with only a code are noted under this name. It has a space, so it is no ID, and
/// begins otherwise than the names of tries with an ID.
pub const WRONG_CODE: &str = "code only";
/// A wrong code names nobody and no school, so tries are counted for all schools together and for the
/// address. After so many in an hour the student ID is needed too: who has it still gets in, who
/// guesses starts from nothing.
pub const WRONG_CODES_ALL: u64 = 1000;
/// Low, although a school may share one address: its students then type their ID as well.
const WRONG_CODES_IP: u64 = 20;

pub fn an_hour_ago() -> chrono::DateTime<Utc> {
    Utc::now() - TimeDelta::hours(1)
}

/// Refuses a try without a student ID while somebody is guessing. Opens its own connection, as
/// `may_try` does.
async fn code_is_enough(app: &App, ip: &str) -> Res<()> {
    use login_attempts::{Column as C, Entity as E};
    let db = app.db.platform().await?;
    let recent = E::find()
        .filter(C::SchoolId.is_null())
        .filter(C::LoginId.eq(WRONG_CODE))
        .filter(C::CreatedAt.gt(an_hour_ago()));
    let of_ip = recent.clone().filter(C::Ip.eq(network(ip)));
    match db.count(of_ip).await? >= WRONG_CODES_IP || db.count(recent).await? >= app.wrong_codes_all
    {
        true => Err(err(
            axum::http::StatusCode::UNAUTHORIZED,
            "student_id_needed",
        )),
        false => Ok(()),
    }
}

// ── Sessions ────────────────────────────────────────────────────────────────

#[derive(Serialize, ToSchema)]
pub struct Session {
    pub access_token: String,
    /// Missing in a browser, which gets it as a cookie that scripts cannot read.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refresh_token: Option<String>,
    pub must_change_password: bool,
    /// How long it lasts without being used
    #[serde(skip)]
    days: i64,
}

/// One of several logins with the same mobile number and the same password.
#[derive(Serialize, ToSchema)]
pub struct OneLogin {
    /// Send this in place of the mobile number
    #[schema(example = "482915")]
    pub number: String,
    pub name: String,
    pub school: String,
    pub school_hi: Option<String>,
}

#[derive(Serialize, ToSchema)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum LoginResult {
    Ok(Session),
    /// Password is right, now send the six digits from the authenticator app as `code`.
    CodeNeeded,
    /// The password is right for several logins with this mobile number: let the person choose one.
    Choose {
        logins: Vec<OneLogin>,
    },
    /// Super admin, first time: scan this, then log in again with `code`.
    SetUpCode(CodeSetup),
}

#[derive(Serialize, ToSchema)]
pub struct CodeSetup {
    pub secret: String,
    /// PNG picture, base64.
    pub qr_png: String,
}

const SCHOOL_COOKIE: &str = "vidya_session";
const SUPER_COOKIE: &str = "vidya_super";

fn is_web(h: &HeaderMap) -> bool {
    h.get("x-client").is_some_and(|v| v == "web")
}

/// A custom header is needed to use the cookie, and other websites cannot send one.
fn sent_token(h: &HeaderMap, cookie: &str, body: Option<String>) -> Option<String> {
    if !is_web(h) {
        return body;
    }
    h.get(header::COOKIE)?
        .to_str()
        .ok()?
        .split(';')
        .find_map(|c| c.trim().strip_prefix(cookie)?.strip_prefix('='))
        .map(String::from)
}

fn cookie_header(app: &App, name: &str, value: &str, days: i64) -> Res<HeaderValue> {
    let secure = if app.production { "; Secure" } else { "" };
    let path = if name == SUPER_COOKIE {
        "/api/v1/super/auth"
    } else {
        "/api/v1/auth"
    };
    HeaderValue::from_str(&format!(
        "{name}={value}; Path={path}; HttpOnly; SameSite=Strict; Max-Age={}{secure}",
        days * 86400
    ))
    .map_err(internal)
}

fn reply(app: &App, h: &HeaderMap, cookie: &str, mut s: Session, login: bool) -> Res<Response> {
    let set = match is_web(h) {
        true => s.refresh_token.take(),
        false => None,
    };
    let days = s.days;
    let mut r = match login {
        true => Json(LoginResult::Ok(s)).into_response(),
        false => Json(s).into_response(),
    };
    if let Some(token) = set {
        let v = cookie_header(app, cookie, &token, days)?;
        r.headers_mut().insert(header::SET_COOKIE, v);
    }
    Ok(r)
}

enum Verdict {
    Good,
    /// Used before: either a thief or its owner has a copy, so this login ends.
    Stolen,
    Dead,
}

fn judge(
    used: Option<chrono::DateTime<Utc>>,
    revoked: Option<chrono::DateTime<Utc>>,
    expires: chrono::DateTime<Utc>,
) -> Verdict {
    let now = Utc::now();
    if revoked.is_some() || expires < now {
        return Verdict::Dead;
    }
    match used {
        // Two browser tabs, or a phone that lost the answer on a weak network
        Some(t) if now - t > TimeDelta::seconds(20) => Verdict::Stolen,
        _ => Verdict::Good,
    }
}

/// The school in front lets the server open the right school before it can look the token up. A made
/// up number finds nothing, because the secret part has to match a row of that same school.
fn split_token(token: &str) -> Option<(SchoolId, String)> {
    let (school, secret) = token.split_once('.')?;
    Some((
        SchoolId::trusted(school.parse().ok()?),
        crypto::sha256(secret),
    ))
}

fn days_of(roles: &[Role]) -> i64 {
    match roles {
        [Role::Parent] => PARENT_DAYS,
        _ => REFRESH_DAYS,
    }
}

async fn open_session(
    app: &App,
    db: &SchoolDb,
    user: &users::Model,
    family: Option<String>,
    device: Option<String>,
) -> Res<Session> {
    let secret = crypto::random_token();
    let family = family.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let days = days_of(&roles_of(db, user.id).await?);
    db.insert(refresh_tokens::ActiveModel {
        user_id: Set(user.id),
        family: Set(family.clone()),
        token_hash: Set(crypto::sha256(&secret)),
        device: Set(device),
        expires_at: Set(Utc::now() + TimeDelta::days(days)),
        ..Default::default()
    })
    .await?;
    Ok(Session {
        access_token: sign(
            app,
            "school",
            user.id,
            db.school_id(),
            user.session_epoch,
            Some(family),
        )?,
        refresh_token: Some(format!("{}.{secret}", db.school_id())),
        must_change_password: user.must_change_password,
        days,
    })
}

async fn open_super_session(
    app: &App,
    db: &PlatformDb,
    a: &super_admins::Model,
    family: Option<String>,
) -> Res<Session> {
    let secret = crypto::random_token();
    db.insert(super_refresh_tokens::ActiveModel {
        super_admin_id: Set(a.id),
        family: Set(family.unwrap_or_else(|| uuid::Uuid::new_v4().to_string())),
        token_hash: Set(crypto::sha256(&secret)),
        expires_at: Set(Utc::now() + TimeDelta::hours(12)),
        ..Default::default()
    })
    .await?;
    Ok(Session {
        access_token: sign(app, "super", a.id, 0, a.session_epoch, None)?,
        refresh_token: Some(secret),
        must_change_password: false,
        // The row above ends it earlier
        days: 1,
    })
}

/// Holds these logins to the end of the transaction. Whoever writes to several of them takes them
/// here first, all at once and in one order: a child and its parents, by a login on a new phone and
/// by the office at the same moment, or two children of one parent. The year and rows of `students`
/// go before.
pub(crate) async fn lock_users(db: &SchoolDb, ids: Vec<u64>) -> Res<Vec<users::Model>> {
    let q = users::Entity::find()
        .filter(users::Column::Id.is_in(ids))
        .order_by_asc(users::Column::Id)
        .lock_exclusive();
    Ok(db.all(held_in_order(q)).await?)
}

/// The same for whoever only names them, such as with a message: shared, because nothing of them
/// changes. Everybody who is named, also oneself, before the first row that names one of them.
pub(crate) async fn share_users(
    db: &SchoolDb,
    ids: impl IntoIterator<Item = u64>,
) -> Res<Vec<users::Model>> {
    let ids: BTreeSet<u64> = ids.into_iter().collect();
    let q = users::Entity::find()
        .filter(users::Column::Id.is_in(ids))
        .order_by_asc(users::Column::Id)
        .lock_shared();
    Ok(db.all(held_in_order(q)).await?)
}

/// Ends every login of these users, on every device, at once.
pub async fn sign_out_everywhere(db: &SchoolDb, user_ids: &[u64]) -> Res<()> {
    let ids = user_ids.iter().copied();
    db.update(
        users::Entity::update_many()
            .col_expr(
                users::Column::SessionEpoch,
                Expr::col(users::Column::SessionEpoch).add(1),
            )
            .filter(users::Column::Id.is_in(ids.clone())),
    )
    .await?;
    db.update(
        refresh_tokens::Entity::update_many()
            .col_expr(refresh_tokens::Column::RevokedAt, Expr::value(Utc::now()))
            .filter(refresh_tokens::Column::UserId.is_in(ids))
            .filter(refresh_tokens::Column::RevokedAt.is_null()),
    )
    .await?;
    db.revoke_push_devices(user_ids.iter().copied(), None)
        .await?;
    Box::pin(open_as::signed_out(db, user_ids)).await
}

// ── School login ────────────────────────────────────────────────────────────

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Login {
    /// The six digits that the school gave, or the mobile number of a parent. Spaces and hyphens are
    /// fine. Students log in with a code.
    #[schema(example = "482915")]
    number: String,
    password: String,
    /// Sent by a school's own app, which opens nothing of another school.
    #[schema(example = "ABC01")]
    school_code: Option<String>,
    /// Six digits, only when the user has switched on two-step login.
    code: Option<String>,
}

/// Longer input can only be an attack, and would be hashed at our cost.
fn sane(parts: &[&str]) -> Res<()> {
    match parts.iter().all(|p| !p.is_empty() && p.len() <= 128) {
        true => Ok(()),
        false => Err(BAD_LOGIN),
    }
}

/// Not a number at all, such as what the school calls somebody in its lists. Says nothing about who is
/// there.
fn number_typed(text: &str) -> Res<String> {
    numbers::typed(text).ok_or(bad("number_needed"))
}

/// The school of this number, when the caller may ask for that one.
async fn school_of(app: &App, number: &str, only: Option<&str>) -> Res<Option<schools::Model>> {
    let school = app.db.school_of_number(number).await?;
    Ok(school.filter(|s| is_school(s, only)))
}

fn is_school(school: &schools::Model, only: Option<&str>) -> bool {
    only.is_none_or(|code| school.code.eq_ignore_ascii_case(code.trim()))
}

/// What wrong tries of this login are counted under.
fn number_of(user: &users::Model) -> String {
    let number = user.login_number.as_ref();
    number.unwrap_or(&user.login_id).clone()
}

async fn with_number(db: &SchoolDb, number: &str) -> Res<Option<users::Model>> {
    let q = users::Entity::find().filter(users::Column::LoginNumber.eq(number));
    if_open(db, db.one(q).await?).await
}

type AtSchool = (schools::Model, users::Model);

/// Whoever logs in with what was typed.
struct Typed {
    /// What wrong tries are counted under, with this school. A mobile number belongs to no school
    name: String,
    school: Option<u64>,
    logins: Vec<AtSchool>,
    /// How many passwords are checked, always the same, so that the time does not tell who is there
    checks: usize,
}

impl Typed {
    fn ids(&self) -> Vec<(Option<u64>, u64)> {
        let id = |(s, u): &AtSchool| (Some(s.id), u.id);
        self.logins.iter().map(id).collect()
    }
}

/// So many logins with one mobile number: two parents who share a phone, with children at two schools.
/// Anybody after them needs the number of the login.
const SAME_PHONE: usize = 4;

/// The logins behind six digits or a mobile number. `only` is the school of a school's own app.
async fn logins_of(app: &App, text: &str, only: Option<&str>) -> Res<Typed> {
    let Some(phone) = clean_phone(text) else {
        let name = number_typed(text)?;
        let school = school_of(app, &name, only).await?;
        let id = school.as_ref().map(|s| s.id);
        let mut logins = vec![];
        if let Some(s) = school {
            let db = app.db.school(SchoolId::trusted(s.id)).await?;
            logins.extend(with_number(&db, &name).await?.map(|u| (s, u)));
        }
        return Ok(Typed {
            name,
            school: id,
            logins,
            checks: 1,
        });
    };
    let mut logins = vec![];
    for (school, user) in app.db.parents_with_phone(&phone).await? {
        if logins.len() == SAME_PHONE || !is_school(&school, only) {
            continue;
        }
        let db = app.db.school(SchoolId::trusted(school.id)).await?;
        // Mobile numbers are known to many, so they open nothing of somebody who works here
        if roles_of(&db, user).await? != [Role::Parent] {
            continue;
        }
        let user = db.one(users::Entity::find_by_id(user)).await?;
        let user = if_open(&db, user).await?;
        logins.extend(user.map(|u| (school, u)));
    }
    Ok(Typed {
        name: phone,
        school: None,
        logins,
        checks: SAME_PHONE,
    })
}

/// Finds somebody by what the school calls them. Nobody logs in with this. A parent with several
/// children has one account, named after the first child, and P + the ID of any other child is fine too.
pub async fn find_login(db: &SchoolDb, login_id: &str) -> Res<Option<users::Model>> {
    // IDs are in English letters, and MySQL fails when they are compared with Hindi
    if !login_id.is_ascii() {
        return Ok(None);
    }
    let by_id = users::Entity::find().filter(users::Column::LoginId.eq(login_id));
    if let Some(u) = db.one(by_id).await? {
        return Ok(Some(u));
    }
    let Some(student_id) = login_id.strip_prefix(['P', 'p']) else {
        return Ok(None);
    };
    let q = students::Entity::find().filter(students::Column::AdmissionNo.eq(student_id));
    let Some(student) = db.one(q).await? else {
        return Ok(None);
    };
    let q = student_guardians::Entity::find()
        .filter(student_guardians::Column::StudentId.eq(student.id))
        .filter(student_guardians::Column::IsPrimary.eq(true));
    let Some(link) = db.one(q).await? else {
        return Ok(None);
    };
    let guardian = db
        .one(guardians::Entity::find_by_id(link.guardian_id))
        .await?;
    match guardian.and_then(|g| g.user_id) {
        Some(id) => Ok(db.one(users::Entity::find_by_id(id)).await?),
        None => Ok(None),
    }
}

/// Log in as a parent or staff
///
/// The number says which school it is. A parent may type the mobile number instead.
#[utoipa::path(post, path = "/auth/login", tag = "login", security(()),
    params(("x-client" = Option<String>, Header, description = "`web` gets the refresh token as a cookie")),
    responses((status = 200, body = LoginResult), (status = 401, body = ApiError), (status = 429, body = ApiError)))]
pub async fn login(
    State(app): State<App>,
    Ip(ip): Ip,
    h: HeaderMap,
    Json(b): Json<Login>,
) -> Res<Response> {
    sane(&[&b.number, &b.password])?;
    // Kept to the end, so a wrong try is noted before the next one in line is checked
    let mut turn = crypto::turn().await?;
    let typed = logins_of(&app, &b.number, b.school_code.as_deref()).await?;
    let known = typed.ids();
    let (number, school_id) = (typed.name, typed.school);
    may_try(&app, school_id, &known, &number, &ip).await?;
    let mut logins = typed.logins.into_iter();
    let mut right = vec![];
    for _ in 0..typed.checks {
        let login = logins.next();
        let hash = login.as_ref().and_then(|(_, u)| u.password_hash.clone());
        let fits;
        (fits, turn) = crypto::verify(turn, b.password.clone(), hash).await?;
        if fits {
            right.extend(login);
        }
    }
    let _turn = turn;
    if right.len() > 1 {
        let one = |(s, u): AtSchool| OneLogin {
            number: number_of(&u),
            name: u.name,
            school: s.name,
            school_hi: s.name_hi,
        };
        let logins = right.into_iter().map(one).collect();
        return Ok(Json(LoginResult::Choose { logins }).into_response());
    }
    let Some((school, user)) = right.pop() else {
        note_try(&app, school_id, &number, &ip).await?;
        return Err(BAD_LOGIN);
    };

    let mut step = None;
    if user.totp_enabled {
        let Some(code) = b.code.filter(|c| !c.is_empty()) else {
            return Ok(Json(LoginResult::CodeNeeded).into_response());
        };
        let totp = open_totp(&app, user.totp_secret_enc.as_deref(), &number, &school.name)?;
        step = crypto::check_code(&totp, &code, user.totp_last_step);
        if step.is_none() {
            note_try(&app, school_id, &number, &ip).await?;
            return Err(err(axum::http::StatusCode::UNAUTHORIZED, "bad_code"));
        }
    }
    let db = app.db.school(SchoolId::trusted(school.id)).await?;
    let mut change = users::Entity::update_many()
        .col_expr(users::Column::LastLoginAt, Expr::value(Utc::now()))
        .filter(users::Column::Id.eq(user.id));
    if let Some(step) = step {
        change = change.col_expr(users::Column::TotpLastStep, Expr::value(step));
    }
    db.update(change).await?;
    // Blocked, or given a new password, after this one was found right: then it opens nothing
    let now = db.one(users::Entity::find_by_id(user.id)).await?;
    let now = if_open(&db, now).await?;
    if now.is_none_or(|u| u.session_epoch != user.session_epoch) {
        return Err(BAD_LOGIN);
    }
    let device = h
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .map(|v| v.chars().take(120).collect());
    let session = open_session(&app, &db, &user, None, device).await?;
    let actor = Actor { id: user.id, ip };
    db.audit(&actor, "login", "user", Some(user.id), None, None)
        .await?;
    db.commit().await?;
    let limits = app.db.platform().await?;
    forget_tries(&limits, school_id, &number, &actor.ip).await?;
    limits.commit().await?;
    reply(&app, &h, SCHOOL_COOKIE, session, true)
}

// ── Student login ───────────────────────────────────────────────────────────

/// The same for every reason, so that it tells a guesser nothing.
const BAD_CODE: ApiError = err(axum::http::StatusCode::UNAUTHORIZED, "bad_student_code");
const TOO_MANY_PHONES: ApiError = err(axum::http::StatusCode::TOO_MANY_REQUESTS, "too_many_phones");

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct StudentLogin {
    /// Small letters, spaces and hyphens are fine.
    #[schema(example = "K7M4XPA2")]
    code: String,
    /// Sent by a school's own app, which opens nothing of another school.
    #[schema(example = "ABC01")]
    school_code: Option<String>,
    /// Only after the answer `student_id_needed`.
    student_id: Option<String>,
    /// What `/auth/phone` gave this phone, for whichever student logs in on it. Without it the phone
    /// counts as a new one each time.
    phone: Option<String>,
    /// Which kind of phone, for the message to the parents.
    #[schema(example = "Redmi Note 12")]
    phone_name: Option<String>,
}

#[derive(Serialize, ToSchema)]
pub struct NewPhone {
    /// Keep it on the phone, also after logging out, and send it with every student login.
    pub phone: String,
}

/// A name for this phone, before the first student logs in on it
///
/// Its own call, so that a login whose answer was lost can be tried again as the same phone.
#[utoipa::path(post, path = "/auth/phone", tag = "login", security(()),
    responses((status = 200, body = NewPhone)))]
pub async fn new_phone() -> Json<NewPhone> {
    let phone = crypto::random_token();
    Json(NewPhone { phone })
}

/// The phone a student logs in with.
struct Phone {
    hash: String,
    name: String,
}

impl Phone {
    fn of(token: Option<String>, name: Option<&str>) -> Self {
        let sign = |b: u8| b.is_ascii_alphanumeric() || b == b'-' || b == b'_';
        let ours = |t: &String| t.len() == 43 && t.bytes().all(sign);
        let token = token.filter(ours).unwrap_or_else(crypto::random_token);
        Phone {
            hash: crypto::sha256(&token),
            name: codes::phone_name(name),
        }
    }
}

/// Log in as a student, with the code from the school
///
/// For the app only. `student_id_needed`: many wrong codes came in, send the student ID too.
/// `too_many_phones`: the code is right, but was used on many new phones today.
#[utoipa::path(post, path = "/auth/student-login", tag = "login", security(()),
    responses((status = 200, body = Session), (status = 401, body = ApiError), (status = 429, body = ApiError)))]
pub async fn student_login(
    State(app): State<App>,
    Ip(ip): Ip,
    Json(b): Json<StudentLogin>,
) -> Res<Json<Session>> {
    let student_id = b.student_id.map(|id| id.trim().to_ascii_uppercase());
    let student_id = student_id.filter(|id| !id.is_empty());
    sane(&[student_id.as_deref().unwrap_or("-")]).map_err(|_| BAD_CODE)?;

    // Kept until a wrong try is noted, so that of a thousand at once only a few are looked at above
    // the limit. Not a `crypto::turn`: guessing codes must not hold up the logins with a password
    static PLACES: Semaphore = Semaphore::const_new(4);
    let _place = PLACES.acquire().await.map_err(internal)?;
    let name = match &student_id {
        Some(id) => {
            let name = format!("student {id}");
            may_try_here(&app, &name, &ip).await?;
            name
        }
        None => {
            code_is_enough(&app, &ip).await?;
            WRONG_CODE.into()
        }
    };
    let code = Code::typed(&b.code).ok_or(BAD_CODE)?;
    let phone = Phone::of(b.phone, b.phone_name.as_deref());
    let hash = code.hash(&app.data_key);
    let school = app.db.school_of_code(&hash, student_id.as_deref()).await?;
    let done = match school.filter(|s| is_school(s, b.school_code.as_deref())) {
        Some(s) => {
            let db = app.db.school(SchoolId::trusted(s.id)).await?;
            open_with_code(&app, db, &hash, phone, &ip).await?
        }
        None => None,
    };
    let Some(done) = done else {
        note_try(&app, None, &name, &ip).await?;
        return Err(BAD_CODE);
    };
    // Tries with only a code are not forgotten: with one real code somebody could guess for ever
    if student_id.is_some() {
        let limits = app.db.platform().await?;
        forget_tries(&limits, None, &name, &ip).await?;
        limits.commit().await?;
    }
    Ok(Json(done))
}

/// The whole login in one transaction. Nothing when the code opens no login now.
///
/// Holds the student, the code and then the logins, in the order in which codes are renewed. So a
/// code renewed or a login blocked at this moment either comes first and opens nothing, or comes
/// after and ends this session with the others.
async fn open_with_code(
    app: &App,
    db: SchoolDb,
    code_hash: &str,
    phone: Phone,
    ip: &str,
) -> Res<Option<Session>> {
    use student_codes::Column as C;
    let q = student_codes::Entity::find()
        .filter(C::CodeHash.eq(code_hash))
        .filter(C::ReplacedAt.is_null());
    let Some(code) = db.one(q.clone()).await? else {
        return Ok(None);
    };
    // The student goes before the logins: the message to the parents names it, which holds it too
    let student = codes::lock_students(&db, &[code.student_id]).await?.pop();
    let Some(student) = student.filter(|s| s.status == "ACTIVE") else {
        return Ok(None);
    };
    let Some(code) = db.one(q.lock_exclusive()).await? else {
        return Ok(None);
    };
    let Some(user_id) = student.user_id else {
        return Ok(None);
    };
    let new_phone = !codes::knows_phone(&db, code.id, &phone.hash).await?;
    let mut people = match new_phone {
        true => codes::parents_of(&db, student.id).await?,
        false => vec![],
    };
    people.push(user_id);
    let people = lock_users(&db, people).await?.into_iter();
    let (own, mut parents): (Vec<_>, Vec<_>) = people
        .filter(|u| u.is_active)
        .partition(|u| u.id == user_id);
    let Some(user) = own.into_iter().next() else {
        return Ok(None);
    };
    // So short a code opens no login of a parent or of somebody who works here
    if roles_of(&db, user.id).await? != [Role::Student] {
        return Ok(None);
    }
    if new_phone {
        // Only here: whoever sees this answer has the right code
        if codes::new_phones_today(&db, code.id).await? >= codes::NEW_PHONES_A_DAY {
            return Err(TOO_MANY_PHONES);
        }
        // Whoever changes the parents holds the student too, so these are the ones of now. Looked at
        // once more, because a parent removed at this moment must not hear of the child
        let linked = codes::parents_of(&db, student.id).await?;
        parents.retain(|p| linked.contains(&p.id));
        let parents: Vec<u64> = parents.iter().map(|p| p.id).collect();
        codes::add_phone(&db, code.id, phone.hash, &phone.name, &student, &parents).await?;
    }
    let q = users::Entity::update_many()
        .col_expr(users::Column::LastLoginAt, Expr::value(Utc::now()))
        .filter(users::Column::Id.eq(user.id));
    db.update(q).await?;
    let session = open_session(app, &db, &user, None, Some(phone.name.clone())).await?;
    let actor = Actor {
        id: user.id,
        ip: ip.into(),
    };
    let after = json!({ "phone": phone.name, "new": new_phone });
    db.audit(&actor, "login", "user", Some(user.id), None, Some(after))
        .await?;
    db.commit().await?;
    Ok(Some(session))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Refresh {
    /// Leave out in a browser, where it is a cookie.
    refresh_token: Option<String>,
}

/// Get a new access token. The refresh token changes too.
#[utoipa::path(post, path = "/auth/refresh", tag = "login", security(()),
    responses((status = 200, body = Session), (status = 401, body = ApiError)))]
pub async fn refresh(
    State(app): State<App>,
    h: HeaderMap,
    Json(b): Json<Refresh>,
) -> Res<Response> {
    use refresh_tokens::{Column as C, Entity as E};
    let token = sent_token(&h, SCHOOL_COOKIE, b.refresh_token).ok_or(SIGNED_OUT)?;
    let (school, hash) = split_token(&token).ok_or(SIGNED_OUT)?;
    let db = app.db.school(school).await?;
    let q = E::find().filter(C::TokenHash.eq(hash));
    let user_id = db.one(q.clone()).await?.ok_or(SIGNED_OUT)?.user_id;
    // The login before its token, as in `sign_out_everywhere`: the other way round the two would wait
    // for each other. What the token is worth is read only then
    let user = lock_users(&db, vec![user_id]).await?.pop();
    let row = db.one(q.lock_exclusive()).await?.ok_or(SIGNED_OUT)?;
    match judge(row.used_at, row.revoked_at, row.expires_at) {
        Verdict::Dead => return Err(SIGNED_OUT),
        Verdict::Stolen => {
            db.update(
                E::update_many()
                    .col_expr(C::RevokedAt, Expr::value(Utc::now()))
                    .filter(C::Family.eq(&row.family)),
            )
            .await?;
            db.revoke_push_devices([row.user_id], Some(&row.family))
                .await?;
            db.commit().await?;
            return Err(SIGNED_OUT);
        }
        Verdict::Good => {}
    }
    let user = if_open(&db, user).await?.ok_or(SIGNED_OUT)?;
    // Somebody who was only a parent, and works here since then
    let days = days_of(&roles_of(&db, user.id).await?);
    if row.created_at + TimeDelta::days(days) < Utc::now() {
        return Err(SIGNED_OUT);
    }
    if row.used_at.is_none() {
        db.update(
            E::update_many()
                .col_expr(C::UsedAt, Expr::value(Utc::now()))
                .filter(C::Id.eq(row.id)),
        )
        .await?;
    }
    let session = open_session(&app, &db, &user, Some(row.family), row.device).await?;
    db.commit().await?;
    reply(&app, &h, SCHOOL_COOKIE, session, false)
}

/// The unexpired refresh token at the end of a live session's rotation chain.
pub(crate) async fn live_session(db: &SchoolDb, user_id: u64, family: &str) -> Res<bool> {
    use refresh_tokens::{Column as C, Entity as E};
    let now = Utc::now();
    let age = TimeDelta::days(days_of(&roles_of(db, user_id).await?));
    let q = E::find()
        .filter(C::UserId.eq(user_id))
        .filter(C::Family.eq(family))
        .filter(C::UsedAt.is_null())
        .filter(C::RevokedAt.is_null())
        .filter(C::ExpiresAt.gt(now))
        .filter(C::CreatedAt.gte(now - age));
    Ok(db.one(q).await?.is_some())
}

/// Log out on this device
#[utoipa::path(post, path = "/auth/logout", tag = "login", security(()), responses((status = 204)))]
pub async fn logout(State(app): State<App>, h: HeaderMap, Json(b): Json<Refresh>) -> Res<Response> {
    use refresh_tokens::{Column as C, Entity as E};
    if let Some((school, hash)) =
        sent_token(&h, SCHOOL_COOKIE, b.refresh_token).and_then(|t| split_token(&t))
    {
        let db = app.db.school(school).await?;
        if let Some(row) = db.one(E::find().filter(C::TokenHash.eq(hash))).await? {
            lock_users(&db, vec![row.user_id]).await?;
            db.update(
                E::update_many()
                    .col_expr(C::RevokedAt, Expr::value(Utc::now()))
                    .filter(C::Family.eq(&row.family)),
            )
            .await?;
            db.revoke_push_devices([row.user_id], Some(&row.family))
                .await?;
            db.commit().await?;
        }
    }
    cleared(&app, SCHOOL_COOKIE)
}

fn cleared(app: &App, cookie: &str) -> Res<Response> {
    let mut r = axum::http::StatusCode::NO_CONTENT.into_response();
    r.headers_mut()
        .insert(header::SET_COOKIE, cookie_header(app, cookie, "", 0)?);
    Ok(r)
}

/// Log out on every device
#[utoipa::path(post, path = "/auth/logout-all", tag = "login", responses((status = 204)))]
pub async fn logout_all(State(app): State<App>, a: Auth) -> Res<Response> {
    sign_out_everywhere(&a.db, &[a.user.id]).await?;
    a.db.audit(&a.actor, "logout_all", "user", Some(a.user.id), None, None)
        .await?;
    a.db.commit().await?;
    cleared(&app, SCHOOL_COOKIE)
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Forgot {
    /// The six digits that the school gave, or the mobile number of a parent
    number: String,
    /// Sent by a school's own app
    school_code: Option<String>,
}

/// Ask the school office for a new password
///
/// Free: no SMS. The answer is the same whether or not the number exists. Students have a code
/// instead.
#[utoipa::path(post, path = "/auth/forgot", tag = "login", security(()), responses((status = 204), (status = 429, body = ApiError)))]
pub async fn forgot(
    State(app): State<App>,
    Ip(ip): Ip,
    Json(b): Json<Forgot>,
) -> Res<axum::http::StatusCode> {
    sane(&[&b.number])?;
    let typed = logins_of(&app, &b.number, b.school_code.as_deref()).await?;
    // Its own name in the list of tries, so asking does not use up the password tries
    let name = format!("forgot {}", typed.name);
    // Its own address too: many of these from a school must not stop its logins
    let from = format!("forgot {}", network(&ip));
    may_try(&app, typed.school, &[], &name, &from).await?;
    note_try(&app, typed.school, &name, &from).await?;
    // For each login with this mobile number: only the office can ask who it was
    for (school, user) in typed.logins {
        let db = app.db.school(SchoolId::trusted(school.id)).await?;
        let added = db
            .insert(password_requests::ActiveModel {
                user_id: Set(user.id),
                created_at: Set(Utc::now()),
                ..Default::default()
            })
            .await;
        match added {
            Ok(_) => db.commit().await?,
            // Already asked and still waiting
            Err(e) if matches!(e.sql_err(), Some(SqlErr::UniqueConstraintViolation(_))) => {}
            Err(e) => return Err(e.into()),
        }
    }
    Ok(axum::http::StatusCode::NO_CONTENT)
}

// ── My own account ──────────────────────────────────────────────────────────

#[derive(Serialize, ToSchema)]
pub struct Me {
    pub id: u64,
    pub name: String,
    /// What the school calls this person in its lists
    pub login_id: String,
    /// What this person logs in with. Empty for a student, who has a code
    pub login_number: Option<String>,
    pub roles: Vec<Role>,
    /// What this person may do now. Rights that are not there are not listed.
    pub rights: Vec<Right>,
    /// The parts of the app that this school has now
    pub modules: Vec<Module>,
    /// The school will have these as soon as they are built
    pub soon: Vec<Module>,
    pub must_change_password: bool,
    pub two_step: bool,
    pub school: Brand,
    /// A parent's children, or the student themself.
    pub students: Vec<MyStudent>,
    /// The own photo of somebody who works here, see `files.rs`. None without one
    pub photo: Option<u64>,
}

#[derive(Serialize, ToSchema)]
pub struct Brand {
    pub code: String,
    pub name: String,
    pub name_hi: Option<String>,
    pub primary_color: String,
    /// Where its picture is, on this server. A new logo has a new address.
    pub logo: Option<String>,
    pub phone: Option<String>,
}

#[derive(Clone, Serialize, FromQueryResult, ToSchema)]
pub struct MyStudent {
    pub id: u64,
    pub student_id: String,
    pub name: String,
    pub name_hi: Option<String>,
    pub class_name: Option<String>,
    pub section_name: Option<String>,
    pub roll_no: Option<u16>,
    /// Changes with the photo, see `files.rs`. None without one
    pub photo: Option<u64>,
}

async fn brand(db: &SchoolDb) -> Res<Brand> {
    let school = db.school().await?.ok_or(NOT_FOUND)?;
    let look = db.one(school_branding::Entity::find()).await?;
    let key = look.as_ref().and_then(|l| l.logo_key.as_ref());
    Ok(Brand {
        logo: key.map(|k| crate::look::logo_path(&school.code, k)),
        code: school.code,
        name: school.name,
        name_hi: school.name_hi,
        primary_color: look
            .as_ref()
            .map_or("#CC4A00".into(), |l| l.primary_color.clone()),
        phone: look.and_then(|l| l.phone),
    })
}

/// The school with this code, for what everybody may see before login.
pub(crate) async fn open_school(app: &App, code: &str) -> Res<SchoolDb> {
    let school = app.db.school_by_code(code.trim()).await?.ok_or(NOT_FOUND)?;
    Ok(app.db.school(SchoolId::trusted(school.id)).await?)
}

/// Picks a parent's children, or the student themself.
pub(crate) async fn my_students(a: &Auth) -> Res<sea_query::SimpleExpr> {
    match a.roles.contains(&Role::Student) {
        true => Ok(students::Column::UserId.eq(a.user.id)),
        false => my_children(a).await,
    }
}

/// Picks a parent's children.
pub async fn my_children(a: &Auth) -> Res<sea_query::SimpleExpr> {
    let g = guardians::Entity::find().filter(guardians::Column::UserId.eq(a.user.id));
    let g: Vec<u64> = a.db.all(g).await?.into_iter().map(|g| g.id).collect();
    let l =
        student_guardians::Entity::find().filter(student_guardians::Column::GuardianId.is_in(g));
    let ids = a.db.all(l).await?.into_iter().map(|l| l.student_id);
    Ok(students::Column::Id.is_in(ids))
}

/// Who am I
#[utoipa::path(get, path = "/me", tag = "my account", responses((status = 200, body = Me)))]
pub async fn me(a: Auth) -> Res<Json<Me>> {
    let mine = my_students(&a).await?;
    let q = crate::people::with_class(&a.db, students::Entity::find().filter(mine)).await?;
    let modules = Modules::load(&a.db).await?;
    let mut shown = modules.list();
    let mut students: Vec<MyStudent> = a.db.rows(q).await?;
    let mut user = a.user;
    if let Some(scope) = a.preview {
        shown.retain(|m| scope.modules.contains(m));
        user.login_number = None;
        user.totp_enabled = false;
        user.must_change_password = false;
        user.photo_file_id = None;
        for student in &mut students {
            student.photo = None;
        }
    }
    Ok(Json(Me {
        modules: shown,
        soon: modules.soon(),
        school: brand(&a.db).await?,
        students,
        id: user.id,
        name: user.name,
        login_id: user.login_id,
        login_number: user.login_number,
        roles: a.roles,
        rights: a.rights.list(),
        must_change_password: user.must_change_password,
        two_step: user.totp_enabled,
        photo: user.photo_file_id,
    }))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ChangePassword {
    old_password: String,
    /// At least 8 letters or digits, and neither the number of the login nor a mobile number.
    new_password: String,
}

fn check_new_password(new: &str, old: &str, number: &str) -> Res<()> {
    if new.chars().count() < PASSWORD_MIN {
        return Err(bad("password_short"));
    }
    if new.len() > 128 {
        return Err(bad("password_long"));
    }
    if new == old {
        return Err(bad("password_same"));
    }
    let l = new.to_lowercase();
    // Parents log in with a mobile number too, and it stands in many phones
    let phone = !new.contains(char::is_alphabetic) && clean_phone(new).is_some();
    if phone || l.contains(number) || l.chars().all(|c| l.starts_with(c)) {
        return Err(bad("password_easy"));
    }
    if [
        "12345678",
        "123456789",
        "1234567890",
        "password",
        "password1",
    ]
    .contains(&l.as_str())
    {
        return Err(bad("password_easy"));
    }
    Ok(())
}

/// Recheck the current user's password with the same limits as a password change.
pub(crate) async fn confirm_password(app: &App, a: Auth, password: String) -> Res<Auth> {
    if password.is_empty() || password.len() > 128 {
        return Err(bad("old_password_wrong"));
    }
    let (school, id) = (a.db.school_id(), a.user.id);
    let (number, ip) = (number_of(&a.user), a.actor.ip.clone());
    let hash = a.user.password_hash.clone();
    let work = async {
        let turn = crypto::turn().await?;
        may_try(app, Some(school), &[(Some(school), id)], &number, &ip).await?;
        let (right, _turn) = crypto::verify(turn, password, hash).await?;
        if !right {
            note_try(app, Some(school), &number, &ip).await?;
            return Err(bad("old_password_wrong"));
        }
        Ok(())
    };
    Ok(a.away(app, work).await?.0)
}

/// Set my own password. Every other device is logged out.
#[utoipa::path(post, path = "/auth/change-password", tag = "my account",
    responses((status = 200, body = Session), (status = 422, body = ApiError)))]
pub async fn change_password(
    State(app): State<App>,
    a: Auth,
    h: HeaderMap,
    Json(b): Json<ChangePassword>,
) -> Res<Response> {
    let (school, id) = (a.db.school_id(), a.user.id);
    let (number, ip) = (number_of(&a.user), a.actor.ip.clone());
    let old_hash = a.user.password_hash.clone();
    let work = async {
        let turn = crypto::turn().await?;
        may_try(&app, Some(school), &[(Some(school), id)], &number, &ip).await?;
        let old = b.old_password.clone();
        let (right, turn) = crypto::verify(turn, old, old_hash).await?;
        if !right {
            note_try(&app, Some(school), &number, &ip).await?;
            return Err(bad("old_password_wrong"));
        }
        // `hash` takes a turn of its own
        drop(turn);
        check_new_password(&b.new_password, &b.old_password, &number)?;
        crypto::hash(b.new_password).await
    };
    let (a, hash) = a.away(&app, work).await?;
    // Not over a first password that the office gives at this moment
    let q = users::Entity::update_many()
        .col_expr(users::Column::PasswordHash, Expr::value(hash))
        .col_expr(users::Column::MustChangePassword, Expr::value(false))
        .filter(users::Column::Id.eq(a.user.id))
        .filter(users::Column::SessionEpoch.eq(a.user.session_epoch));
    if a.db.update(q).await? == 0 {
        return Err(SIGNED_OUT);
    }
    sign_out_everywhere(&a.db, &[a.user.id]).await?;
    let user =
        a.db.one(users::Entity::find_by_id(a.user.id))
            .await?
            .ok_or(SIGNED_OUT)?;
    let session = open_session(&app, &a.db, &user, None, None).await?;
    a.db.audit(
        &a.actor,
        "password_changed",
        "user",
        Some(user.id),
        None,
        None,
    )
    .await?;
    a.db.commit().await?;
    reply(&app, &h, SCHOOL_COOKIE, session, false)
}

fn open_totp(app: &App, sealed: Option<&[u8]>, who: &str, issuer: &str) -> Res<totp_rs::Totp> {
    let secret = sealed
        .and_then(|s| crypto::decrypt(&app.data_key, s))
        .ok_or_else(|| internal("two-step secret does not open: was DATA_KEY changed?"))?;
    crypto::totp(secret, who, issuer)
}

fn code_setup(t: &totp_rs::Totp) -> Res<CodeSetup> {
    Ok(CodeSetup {
        secret: t.secret().to_base32(),
        qr_png: t.to_qr_base64().map_err(internal)?,
    })
}

/// Start two-step login: returns a picture to scan
#[utoipa::path(post, path = "/me/two-step/setup", tag = "my account", responses((status = 200, body = CodeSetup)))]
pub async fn two_step_setup(State(app): State<App>, a: Auth) -> Res<Json<CodeSetup>> {
    if a.user.totp_enabled {
        return Err(bad("two_step_already_on"));
    }
    let secret = crypto::new_totp_secret();
    a.db.update(
        users::Entity::update_many()
            .col_expr(
                users::Column::TotpSecretEnc,
                Expr::value(crypto::encrypt(&app.data_key, &secret)),
            )
            .filter(users::Column::Id.eq(a.user.id)),
    )
    .await?;
    let school = brand(&a.db).await?;
    a.db.commit().await?;
    let t = crypto::totp(secret, &number_of(&a.user), &school.name)?;
    Ok(Json(code_setup(&t)?))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct TwoStep {
    enabled: bool,
    /// The six digits now shown in the authenticator app, to switch on as well as off.
    code: String,
}

/// Switch two-step login on or off
#[utoipa::path(put, path = "/me/two-step", tag = "my account", responses((status = 204), (status = 422, body = ApiError)))]
pub async fn two_step(
    State(app): State<App>,
    a: Auth,
    Json(b): Json<TwoStep>,
) -> Res<axum::http::StatusCode> {
    if a.user.totp_secret_enc.is_none() {
        return Err(bad("two_step_not_started"));
    }
    let (school, id) = (a.db.school_id(), a.user.id);
    let (number, ip) = (number_of(&a.user), a.actor.ip.clone());
    let (sealed, last) = (a.user.totp_secret_enc.clone(), a.user.totp_last_step);
    let work = async {
        // One after the other, so a wrong code is noted before the next one is checked
        let _turn = crypto::turn().await?;
        may_try(&app, Some(school), &[(Some(school), id)], &number, &ip).await?;
        let t = open_totp(&app, sealed.as_deref(), &number, "x")?;
        let Some(step) = crypto::check_code(&t, &b.code, last) else {
            note_try(&app, Some(school), &number, &ip).await?;
            return Err(bad("bad_code"));
        };
        Ok(step)
    };
    let (a, step) = a.away(&app, work).await?;
    a.db.update(
        users::Entity::update_many()
            .col_expr(users::Column::TotpEnabled, Expr::value(b.enabled))
            .col_expr(users::Column::TotpLastStep, Expr::value(step))
            .filter(users::Column::Id.eq(a.user.id)),
    )
    .await?;
    if !b.enabled {
        open_as::end_by(&a.db, id).await?;
    }
    let after = Some(json!({ "enabled": b.enabled }));
    a.db.audit(&a.actor, "two_step", "user", Some(a.user.id), None, after)
        .await?;
    a.db.commit().await?;
    Ok(axum::http::StatusCode::NO_CONTENT)
}

// ── Super admin login ───────────────────────────────────────────────────────

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SuperLogin {
    email: String,
    password: String,
    code: Option<String>,
}

/// Log in as the platform owner. The authenticator code is always needed.
#[utoipa::path(post, path = "/super/auth/login", tag = "super admin", security(()),
    responses((status = 200, body = LoginResult), (status = 401, body = ApiError)))]
pub async fn super_login(
    State(app): State<App>,
    Ip(ip): Ip,
    h: HeaderMap,
    Json(b): Json<SuperLogin>,
) -> Res<Response> {
    let email = b.email.trim();
    sane(&[email, &b.password])?;
    let turn = crypto::turn().await?;
    let db = app.db.platform().await?;
    let q = super_admins::Entity::find().filter(super_admins::Column::Email.eq(email));
    let admin = db.one(q).await?.filter(|a| a.is_active);
    drop(db);
    let known: Vec<_> = admin.iter().map(|a| (None, a.id)).collect();
    may_try(&app, None, &known, email, &ip).await?;
    let hash = admin.as_ref().map(|a| a.password_hash.clone());
    let (right, _turn) = crypto::verify(turn, b.password, hash).await?;
    let (Some(admin), true) = (admin, right) else {
        note_try(&app, None, email, &ip).await?;
        return Err(BAD_LOGIN);
    };
    let update =
        || super_admins::Entity::update_many().filter(super_admins::Column::Id.eq(admin.id));
    let Some(code) = b.code.filter(|c| !c.is_empty()) else {
        if admin.totp_enabled {
            return Ok(Json(LoginResult::CodeNeeded).into_response());
        }
        let secret = crypto::new_totp_secret();
        let sealed = crypto::encrypt(&app.data_key, &secret);
        let db = app.db.platform().await?;
        db.update(update().col_expr(super_admins::Column::TotpSecretEnc, Expr::value(sealed)))
            .await?;
        db.commit().await?;
        let t = crypto::totp(secret, email, "Vidya Super Admin")?;
        return Ok(Json(LoginResult::SetUpCode(code_setup(&t)?)).into_response());
    };
    let step = match admin.totp_secret_enc.as_deref() {
        Some(s) => {
            let t = open_totp(&app, Some(s), email, "x")?;
            crypto::check_code(&t, &code, admin.totp_last_step)
        }
        None => None,
    };
    let Some(step) = step else {
        note_try(&app, None, email, &ip).await?;
        return Err(err(axum::http::StatusCode::UNAUTHORIZED, "bad_code"));
    };
    let db = app.db.platform().await?;
    db.update(
        update()
            .col_expr(super_admins::Column::TotpEnabled, Expr::value(true))
            .col_expr(super_admins::Column::TotpLastStep, Expr::value(step)),
    )
    .await?;
    let session = open_super_session(&app, &db, &admin, None).await?;
    forget_tries(&db, None, email, &ip).await?;
    let actor = Actor { id: admin.id, ip };
    let nothing = Change::default();
    db.audit(
        &actor,
        "login",
        "super_admin",
        Some(admin.id),
        None,
        nothing,
    )
    .await?;
    db.commit().await?;
    reply(&app, &h, SUPER_COOKIE, session, true)
}

/// Get a new access token as the platform owner
#[utoipa::path(post, path = "/super/auth/refresh", tag = "super admin", security(()),
    responses((status = 200, body = Session), (status = 401, body = ApiError)))]
pub async fn super_refresh(
    State(app): State<App>,
    h: HeaderMap,
    Json(b): Json<Refresh>,
) -> Res<Response> {
    use super_refresh_tokens::{Column as C, Entity as E};
    let token = sent_token(&h, SUPER_COOKIE, b.refresh_token).ok_or(SIGNED_OUT)?;
    let db = app.db.platform().await?;
    let q = E::find().filter(C::TokenHash.eq(crypto::sha256(&token)));
    let row = db.one(q.lock_exclusive()).await?.ok_or(SIGNED_OUT)?;
    match judge(row.used_at, row.revoked_at, row.expires_at) {
        Verdict::Dead => return Err(SIGNED_OUT),
        Verdict::Stolen => {
            revoke_super(&db, C::Family.eq(row.family)).await?;
            db.commit().await?;
            return Err(SIGNED_OUT);
        }
        Verdict::Good => {}
    }
    let admin = db
        .one(super_admins::Entity::find_by_id(row.super_admin_id))
        .await?
        .filter(|a| a.is_active)
        .ok_or(SIGNED_OUT)?;
    if row.used_at.is_none() {
        db.update(
            E::update_many()
                .col_expr(C::UsedAt, Expr::value(Utc::now()))
                .filter(C::Id.eq(row.id)),
        )
        .await?;
    }
    let session = open_super_session(&app, &db, &admin, Some(row.family)).await?;
    db.commit().await?;
    reply(&app, &h, SUPER_COOKIE, session, false)
}

async fn revoke_super(db: &PlatformDb, which: impl sea_query::IntoCondition) -> Res<()> {
    use super_refresh_tokens::{Column as C, Entity as E};
    db.update(
        E::update_many()
            .col_expr(C::RevokedAt, Expr::value(Utc::now()))
            .filter(which),
    )
    .await?;
    Ok(())
}

/// Log out as the platform owner, on every device
#[utoipa::path(post, path = "/super/auth/logout", tag = "super admin", responses((status = 204)))]
pub async fn super_logout(State(app): State<App>, a: SuperAuth) -> Res<Response> {
    a.db.update(
        super_admins::Entity::update_many()
            .col_expr(
                super_admins::Column::SessionEpoch,
                Expr::col(super_admins::Column::SessionEpoch).add(1),
            )
            .filter(super_admins::Column::Id.eq(a.admin.id)),
    )
    .await?;
    let mine = super_refresh_tokens::Column::SuperAdminId.eq(a.admin.id);
    revoke_super(&a.db, mine).await?;
    a.db.commit().await?;
    cleared(&app, SUPER_COOKIE)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn easy_passwords_are_refused() {
        for p in [
            "short",
            "11111111",
            "x482915x",
            "12345678",
            "old-one-1",
            "9876543210",
            "+91 98765-43210",
        ] {
            assert!(check_new_password(p, "old-one-1", "482915").is_err(), "{p}");
        }
        assert!(check_new_password("mango tree 7", "old-one-1", "482915").is_ok());
        assert!(check_new_password("मेरा स्कूल", "old-one-1", "482915").is_ok());
    }

    #[test]
    fn tries_are_counted_by_network() {
        assert_eq!(network("203.0.113.7"), "203.0.113.7");
        assert_eq!(network("::ffff:203.0.113.7"), "203.0.113.7");
        assert_eq!(
            network("2001:db8:1:2:aaaa:bbbb:cccc:dddd"),
            "2001:db8:1:2::"
        );
        assert_eq!(network("2001:db8:1:2::1"), network("2001:db8:1:2:ffff::"));
        assert_ne!(network("2001:db8:1:2::1"), network("2001:db8:1:3::1"));
        assert_eq!(network("forgot 203.0.113.7"), "forgot 203.0.113.7");
    }

    #[test]
    fn an_old_refresh_token_ends_the_login() {
        let now = Utc::now();
        let (soon, ago) = (now + TimeDelta::days(1), now - TimeDelta::minutes(1));
        assert!(matches!(judge(None, None, soon), Verdict::Good));
        assert!(matches!(judge(Some(now), None, soon), Verdict::Good));
        assert!(matches!(judge(Some(ago), None, soon), Verdict::Stolen));
        assert!(matches!(judge(Some(ago), Some(ago), soon), Verdict::Dead));
        assert!(matches!(judge(None, None, ago), Verdict::Dead));
    }
}
