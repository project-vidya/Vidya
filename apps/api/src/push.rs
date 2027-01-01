//! Android registration and a development-only worker for the push queue.

use crate::{
    App,
    auth::{Auth, live_session, lock_users},
    codes::parents_of_each,
    crypto::sha256,
    db::{Db, PushBinding, PushClaim},
    error::*,
    models::*,
    notify::people_of_class,
    staff::roles_today,
};
use axum::{Json, extract::State, http::StatusCode};
use chrono::{TimeDelta, Utc};
use sea_orm::*;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

#[derive(Clone, Copy, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum PushProvider {
    Fcm,
    Demo,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PushRegistration {
    /// The private random installation key, kept only on this device.
    installation: String,
    provider: PushProvider,
    /// The Android device token. Leave this out when using the development demo.
    token: Option<String>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PushRemoval {
    installation: String,
}

fn installation_hash(installation: &str) -> Res<String> {
    if installation.len() != 43
        || !installation
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return Err(bad("bad_push_registration"));
    }
    Ok(sha256(installation))
}

fn valid_token(token: &str) -> bool {
    !token.is_empty()
        && token.len() <= 512
        && !token.starts_with("demo_")
        && token.bytes().all(|b| b.is_ascii_graphic())
}

/// Register or rotate the Android alert token for this signed-in device.
#[utoipa::path(put, path = "/me/push-device", tag = "notifications", request_body = PushRegistration,
    responses((status = 204), (status = 422, body = ApiError)))]
pub async fn register_push_device(
    State(app): State<App>,
    a: Auth,
    Json(b): Json<PushRegistration>,
) -> Res<StatusCode> {
    let installation = installation_hash(&b.installation)?;
    let (token, demo) = match (b.provider, b.token) {
        (PushProvider::Fcm, Some(token)) if valid_token(&token) => (token, false),
        (PushProvider::Demo, None) if !app.production => (format!("demo_{installation}"), true),
        _ => return Err(bad("bad_push_registration")),
    };
    let family = a.session_family.as_deref().ok_or(SIGNED_OUT)?;
    let mut users = lock_users(&a.db, vec![a.user.id]).await?;
    let user = users
        .pop()
        .filter(|u| u.is_active && u.session_epoch == a.user.session_epoch)
        .ok_or(SIGNED_OUT)?;
    if user.must_change_password || roles_today(&a.db, user.id).await?.is_none() {
        return Err(SIGNED_OUT);
    }
    if !live_session(&a.db, user.id, family).await? {
        return Err(SIGNED_OUT);
    }
    // Refresh rotation keeps the family. The first ID gives it a stable order even across schools.
    use refresh_tokens::Column as R;
    let session = refresh_tokens::Entity::find()
        .filter(R::UserId.eq(user.id))
        .filter(R::Family.eq(family))
        .order_by_asc(R::Id);
    let session_order = a.db.one(session).await?.ok_or(SIGNED_OUT)?.id;
    a.db.bind_push_device(PushBinding {
        installation: &installation,
        user_id: user.id,
        family,
        session_order,
        token: &token,
        demo,
    })
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Remove this session's Android alert token.
#[utoipa::path(delete, path = "/me/push-device", tag = "notifications", request_body = PushRemoval,
    responses((status = 204), (status = 422, body = ApiError)))]
pub async fn remove_push_device(a: Auth, Json(b): Json<PushRemoval>) -> Res<StatusCode> {
    let installation = installation_hash(&b.installation)?;
    let family = a.session_family.as_deref().ok_or(SIGNED_OUT)?;
    lock_users(&a.db, vec![a.user.id]).await?;
    a.db.revoke_push_device(a.user.id, family, &installation)
        .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct Destination {
    delivery_id: u64,
    user_id: u64,
    device_id: u64,
    generation: u64,
}

#[derive(Clone, Copy, Serialize)]
struct Alert {
    title: &'static str,
    body: &'static str,
    data: AlertRoute,
}

#[derive(Clone, Copy, Serialize)]
struct AlertRoute {
    screen: &'static str,
}

const ALERT: Alert = Alert {
    title: "नया संदेश / New message",
    body: "ऐप में अपना संदेश देखें। / Open the app to read your message.",
    data: AlertRoute { screen: "inbox" },
};

#[derive(FromQueryResult)]
struct Message {
    kind: String,
    status: String,
    audience: String,
    role: Option<Role>,
    section_id: Option<u64>,
    about_student_id: Option<u64>,
}

async fn check_demo_recipient(db: &Db, claim: &PushClaim, to: Destination) -> Res<bool> {
    use device_tokens::Column as T;
    use notification_deliveries::Column as D;
    use notifications::Column as N;
    let school = db.school(claim.school).await?;
    let device = device_tokens::Entity::find_by_id(to.device_id)
        .filter(T::UserId.eq(to.user_id))
        .filter(T::Generation.eq(to.generation))
        .filter(T::Demo.eq(true))
        .filter(T::Token.is_not_null());
    let Some(device) = school.one(device).await? else {
        return Ok(false);
    };
    let Some(family) = device.session_family else {
        return Ok(false);
    };
    let user = school.one(users::Entity::find_by_id(to.user_id)).await?;
    if !user.is_some_and(|u| u.is_active && !u.must_change_password) {
        return Ok(false);
    }
    let Some(roles) = roles_today(&school, to.user_id).await? else {
        return Ok(false);
    };
    let delivery = notification_deliveries::Entity::find_by_id(to.delivery_id)
        .filter(D::UserId.eq(to.user_id))
        .filter(D::Channel.eq("IN_APP"))
        .filter(D::Status.eq("SENT"))
        .filter(D::ReadAt.is_null());
    let Some(delivery) = school.one(delivery).await? else {
        return Ok(false);
    };
    let message = notifications::Entity::find_by_id(delivery.notification_id)
        .select_only()
        .columns([
            N::Kind,
            N::Status,
            N::Audience,
            N::Role,
            N::SectionId,
            N::AboutStudentId,
        ]);
    let Some(message): Option<Message> = school.rows(message).await?.pop() else {
        return Ok(false);
    };
    if message.status != "SENT"
        || matches!(
            message.kind.as_str(),
            "student_leave_request" | "student_leave_taken_back"
        )
    {
        return Ok(false);
    }
    if message.audience == "ROLE" && !message.role.is_some_and(|role| roles.contains(&role)) {
        return Ok(false);
    }
    if let Some(section) = message.section_id
        && !people_of_class(&school, section)
            .await?
            .contains(&to.user_id)
    {
        return Ok(false);
    }
    if let Some(id) = message.about_student_id {
        let Some(student) = school.one(students::Entity::find_by_id(id)).await? else {
            return Ok(false);
        };
        // Certificate records are available to linked parents after a child leaves.
        let certificate = matches!(
            message.kind.as_str(),
            "certificate_ready" | "certificate_refused"
        );
        if student.status != "ACTIVE" && !certificate {
            return Ok(false);
        }
        let own = roles.contains(&Role::Student) && student.user_id == Some(to.user_id);
        if !own {
            let parents = parents_of_each(&school, &[id]).await?;
            if !roles.contains(&Role::Parent)
                || !parents
                    .get(&id)
                    .is_some_and(|ids| ids.contains(&to.user_id))
            {
                return Ok(false);
            }
        }
    }
    live_session(&school, to.user_id, &family).await
}

const MAX_ATTEMPTS: u8 = 5;
const MAX_AGE: TimeDelta = TimeDelta::hours(6);

#[derive(Debug, PartialEq, Eq)]
pub enum DemoResult {
    Empty,
    Simulated,
    Skipped,
    Retrying,
    Failed,
    LeaseLost,
}

fn retry_after(attempt: u8) -> TimeDelta {
    TimeDelta::seconds(
        30 * 2_i64.pow(u32::from(std::cmp::min(
            attempt.saturating_sub(1),
            MAX_ATTEMPTS - 1,
        ))),
    )
}

/// Run one job from the demo queue. The production guard is enforced here as well as at registration.
pub async fn run_demo_once(app: &App) -> Res<DemoResult> {
    if app.production {
        return Err(FORBIDDEN);
    }
    let db = &app.db;
    let Some(claim) = db
        .claim_demo_push()
        .await
        .map_err(|_| internal("could not claim push job"))?
    else {
        return Ok(DemoResult::Empty);
    };
    let now = Utc::now();
    let payload = serde_json::from_value(claim.job.payload.clone());
    let (result, state, reason, next) = if claim.job.created_at + MAX_AGE <= now {
        (DemoResult::Skipped, "DONE", Some("expired"), now)
    } else if claim.attempt > MAX_ATTEMPTS {
        (
            DemoResult::Failed,
            "FAILED",
            Some("attempts_exhausted"),
            now,
        )
    } else if let Ok(to) = payload {
        match check_demo_recipient(db, &claim, to).await {
            // This is the full outbound content the demo processes. It goes to no network service.
            Ok(true) => {
                serde_json::to_value(ALERT).map_err(|_| internal("could not encode push alert"))?;
                (DemoResult::Simulated, "DONE", None, now)
            }
            Ok(false) => (DemoResult::Skipped, "DONE", Some("no_longer_eligible"), now),
            Err(_) if claim.attempt < MAX_ATTEMPTS => (
                DemoResult::Retrying,
                "QUEUED",
                Some("worker_unavailable"),
                now + retry_after(claim.attempt),
            ),
            Err(_) => (
                DemoResult::Failed,
                "FAILED",
                Some("attempts_exhausted"),
                now,
            ),
        }
    } else {
        (DemoResult::Failed, "FAILED", Some("invalid_job"), now)
    };
    let recorded = db
        .finish_demo_push(&claim, state, reason, next)
        .await
        .map_err(|_| internal("could not finish push job"))?;
    Ok(if recorded {
        result
    } else {
        DemoResult::LeaseLost
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_outbound_alert_contains_only_the_generic_message_and_inbox_route() {
        let alert = serde_json::to_value(ALERT).unwrap();
        assert_eq!(
            alert,
            serde_json::json!({
                "title": "नया संदेश / New message",
                "body": "ऐप में अपना संदेश देखें। / Open the app to read your message.",
                "data": { "screen": "inbox" },
            })
        );
    }

    #[test]
    fn retry_delay_doubles_with_a_ceiling() {
        assert_eq!(retry_after(1).num_seconds(), 30);
        assert_eq!(retry_after(2).num_seconds(), 60);
        assert_eq!(retry_after(5).num_seconds(), 480);
        assert_eq!(retry_after(u8::MAX).num_seconds(), 480);
    }
}
