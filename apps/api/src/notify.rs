//! Messages from the school office to people in the app.

use crate::{
    auth::{Auth, find_login},
    codes::family_of_each,
    db::{Page, SchoolDb},
    error::*,
    models::*,
    people::{PageQuery, active_enrolled, current_year},
    staff::roles_now,
    timetable::{SectionName, all_sections, section_named},
};
use axum::{Json, extract::Query, http::StatusCode};
use chrono::Utc;
use notification_deliveries::Column as D;
use notifications::Column as N;
use sea_orm::{sea_query::Expr, *};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{BTreeSet, HashMap};
use utoipa::{IntoParams, ToSchema};

pub const IDS_MAX: usize = 500;
/// Letters
pub(crate) const TITLE_MAX: usize = 150;
pub(crate) const BODY_MAX: usize = 1000;

#[derive(Deserialize, ToSchema)]
#[serde(tag = "to", rename_all = "SCREAMING_SNAKE_CASE", deny_unknown_fields)]
pub enum Audience {
    /// Every login of the school that is not blocked, without staff who have left
    School,
    /// Everybody with this role
    Role { role: Role },
    /// A class: the students of the section, their parents, and who teaches there
    Section { section_id: u64 },
    /// Student IDs, staff IDs, or P + student ID for a parent. Up to 500.
    People { login_ids: Vec<String> },
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NewNotification {
    /// Up to 150 letters
    title: String,
    /// Up to 1000 letters
    body: String,
    audience: Audience,
}

#[derive(Serialize, ToSchema)]
pub struct SendResult {
    /// How many people got it. 0 when `unknown` is not empty.
    pub people: u64,
    /// IDs that this school does not have. Then nothing was sent to anybody.
    pub unknown: Vec<String>,
}

fn text(s: &str, max: usize) -> Res<String> {
    let s = s.trim();
    match s.chars().count() {
        0 => Err(bad("empty_message")),
        n if n > max => Err(bad("message_too_long")),
        _ => Ok(s.into()),
    }
}

/// At most so many letters.
pub(crate) fn cut(text: &str, max: usize) -> String {
    match text.chars().count() > max {
        false => text.into(),
        true => text
            .chars()
            .take(max.saturating_sub(1))
            .chain(['…'])
            .collect(),
    }
}

/// A name in both languages, for a title in which the other words leave so much room: half of it for
/// each, and what a short one does not need for the other.
pub(crate) fn cut_both(name: &str, name_hi: &str, room: usize) -> (String, String) {
    let letters = |s: &str| s.chars().count();
    let first = cut(name, room - letters(name_hi).min(room / 2));
    let second = cut(name_hi, room - letters(&first));
    (first, second)
}

/// A message that comes with something else that was saved, to these logins. It does not stand in
/// the list of what the office sent.
pub(crate) struct About {
    pub kind: &'static str,
    pub title: String,
    pub body: String,
    /// Empty: about nobody alone, such as homework of a section
    pub student: Option<u64>,
    /// Who wrote it. Empty: the server itself
    pub by: Option<u64>,
    pub to: Vec<u64>,
}

/// Sends them, in every school: receiving belongs to no module. When a parent is separated from the
/// student, those about the student go too. The caller holds the students and then the logins.
pub(crate) async fn tell(db: &SchoolDb, all: Vec<About>) -> Res<()> {
    let mut rows = vec![];
    let mut ids = Vec::with_capacity(all.len());
    // One by one, because each is asked for its number
    for m in all {
        let id = db
            .insert(notifications::ActiveModel {
                kind: Set(m.kind.into()),
                title: Set(m.title),
                body: Set(m.body),
                audience: Set("PEOPLE".into()),
                about_student_id: Set(m.student),
                created_by: Set(m.by),
                status: Set("SENT".into()),
                ..Default::default()
            })
            .await?;
        ids.push(id);
        let to = m.to.into_iter();
        rows.extend(to.map(|user| notification_deliveries::ActiveModel {
            notification_id: Set(id),
            user_id: Set(user),
            channel: Set("IN_APP".into()),
            status: Set("SENT".into()),
            ..Default::default()
        }));
    }
    db.insert_many(rows).await?;
    Ok(db.enqueue_push(&ids).await?)
}

/// A message in the name of the school, which somebody of the office sends.
pub(crate) struct FromOffice {
    pub title: String,
    pub body: String,
    /// SCHOOL, ROLE, SECTION or PEOPLE
    pub audience: &'static str,
    pub role: Option<Role>,
    /// With SECTION
    pub section: Option<SectionName>,
    pub to: BTreeSet<u64>,
}

/// Sends it and writes it into the log. It stands in the list of what was sent. How many got it.
pub(crate) async fn send_from_office(a: &Auth, m: FromOffice) -> Res<u64> {
    let id =
        a.db.insert(notifications::ActiveModel {
            kind: Set("manual".into()),
            title: Set(m.title.clone()),
            body: Set(m.body),
            audience: Set(m.audience.into()),
            role: Set(m.role),
            section_id: Set(m.section.as_ref().map(|s| s.section_id)),
            status: Set("SENT".into()),
            created_by: Set(Some(a.user.id)),
            ..Default::default()
        })
        .await?;
    let count = m.to.len() as u64;
    let rows =
        m.to.into_iter()
            .map(|user| notification_deliveries::ActiveModel {
                notification_id: Set(id),
                user_id: Set(user),
                channel: Set("IN_APP".into()),
                status: Set("SENT".into()),
                ..Default::default()
            });
    a.db.insert_many(rows.collect()).await?;
    a.db.enqueue_push(&[id]).await?;
    let mut after = json!({ "to": m.audience, "role": m.role, "people": count, "title": m.title });
    if let Some(section) = &m.section {
        after["section"] = json!(section.label());
    }
    a.db.audit(
        &a.actor,
        "notification_sent",
        "notification",
        Some(id),
        None,
        Some(after),
    )
    .await?;
    Ok(count)
}

/// The logins of a section: the students who are in it now, their parents, and its teachers this year.
pub(crate) async fn people_of_class(db: &SchoolDb, section: u64) -> Res<BTreeSet<u64>> {
    use teacher_assignments::Column as Ta;
    let year = current_year(db).await?.id;
    let q = active_enrolled(year).filter(student_enrollments::Column::SectionId.eq(section));
    let children = db.all(q).await?.into_iter().map(|e| e.student_id);
    let families = family_of_each(db, &children.collect::<Vec<_>>()).await?;
    let q = teacher_assignments::Entity::find()
        .filter(Ta::AcademicYearId.eq(year))
        .filter(Ta::SectionId.eq(section));
    let named = db.all(q).await?.into_iter().map(|t| t.teacher_id);
    let q = teachers::Entity::find().filter(teachers::Column::Id.is_in(named));
    let teachers = db.all(q).await?.into_iter().map(|t| t.user_id);
    // One who has left can still be a parent here, but does not hear as a teacher
    let q = roles_now(db)
        .filter(user_roles::Column::Role.eq(Role::Teacher))
        .filter(user_roles::Column::UserId.is_in(teachers));
    let teachers = db.all(q).await?.into_iter().map(|r| r.user_id);
    Ok(families.into_values().flatten().chain(teachers).collect())
}

/// Send a notification
#[utoipa::path(post, path = "/notifications", tag = "notifications",
    responses((status = 200, body = SendResult), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn send(a: Auth, Json(b): Json<NewNotification>) -> Res<Json<SendResult>> {
    let (title, body) = (text(&b.title, TITLE_MAX)?, text(&b.body, BODY_MAX)?);
    // Whoever has a role that counts today
    let holders = roles_now(&a.db)
        .select_only()
        .column(user_roles::Column::UserId);
    let of = |holders: Select<user_roles::Entity>| {
        users::Entity::find()
            .filter(users::Column::IsActive.eq(true))
            .filter(users::Column::Id.in_subquery(holders.into_query()))
    };
    let mut section = None;
    let (to, role, people): (_, _, BTreeSet<u64>) = match b.audience {
        Audience::School => {
            let all = a.db.all(of(holders)).await?;
            ("SCHOOL", None, all.into_iter().map(|u| u.id).collect())
        }
        Audience::Role { role } => {
            let holders = holders.filter(user_roles::Column::Role.eq(role));
            let all = a.db.all(of(holders)).await?;
            ("ROLE", Some(role), all.into_iter().map(|u| u.id).collect())
        }
        Audience::Section { section_id } => {
            let class = section_named(&a.db, section_id).await?;
            let everybody = people_of_class(&a.db, section_id).await?;
            let all = of(holders).filter(users::Column::Id.is_in(everybody));
            let all = a.db.all(all).await?;
            section = Some(class);
            ("SECTION", None, all.into_iter().map(|u| u.id).collect())
        }
        Audience::People { login_ids } => {
            if login_ids.len() > IDS_MAX {
                return Err(bad("too_many_rows"));
            }
            let (mut found, mut unknown) = (BTreeSet::new(), vec![]);
            for id in login_ids.iter().map(|s| s.trim()).filter(|s| !s.is_empty()) {
                match find_login(&a.db, id).await? {
                    Some(u) => _ = found.insert(u.id),
                    None => unknown.push(id.to_string()),
                }
            }
            if !unknown.is_empty() {
                return Ok(Json(SendResult { people: 0, unknown }));
            }
            ("PEOPLE", None, found)
        }
    };
    if people.is_empty() {
        return Err(bad("nobody_to_send"));
    }
    let message = FromOffice {
        title,
        body,
        audience: to,
        role,
        section,
        to: people,
    };
    let count = send_from_office(&a, message).await?;
    a.db.commit().await?;
    Ok(Json(SendResult {
        people: count,
        unknown: vec![],
    }))
}

#[derive(Serialize, ToSchema)]
pub struct SentRow {
    pub id: u64,
    pub title: String,
    pub body: String,
    /// SCHOOL, ROLE, SECTION or PEOPLE
    pub audience: String,
    pub role: Option<Role>,
    /// With SECTION, such as 5-A
    pub section: Option<String>,
    pub people: u64,
    pub seen: u64,
    pub created_at: chrono::DateTime<Utc>,
}

#[derive(FromQueryResult)]
struct SentPart {
    id: u64,
    title: String,
    body: String,
    audience: String,
    role: Option<Role>,
    section_id: Option<u64>,
    created_at: chrono::DateTime<Utc>,
}

/// What the office sent, newest first, and how many have seen it
#[utoipa::path(get, path = "/notifications", tag = "notifications", params(PageQuery),
    responses((status = 200, body = Page<SentRow>)))]
pub async fn list_sent(a: Auth, Query(q): Query<PageQuery>) -> Res<Json<Page<SentRow>>> {
    #[derive(FromQueryResult)]
    struct Count {
        notification_id: u64,
        people: i64,
        seen: i64,
    }
    let s = notifications::Entity::find()
        .filter(N::Kind.eq("manual"))
        .order_by_desc(N::Id);
    let page: Page<SentPart> =
        a.db.page(s, q.page.unwrap_or(1), q.size.unwrap_or(25))
            .await?;
    let counts = notification_deliveries::Entity::find()
        .filter(D::NotificationId.is_in(page.rows.iter().map(|r| r.id)))
        .filter(D::Channel.eq("IN_APP"))
        .select_only()
        .column(D::NotificationId)
        .column_as(D::Id.count(), "people")
        .column_as(D::ReadAt.count(), "seen")
        .group_by(D::NotificationId);
    let counts: HashMap<u64, Count> =
        a.db.rows::<_, Count>(counts)
            .await?
            .into_iter()
            .map(|c| (c.notification_id, c))
            .collect();
    let sections = all_sections(&a.db).await?;
    let rows = page.rows.into_iter().map(|r| {
        let section = sections.iter().find(|s| Some(s.section_id) == r.section_id);
        let (people, seen) = counts
            .get(&r.id)
            .map_or((0, 0), |c| (c.people as u64, c.seen as u64));
        SentRow {
            people,
            seen,
            id: r.id,
            title: r.title,
            body: r.body,
            audience: r.audience,
            role: r.role,
            section: section.map(SectionName::label),
            created_at: r.created_at,
        }
    });
    Ok(Json(Page {
        rows: rows.collect(),
        total: page.total,
    }))
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct InboxQuery {
    /// Show messages older than this ID.
    before_id: Option<u64>,
}

#[derive(Serialize, FromQueryResult, ToSchema)]
pub struct InboxRow {
    pub id: u64,
    /// What it is about, so that the app can lead there: `leave_request` and `leave_taken_back` for
    /// those who decide, `leave_answer`, `substitute`. For the leave of a student `student_leave_request`
    /// and `student_leave_taken_back` for those who decide, `student_leave_answer` for the parents.
    /// `bus_near` and `bus_on` for the parents who asked for messages about the bus.
    /// Others lead nowhere, such as `manual`
    pub kind: String,
    pub title: String,
    pub body: String,
    pub created_at: chrono::DateTime<Utc>,
    pub read_at: Option<chrono::DateTime<Utc>>,
}

#[derive(Serialize, ToSchema)]
pub struct Inbox {
    pub rows: Vec<InboxRow>,
    pub unseen: u64,
}

/// My notifications, newest first, 30 at a time
#[utoipa::path(get, path = "/me/notifications", tag = "notifications", params(InboxQuery),
    responses((status = 200, body = Inbox)))]
pub async fn inbox(a: Auth, Query(q): Query<InboxQuery>) -> Res<Json<Inbox>> {
    let message: RelationDef = notification_deliveries::Entity::belongs_to(notifications::Entity)
        .from((D::SchoolId, D::NotificationId))
        .to((N::SchoolId, N::Id))
        .into();
    let mine = notification_deliveries::Entity::find()
        .filter(D::UserId.eq(a.user.id))
        .filter(D::Channel.eq("IN_APP"));
    let unseen = a.db.count(mine.clone().filter(D::ReadAt.is_null())).await?;
    let mut s = mine
        .join(JoinType::InnerJoin, message)
        .select_only()
        .columns([D::Id, D::ReadAt])
        .columns([N::Kind, N::Title, N::Body, N::CreatedAt])
        .order_by_desc(D::Id)
        .limit(30);
    if let Some(id) = q.before_id {
        s = s.filter(D::Id.lt(id));
    }
    let rows = a.db.rows(s).await?;
    Ok(Json(Inbox { rows, unseen }))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Seen {
    /// The newest one on the screen. Everything of mine up to it counts as seen.
    up_to_id: u64,
}

/// Mark my notifications as seen
#[utoipa::path(put, path = "/me/notifications/seen", tag = "notifications", responses((status = 204)))]
pub async fn seen(a: Auth, Json(b): Json<Seen>) -> Res<StatusCode> {
    a.db.update(
        notification_deliveries::Entity::update_many()
            .col_expr(D::ReadAt, Expr::value(Utc::now()))
            .filter(D::UserId.eq(a.user.id))
            .filter(D::Channel.eq("IN_APP"))
            .filter(D::ReadAt.is_null())
            .filter(D::Id.lte(b.up_to_id)),
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
