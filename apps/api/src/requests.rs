//! Parents' requests: a parent writes to the school, with a complaint, a request or a suggestion, about a
//! child or about nothing in particular, and the office answers (docs/REQUESTS.md). The rows are the
//! `complaints` and `complaint_replies` of 0001.
//!
//! A parent sees only what they wrote themselves, and about a child only while they are a parent of it.
//! Notes of the office (`is_internal`) never reach a family, neither in the app nor in a message. The
//! message to the parent says that there is an answer, never what it says: a phone shows it to anybody
//! near. The log names the request and what happened to it, never what was written.
//!
//! What is held, in this order: the request, then the logins.

use crate::{
    attendance::uuid,
    auth::{Auth, lock_users, my_children, share_users},
    codes::parents_of_each,
    db::{Page, SchoolDb},
    error::*,
    models::*,
    notify::{About, tell},
    people::current_year,
    setup::Made,
    timetable::{SectionName, all_sections},
};
use axum::{
    Json,
    extract::{Path, Query},
    http::StatusCode,
};
use chrono::{DateTime, SubsecRound, TimeDelta, Utc};
use complaint_replies::Column as Rp;
use complaints::{Column as C, Model as Request};
use sea_orm::{sea_query::Expr, *};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashMap};
use utoipa::{IntoParams, ToSchema};

/// Letters
const MESSAGE_MAX: usize = 1000;
/// A parent writes so many new requests in a day at most: more is a slip, or somebody who floods the office.
const NEW_PER_DAY: u64 = 10;

// ── A student as the office sees it ─────────────────────────────────────────

#[derive(Clone, Serialize, ToSchema)]
pub struct DeskStudent {
    pub id: u64,
    /// The student ID of the school
    pub admission_no: String,
    pub name: String,
    pub name_hi: Option<String>,
    /// LEFT or ALUMNI: no longer here
    pub status: String,
    /// Where the student is in the current year. Empty: no class this year
    pub class_name: Option<String>,
    pub section_name: Option<String>,
}

/// These students, with their class in the current year.
pub(crate) async fn desk_students(db: &SchoolDb, ids: &[u64]) -> Res<HashMap<u64, DeskStudent>> {
    use student_enrollments::Column as En;
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let year = current_year(db).await?;
    let q = students::Entity::find().filter(students::Column::Id.is_in(ids.iter().copied()));
    let students = db.all(q).await?;
    let q = student_enrollments::Entity::find()
        .filter(En::AcademicYearId.eq(year.id))
        .filter(En::StudentId.is_in(ids.iter().copied()));
    let sections: HashMap<u64, SectionName> = all_sections(db)
        .await?
        .into_iter()
        .map(|s| (s.section_id, s))
        .collect();
    let mut at: HashMap<u64, &SectionName> = HashMap::new();
    for e in db.all(q).await? {
        if let Some(s) = sections.get(&e.section_id) {
            at.insert(e.student_id, s);
        }
    }
    let shown = students.into_iter().map(|s| {
        let section = at.get(&s.id);
        let desk = DeskStudent {
            id: s.id,
            admission_no: s.admission_no,
            name: s.name,
            name_hi: s.name_hi,
            status: s.status,
            class_name: section.map(|x| x.class_name.clone()),
            section_name: section.map(|x| x.section_name.clone()),
        };
        (desk.id, desk)
    });
    Ok(shown.collect())
}

/// The names of these logins.
pub(crate) async fn names_of(
    db: &SchoolDb,
    ids: impl IntoIterator<Item = u64>,
) -> Res<HashMap<u64, users::Model>> {
    let ids: BTreeSet<u64> = ids.into_iter().collect();
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let q = users::Entity::find().filter(users::Column::Id.is_in(ids));
    Ok(db.all(q).await?.into_iter().map(|u| (u.id, u)).collect())
}

/// What was typed, trimmed, with its length checked.
pub(crate) fn typed(text: &str, max: usize, empty: &'static str) -> Res<String> {
    let text = text.trim();
    match text.chars().count() {
        0 => Err(bad(empty)),
        n if n > max => Err(bad("message_too_long")),
        _ => Ok(text.into()),
    }
}

// ── What is said about it ───────────────────────────────────────────────────

const ANSWERED: &str = "request_answer";

/// To the parent who wrote it. Only that there is an answer, not what it says.
fn answer_text(kind: RequestKind) -> (String, String) {
    let (english, hindi) = match kind {
        RequestKind::Complaint => ("complaint", "शिकायत"),
        RequestKind::Request => ("request", "अनुरोध"),
        RequestKind::Suggestion => ("suggestion", "सुझाव"),
    };
    let title = "Answer from the school / स्कूल का उत्तर".to_string();
    let body = format!(
        "स्कूल ने आपके {hindi} का उत्तर दिया है। “स्कूल को लिखें” में पढ़ें।\n\n\
         The school has answered your {english}. Read it under “Write to the school”."
    );
    (title, body)
}

/// For the log: which request, of which kind, about whom, and where it stands. Never what was written.
fn logged(r: &Request) -> Value {
    json!({ "kind": r.category, "student_id": r.student_id, "status": r.status })
}

async fn log(a: &Auth, action: &str, before: Option<&Request>, after: &Request) -> Res<()> {
    let id = Some(after.id);
    let (before, after) = (before.map(logged), Some(logged(after)));
    a.db.audit(&a.actor, action, "request", id, before, after)
        .await?;
    Ok(())
}

async fn held(db: &SchoolDb, id: u64) -> Res<Request> {
    let q = complaints::Entity::find_by_id(id).lock_exclusive();
    db.one(q).await?.ok_or(NOT_FOUND)
}

async fn set_status(db: &SchoolDb, id: u64, status: RequestStatus) -> Res<DateTime<Utc>> {
    let now = Utc::now().trunc_subsecs(3);
    let q = complaints::Entity::update_many()
        .col_expr(C::Status, Expr::value(status))
        .col_expr(C::UpdatedAt, Expr::value(now))
        .filter(C::Id.eq(id));
    db.update(q).await?;
    Ok(now)
}

async fn add_reply(
    db: &SchoolDb,
    request: u64,
    by: u64,
    message: String,
    internal: bool,
) -> Res<()> {
    db.insert(complaint_replies::ActiveModel {
        complaint_id: Set(request),
        user_id: Set(by),
        message: Set(message),
        is_internal: Set(internal),
        created_at: Set(Utc::now().trunc_subsecs(3)),
        ..Default::default()
    })
    .await?;
    Ok(())
}

// ── Families ────────────────────────────────────────────────────────────────

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NewParentRequest {
    /// A UUID made for this request. The same one again changes nothing
    client_id: String,
    kind: RequestKind,
    /// The child it is about, by `id`. Empty: about nobody alone
    student_id: Option<u64>,
    /// Up to 1000 letters
    message: String,
}

/// The request of mine that is about this child, while I am still a parent of it, or about nobody.
async fn my_request(a: &Auth, id: u64) -> Res<Request> {
    let q = complaints::Entity::find_by_id(id).filter(C::RaisedBy.eq(a.user.id));
    let r = a.db.one(q).await?.ok_or(NOT_FOUND)?;
    if let Some(student) = r.student_id {
        let mine = students::Entity::find_by_id(student).filter(my_children(a).await?);
        a.db.one(mine).await?.ok_or(NOT_FOUND)?;
    }
    Ok(r)
}

/// Write to the school
///
/// Nobody gets a message: the request waits in the office's list and on its to-do list.
#[utoipa::path(post, operation_id = "write_request", path = "/me/requests", tag = "requests",
    responses((status = 200, body = Made), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn write(a: Auth, Json(b): Json<NewParentRequest>) -> Res<Json<Made>> {
    let db = &a.db;
    let client_id = uuid(&b.client_id)?;
    let message = typed(&b.message, MESSAGE_MAX, "empty_message")?;
    if let Some(student) = b.student_id {
        let mine = students::Entity::find_by_id(student).filter(my_children(&a).await?);
        db.one(mine).await?.ok_or(NOT_FOUND)?;
    }
    // Held, so that the same request twice at once is counted once, and the day's limit holds
    lock_users(db, vec![a.user.id]).await?;
    let q = complaints::Entity::find().filter(C::ClientId.eq(&client_id));
    if let Some(r) = db.one(q).await? {
        let same = (r.raised_by, r.student_id, r.category, &r.message)
            == (a.user.id, b.student_id, b.kind, &message);
        return match same {
            true => Ok(Json(Made { id: r.id })),
            false => Err(err(StatusCode::CONFLICT, "already_exists")),
        };
    }
    let since = Utc::now() - TimeDelta::days(1);
    let q = complaints::Entity::find()
        .filter(C::RaisedBy.eq(a.user.id))
        .filter(C::CreatedAt.gt(since));
    if db.count(q).await? >= NEW_PER_DAY {
        return Err(bad("too_many_requests"));
    }
    let now = Utc::now().trunc_subsecs(3);
    let mut r = Request {
        id: 0,
        school_id: db.school_id(),
        client_id,
        raised_by: a.user.id,
        student_id: b.student_id,
        category: b.kind,
        message,
        status: RequestStatus::Waiting,
        created_at: now,
        updated_at: now,
    };
    r.id = db
        .insert(complaints::ActiveModel {
            id: NotSet,
            ..r.clone().into()
        })
        .await?;
    log(&a, "request_written", None, &r).await?;
    a.db.commit().await?;
    Ok(Json(Made { id: r.id }))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct FamilyReply {
    /// Up to 1000 letters
    message: String,
}

/// Write once more about my request. It waits for the school again, also when it was closed
#[utoipa::path(post, operation_id = "write_again", path = "/me/requests/{id}/replies", tag = "requests", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn write_again(
    a: Auth,
    Path(id): Path<u64>,
    Json(b): Json<FamilyReply>,
) -> Res<StatusCode> {
    let message = typed(&b.message, MESSAGE_MAX, "empty_message")?;
    my_request(&a, id).await?;
    let before = held(&a.db, id).await?;
    add_reply(&a.db, id, a.user.id, message, false).await?;
    let mut after = before.clone();
    after.status = RequestStatus::Waiting;
    after.updated_at = set_status(&a.db, id, after.status).await?;
    log(&a, "request_written_again", Some(&before), &after).await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Close my request: nothing more is needed
#[utoipa::path(put, operation_id = "close_my_request", path = "/me/requests/{id}/close", tag = "requests", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError)))]
pub async fn close_mine(a: Auth, Path(id): Path<u64>) -> Res<StatusCode> {
    my_request(&a, id).await?;
    let before = held(&a.db, id).await?;
    // Twice is no mistake
    if before.status == RequestStatus::Closed {
        return Ok(StatusCode::NO_CONTENT);
    }
    let mut after = before.clone();
    after.status = RequestStatus::Closed;
    after.updated_at = set_status(&a.db, id, after.status).await?;
    log(&a, "request_closed", Some(&before), &after).await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize, ToSchema)]
pub struct ReplyShown {
    /// Written by the school, not by the parent
    pub from_school: bool,
    pub message: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Serialize, ToSchema)]
pub struct MyRequest {
    pub id: u64,
    pub kind: RequestKind,
    /// The child, by `id`. Empty: about nobody alone
    pub student_id: Option<u64>,
    pub message: String,
    pub status: RequestStatus,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    /// The oldest first, without the notes of the office
    pub replies: Vec<ReplyShown>,
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct MyRequestsQuery {
    page: Option<u64>,
    size: Option<u64>,
}

/// What I wrote to the school, the newest first, with the answers
#[utoipa::path(get, operation_id = "my_requests", path = "/me/requests", tag = "requests", params(MyRequestsQuery),
    responses((status = 200, body = Page<MyRequest>)))]
pub async fn mine(a: Auth, Query(q): Query<MyRequestsQuery>) -> Res<Json<Page<MyRequest>>> {
    let db = &a.db;
    let children = students::Entity::find().filter(my_children(&a).await?);
    let children: Vec<u64> = db.all(children).await?.into_iter().map(|s| s.id).collect();
    let find = complaints::Entity::find()
        .filter(C::RaisedBy.eq(a.user.id))
        .filter(
            Condition::any()
                .add(C::StudentId.is_null())
                .add(C::StudentId.is_in(children)),
        )
        .order_by_desc(C::Id);
    let page: Page<Request> = db
        .page(find, q.page.unwrap_or(1), q.size.unwrap_or(25))
        .await?;
    let q = complaint_replies::Entity::find()
        .filter(Rp::ComplaintId.is_in(page.rows.iter().map(|r| r.id)))
        .filter(Rp::IsInternal.eq(false))
        .order_by_asc(Rp::Id);
    let replies = db.all(q).await?;
    let rows = page.rows.into_iter().map(|r| {
        let own = replies.iter().filter(|x| x.complaint_id == r.id);
        MyRequest {
            replies: own
                .map(|x| ReplyShown {
                    from_school: x.user_id != r.raised_by,
                    message: x.message.clone(),
                    created_at: x.created_at,
                })
                .collect(),
            id: r.id,
            kind: r.category,
            student_id: r.student_id,
            message: r.message,
            status: r.status,
            created_at: r.created_at,
            updated_at: r.updated_at,
        }
    });
    Ok(Json(Page {
        rows: rows.collect(),
        total: page.total,
    }))
}

// ── The office ──────────────────────────────────────────────────────────────

#[derive(Serialize, ToSchema)]
pub struct ParentRequestRow {
    pub id: u64,
    pub kind: RequestKind,
    pub status: RequestStatus,
    /// Empty: about nobody alone
    pub student: Option<DeskStudent>,
    /// The parent who wrote it
    pub written_by: String,
    /// The parent's login ID, such as P1001
    pub written_by_id: String,
    /// The first words of what the parent wrote
    pub message: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    /// Answers, notes and what the parent wrote again
    pub replies: u64,
}

#[derive(Serialize, ToSchema)]
pub struct ParentRequests {
    pub rows: Vec<ParentRequestRow>,
    pub total: u64,
    /// How many wait for the school, whatever is filtered
    pub waiting: u64,
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct RequestsQuery {
    /// Empty: all of them
    status: Option<RequestStatus>,
    kind: Option<RequestKind>,
    /// The student, by `id`
    student_id: Option<u64>,
    page: Option<u64>,
    size: Option<u64>,
}

/// So many letters of the message in the list.
const PREVIEW: usize = 140;

fn rows(
    all: Vec<Request>,
    students: &HashMap<u64, DeskStudent>,
    users: &HashMap<u64, users::Model>,
    replies: &HashMap<u64, u64>,
) -> Vec<ParentRequestRow> {
    let shown = all.into_iter().map(|r| {
        let by = users.get(&r.raised_by);
        ParentRequestRow {
            id: r.id,
            kind: r.category,
            status: r.status,
            student: r.student_id.and_then(|s| students.get(&s).cloned()),
            written_by: by.map(|u| u.name.clone()).unwrap_or_default(),
            written_by_id: by.map(|u| u.login_id.clone()).unwrap_or_default(),
            message: crate::notify::cut(&r.message, PREVIEW),
            created_at: r.created_at,
            updated_at: r.updated_at,
            replies: replies.get(&r.id).copied().unwrap_or_default(),
        }
    });
    shown.collect()
}

/// What parents wrote to the school, the newest first
#[utoipa::path(get, operation_id = "list_parent_requests", path = "/requests", tag = "requests", params(RequestsQuery),
    responses((status = 200, body = ParentRequests)))]
pub async fn list(a: Auth, Query(q): Query<RequestsQuery>) -> Res<Json<ParentRequests>> {
    let db = &a.db;
    let mut find = complaints::Entity::find();
    if let Some(status) = q.status {
        find = find.filter(C::Status.eq(status));
    }
    if let Some(kind) = q.kind {
        find = find.filter(C::Category.eq(kind));
    }
    if let Some(student) = q.student_id {
        find = find.filter(C::StudentId.eq(student));
    }
    let find = find.order_by_desc(C::Id);
    let page: Page<Request> = db
        .page(find, q.page.unwrap_or(1), q.size.unwrap_or(25))
        .await?;
    let waiting = complaints::Entity::find().filter(C::Status.eq(RequestStatus::Waiting));
    let waiting = db.count(waiting).await?;
    let ids: Vec<u64> = page.rows.iter().filter_map(|r| r.student_id).collect();
    let students = desk_students(db, &ids).await?;
    let users = names_of(db, page.rows.iter().map(|r| r.raised_by)).await?;
    let q = complaint_replies::Entity::find()
        .filter(Rp::ComplaintId.is_in(page.rows.iter().map(|r| r.id)));
    let mut replies = HashMap::new();
    for r in db.all(q).await? {
        *replies.entry(r.complaint_id).or_insert(0) += 1;
    }
    Ok(Json(ParentRequests {
        rows: rows(page.rows, &students, &users, &replies),
        total: page.total,
        waiting,
    }))
}

#[derive(Serialize, ToSchema)]
pub struct OfficeReply {
    /// Written by the parent, not by the school
    pub from_family: bool,
    /// A note of the office. Never shown to the family
    pub internal: bool,
    pub by: String,
    pub message: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Serialize, ToSchema)]
pub struct OneParentRequest {
    #[serde(flatten)]
    pub row: ParentRequestRow,
    /// All of it
    pub message: String,
    /// The oldest first, with the notes of the office
    pub replies: Vec<OfficeReply>,
}

/// One request with everything written about it
#[utoipa::path(get, operation_id = "one_parent_request", path = "/requests/{id}", tag = "requests", params(("id" = u64, Path)),
    responses((status = 200, body = OneParentRequest), (status = 404, body = ApiError)))]
pub async fn one(a: Auth, Path(id): Path<u64>) -> Res<Json<OneParentRequest>> {
    let db = &a.db;
    let q = complaints::Entity::find_by_id(id);
    let r = db.one(q).await?.ok_or(NOT_FOUND)?;
    let q = complaint_replies::Entity::find()
        .filter(Rp::ComplaintId.eq(id))
        .order_by_asc(Rp::Id);
    let replies = db.all(q).await?;
    let students = desk_students(db, &r.student_id.into_iter().collect::<Vec<_>>()).await?;
    let named = replies.iter().map(|x| x.user_id).chain([r.raised_by]);
    let users = names_of(db, named).await?;
    let message = r.message.clone();
    let count = HashMap::from([(r.id, replies.len() as u64)]);
    let raised_by = r.raised_by;
    let row = rows(vec![r], &students, &users, &count).remove(0);
    let replies = replies.into_iter().map(|x| OfficeReply {
        from_family: x.user_id == raised_by,
        internal: x.is_internal,
        by: users
            .get(&x.user_id)
            .map(|u| u.name.clone())
            .unwrap_or_default(),
        message: x.message,
        created_at: x.created_at,
    });
    Ok(Json(OneParentRequest {
        row,
        message,
        replies: replies.collect(),
    }))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RequestAnswer {
    /// Up to 1000 letters
    message: String,
    /// A note that stays in the office. The family never sees it and hears nothing of it
    #[serde(default)]
    internal: bool,
}

/// Answer a parent, or write a note for the office
///
/// An answer marks the request as answered, and the parent gets a message that there is one.
#[utoipa::path(post, operation_id = "answer_request", path = "/requests/{id}/replies", tag = "requests", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn answer(a: Auth, Path(id): Path<u64>, Json(b): Json<RequestAnswer>) -> Res<StatusCode> {
    let db = &a.db;
    let message = typed(&b.message, MESSAGE_MAX, "empty_message")?;
    let before = held(db, id).await?;
    if b.internal {
        add_reply(db, id, a.user.id, message, true).await?;
        log(&a, "request_noted", Some(&before), &before).await?;
        a.db.commit().await?;
        return Ok(StatusCode::NO_CONTENT);
    }
    let parent = before.raised_by;
    // A parent who is no longer one of the child does not hear about it
    let told = match before.student_id {
        None => true,
        Some(student) => {
            let parents = parents_of_each(db, &[student]).await?;
            parents.get(&student).is_some_and(|p| p.contains(&parent))
        }
    };
    let to: Vec<u64> = match told && parent != a.user.id {
        true => vec![parent],
        false => vec![],
    };
    share_users(db, to.iter().copied().chain([a.user.id])).await?;
    add_reply(db, id, a.user.id, message, false).await?;
    let mut after = before.clone();
    after.status = RequestStatus::Answered;
    after.updated_at = set_status(db, id, after.status).await?;
    if !to.is_empty() {
        let (title, body) = answer_text(before.category);
        let m = About {
            kind: ANSWERED,
            title,
            body,
            student: before.student_id,
            by: Some(a.user.id),
            to,
        };
        tell(db, vec![m]).await?;
    }
    log(&a, "request_answered", Some(&before), &after).await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum OfficeStatus {
    /// Nothing more is needed
    Closed,
    /// It waits for the school again
    Waiting,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SetRequestStatus {
    status: OfficeStatus,
}

/// Close a request, or open it again. The family hears nothing of it
#[utoipa::path(put, operation_id = "set_request_status", path = "/requests/{id}/status", tag = "requests", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError)))]
pub async fn set_request_status(
    a: Auth,
    Path(id): Path<u64>,
    Json(b): Json<SetRequestStatus>,
) -> Res<StatusCode> {
    let status = match b.status {
        OfficeStatus::Closed => RequestStatus::Closed,
        OfficeStatus::Waiting => RequestStatus::Waiting,
    };
    let before = held(&a.db, id).await?;
    if before.status == status {
        return Ok(StatusCode::NO_CONTENT);
    }
    let mut after = before.clone();
    after.status = status;
    after.updated_at = set_status(&a.db, id, status).await?;
    let action = match status {
        RequestStatus::Closed => "request_closed",
        _ => "request_opened",
    };
    log(&a, action, Some(&before), &after).await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
