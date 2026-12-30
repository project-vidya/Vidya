//! Leave of a student: a parent asks, the class teacher or the office answers, and the attendance knows
//! it by itself (docs/STUDENT_LEAVE.md). Whole days only, and how many days of school a leave has is
//! worked out each time and never stored. The reason can be about health: the parents and whoever sees
//! student leave read it. It goes into no message and not into the log, and the login of a student gets
//! neither the reason nor the note of the school.
//!
//! What is held, in this order: the year, the sections concerned by their number, the leave, the student,
//! the logins. Whoever moves a child, ends a status or says who a parent is holds the year alone.

use crate::{
    attendance::{absences, absent_to_leave, uuid},
    auth::{Auth, my_children, my_students, share_users},
    calendar::Calendar,
    codes::parents_of_each,
    db::{Page, SchoolDb, held_in_order},
    error::*,
    models::*,
    notify::{About, TITLE_MAX, cut_both, tell},
    people::current_year,
    rights::{Permission, Reach, Sections, everybody},
    setup::{Made, shared_year},
    staff_leave::note_of,
    superadmin::today_in_india,
    timetable::{SectionName, all_sections, section_named, version_of},
};
use attendance::Column as A;
use axum::{
    Json,
    extract::{Path, Query},
    http::StatusCode,
};
use chrono::{DateTime, NaiveDate, SubsecRound, TimeDelta, Utc};
use leave_requests::{Column as L, Model as Leave};
use sea_orm::{sea_query::Expr, *};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashMap, HashSet};
use student_enrollments::Column as En;
use students::Column as St;
use utoipa::{IntoParams, ToSchema};

/// So many days back a parent can still ask. The office enters any day of the year.
const DAYS_BACK: i64 = 7;
/// The longest leave a parent can ask for, by the calendar
const DAYS_MAX: i64 = 30;
/// Letters
const REASON_MAX: usize = 500;

// ── Who is on leave ─────────────────────────────────────────────────────────

/// Which of these students are on approved leave on this day. The one place that says so.
pub(crate) async fn on_leave(db: &SchoolDb, on: NaiveDate, students: &[u64]) -> Res<HashSet<u64>> {
    let q = leave_requests::Entity::find()
        .filter(L::StudentId.is_in(students.iter().copied()))
        .filter(L::Status.eq(LeaveStatus::Approved))
        .filter(L::FromDate.lte(on))
        .filter(L::ToDate.gte(on));
    Ok(db.all(q).await?.into_iter().map(|l| l.student_id).collect())
}

/// What still waits gets no answer any more: the student has left, or the year is over. Nobody has
/// cancelled it. Without a student: everything that waits in the school.
pub(crate) async fn close_waiting(db: &SchoolDb, student: Option<u64>) -> Res<()> {
    let now = Utc::now().trunc_subsecs(3);
    let mut q = leave_requests::Entity::update_many()
        .col_expr(L::Status, Expr::value(LeaveStatus::Cancelled))
        .col_expr(L::CancelledAt, Expr::value(now))
        .filter(L::Status.eq(LeaveStatus::Pending));
    if let Some(student) = student {
        q = q.filter(L::StudentId.eq(student));
    }
    db.update(q).await?;
    Ok(())
}

// ── Who may see and decide ──────────────────────────────────────────────────

/// Where somebody sees and decides student leave: only where they also see the students, and deciding
/// needs seeing.
pub(crate) struct LeaveRights {
    see: [Sections; 2],
    decide: Sections,
    /// Decides for the whole school, and so enters and cancels
    office: bool,
}

impl LeaveRights {
    pub(crate) async fn of(a: &Auth, year: u64) -> Res<Self> {
        use Permission::{DecideStudentLeave, SeeStudentLeave, SeeStudents};
        let see = [
            a.sections(SeeStudentLeave, year).await?,
            a.sections(SeeStudents, year).await?,
        ];
        // While the module is off nobody decides
        let decide = match a.looking_back {
            true => Sections::Only(vec![]),
            false => a.sections(DecideStudentLeave, year).await?,
        };
        let all = [DecideStudentLeave, SeeStudentLeave, SeeStudents];
        let office = !a.looking_back && all.iter().all(|p| a.rights.reach(*p) == Reach::School);
        Ok(Self {
            see,
            decide,
            office,
        })
    }

    pub(crate) fn see(&self, section: u64) -> bool {
        self.see.iter().all(|s| s.has(Some(section)))
    }

    fn decide(&self, section: u64) -> bool {
        self.see(section) && self.decide.has(Some(section))
    }
}

/// Those with an open login who may decide about the students of a section.
struct Deciders {
    all: Vec<u64>,
    class_teachers: Vec<u64>,
    /// For the whole school
    office: Vec<u64>,
}

impl Deciders {
    /// Without `but`.
    async fn of(db: &SchoolDb, year: u64, section: u64, but: u64) -> Res<Self> {
        use Permission::{DecideStudentLeave, SeeStudentLeave, SeeStudents};
        use teacher_assignments::Column as Ta;
        let q = teacher_assignments::Entity::find()
            .filter(Ta::AcademicYearId.eq(year))
            .filter(Ta::SectionId.eq(section));
        let named = db.all(q).await?;
        let q = teachers::Entity::find()
            .filter(teachers::Column::Id.is_in(named.iter().map(|n| n.teacher_id)));
        let user_of = db.all(q).await?.into_iter();
        let user_of: HashMap<u64, u64> = user_of.map(|t| (t.id, t.user_id)).collect();
        let taught: HashSet<u64> = user_of.values().copied().collect();
        let class = named.iter().filter(|n| n.subject_id.is_none());
        let class: HashSet<u64> = class
            .filter_map(|n| user_of.get(&n.teacher_id).copied())
            .collect();
        let mut may = everybody(db).await?;
        may.retain(|(id, roles, rights)| {
            let teacher = roles.contains(&Role::Teacher);
            let here = |p| match rights.reach(p) {
                Reach::School => true,
                Reach::Taught => teacher && taught.contains(id),
                Reach::Class => teacher && class.contains(id),
                Reach::None => false,
            };
            let needed = [DecideStudentLeave, SeeStudentLeave, SeeStudents];
            *id != but && needed.into_iter().all(here)
        });
        let q = users::Entity::find()
            .filter(users::Column::Id.is_in(may.iter().map(|m| m.0)))
            .filter(users::Column::IsActive.eq(true));
        let open: HashSet<u64> = db.all(q).await?.into_iter().map(|u| u.id).collect();
        may.retain(|m| open.contains(&m.0));
        let office = may
            .iter()
            .filter(|(_, _, rights)| rights.reach(DecideStudentLeave) == Reach::School);
        Ok(Self {
            office: office.map(|m| m.0).collect(),
            class_teachers: may
                .iter()
                .map(|m| m.0)
                .filter(|id| class.contains(id))
                .collect(),
            all: may.iter().map(|m| m.0).collect(),
        })
    }

    /// Whom to tell: the class teachers, and the office only when there is none. A parent of the student
    /// cannot answer while somebody else can, so is told only when there is nobody else.
    fn told(self, parents: &BTreeSet<u64>) -> Vec<u64> {
        for ids in [self.class_teachers, self.office] {
            let others = ids.into_iter().filter(|id| !parents.contains(id));
            let others: Vec<u64> = others.collect();
            if !others.is_empty() {
                return others;
            }
        }
        self.all
    }
}

/// Whom to tell about a leave of this student in this section, without `me`.
async fn asked_of(db: &SchoolDb, year: u64, section: u64, student: u64, me: u64) -> Res<Vec<u64>> {
    let mut parents = parents_of_each(db, &[student]).await?;
    let parents = parents.remove(&student).unwrap_or_default();
    let deciders = Deciders::of(db, year, section, me).await?;
    Ok(deciders.told(&parents))
}

/// Nobody answers for the own child while somebody else can. Alone it is allowed, and the log shows it.
async fn not_about_own_child(a: &Auth, year: u64, section: u64, student: u64) -> Res<()> {
    let parents = parents_of_each(&a.db, &[student]).await?;
    let mine = parents
        .get(&student)
        .is_some_and(|p| p.contains(&a.user.id));
    if mine
        && !Deciders::of(&a.db, year, section, a.user.id)
            .await?
            .all
            .is_empty()
    {
        return Err(bad("not_yourself"));
    }
    Ok(())
}

// ── The student and the days ────────────────────────────────────────────────

/// A student as they stand in a year.
struct Child {
    student: students::Model,
    enrolled: student_enrollments::Model,
}

/// Those of these students who have a class in this year, also those who have left.
async fn children(db: &SchoolDb, year: u64, ids: &[u64]) -> Res<HashMap<u64, Child>> {
    let q = student_enrollments::Entity::find()
        .filter(En::AcademicYearId.eq(year))
        .filter(En::StudentId.is_in(ids.iter().copied()));
    let enrolled = db.all(q).await?;
    let q = students::Entity::find().filter(St::Id.is_in(enrolled.iter().map(|e| e.student_id)));
    let all = db.all(q).await?.into_iter();
    let mut all: HashMap<u64, students::Model> = all.map(|s| (s.id, s)).collect();
    let both = enrolled.into_iter().filter_map(|enrolled| {
        let student = all.remove(&enrolled.student_id)?;
        Some((student.id, Child { student, enrolled }))
    });
    Ok(both.collect())
}

/// The one place that counts the days of a leave: those on which the class has school, and those on
/// which the student was marked all the same.
fn school_days(
    (from, to): (NaiveDate, NaiveDate),
    closed: impl Fn(NaiveDate) -> bool,
    marked: impl Fn(NaiveDate) -> bool,
) -> u32 {
    let days = from.iter_days().take_while(|day| *day <= to);
    days.filter(|day| !closed(*day) || marked(*day)).count() as u32
}

/// The days of each of these leaves, in their order.
async fn days_of(db: &SchoolDb, leaves: &[Leave], children: &HashMap<u64, Child>) -> Res<Vec<u32>> {
    let from = leaves.iter().map(|l| l.from_date).min();
    let to = leaves.iter().map(|l| l.to_date).max();
    let (Some(from), Some(to)) = (from, to) else {
        return Ok(vec![]);
    };
    let calendar = Calendar::load(db, from, to).await?;
    let q = attendance::Entity::find()
        .filter(A::EnrollmentId.is_in(children.values().map(|c| c.enrolled.id)))
        .filter(A::OnDate.between(from, to));
    let marks = db.all(q).await?.into_iter();
    let marked: HashSet<(u64, NaiveDate)> = marks.map(|m| (m.enrollment_id, m.on_date)).collect();
    let days = leaves.iter().map(|l| {
        // Without a class there is no calendar to ask
        children.get(&l.student_id).map_or(0, |c| {
            school_days(
                (l.from_date, l.to_date),
                |day| calendar.closed(day, Some(c.enrolled.class_id)).is_some(),
                |day| marked.contains(&(c.enrolled.id, day)),
            )
        })
    });
    Ok(days.collect())
}

/// The sections concerned by a leave: the one of the student now, and those where the student is marked
/// on one of its days.
async fn concerned(db: &SchoolDb, child: &Child, from: NaiveDate, to: NaiveDate) -> Res<Vec<u64>> {
    let q = attendance::Entity::find()
        .filter(A::EnrollmentId.eq(child.enrolled.id))
        .filter(A::OnDate.between(from, to));
    let marks = db.all(q).await?.into_iter();
    let mut all: BTreeSet<u64> = marks.map(|m| m.section_id).collect();
    all.insert(child.enrolled.section_id);
    Ok(all.into_iter().collect())
}

/// Holds these sections, as whoever marks their attendance does, so that the two take turns.
async fn held_sections(db: &SchoolDb, ids: &[u64]) -> Res<Vec<sections::Model>> {
    let q = sections::Entity::find()
        .filter(sections::Column::Id.is_in(ids.iter().copied()))
        .order_by_asc(sections::Column::Id)
        .lock_exclusive();
    Ok(db.all(held_in_order(q)).await?)
}

async fn held_leave(db: &SchoolDb, id: u64) -> Res<Leave> {
    let q = leave_requests::Entity::find_by_id(id).lock_exclusive();
    db.one(q).await?.ok_or(NOT_FOUND)
}

/// Before the first row that names the student. Shared, because nothing of the student changes.
async fn held_student(db: &SchoolDb, id: u64) -> Res<()> {
    let q = students::Entity::find_by_id(id).lock_shared();
    db.one(q).await?.ok_or(NOT_FOUND)?;
    Ok(())
}

/// A leave of this year and its student. Nothing for any other.
async fn found(
    db: &SchoolDb,
    year: &academic_years::Model,
    id: u64,
) -> Res<(Leave, HashMap<u64, Child>)> {
    let q = leave_requests::Entity::find_by_id(id);
    let leave = db.one(q).await?;
    let leave = leave.filter(|l| (year.starts_on..=year.ends_on).contains(&l.from_date));
    let leave = leave.ok_or(NOT_FOUND)?;
    let children = children(db, year.id, &[leave.student_id]).await?;
    Ok((leave, children))
}

/// The logins of the parents, without the one who is doing it.
async fn parents_but(db: &SchoolDb, student: u64, me: u64) -> Res<Vec<u64>> {
    let mut all = parents_of_each(db, &[student]).await?;
    let all = all.remove(&student).unwrap_or_default();
    Ok(all.into_iter().filter(|id| *id != me).collect())
}

// ── What is said about it ───────────────────────────────────────────────────

/// Such as "05/01/2027 से 07/01/2027 तक" and "from 05/01/2027 to 07/01/2027".
fn when((from, to): (NaiveDate, NaiveDate)) -> (String, String) {
    let day = |d: NaiveDate| d.format("%d/%m/%Y").to_string();
    let (first, last) = (day(from), day(to));
    match from == to {
        true => (first, format!("on {last}")),
        false => (
            format!("{first} से {last} तक"),
            format!("from {first} to {last}"),
        ),
    }
}

/// The name in English and in Hindi letters, for both halves of a message.
fn names(student: &students::Model) -> (&str, &str) {
    let hindi = student.name_hi.as_deref();
    (&student.name, hindi.unwrap_or(&student.name))
}

fn title((english, hindi): (&str, &str), (name, name_hi): (&str, &str)) -> String {
    let fixed = format!("{english}:  / {hindi}: ").chars().count();
    let (first, second) = cut_both(name, name_hi, TITLE_MAX - fixed);
    format!("{english}: {first} / {hindi}: {second}")
}

/// To those who decide. Never the reason: a phone shows it to anybody near.
fn request_text(
    student: (&str, &str),
    dates: (NaiveDate, NaiveDate),
    days: u32,
) -> (String, String) {
    let (name, name_hi) = student;
    let (when_hi, when) = when(dates);
    let body = format!(
        "{name_hi} के लिए {when_hi} की छुट्टी माँगी गई है। स्कूल के दिन: {days}। \
         “छात्रों की छुट्टी” में देखकर उत्तर दें।\n\n\
         Leave is asked for {name} {when}. School days: {days}. \
         Please answer it under “Student leave”."
    );
    (title(("Leave request", "छुट्टी की अर्ज़ी"), student), body)
}

/// What the school has done with a leave.
#[derive(Clone, Copy, Debug)]
enum Said {
    Approved,
    Refused,
    Cancelled,
    Entered,
}

/// To the parents, with what the school wrote.
fn answer_text(
    student: (&str, &str),
    dates: (NaiveDate, NaiveDate),
    said: Said,
    note: Option<&str>,
) -> (String, String) {
    let (name, name_hi) = student;
    let (when_hi, when) = when(dates);
    let (words, hindi, english) = match said {
        Said::Approved => (
            ("Leave approved", "छुट्टी मंज़ूर"),
            format!("{name_hi} की {when_hi} की छुट्टी मंज़ूर हो गई है।"),
            format!("The leave of {name} {when} is approved."),
        ),
        Said::Refused => (
            ("Leave not approved", "छुट्टी मंज़ूर नहीं"),
            format!("{name_hi} की {when_hi} की छुट्टी मंज़ूर नहीं हुई।"),
            format!("The leave of {name} {when} is not approved."),
        ),
        Said::Cancelled => (
            ("Leave cancelled", "छुट्टी रद्द"),
            format!("स्कूल ने {name_hi} की {when_hi} की छुट्टी रद्द कर दी है।"),
            format!("The school has cancelled the leave of {name} {when}."),
        ),
        Said::Entered => (
            ("Leave entered", "छुट्टी दर्ज"),
            format!("स्कूल ने {name_hi} की {when_hi} की छुट्टी दर्ज की है।"),
            format!("The school has entered leave for {name} {when}."),
        ),
    };
    let mut body = format!("{hindi}\n\n{english}");
    // Once for both halves, so that the longest one still fits
    if let Some(note) = note {
        body += &format!("\n\nस्कूल ने लिखा है / The school wrote: “{note}”");
    }
    (title(words, student), body)
}

/// To those who decide, when a parent takes back approved leave.
fn taken_back_text(student: (&str, &str), dates: (NaiveDate, NaiveDate)) -> (String, String) {
    let (name, name_hi) = student;
    let (when_hi, when) = when(dates);
    let body = format!(
        "{name_hi} की {when_hi} की मंज़ूर छुट्टी वापस ले ली गई है।\n\n\
         The approved leave of {name} {when} has been taken back."
    );
    (title(("Leave taken back", "छुट्टी वापस ली"), student), body)
}

/// The kinds of these messages. The app leads to a page by them.
const REQUEST: &str = "student_leave_request";
const ANSWER: &str = "student_leave_answer";
const TAKEN_BACK: &str = "student_leave_taken_back";

/// Sends it, when there is somebody to send it to. It is about the student, so a parent who is
/// separated from the student loses it.
async fn say(
    a: &Auth,
    kind: &'static str,
    (title, body): (String, String),
    student: u64,
    to: Vec<u64>,
) -> Res<()> {
    if to.is_empty() {
        return Ok(());
    }
    let message = About {
        kind,
        title,
        body,
        student: Some(student),
        by: Some(a.user.id),
        to,
    };
    tell(&a.db, vec![message]).await
}

/// For the log: who, which student, which days and what became of it. Never the reason or a note.
fn logged(student: &students::Model, section: &SectionName, leave: &Leave) -> Value {
    json!({ "student_id": student.admission_no, "name": student.name, "class": section.class_name,
        "section": section.section_name, "from_date": leave.from_date, "to_date": leave.to_date,
        "status": leave.status })
}

/// The names of what is done to a leave, in the log.
const ASKED: &str = "student_leave_asked";
const ENTERED: &str = "student_leave_entered";
const DECIDED: &str = "student_leave_decided";
const CANCELLED: &str = "student_leave_cancelled";

/// Writes it into the log: the leave as it was, when there was one, and as it is now.
async fn log(
    a: &Auth,
    action: &str,
    child: &Child,
    before: Option<&Leave>,
    after: &Leave,
) -> Res<()> {
    let section = section_named(&a.db, child.enrolled.section_id).await?;
    let before = before.map(|l| logged(&child.student, &section, l));
    let id = Some(after.id);
    let after = Some(logged(&child.student, &section, after));
    a.db.audit(&a.actor, action, "student_leave", id, before, after)
        .await?;
    Ok(())
}

// ── Asking ──────────────────────────────────────────────────────────────────

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AskStudentLeave {
    /// A UUID made for this request. The same one again changes nothing
    client_id: String,
    /// The student, by `id`
    student_id: u64,
    from_date: NaiveDate,
    /// The same day for one day only. Both in the current school year
    to_date: NaiveDate,
    /// Up to 500 letters
    reason: String,
}

/// The number of the request that was sent with this ID before, by the same person for the same days.
/// Any other use of the ID is refused.
async fn sent_before(
    db: &SchoolDb,
    client_id: &str,
    me: u64,
    b: &AskStudentLeave,
) -> Res<Option<u64>> {
    let q = leave_requests::Entity::find().filter(L::ClientId.eq(client_id));
    let Some(l) = db.one(q).await? else {
        return Ok(None);
    };
    let before = (l.requested_by, l.student_id, l.from_date, l.to_date);
    let same = before == (me, b.student_id, b.from_date, b.to_date) && l.reason == b.reason.trim();
    match same {
        true => Ok(Some(l.id)),
        false => Err(err(StatusCode::CONFLICT, "already_exists")),
    }
}

/// The new leave, waiting for an answer and not stored yet.
fn draft(a: &Auth, client_id: String, child: &Child, b: &AskStudentLeave) -> Leave {
    Leave {
        id: 0,
        school_id: child.student.school_id,
        client_id,
        student_id: child.student.id,
        from_date: b.from_date,
        to_date: b.to_date,
        reason: b.reason.trim().into(),
        status: LeaveStatus::Pending,
        requested_by: a.user.id,
        created_at: Utc::now().trunc_subsecs(3),
        decided_by: None,
        decided_at: None,
        decision_note: None,
        cancelled_by: None,
        cancelled_at: None,
        cancel_note: None,
    }
}

/// The rules for a new leave, and its days. `from_app`: a parent asks, who has less room than the office.
async fn check(
    db: &SchoolDb,
    year: &academic_years::Model,
    children: &HashMap<u64, Child>,
    leave: &Leave,
    from_app: bool,
) -> Res<u32> {
    if !(1..=REASON_MAX).contains(&leave.reason.chars().count()) {
        return Err(bad("leave_reason_needed"));
    }
    let (from, to) = (leave.from_date, leave.to_date);
    if to < from {
        return Err(bad("dates_wrong"));
    }
    if from < year.starts_on || to > year.ends_on {
        return Err(bad("day_outside_year"));
    }
    if from_app && from < today_in_india() - TimeDelta::days(DAYS_BACK) {
        return Err(bad("student_leave_too_old"));
    }
    if from_app && (to - from).num_days() >= DAYS_MAX {
        return Err(bad("student_leave_too_long"));
    }
    let child = children.get(&leave.student_id).ok_or(NOT_FOUND)?;
    if child.student.status != "ACTIVE" {
        return Err(NOT_FOUND);
    }
    let q = leave_requests::Entity::find()
        .filter(L::StudentId.eq(leave.student_id))
        .filter(L::Status.is_in([LeaveStatus::Pending, LeaveStatus::Approved]))
        .filter(L::FromDate.lte(to))
        .filter(L::ToDate.gte(from));
    if db.count(q).await? > 0 {
        return Err(bad("leave_overlaps"));
    }
    let days = days_of(db, std::slice::from_ref(leave), children).await?;
    match days.first().copied().unwrap_or_default() {
        0 => Err(bad("student_leave_no_days")),
        n => Ok(n),
    }
}

fn new_row(leave: Leave) -> leave_requests::ActiveModel {
    leave_requests::ActiveModel {
        id: NotSet,
        ..leave.into()
    }
}

/// Ask for leave of a child
///
/// The class teacher gets a message, without the reason, and the office when there is none.
#[utoipa::path(post, operation_id = "ask_student_leave", path = "/me/student-leaves", tag = "student leave",
    responses((status = 200, body = Made), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn ask(a: Auth, Json(b): Json<AskStudentLeave>) -> Res<Json<Made>> {
    let db = &a.db;
    let me = a.user.id;
    let client_id = uuid(&b.client_id)?;
    let year = shared_year(db).await?;
    let linked = students::Entity::find_by_id(b.student_id).filter(my_children(&a).await?);
    db.one(linked).await?.ok_or(NOT_FOUND)?;
    let all = children(db, year.id, &[b.student_id]).await?;
    let child = all.get(&b.student_id).ok_or(NOT_FOUND)?;
    let section = child.enrolled.section_id;
    held_sections(db, &[section]).await?;
    // Before the rules: what was asked is asked, also when a week has passed since
    if let Some(id) = sent_before(db, &client_id, me, &b).await? {
        return Ok(Json(Made { id }));
    }
    let mut leave = draft(&a, client_id, child, &b);
    let days = check(db, &year, &all, &leave, true).await?;
    let to = asked_of(db, year.id, section, b.student_id, me).await?;
    held_student(db, b.student_id).await?;
    share_users(db, to.iter().copied().chain([me])).await?;
    leave.id = db.insert(new_row(leave.clone())).await?;
    let text = request_text(
        names(&child.student),
        (leave.from_date, leave.to_date),
        days,
    );
    say(&a, REQUEST, text, b.student_id, to).await?;
    log(&a, ASKED, child, None, &leave).await?;
    a.db.commit().await?;
    Ok(Json(Made { id: leave.id }))
}

/// Enter leave for a student, such as for a family without the app. It is approved at once, and the
/// parents get a message
///
/// Only who decides for the whole school.
#[utoipa::path(post, operation_id = "enter_student_leave", path = "/student-leaves", tag = "student leave",
    responses((status = 200, body = Made), (status = 403, body = ApiError), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn enter(a: Auth, Json(b): Json<AskStudentLeave>) -> Res<Json<Made>> {
    let db = &a.db;
    let me = a.user.id;
    let client_id = uuid(&b.client_id)?;
    let year = shared_year(db).await?;
    if !LeaveRights::of(&a, year.id).await?.office {
        return Err(FORBIDDEN);
    }
    let all = children(db, year.id, &[b.student_id]).await?;
    let child = all.get(&b.student_id).ok_or(NOT_FOUND)?;
    let ids = concerned(db, child, b.from_date, b.to_date).await?;
    let held = held_sections(db, &ids).await?;
    if let Some(id) = sent_before(db, &client_id, me, &b).await? {
        return Ok(Json(Made { id }));
    }
    not_about_own_child(&a, year.id, child.enrolled.section_id, b.student_id).await?;
    let mut leave = draft(&a, client_id, child, &b);
    leave.status = LeaveStatus::Approved;
    leave.decided_by = Some(me);
    leave.decided_at = Some(leave.created_at);
    check(db, &year, &all, &leave, false).await?;
    let dates = (leave.from_date, leave.to_date);
    let parents = parents_but(db, b.student_id, me).await?;
    let absent = absences(db, child.enrolled.id, dates.0, dates.1).await?;
    held_student(db, b.student_id).await?;
    let markers = absent.iter().filter_map(|x| x.marked_by());
    share_users(db, parents.iter().copied().chain(markers).chain([me])).await?;
    leave.id = db.insert(new_row(leave.clone())).await?;
    absent_to_leave(&a, &year, &held, b.student_id, absent).await?;
    let text = answer_text(names(&child.student), dates, Said::Entered, None);
    say(&a, ANSWER, text, b.student_id, parents).await?;
    log(&a, ENTERED, child, None, &leave).await?;
    a.db.commit().await?;
    Ok(Json(Made { id: leave.id }))
}

// ── Deciding and cancelling ─────────────────────────────────────────────────

/// Stands for what was looked at.
fn version(leave: &Leave) -> String {
    version_of(&(leave.id, leave.status, leave.decided_at, leave.cancelled_at))
}

fn changed_meanwhile() -> ApiError {
    err(StatusCode::CONFLICT, "leave_changed")
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct StudentLeaveAnswer {
    approve: bool,
    /// Up to 300 letters, for the parents. Needed for a no
    note: Option<String>,
    /// `version` of what was looked at. 409 `leave_changed` when it is not the newest
    version: String,
}

/// Approve or refuse a leave. The parents get a message
///
/// On days that are marked already, "absent" becomes "on leave".
#[utoipa::path(put, operation_id = "decide_student_leave", path = "/student-leaves/{id}/decision", tag = "student leave", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn decide(
    a: Auth,
    Path(id): Path<u64>,
    Json(b): Json<StudentLeaveAnswer>,
) -> Res<StatusCode> {
    let db = &a.db;
    let me = a.user.id;
    let year = shared_year(db).await?;
    let rights = LeaveRights::of(&a, year.id).await?;
    let (seen, all) = found(db, &year, id).await?;
    let child = all.get(&seen.student_id).ok_or(NOT_FOUND)?;
    let section = child.enrolled.section_id;
    if !rights.decide(section) {
        return Err(NOT_FOUND);
    }
    let ids = concerned(db, child, seen.from_date, seen.to_date).await?;
    let held = held_sections(db, &ids).await?;
    let leave = held_leave(db, id).await?;
    if leave.status != LeaveStatus::Pending || version(&leave) != b.version {
        return Err(changed_meanwhile());
    }
    let student = leave.student_id;
    not_about_own_child(&a, year.id, section, student).await?;
    let note = note_of(b.note, !b.approve)?;
    let mut after = leave.clone();
    after.status = match b.approve {
        true => LeaveStatus::Approved,
        false => LeaveStatus::Refused,
    };
    after.decided_by = Some(me);
    after.decided_at = Some(Utc::now().trunc_subsecs(3));
    after.decision_note = note;
    let dates = (leave.from_date, leave.to_date);
    let parents = parents_but(db, student, me).await?;
    let absent = match b.approve {
        true => absences(db, child.enrolled.id, dates.0, dates.1).await?,
        false => vec![],
    };
    held_student(db, student).await?;
    let markers = absent.iter().filter_map(|x| x.marked_by());
    share_users(db, parents.iter().copied().chain(markers).chain([me])).await?;
    let q = leave_requests::Entity::update_many()
        .col_expr(L::Status, Expr::value(after.status))
        .col_expr(L::DecidedBy, Expr::value(after.decided_by))
        .col_expr(L::DecidedAt, Expr::value(after.decided_at))
        .col_expr(L::DecisionNote, Expr::value(after.decision_note.clone()))
        .filter(L::Id.eq(id));
    db.update(q).await?;
    absent_to_leave(&a, &year, &held, student, absent).await?;
    let said = match b.approve {
        true => Said::Approved,
        false => Said::Refused,
    };
    let note = after.decision_note.as_deref();
    let text = answer_text(names(&child.student), dates, said, note);
    say(&a, ANSWER, text, student, parents).await?;
    log(&a, DECIDED, child, Some(&leave), &after).await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Writes that the person has cancelled it. The leave as it is now.
async fn cancelled(a: &Auth, leave: &Leave, note: Option<String>) -> Res<Leave> {
    let mut after = leave.clone();
    after.status = LeaveStatus::Cancelled;
    after.cancelled_by = Some(a.user.id);
    after.cancelled_at = Some(Utc::now().trunc_subsecs(3));
    after.cancel_note = note;
    let q = leave_requests::Entity::update_many()
        .col_expr(L::Status, Expr::value(after.status))
        .col_expr(L::CancelledBy, Expr::value(after.cancelled_by))
        .col_expr(L::CancelledAt, Expr::value(after.cancelled_at))
        .col_expr(L::CancelNote, Expr::value(after.cancel_note.clone()))
        .filter(L::Id.eq(leave.id));
    a.db.update(q).await?;
    Ok(after)
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct StudentLeaveCancel {
    /// Up to 300 letters, for the parents
    reason: String,
    /// `version` of what was looked at. 409 `leave_changed` when it is not the newest
    version: String,
}

/// Cancel approved leave, also one that has begun. The parents get a message. Marks stay as they are
///
/// Only who decides for the whole school.
#[utoipa::path(put, operation_id = "cancel_student_leave", path = "/student-leaves/{id}/cancel", tag = "student leave", params(("id" = u64, Path)),
    responses((status = 204), (status = 403, body = ApiError), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn cancel(
    a: Auth,
    Path(id): Path<u64>,
    Json(b): Json<StudentLeaveCancel>,
) -> Res<StatusCode> {
    let db = &a.db;
    let me = a.user.id;
    let note = note_of(Some(b.reason), true)?;
    let year = shared_year(db).await?;
    if !LeaveRights::of(&a, year.id).await?.office {
        return Err(FORBIDDEN);
    }
    let (seen, all) = found(db, &year, id).await?;
    let child = all.get(&seen.student_id).ok_or(NOT_FOUND)?;
    let section = child.enrolled.section_id;
    held_sections(db, &[section]).await?;
    let leave = held_leave(db, id).await?;
    if leave.status != LeaveStatus::Approved || version(&leave) != b.version {
        return Err(changed_meanwhile());
    }
    let student = leave.student_id;
    not_about_own_child(&a, year.id, section, student).await?;
    let parents = parents_but(db, student, me).await?;
    held_student(db, student).await?;
    share_users(db, parents.iter().copied().chain([me])).await?;
    let after = cancelled(&a, &leave, note).await?;
    let dates = (leave.from_date, leave.to_date);
    let note = after.cancel_note.as_deref();
    let text = answer_text(names(&child.student), dates, Said::Cancelled, note);
    say(&a, ANSWER, text, student, parents).await?;
    log(&a, CANCELLED, child, Some(&leave), &after).await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// A parent can take it back: while it waits, and approved leave until the day before it begins.
fn may_take_back(leave: &Leave, today: NaiveDate) -> bool {
    match leave.status {
        LeaveStatus::Pending => true,
        LeaveStatus::Approved => leave.from_date > today,
        LeaveStatus::Refused | LeaveStatus::Cancelled => false,
    }
}

/// Take back the leave of my child, as long as it waits or has not begun
#[utoipa::path(put, operation_id = "take_back_student_leave", path = "/me/student-leaves/{id}/cancel", tag = "student leave", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn take_back(a: Auth, Path(id): Path<u64>) -> Res<StatusCode> {
    let db = &a.db;
    let me = a.user.id;
    let year = shared_year(db).await?;
    let q = leave_requests::Entity::find_by_id(id);
    let student = db.one(q).await?.ok_or(NOT_FOUND)?.student_id;
    let linked = students::Entity::find_by_id(student).filter(my_children(&a).await?);
    db.one(linked).await?.ok_or(NOT_FOUND)?;
    let all = children(db, year.id, &[student]).await?;
    let child = all.get(&student).ok_or(NOT_FOUND)?;
    let section = child.enrolled.section_id;
    held_sections(db, &[section]).await?;
    let leave = held_leave(db, id).await?;
    match leave.status {
        // Twice is no mistake
        LeaveStatus::Cancelled => return Ok(StatusCode::NO_CONTENT),
        LeaveStatus::Refused => return Err(changed_meanwhile()),
        _ if !may_take_back(&leave, today_in_india()) => return Err(bad("leave_started")),
        _ => {}
    }
    // Those who have said yes hear that it is off
    let to = match leave.status {
        LeaveStatus::Approved => asked_of(db, year.id, section, student, me).await?,
        _ => vec![],
    };
    held_student(db, student).await?;
    share_users(db, to.iter().copied().chain([me])).await?;
    let after = cancelled(&a, &leave, None).await?;
    let text = taken_back_text(names(&child.student), (leave.from_date, leave.to_date));
    say(&a, TAKEN_BACK, text, student, to).await?;
    log(&a, CANCELLED, child, Some(&leave), &after).await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// ── Looking ─────────────────────────────────────────────────────────────────

/// What the school wrote last: with its answer, or when it cancelled.
fn note_shown(leave: &Leave) -> Option<String> {
    match leave.status {
        LeaveStatus::Cancelled => leave.cancel_note.clone(),
        _ => leave.decision_note.clone(),
    }
}

#[derive(Serialize, ToSchema)]
pub struct FamilyLeave {
    pub id: u64,
    /// The student, by `id`
    pub student_id: u64,
    pub from_date: NaiveDate,
    pub to_date: NaiveDate,
    /// Days of school in it, as the calendar is now
    pub days: u32,
    pub status: LeaveStatus,
    /// Empty for the login of a student
    pub reason: String,
    /// What the school wrote with its answer. Empty for the login of a student: it can say the reason
    pub note: Option<String>,
    pub asked_by_me: bool,
    pub may_take_back: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Serialize, ToSchema)]
pub struct ChildLeaves {
    pub id: u64,
    pub name: String,
    pub name_hi: Option<String>,
    /// False for the login of a student, and for a child who has left
    pub may_ask: bool,
    /// Those of the current school year, the newest first
    pub leaves: Vec<FamilyLeave>,
}

#[derive(Serialize, ToSchema)]
pub struct MyStudentLeaves {
    /// In India
    pub today: NaiveDate,
    /// The first day a parent can ask for
    pub first_day: NaiveDate,
    /// The last day of the school year
    pub last_day: NaiveDate,
    pub children: Vec<ChildLeaves>,
}

/// The leave of my children. For a student: the own leave, without the reason and the note
#[utoipa::path(get, operation_id = "my_student_leaves", path = "/me/student-leaves", tag = "student leave",
    responses((status = 200, body = MyStudentLeaves)))]
pub async fn mine(a: Auth) -> Res<Json<MyStudentLeaves>> {
    let db = &a.db;
    let year = current_year(db).await?;
    let today = today_in_india();
    let is_student = a.roles.contains(&Role::Student);
    let is_parent = a.roles.contains(&Role::Parent);
    let q = students::Entity::find()
        .filter(my_students(&a).await?)
        .order_by_asc(St::Id);
    let own = db.all(q).await?;
    let ids: Vec<u64> = own.iter().map(|s| s.id).collect();
    let enrolled = children(db, year.id, &ids).await?;
    let q = leave_requests::Entity::find()
        .filter(L::StudentId.is_in(ids))
        .filter(L::FromDate.between(year.starts_on, year.ends_on))
        .order_by_desc(L::Id);
    let leaves = db.all(q).await?;
    let days = days_of(db, &leaves, &enrolled).await?;
    let shown = |l: &Leave, days: u32| FamilyLeave {
        id: l.id,
        student_id: l.student_id,
        from_date: l.from_date,
        to_date: l.to_date,
        days,
        status: l.status,
        reason: match is_student {
            true => String::new(),
            false => l.reason.clone(),
        },
        note: note_shown(l).filter(|_| !is_student),
        asked_by_me: l.requested_by == a.user.id,
        may_take_back: is_parent && may_take_back(l, today),
        created_at: l.created_at,
    };
    let children = own.into_iter().map(|s| {
        let of_child = leaves.iter().zip(&days);
        let of_child = of_child.filter(|(l, _)| l.student_id == s.id);
        ChildLeaves {
            may_ask: is_parent && s.status == "ACTIVE" && enrolled.contains_key(&s.id),
            leaves: of_child.map(|(l, days)| shown(l, *days)).collect(),
            id: s.id,
            name: s.name,
            name_hi: s.name_hi,
        }
    });
    let first = today - TimeDelta::days(DAYS_BACK);
    Ok(Json(MyStudentLeaves {
        today,
        first_day: std::cmp::Ord::max(first, year.starts_on),
        last_day: year.ends_on,
        children: children.collect(),
    }))
}

#[derive(Serialize, ToSchema)]
pub struct StudentLeaveRow {
    pub id: u64,
    /// The student, by `id`
    pub student_id: u64,
    /// The student ID of the school
    pub admission_no: String,
    pub name: String,
    pub name_hi: Option<String>,
    pub roll_no: Option<u16>,
    /// Where the student is now
    pub section_id: u64,
    pub class_name: String,
    pub section_name: String,
    pub from_date: NaiveDate,
    pub to_date: NaiveDate,
    /// Days of school in it, as the calendar is now
    pub days: u32,
    pub status: LeaveStatus,
    pub reason: String,
    /// What the school wrote with its answer
    pub note: Option<String>,
    pub asked_by: String,
    /// Who approved, refused or cancelled it. Empty also when the server closed it
    pub answered_by: Option<String>,
    pub created_at: DateTime<Utc>,
    /// To send back with the answer
    pub version: String,
    pub may_decide: bool,
}

#[derive(Serialize, ToSchema)]
pub struct StudentLeaves {
    pub rows: Vec<StudentLeaveRow>,
    pub total: u64,
    /// How many wait for an answer that this person can give, whatever is filtered
    pub waiting: u64,
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct StudentLeavesQuery {
    /// Empty: all of them
    status: Option<LeaveStatus>,
    section_id: Option<u64>,
    /// The student, by `id`
    student_id: Option<u64>,
    page: Option<u64>,
    size: Option<u64>,
}

/// The students of whom this person may not decide, because they are the own ones and somebody else can.
async fn own_to_others(a: &Auth, year: u64) -> Res<HashSet<u64>> {
    let mut all = HashSet::new();
    if !a.roles.contains(&Role::Parent) {
        return Ok(all);
    }
    let q = students::Entity::find().filter(my_children(a).await?);
    let ids: Vec<u64> = a.db.all(q).await?.into_iter().map(|s| s.id).collect();
    for (id, child) in children(&a.db, year, &ids).await? {
        let section = child.enrolled.section_id;
        let others = Deciders::of(&a.db, year, section, a.user.id).await?;
        if !others.all.is_empty() {
            all.insert(id);
        }
    }
    Ok(all)
}

/// Leave of the students in the current year, the newest request first
///
/// Of the sections this person may see, by where the student is now.
#[utoipa::path(get, operation_id = "list_student_leaves", path = "/student-leaves", tag = "student leave", params(StudentLeavesQuery),
    responses((status = 200, body = StudentLeaves)))]
pub async fn list(a: Auth, Query(q): Query<StudentLeavesQuery>) -> Res<Json<StudentLeaves>> {
    let db = &a.db;
    let year = current_year(db).await?;
    let rights = LeaveRights::of(&a, year.id).await?;
    let sections = all_sections(db).await?;
    let ids = || sections.iter().map(|s| s.section_id);
    // The leave of this year of the students who are in these sections
    let of_year = |within: Vec<u64>| {
        let enrolled = student_enrollments::Entity::find()
            .filter(En::SchoolId.eq(db.school_id()))
            .filter(En::AcademicYearId.eq(year.id))
            .filter(En::SectionId.is_in(within))
            .select_only()
            .column(En::StudentId);
        leave_requests::Entity::find()
            .filter(L::FromDate.between(year.starts_on, year.ends_on))
            .filter(L::StudentId.in_subquery(enrolled.into_query()))
    };
    let wanted = |s: &u64| rights.see(*s) && q.section_id.is_none_or(|id| id == *s);
    let mut find = of_year(ids().filter(wanted).collect());
    if let Some(status) = q.status {
        find = find.filter(L::Status.eq(status));
    }
    if let Some(student) = q.student_id {
        find = find.filter(L::StudentId.eq(student));
    }
    let find = find.order_by_desc(L::Id);
    let page: Page<Leave> = db
        .page(find, q.page.unwrap_or(1), q.size.unwrap_or(25))
        .await?;

    let decides: Vec<u64> = ids().filter(|s| rights.decide(*s)).collect();
    let mut barred = HashSet::new();
    let mut waiting = vec![];
    if !decides.is_empty() {
        barred = own_to_others(&a, year.id).await?;
        let pending = of_year(decides).filter(L::Status.eq(LeaveStatus::Pending));
        waiting = db.all(pending).await?;
        waiting.retain(|l| !barred.contains(&l.student_id));
    }

    let students: Vec<u64> = page.rows.iter().map(|l| l.student_id).collect();
    let children = children(db, year.id, &students).await?;
    let days = days_of(db, &page.rows, &children).await?;
    let named = page
        .rows
        .iter()
        .flat_map(|l| [Some(l.requested_by), l.decided_by, l.cancelled_by]);
    let named: BTreeSet<u64> = named.flatten().collect();
    let q = users::Entity::find().filter(users::Column::Id.is_in(named));
    let users = db.all(q).await?.into_iter();
    let users: HashMap<u64, String> = users.map(|u| (u.id, u.name)).collect();
    let rows = page.rows.into_iter().zip(days).filter_map(|(l, days)| {
        let child = children.get(&l.student_id)?;
        let section_id = child.enrolled.section_id;
        let section = sections.iter().find(|s| s.section_id == section_id)?;
        let answered = match l.status {
            LeaveStatus::Cancelled => l.cancelled_by,
            _ => l.decided_by,
        };
        Some(StudentLeaveRow {
            may_decide: l.status == LeaveStatus::Pending
                && rights.decide(section_id)
                && !barred.contains(&l.student_id),
            version: version(&l),
            note: note_shown(&l),
            id: l.id,
            student_id: l.student_id,
            admission_no: child.student.admission_no.clone(),
            name: child.student.name.clone(),
            name_hi: child.student.name_hi.clone(),
            roll_no: child.enrolled.roll_no,
            section_id,
            class_name: section.class_name.clone(),
            section_name: section.section_name.clone(),
            from_date: l.from_date,
            to_date: l.to_date,
            days,
            status: l.status,
            asked_by: users.get(&l.requested_by).cloned().unwrap_or_default(),
            answered_by: answered.and_then(|id| users.get(&id).cloned()),
            created_at: l.created_at,
            reason: l.reason,
        })
    });
    Ok(Json(StudentLeaves {
        rows: rows.collect(),
        total: page.total,
        waiting: waiting.len() as u64,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::notify::BODY_MAX;

    fn day(n: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(2027, 1, n).expect("a day")
    }

    #[test]
    fn a_day_counts_with_school_or_with_a_mark() {
        let range = (day(1), day(5));
        let closed = |d: NaiveDate| d == day(3) || d == day(4);
        assert_eq!(school_days(range, closed, |_| false), 3);
        assert_eq!(school_days(range, closed, |d| d == day(4)), 4);
        assert_eq!(school_days((day(3), day(4)), closed, |_| false), 0);
        assert_eq!(school_days((day(2), day(1)), |_| false, |_| true), 0);
    }

    #[test]
    fn a_message_is_in_both_languages() {
        let child = ("Asha", "आशा");
        let (title, body) = request_text(child, (day(5), day(7)), 3);
        assert_eq!(title, "Leave request: Asha / छुट्टी की अर्ज़ी: आशा");
        for part in [
            "आशा के लिए 05/01/2027 से 07/01/2027 तक की छुट्टी",
            "स्कूल के दिन: 3।",
            "Leave is asked for Asha from 05/01/2027 to 07/01/2027. School days: 3.",
        ] {
            assert!(body.contains(part), "{body}");
        }
        for (said, hindi, english) in [
            (Said::Approved, "मंज़ूर हो गई है", "is approved."),
            (Said::Refused, "मंज़ूर नहीं हुई", "is not approved."),
            (Said::Cancelled, "रद्द कर दी है", "has cancelled the leave"),
            (Said::Entered, "दर्ज की है", "has entered leave"),
        ] {
            let (_, body) = answer_text(child, (day(5), day(5)), said, Some("कल आइए"));
            assert!(body.contains(hindi) && body.contains(english), "{body}");
            assert!(body.contains("आशा की 05/01/2027 की छुट्टी"), "{body}");
            assert!(body.contains("on 05/01/2027"), "{body}");
            assert!(body.ends_with("The school wrote: “कल आइए”"), "{body}");
        }
        let (title, body) = taken_back_text(child, (day(5), day(5)));
        assert!(title.starts_with("Leave taken back: Asha / "), "{title}");
        assert!(body.contains("has been taken back") && body.contains("वापस ले ली"));
    }

    #[test]
    fn the_longest_message_still_fits() {
        let (name, name_hi) = ("N".repeat(100), "न".repeat(100));
        let child = (name.as_str(), name_hi.as_str());
        let note = "x".repeat(300);
        let dates = (day(1), day(30));
        for (title, body) in [
            request_text(child, dates, 366),
            answer_text(child, dates, Said::Cancelled, Some(&note)),
            taken_back_text(child, dates),
        ] {
            assert!(title.chars().count() <= TITLE_MAX, "{title}");
            assert!(body.chars().count() <= BODY_MAX, "{body}");
        }
    }
}
