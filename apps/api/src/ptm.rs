//! Parent-teacher meetings (docs/PTM.md, module Ptm of the group Support). A school works one of two ways,
//! set in `ptm_settings`: the office sets one day for the whole school, or each class teacher sets one for
//! the own section. A PTM with `slot_minutes` lets parents book a time with the class teacher of their
//! child's section; without, they come any time in its hours.
//!
//! Setting one up adds an event to the calendar and tells the parents in the same transaction, through
//! `calendar::add_event` and `notify::tell`. A PTM is never deleted: cancelled, it stays readable with its
//! bookings, also after the school changed how PTM works. Families see only what is for their own
//! children, through `my_children`, and of other families only that a time is taken.
//!
//! What is held, in this order: the year (shared), the admins (as whoever changes the calendar), the PTM,
//! then the logins. Booking and taking back hold the year (shared) before the PTM, so the child's
//! section and family links cannot change during the write. Parents wanting the same time take turns
//! on the PTM row. Neither a message nor the log has the note.

use crate::{
    attendance::uuid,
    auth::{Auth, my_children, share_users},
    bus::now_in_india,
    calendar::{add_event, remove_event},
    codes::parents_of_each,
    db::SchoolDb,
    error::*,
    models::*,
    notify::{About, tell},
    people::{active_enrolled, current_year},
    requests::names_of,
    rights::{Permission, Reach, Sections, locked_admins},
    setup::shared_year,
    superadmin::today_in_india,
    timetable::{SectionName, all_sections, clock},
};
use axum::{
    Json,
    extract::{Path, Query},
    http::StatusCode,
};
use chrono::{NaiveDate, NaiveDateTime, NaiveTime, SubsecRound, TimeDelta, Timelike, Utc};
use ptm_bookings::Column as B;
use ptm_events::{Column as E, Model as Ptm};
use sea_orm::{sea_query::Expr, *};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashMap};
use student_enrollments::Column as En;
use utoipa::{IntoParams, ToSchema};

/// Letters
const ROOM_MAX: usize = 60;
const NOTE_MAX: usize = 300;
/// Times of one section in one PTM
const SLOTS_MAX: i64 = 60;
/// PTMs in the list of the office
const LIST_MAX: u64 = 100;
const MESSAGE: &str = "ptm";

// ── How PTM works ───────────────────────────────────────────────────────────

/// How PTM works in this school now. Without a row: one day for the whole school.
pub(crate) async fn mode_of(db: &SchoolDb) -> Res<PtmMode> {
    let row = db.one(ptm_settings::Entity::find()).await?;
    Ok(row.map_or(PtmMode::School, |r| r.mode))
}

/// The times parents can book, the first at the start. One that would end after the PTM is left out.
fn slots(p: &Ptm) -> Vec<NaiveTime> {
    let Some(minutes) = p.slot_minutes else {
        return vec![];
    };
    // In minutes of the day: a time can never pass midnight and come back small
    let of = |t: NaiveTime| i64::from(t.num_seconds_from_midnight() / 60);
    let (from, to, step) = (of(p.starts_at), of(p.ends_at), i64::from(minutes));
    let starts = (0..)
        .map(|n| from + n * step)
        .take_while(|at| at + step <= to);
    let at = |m: i64| p.starts_at + TimeDelta::minutes(m - from);
    starts.map(at).collect()
}

fn starts(p: &Ptm) -> NaiveDateTime {
    p.on_date.and_time(p.starts_at)
}

/// Bookings and taking one back end when it starts.
fn started(p: &Ptm) -> bool {
    now_in_india() >= starts(p)
}

fn over(p: &Ptm) -> bool {
    now_in_india() >= p.on_date.and_time(p.ends_at)
}

/// A time as typed, such as 10:30.
fn time_of(typed: &str) -> Res<NaiveTime> {
    NaiveTime::parse_from_str(typed.trim(), "%H:%M").map_err(|_| bad("hours_wrong"))
}

/// What was typed, trimmed, empty as nothing.
fn optional(text: Option<String>, max: usize) -> Res<Option<String>> {
    let text = text.map(|t| t.trim().to_string()).filter(|t| !t.is_empty());
    match text {
        Some(t) if t.chars().count() > max => Err(bad("message_too_long")),
        t => Ok(t),
    }
}

/// The class teacher of each section this year: the login and the name.
async fn class_teachers(db: &SchoolDb, year: u64) -> Res<HashMap<u64, (u64, String)>> {
    use teacher_assignments::Column as Ta;
    let q = teacher_assignments::Entity::find()
        .filter(Ta::AcademicYearId.eq(year))
        .filter(Ta::SubjectId.is_null())
        .order_by_desc(Ta::Id);
    // The first named wins where a section has two
    let rows = db.all(q).await?;
    let q = teachers::Entity::find()
        .filter(teachers::Column::Id.is_in(rows.iter().map(|r| r.teacher_id)));
    let user_of = db.all(q).await?.into_iter();
    let user_of: HashMap<u64, u64> = user_of.map(|t| (t.id, t.user_id)).collect();
    let names = names_of(db, user_of.values().copied()).await?;
    let named = rows.into_iter().filter_map(|r| {
        let user = names.get(user_of.get(&r.teacher_id)?)?;
        Some((r.section_id, (user.id, user.name.clone())))
    });
    Ok(named.collect())
}

/// The children of a PTM in the current year: of its section, or of the whole school.
async fn children_of(db: &SchoolDb, year: u64, section: Option<u64>) -> Res<Vec<u64>> {
    let mut q = active_enrolled(year);
    if let Some(section) = section {
        q = q.filter(En::SectionId.eq(section));
    }
    Ok(db.all(q).await?.into_iter().map(|e| e.student_id).collect())
}

/// Who hears of a PTM: the parents of its children, and for the whole school also the class teachers.
/// Only open logins, held shared until the end. Call it before the first row that names one of them.
async fn told(a: &Auth, year: u64, section: Option<u64>) -> Res<Vec<u64>> {
    let db = &a.db;
    let children = children_of(db, year, section).await?;
    let mut to: BTreeSet<u64> = parents_of_each(db, &children)
        .await?
        .into_values()
        .flatten()
        .collect();
    if section.is_none() {
        to.extend(
            class_teachers(db, year)
                .await?
                .into_values()
                .map(|(u, _)| u),
        );
    }
    let held = share_users(db, to.iter().copied().chain([a.user.id])).await?;
    let open = held
        .into_iter()
        .filter(|u| u.is_active && u.id != a.user.id);
    Ok(open.map(|u| u.id).collect())
}

/// What is said about a PTM, in both languages, because the server does not know which one somebody reads.
fn message(p: &Ptm, section: Option<&SectionName>, cancelled: bool) -> (String, String) {
    let day = p.on_date.format("%d/%m/%Y");
    let (from, to) = (clock(p.starts_at), clock(p.ends_at));
    let of = section
        .map(|s| format!(" {}", s.label()))
        .unwrap_or_default();
    if cancelled {
        let title = format!("PTM{of} cancelled / पीटीएम{of} रद्द");
        let body = format!(
            "{day} की पीटीएम{of} रद्द कर दी गई है।\n\nThe PTM{of} on {day} has been cancelled."
        );
        return (title, body);
    }
    let title = format!("PTM{of} on {day} / पीटीएम{of} {day} को");
    let (book_hi, book_en) = match p.slot_minutes {
        Some(_) => (
            "ऐप में “पीटीएम” पर कक्षा अध्यापक के साथ अपना समय चुनें।",
            "Book a time with the class teacher under “PTM” in the app.",
        ),
        None => (
            "इन घंटों में कभी भी आ सकते हैं, समय चुनने की ज़रूरत नहीं।",
            "Come any time in these hours. No booking needed.",
        ),
    };
    let body = format!(
        "अभिभावक-शिक्षक बैठक (पीटीएम){of}: {day}, {from} से {to} तक। {book_hi}\n\n\
         Parent-teacher meeting (PTM){of}: {day}, {from} to {to}. {book_en}"
    );
    (title, body)
}

/// For the log: which PTM, never its note.
fn logged(p: &Ptm) -> Value {
    json!({ "section_id": p.section_id, "on_date": p.on_date, "starts_at": clock(p.starts_at),
        "ends_at": clock(p.ends_at), "slot_minutes": p.slot_minutes, "room": p.room, "state": p.state })
}

// ── What somebody of the staff may do ───────────────────────────────────────

/// Where this person sees PTMs and their bookings, and where they may set one up.
struct PtmReach {
    see: Sections,
    setup: Sections,
    /// Sets up the day of the whole school and how PTM works
    school: bool,
}

impl PtmReach {
    async fn of(a: &Auth, year: u64) -> Res<Self> {
        let see = a.sections(Permission::SeePtm, year).await?;
        let setup = a.sections(Permission::SetupPtm, year).await?;
        // Whoever sets one up sees it
        let see = match (see, &setup) {
            (Sections::All, _) | (_, Sections::All) => Sections::All,
            (Sections::Only(mut a), Sections::Only(b)) => {
                a.extend(b.iter().copied());
                Sections::Only(a)
            }
        };
        Ok(Self {
            see,
            setup,
            school: a.rights.reach(Permission::SetupPtm) == Reach::School,
        })
    }

    /// A PTM of the whole school is seen by everybody who sees any.
    fn sees(&self, p: &Ptm) -> bool {
        match p.section_id {
            None => true,
            s => self.see.has(s),
        }
    }

    fn may_change(&self, p: &Ptm) -> bool {
        match p.section_id {
            None => self.school,
            s => self.setup.has(s),
        }
    }
}

// ── The office and the class teachers ───────────────────────────────────────

#[derive(Serialize, ToSchema)]
pub struct PtmRow {
    pub id: u64,
    /// Empty: the whole school
    pub section: Option<SectionName>,
    pub on_date: NaiveDate,
    /// Such as 10:00, in India
    pub starts_at: String,
    pub ends_at: String,
    /// Empty: parents come any time in these hours, no booking
    pub slot_minutes: Option<u8>,
    /// Empty: each class teacher's classroom
    pub room: Option<String>,
    pub note: Option<String>,
    pub state: PtmState,
    /// Bookings and taking one back have ended
    pub started: bool,
    pub over: bool,
    /// Who set it up
    pub by: String,
    /// Times booked, in the sections this person sees
    pub booked: u64,
    /// Times there are for each section
    pub slots: u64,
    /// This person may cancel it
    pub may_cancel: bool,
}

#[derive(Serialize, ToSchema)]
pub struct PtmClass {
    pub section: SectionName,
    /// Empty: nobody is named yet
    pub class_teacher: Option<String>,
    /// The next PTM of this section, or of the whole school, today or later
    pub next: Option<u64>,
    /// This person may set one up for this section now
    pub may_set_up: bool,
}

#[derive(Serialize, ToSchema)]
pub struct PtmOverview {
    pub mode: PtmMode,
    /// In India
    pub today: NaiveDate,
    /// The first and the last day of the current year
    pub year_starts: NaiveDate,
    pub year_ends: NaiveDate,
    /// May change how PTM works, and set up the day of the whole school
    pub may_set_school: bool,
    /// The newest day first, at most 100
    pub ptms: Vec<PtmRow>,
    /// The sections this person sees, in the order of the classes
    pub classes: Vec<PtmClass>,
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct PtmQuery {
    /// Only what is for this section: its own PTMs and those of the whole school
    section_id: Option<u64>,
}

async fn rows(
    a: &Auth,
    all: Vec<Ptm>,
    reach: &PtmReach,
    sections: &HashMap<u64, SectionName>,
) -> Res<Vec<PtmRow>> {
    let db = &a.db;
    let ids: Vec<u64> = all.iter().map(|p| p.id).collect();
    let q = ptm_bookings::Entity::find().filter(B::EventId.is_in(ids));
    let mut booked: HashMap<u64, u64> = HashMap::new();
    for b in db.all(q).await? {
        if reach.see.has(Some(b.section_id)) {
            *booked.entry(b.event_id).or_default() += 1;
        }
    }
    let by = names_of(db, all.iter().map(|p| p.created_by)).await?;
    let shown = all.into_iter().map(|p| PtmRow {
        id: p.id,
        section: p.section_id.and_then(|s| sections.get(&s).cloned()),
        on_date: p.on_date,
        starts_at: clock(p.starts_at),
        ends_at: clock(p.ends_at),
        slot_minutes: p.slot_minutes,
        slots: slots(&p).len() as u64,
        started: started(&p),
        over: over(&p),
        by: by
            .get(&p.created_by)
            .map(|u| u.name.clone())
            .unwrap_or_default(),
        booked: booked.get(&p.id).copied().unwrap_or_default(),
        may_cancel: p.state == PtmState::On && !over(&p) && reach.may_change(&p),
        room: p.room.clone(),
        note: p.note.clone(),
        state: p.state,
    });
    Ok(shown.collect())
}

/// PTMs this person sees, how PTM works, and the PTM of each class
#[utoipa::path(get, operation_id = "ptm_overview", path = "/ptm", tag = "ptm", params(PtmQuery),
    responses((status = 200, body = PtmOverview)))]
pub async fn overview(a: Auth, Query(q): Query<PtmQuery>) -> Res<Json<PtmOverview>> {
    let db = &a.db;
    let year = current_year(db).await?;
    let reach = PtmReach::of(&a, year.id).await?;
    let mode = mode_of(db).await?;
    let today = today_in_india();
    let mut find = ptm_events::Entity::find();
    if let Some(section) = q.section_id {
        find = find.filter(
            Condition::any()
                .add(E::SectionId.is_null())
                .add(E::SectionId.eq(section)),
        );
    }
    // Sections nobody here sees are left out in MySQL, so that the 100 are of those seen
    if let Sections::Only(ids) = &reach.see {
        find = find.filter(
            Condition::any()
                .add(E::SectionId.is_null())
                .add(E::SectionId.is_in(ids.iter().copied())),
        );
    }
    let find = find
        .order_by_desc(E::OnDate)
        .order_by_desc(E::Id)
        .limit(LIST_MAX);
    let all = db.all(find).await?;
    let sections: HashMap<u64, SectionName> = all_sections(db)
        .await?
        .into_iter()
        .map(|s| (s.section_id, s))
        .collect();
    let teachers = class_teachers(db, year.id).await?;
    let ordered = all_sections(db).await?;
    let mut classes = vec![];
    for s in ordered {
        let id = s.section_id;
        if !reach.see.has(Some(id)) || q.section_id.is_some_and(|q| q != id) {
            continue;
        }
        let next = all.iter().filter(|p| {
            p.state == PtmState::On
                && p.on_date >= today
                && p.section_id.is_none_or(|own| own == id)
        });
        classes.push(PtmClass {
            class_teacher: teachers.get(&id).map(|(_, n)| n.clone()),
            next: next.min_by_key(|p| (p.on_date, p.id)).map(|p| p.id),
            may_set_up: mode == PtmMode::Class && reach.setup.has(Some(id)),
            section: s,
        });
    }
    let ptms = rows(&a, all, &reach, &sections).await?;
    Ok(Json(PtmOverview {
        mode,
        today,
        year_starts: year.starts_on,
        year_ends: year.ends_on,
        may_set_school: reach.school,
        ptms,
        classes,
    }))
}

#[derive(Serialize, ToSchema)]
pub struct BookedTime {
    /// Such as 10:20
    pub slot_at: String,
    pub section: Option<SectionName>,
    pub student_id: u64,
    pub admission_no: String,
    pub student: String,
    pub student_hi: Option<String>,
    /// The parent who booked it
    pub parent: String,
}

#[derive(Serialize, ToSchema)]
pub struct OnePtm {
    #[serde(flatten)]
    pub row: PtmRow,
    /// In the sections this person sees, by section and time
    pub bookings: Vec<BookedTime>,
}

/// One PTM with the times booked
#[utoipa::path(get, operation_id = "one_ptm", path = "/ptm/{id}", tag = "ptm", params(("id" = u64, Path)),
    responses((status = 200, body = OnePtm), (status = 404, body = ApiError)))]
pub async fn one(a: Auth, Path(id): Path<u64>) -> Res<Json<OnePtm>> {
    let db = &a.db;
    let year = current_year(db).await?;
    let reach = PtmReach::of(&a, year.id).await?;
    let p = db.one(ptm_events::Entity::find_by_id(id)).await?;
    let p = p.filter(|p| reach.sees(p)).ok_or(NOT_FOUND)?;
    let sections: HashMap<u64, SectionName> = all_sections(db)
        .await?
        .into_iter()
        .map(|s| (s.section_id, s))
        .collect();
    let q = ptm_bookings::Entity::find().filter(B::EventId.eq(id));
    let mut booked = db.all(q).await?;
    booked.retain(|b| reach.see.has(Some(b.section_id)));
    let ordered: Vec<u64> = all_sections(db)
        .await?
        .into_iter()
        .map(|s| s.section_id)
        .collect();
    booked.sort_by_key(|b| (ordered.iter().position(|s| *s == b.section_id), b.slot_at));
    let q = students::Entity::find()
        .filter(students::Column::Id.is_in(booked.iter().map(|b| b.student_id)));
    let students: HashMap<u64, students::Model> =
        db.all(q).await?.into_iter().map(|s| (s.id, s)).collect();
    let parents = names_of(db, booked.iter().map(|b| b.booked_by)).await?;
    let bookings = booked.iter().filter_map(|b| {
        let s = students.get(&b.student_id)?;
        Some(BookedTime {
            slot_at: clock(b.slot_at),
            section: sections.get(&b.section_id).cloned(),
            student_id: s.id,
            admission_no: s.admission_no.clone(),
            student: s.name.clone(),
            student_hi: s.name_hi.clone(),
            parent: parents
                .get(&b.booked_by)
                .map(|u| u.name.clone())
                .unwrap_or_default(),
        })
    });
    let bookings = bookings.collect();
    let row = rows(&a, vec![p], &reach, &sections).await?.remove(0);
    Ok(Json(OnePtm { row, bookings }))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SetPtmMode {
    mode: PtmMode,
}

/// Change how PTM works in this school
///
/// PTMs set up before stay as they are, readable and with their bookings. Whether a class teacher may set
/// one up is the right `SETUP_PTM` of teachers for their own class, on the page Rights.
#[utoipa::path(put, operation_id = "set_ptm_mode", path = "/ptm/mode", tag = "ptm",
    responses((status = 204), (status = 403, body = ApiError)))]
pub async fn set_mode(a: Auth, Json(b): Json<SetPtmMode>) -> Res<StatusCode> {
    let db = &a.db;
    if a.rights.reach(Permission::SetupPtm) != Reach::School {
        return Err(FORBIDDEN);
    }
    // As whoever sets one up: a change and a new PTM take turns, and so do two first changes
    shared_year(db).await?;
    locked_admins(db).await?;
    let q = ptm_settings::Entity::find().lock_exclusive();
    let before = db.one(q).await?;
    let was = before.as_ref().map_or(PtmMode::School, |r| r.mode);
    if was == b.mode {
        return Ok(StatusCode::NO_CONTENT);
    }
    let now = Utc::now().trunc_subsecs(3);
    match before {
        Some(_) => {
            let q = ptm_settings::Entity::update_many()
                .col_expr(ptm_settings::Column::Mode, Expr::value(b.mode))
                .col_expr(ptm_settings::Column::ChangedBy, Expr::value(a.user.id))
                .col_expr(ptm_settings::Column::ChangedAt, Expr::value(now));
            db.update(q).await?;
        }
        None => {
            db.insert(ptm_settings::ActiveModel {
                mode: Set(b.mode),
                changed_by: Set(a.user.id),
                changed_at: Set(now),
                ..Default::default()
            })
            .await?;
        }
    }
    let (before, after) = (json!({ "mode": was }), json!({ "mode": b.mode }));
    db.audit(
        &a.actor,
        "ptm_mode_changed",
        "ptm_settings",
        None,
        Some(before),
        Some(after),
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NewPtm {
    /// A UUID made for this PTM. The same one again changes nothing
    client_id: String,
    /// Empty: the whole school, while the office sets one day. Else the section, while each class teacher
    /// sets their own
    section_id: Option<u64>,
    on_date: NaiveDate,
    /// Such as 10:00, in India
    starts_at: String,
    ends_at: String,
    /// Empty: parents come any time, no booking. Else 5 to 60 minutes for each parent
    slot_minutes: Option<u8>,
    /// Up to 60 letters. Empty: each class teacher's classroom
    room: Option<String>,
    /// Up to 300 letters, for the parents
    note: Option<String>,
}

#[derive(Serialize, ToSchema)]
pub struct PtmMade {
    pub id: u64,
    /// How many people got the circular
    pub told: u64,
}

/// Set up a PTM: it goes into the calendar, and the parents get a circular
///
/// 409 `ptm_exists`: there is one for the same place on that day already. 422 `ptm_mode`: the school
/// works the other way now.
#[utoipa::path(post, operation_id = "set_up_ptm", path = "/ptm", tag = "ptm",
    responses((status = 200, body = PtmMade), (status = 403, body = ApiError), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn set_up(a: Auth, Json(b): Json<NewPtm>) -> Res<Json<PtmMade>> {
    let db = &a.db;
    let client_id = uuid(&b.client_id)?;
    let (from, to) = (time_of(&b.starts_at)?, time_of(&b.ends_at)?);
    if to <= from {
        return Err(bad("hours_wrong"));
    }
    if let Some(m) = b.slot_minutes {
        if !(5..=60).contains(&m) {
            return Err(bad("not_understood"));
        }
        let minutes = (to - from).num_minutes();
        if minutes < m.into() {
            return Err(bad("hours_wrong"));
        }
        if minutes / i64::from(m) > SLOTS_MAX {
            return Err(bad("too_many_slots"));
        }
    }
    let room = optional(b.room, ROOM_MAX)?;
    let note = optional(b.note, NOTE_MAX)?;

    let year = shared_year(db).await?;
    locked_admins(db).await?;
    let q = ptm_events::Entity::find().filter(E::ClientId.eq(&client_id));
    if let Some(p) = db.one(q).await? {
        let same = (
            p.section_id,
            p.on_date,
            p.starts_at,
            p.ends_at,
            p.slot_minutes,
        ) == (b.section_id, b.on_date, from, to, b.slot_minutes)
            && (&p.room, &p.note) == (&room, &note);
        return match same && p.created_by == a.user.id {
            true => Ok(Json(PtmMade { id: p.id, told: 0 })),
            false => Err(err(StatusCode::CONFLICT, "already_exists")),
        };
    }
    let reach = PtmReach::of(&a, year.id).await?;
    let mode = mode_of(db).await?;
    let section = match b.section_id {
        None => {
            if !reach.school {
                return Err(FORBIDDEN);
            }
            if mode != PtmMode::School {
                return Err(bad("ptm_mode"));
            }
            None
        }
        Some(id) => {
            let all = all_sections(db).await?;
            let section = all
                .into_iter()
                .find(|s| s.section_id == id)
                .ok_or(NOT_FOUND)?;
            if !reach.setup.has(Some(id)) {
                return Err(FORBIDDEN);
            }
            if mode != PtmMode::Class {
                return Err(bad("ptm_mode"));
            }
            Some(section)
        }
    };
    let today = today_in_india();
    if b.on_date < today || b.on_date < year.starts_on || b.on_date > year.ends_on {
        return Err(bad("day_outside_year"));
    }
    if b.on_date.and_time(to) <= now_in_india() {
        return Err(bad("hours_wrong"));
    }
    // Parents could not book any more
    if b.slot_minutes.is_some() && b.on_date.and_time(from) <= now_in_india() {
        return Err(bad("ptm_started"));
    }
    let q = ptm_events::Entity::find()
        .filter(E::OnDate.eq(b.on_date))
        .filter(E::State.eq(PtmState::On))
        .filter(match b.section_id {
            None => E::SectionId.is_null(),
            Some(s) => E::SectionId.eq(s),
        });
    if db.count(q).await? > 0 {
        return Err(err(StatusCode::CONFLICT, "ptm_exists"));
    }

    let to_tell = told(&a, year.id, b.section_id).await?;
    let label = section
        .as_ref()
        .map(|s| format!(" {}", s.label()))
        .unwrap_or_default();
    let entry = add_event(
        &a,
        format!("PTM{label}"),
        Some(format!("अभिभावक-शिक्षक बैठक{label}")),
        b.on_date,
        section.as_ref().map(|s| s.class_id),
    )
    .await?;
    let mut p = Ptm {
        id: 0,
        school_id: db.school_id(),
        client_id,
        academic_year_id: year.id,
        section_id: b.section_id,
        on_date: b.on_date,
        starts_at: from,
        ends_at: to,
        slot_minutes: b.slot_minutes,
        room,
        note,
        calendar_entry_id: Some(entry),
        state: PtmState::On,
        created_by: a.user.id,
        created_at: Utc::now().trunc_subsecs(3),
        cancelled_by: None,
        cancelled_at: None,
    };
    p.id = db
        .insert(ptm_events::ActiveModel {
            id: NotSet,
            ..p.clone().into()
        })
        .await?;
    let count = to_tell.len() as u64;
    if !to_tell.is_empty() {
        let (title, body) = message(&p, section.as_ref(), false);
        let m = About {
            kind: MESSAGE,
            title,
            body,
            student: None,
            by: Some(a.user.id),
            to: to_tell,
        };
        tell(db, vec![m]).await?;
    }
    db.audit(
        &a.actor,
        "ptm_set_up",
        "ptm",
        Some(p.id),
        None,
        Some(logged(&p)),
    )
    .await?;
    a.db.commit().await?;
    Ok(Json(PtmMade {
        id: p.id,
        told: count,
    }))
}

/// Cancel a PTM: it leaves the calendar, and its parents hear of it. It stays readable with its bookings
#[utoipa::path(put, operation_id = "cancel_ptm", path = "/ptm/{id}/cancel", tag = "ptm", params(("id" = u64, Path)),
    responses((status = 204), (status = 403, body = ApiError), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn cancel(a: Auth, Path(id): Path<u64>) -> Res<StatusCode> {
    let db = &a.db;
    let year = shared_year(db).await?;
    locked_admins(db).await?;
    let reach = PtmReach::of(&a, year.id).await?;
    let q = ptm_events::Entity::find_by_id(id).lock_exclusive();
    let before = db
        .one(q)
        .await?
        .filter(|p| reach.sees(p))
        .ok_or(NOT_FOUND)?;
    if !reach.may_change(&before) {
        return Err(FORBIDDEN);
    }
    // Twice is no mistake
    if before.state == PtmState::Cancelled {
        return Ok(StatusCode::NO_CONTENT);
    }
    if over(&before) {
        return Err(bad("ptm_over"));
    }
    let to_tell = match before.academic_year_id == year.id {
        true => told(&a, year.id, before.section_id).await?,
        false => vec![],
    };
    if let Some(entry) = before.calendar_entry_id {
        remove_event(&a, entry).await?;
    }
    let now = Utc::now().trunc_subsecs(3);
    let q = ptm_events::Entity::update_many()
        .col_expr(E::State, Expr::value(PtmState::Cancelled))
        .col_expr(E::CancelledBy, Expr::value(a.user.id))
        .col_expr(E::CancelledAt, Expr::value(now))
        .col_expr(E::CalendarEntryId, Expr::value(Option::<u64>::None))
        .filter(E::Id.eq(id));
    db.update(q).await?;
    let mut after = before.clone();
    after.state = PtmState::Cancelled;
    if !to_tell.is_empty() {
        let section = match before.section_id {
            Some(s) => all_sections(db)
                .await?
                .into_iter()
                .find(|x| x.section_id == s),
            None => None,
        };
        let (title, body) = message(&before, section.as_ref(), true);
        let m = About {
            kind: MESSAGE,
            title,
            body,
            student: None,
            by: Some(a.user.id),
            to: to_tell,
        };
        tell(db, vec![m]).await?;
    }
    db.audit(
        &a.actor,
        "ptm_cancelled",
        "ptm",
        Some(id),
        Some(logged(&before)),
        Some(logged(&after)),
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// ── Families ────────────────────────────────────────────────────────────────

#[derive(Clone, Copy, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum SlotState {
    Free,
    /// By another family, or for another child
    Taken,
    /// This child's
    Yours,
}

#[derive(Serialize, ToSchema)]
pub struct PtmSlot {
    /// Such as 10:20
    pub at: String,
    pub state: SlotState,
}

#[derive(Serialize, ToSchema)]
pub struct FamilyPtm {
    pub id: u64,
    /// For the whole school, not only the child's section
    pub whole_school: bool,
    pub on_date: NaiveDate,
    pub starts_at: String,
    pub ends_at: String,
    /// Empty: come any time in these hours, no booking
    pub slot_minutes: Option<u8>,
    pub room: Option<String>,
    pub note: Option<String>,
    /// Of the child's section. Empty: nobody is named yet
    pub class_teacher: Option<String>,
    pub state: PtmState,
    /// A time can be booked or taken back now
    pub open: bool,
    /// The time this child has. Such as 10:20
    pub booked: Option<String>,
    /// In order. Empty without booking
    pub slots: Vec<PtmSlot>,
}

#[derive(Serialize, ToSchema)]
pub struct ChildPtms {
    pub id: u64,
    pub name: String,
    pub name_hi: Option<String>,
    /// Empty: in no section this year
    pub section: Option<SectionName>,
    /// From today on, the first first, cancelled ones too
    pub ptms: Vec<FamilyPtm>,
}

/// The section each of these children is in this year.
async fn sections_of(db: &SchoolDb, year: u64, ids: &[u64]) -> Res<HashMap<u64, u64>> {
    let q = active_enrolled(year).filter(En::StudentId.is_in(ids.iter().copied()));
    let all = db.all(q).await?.into_iter();
    Ok(all.map(|e| (e.student_id, e.section_id)).collect())
}

/// The PTMs of my children, with the times to book
#[utoipa::path(get, operation_id = "my_ptms", path = "/me/ptm", tag = "ptm",
    responses((status = 200, body = Vec<ChildPtms>)))]
pub async fn mine(a: Auth) -> Res<Json<Vec<ChildPtms>>> {
    let db = &a.db;
    let year = current_year(db).await?;
    let q = students::Entity::find()
        .filter(my_children(&a).await?)
        .order_by_asc(students::Column::Id);
    let children = db.all(q).await?;
    let ids: Vec<u64> = children.iter().map(|c| c.id).collect();
    let section_of = sections_of(db, year.id, &ids).await?;
    let seen: BTreeSet<u64> = section_of.values().copied().collect();
    let today = today_in_india();
    let q = ptm_events::Entity::find()
        .filter(E::OnDate.gte(today))
        .filter(
            Condition::any()
                .add(E::SectionId.is_null())
                .add(E::SectionId.is_in(seen.iter().copied())),
        )
        .order_by_asc(E::OnDate)
        .order_by_asc(E::StartsAt)
        .limit(LIST_MAX);
    let ptms = db.all(q).await?;
    let q = ptm_bookings::Entity::find()
        .filter(B::EventId.is_in(ptms.iter().map(|p| p.id)))
        .filter(B::SectionId.is_in(seen.iter().copied()));
    let bookings = db.all(q).await?;
    let sections: HashMap<u64, SectionName> = all_sections(db)
        .await?
        .into_iter()
        .map(|s| (s.section_id, s))
        .collect();
    let teachers = class_teachers(db, year.id).await?;
    let shown = children.into_iter().map(|c| {
        let section = section_of.get(&c.id).copied();
        let ptms = match section {
            None => vec![],
            Some(section) => {
                let own = ptms
                    .iter()
                    .filter(|p| p.section_id.is_none_or(|s| s == section));
                own.map(|p| {
                    let here: Vec<&ptm_bookings::Model> = bookings
                        .iter()
                        .filter(|b| b.event_id == p.id && b.section_id == section)
                        .collect();
                    let mine = here.iter().find(|b| b.student_id == c.id);
                    let slots = slots(p).into_iter().map(|at| PtmSlot {
                        at: clock(at),
                        state: match here.iter().find(|b| b.slot_at == at) {
                            None => SlotState::Free,
                            Some(b) if b.student_id == c.id => SlotState::Yours,
                            Some(_) => SlotState::Taken,
                        },
                    });
                    FamilyPtm {
                        id: p.id,
                        whole_school: p.section_id.is_none(),
                        on_date: p.on_date,
                        starts_at: clock(p.starts_at),
                        ends_at: clock(p.ends_at),
                        slot_minutes: p.slot_minutes,
                        room: p.room.clone(),
                        note: p.note.clone(),
                        class_teacher: teachers.get(&section).map(|(_, n)| n.clone()),
                        state: p.state,
                        open: p.state == PtmState::On && p.slot_minutes.is_some() && !started(p),
                        booked: mine.map(|b| clock(b.slot_at)),
                        slots: slots.collect(),
                    }
                })
                .collect()
            }
        };
        ChildPtms {
            id: c.id,
            name: c.name,
            name_hi: c.name_hi,
            section: section.and_then(|s| sections.get(&s).cloned()),
            ptms,
        }
    });
    Ok(Json(shown.collect()))
}

/// My child and the PTM, held, as long as the PTM is for the child's section.
async fn held_for_child(a: &Auth, id: u64, student: u64) -> Res<(Ptm, u64)> {
    let db = &a.db;
    let year = shared_year(db).await?;
    let mine = students::Entity::find_by_id(student).filter(my_children(a).await?);
    db.one(mine).await?.ok_or(NOT_FOUND)?;
    let section = sections_of(db, year.id, &[student]).await?;
    let section = section.get(&student).copied().ok_or(NOT_FOUND)?;
    let q = ptm_events::Entity::find_by_id(id).lock_exclusive();
    let p = db.one(q).await?.ok_or(NOT_FOUND)?;
    if p.section_id.is_some_and(|s| s != section) || p.academic_year_id != year.id {
        return Err(NOT_FOUND);
    }
    Ok((p, section))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct BookPtm {
    /// My child, by `id`
    student_id: u64,
    /// One of the times of the PTM, such as 10:20
    slot_at: String,
}

/// Book a time with the class teacher for my child
///
/// One time for each child. 409 `slot_taken`: somebody was quicker. 409 `already_booked`: this child has
/// another time; take that back first.
#[utoipa::path(post, operation_id = "book_ptm", path = "/me/ptm/{id}/bookings", tag = "ptm", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn book(a: Auth, Path(id): Path<u64>, Json(b): Json<BookPtm>) -> Res<StatusCode> {
    let db = &a.db;
    let at = time_of(&b.slot_at)?;
    let (p, section) = held_for_child(&a, id, b.student_id).await?;
    if p.state != PtmState::On {
        return Err(bad("ptm_cancelled"));
    }
    if p.slot_minutes.is_none() {
        return Err(bad("ptm_no_booking"));
    }
    if started(&p) {
        return Err(bad("ptm_started"));
    }
    if !slots(&p).contains(&at) {
        return Err(bad("hours_wrong"));
    }
    let q = ptm_bookings::Entity::find()
        .filter(B::EventId.eq(id))
        .filter(B::StudentId.eq(b.student_id));
    if let Some(had) = db.one(q).await? {
        // Sent again because the answer was lost
        return match had.slot_at == at {
            true => Ok(StatusCode::NO_CONTENT),
            false => Err(err(StatusCode::CONFLICT, "already_booked")),
        };
    }
    let q = ptm_bookings::Entity::find()
        .filter(B::EventId.eq(id))
        .filter(B::SectionId.eq(section))
        .filter(B::SlotAt.eq(at));
    if db.count(q).await? > 0 {
        return Err(err(StatusCode::CONFLICT, "slot_taken"));
    }
    let row = ptm_bookings::ActiveModel {
        event_id: Set(id),
        section_id: Set(section),
        student_id: Set(b.student_id),
        booked_by: Set(a.user.id),
        slot_at: Set(at),
        created_at: Set(Utc::now().trunc_subsecs(3)),
        ..Default::default()
    };
    let booking = db.insert(row).await?;
    let after = json!({ "ptm_id": id, "student_id": b.student_id, "slot_at": clock(at) });
    db.audit(
        &a.actor,
        "ptm_booked",
        "ptm_booking",
        Some(booking),
        None,
        Some(after),
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct TakeBackPtm {
    /// My child, by `id`
    student_id: u64,
}

/// Take back the time of my child, until the PTM starts
#[utoipa::path(put, operation_id = "take_back_ptm", path = "/me/ptm/{id}/take-back", tag = "ptm", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn take_back(
    a: Auth,
    Path(id): Path<u64>,
    Json(b): Json<TakeBackPtm>,
) -> Res<StatusCode> {
    let student = b.student_id;
    let db = &a.db;
    let (p, _) = held_for_child(&a, id, student).await?;
    let q = ptm_bookings::Entity::find()
        .filter(B::EventId.eq(id))
        .filter(B::StudentId.eq(student));
    // Twice is no mistake
    let Some(had) = db.one(q).await? else {
        return Ok(StatusCode::NO_CONTENT);
    };
    if started(&p) {
        return Err(bad("ptm_started"));
    }
    let q = ptm_bookings::Entity::delete_many().filter(B::Id.eq(had.id));
    db.delete(q).await?;
    let before = json!({ "ptm_id": id, "student_id": student, "slot_at": clock(had.slot_at) });
    db.audit(
        &a.actor,
        "ptm_booking_taken_back",
        "ptm_booking",
        Some(had.id),
        Some(before),
        None,
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ptm(from: &str, to: &str, minutes: Option<u8>) -> Ptm {
        Ptm {
            id: 1,
            school_id: 1,
            client_id: String::new(),
            academic_year_id: 1,
            section_id: None,
            on_date: NaiveDate::from_ymd_opt(2027, 1, 10).unwrap(),
            starts_at: time_of(from).unwrap(),
            ends_at: time_of(to).unwrap(),
            slot_minutes: minutes,
            room: None,
            note: None,
            calendar_entry_id: None,
            state: PtmState::On,
            created_by: 1,
            created_at: Utc::now(),
            cancelled_by: None,
            cancelled_at: None,
        }
    }

    #[test]
    fn times_end_within_the_ptm() {
        let times = |p: Ptm| slots(&p).into_iter().map(clock).collect::<Vec<_>>();
        assert_eq!(
            times(ptm("10:00", "10:30", Some(10))),
            ["10:00", "10:10", "10:20"]
        );
        // A last one that would end after the PTM is left out
        assert_eq!(times(ptm("10:00", "10:25", Some(10))), ["10:00", "10:10"]);
        // Also just before midnight, where a time would pass 24:00
        assert_eq!(times(ptm("22:00", "23:30", Some(60))), ["22:00"]);
        assert!(times(ptm("10:00", "12:00", None)).is_empty());
    }
}
