//! Attendance: a register is one section on one day. Teachers mark it, also without internet and
//! send it later, the office corrects it, and families see their own days.

use crate::{
    auth::{Auth, my_students},
    calendar::{Calendar, Closed},
    codes::parents_of_each,
    db::{Change, SchoolDb, held_in_order},
    error::*,
    models::*,
    notify::{About, tell},
    parents::reason_of,
    people::{active_enrolled, current_year},
    rights::{Permission, Sections},
    setup::shared_year,
    student_leave::on_leave,
};
use attendance::Column as A;
use attendance_syncs::{Column as Y, Model as Sync};
use axum::{
    Json,
    extract::{Path, Query},
    http::StatusCode,
};
use chrono::{DateTime, Months, NaiveDate, SubsecRound, TimeDelta, Utc};
use sea_orm::{
    sea_query::{Expr, IntoCondition},
    *,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use student_enrollments::Column as En;
use students::Column as St;
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

/// So many days later a teacher can still mark a day that nobody has marked.
pub const DAYS_LATE: i64 = 7;
const MARKS_MAX: usize = 200;

// ── What a register is now, and who may do what with it ─────────────────────

/// The day in India at this moment. Nothing for a clock that is beyond every calendar.
pub(crate) fn day_of(at: DateTime<Utc>) -> Option<NaiveDate> {
    Some(at.checked_add_signed(TimeDelta::minutes(330))?.date_naive())
}

/// A day that can have a register: it has come, and belongs to the current year. Also refuses today
/// when that year is over and the office has not started the next one.
fn check_day(on: NaiveDate, today: NaiveDate, year: &academic_years::Model) -> Res<()> {
    if on > today {
        return Err(bad("day_ahead"));
    }
    match (year.starts_on..=year.ends_on).contains(&on) {
        true => Ok(()),
        false => Err(bad("day_outside_year")),
    }
}

fn in_time(on: NaiveDate, today: NaiveDate) -> bool {
    (today - on).num_days() <= DAYS_LATE
}

/// The newest save of a section on a day. It says what the register is now.
async fn newest(db: &SchoolDb, section: u64, on: NaiveDate) -> Res<Option<Sync>> {
    let q = attendance_syncs::Entity::find()
        .filter(Y::SectionId.eq(section))
        .filter(Y::OnDate.eq(on))
        .order_by_desc(Y::Id);
    Ok(db.one(q.limit(1)).await?)
}

/// Taken back is as if nobody had marked it.
fn marked(newest: Option<&Sync>) -> Option<&Sync> {
    newest.filter(|n| n.kind != SyncKind::TakenBack)
}

/// The registers with marks on these days: section and day.
pub(crate) async fn marked_registers(
    db: &SchoolDb,
    from: NaiveDate,
    to: NaiveDate,
) -> Res<Vec<(u64, NaiveDate)>> {
    #[derive(FromQueryResult)]
    struct Save {
        section_id: u64,
        on_date: NaiveDate,
        kind: SyncKind,
    }
    let q = attendance_syncs::Entity::find()
        .filter(Y::OnDate.between(from, to))
        .select_only()
        .columns([Y::SectionId, Y::OnDate, Y::Kind])
        .order_by_asc(Y::Id);
    let all = db.rows::<_, Save>(q).await?.into_iter();
    // The last one stays
    let newest: HashMap<_, _> = all.map(|s| ((s.section_id, s.on_date), s.kind)).collect();
    let marked = newest
        .into_iter()
        .filter(|(_, k)| *k != SyncKind::TakenBack);
    Ok(marked.map(|(register, _)| register).collect())
}

/// Where somebody sees, marks and corrects registers: only where they also see the students.
pub(crate) struct Registers {
    user: u64,
    see: [Sections; 2],
    mark: Sections,
    correct: bool,
}

impl Registers {
    pub(crate) async fn of(a: &Auth, year: u64) -> Res<Self> {
        Ok(Self {
            user: a.user.id,
            see: [
                a.sections(Permission::SeeAttendance, year).await?,
                a.sections(Permission::SeeStudents, year).await?,
            ],
            // While the module is off nobody marks
            mark: match a.looking_back {
                true => Sections::Only(vec![]),
                false => a.sections(Permission::MarkAttendance, year).await?,
            },
            correct: a.rights.has(Permission::CorrectAttendance),
        })
    }

    pub(crate) fn see(&self, section: u64) -> bool {
        self.see.iter().all(|s| s.has(Some(section)))
    }

    fn mark(&self, section: u64) -> bool {
        self.see(section) && self.mark.has(Some(section))
    }

    fn correct(&self, section: u64) -> bool {
        self.correct && self.mark(section)
    }

    /// The one place that decides it. `closed`: the calendar says that there is no school. A day
    /// that was marked counts all the same. `in_time`: a day nobody has marked can still be marked.
    /// `own_day`: what is saved was marked on the day itself.
    fn may(
        &self,
        section: u64,
        newest: Option<&Sync>,
        closed: bool,
        in_time: bool,
        own_day: bool,
    ) -> MayMark {
        let free = match marked(newest) {
            None => in_time && !closed,
            // What the office has corrected is closed. Who may correct says why, also on the same
            // day, unless it is their own register
            Some(n) => {
                let own = n.marked_by == self.user || !self.correct;
                n.kind == SyncKind::Marked && own_day && own
            }
        };
        match (self.mark(section), free, self.correct) {
            (true, true, _) => MayMark::Save,
            (true, false, true) => MayMark::WithReason,
            _ => MayMark::No,
        }
    }
}

// ── Looking ─────────────────────────────────────────────────────────────────

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct DayQuery {
    /// Empty: today, in India
    on: Option<NaiveDate>,
}

/// What the person asking may do with a register now
#[derive(Clone, Copy, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum MayMark {
    /// Save it
    Save,
    /// Save it with a reason, as a correction. It can also be taken back
    WithReason,
    No,
}

/// How often there is each mark
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, ToSchema)]
pub struct Counts {
    pub present: u32,
    pub absent: u32,
    pub late: u32,
    pub half_day: u32,
    pub leave: u32,
}

impl Counts {
    pub(crate) fn add(&mut self, mark: Mark, n: u32) {
        *match mark {
            Mark::Present => &mut self.present,
            Mark::Absent => &mut self.absent,
            Mark::Late => &mut self.late,
            Mark::HalfDay => &mut self.half_day,
            Mark::Leave => &mut self.leave,
        } += n;
    }
}

/// Who saved a register last
#[derive(Clone, Serialize, ToSchema)]
pub struct LastSave {
    /// On the phone, when its clock can be right, otherwise when it reached the server
    pub at: DateTime<Utc>,
    pub by: String,
    /// The office has corrected it. Then a teacher cannot change it any more
    pub corrected: bool,
}

/// Who saved these last, by user ID.
async fn names(db: &SchoolDb, saves: &[Sync]) -> Res<HashMap<u64, String>> {
    let ids: BTreeSet<u64> = saves.iter().map(|s| s.marked_by).collect();
    let q = users::Entity::find().filter(users::Column::Id.is_in(ids));
    let rows = db.all(q).await?.into_iter();
    Ok(rows.map(|u| (u.id, u.name)).collect())
}

fn saved(newest: Option<&Sync>, names: &HashMap<u64, String>) -> Option<LastSave> {
    let last = marked(newest)?;
    Some(LastSave {
        at: last.marked_at,
        by: names.get(&last.marked_by).cloned().unwrap_or_default(),
        corrected: last.kind == SyncKind::Corrected,
    })
}

/// From an enrolment to its mark on this day. There is at most one.
fn mark_on(on: NaiveDate) -> RelationDef {
    let mark: RelationDef = student_enrollments::Entity::belongs_to(attendance::Entity)
        .from((En::SchoolId, En::Id))
        .to((A::SchoolId, A::EnrollmentId))
        .into();
    mark.on_condition(move |_, _| A::OnDate.eq(on).into_condition())
}

#[derive(Serialize, ToSchema)]
pub struct DaySection {
    pub section_id: u64,
    pub class_name: String,
    pub section_name: String,
    /// Empty: nobody has marked it
    pub saved: Option<LastSave>,
    pub counts: Counts,
    /// Children of the section who have no mark on this day
    pub without: u32,
    /// No school for this class, says the calendar. Always empty when it is marked
    pub closed: Option<Closed>,
    pub may: MayMark,
}

#[derive(Serialize, ToSchema)]
pub struct AttendanceDay {
    /// The clock of the server. A phone learns from it how wrong its own is
    pub now: DateTime<Utc>,
    /// In India
    pub today: NaiveDate,
    pub on: NaiveDate,
    /// The first day of the school year. There is nothing before it
    pub year_starts_on: NaiveDate,
    /// Those this person may see, in the order of the classes. Without the ones that are empty
    pub sections: Vec<DaySection>,
}

/// One day: which sections are marked. A teacher sees the own ones
#[utoipa::path(get, path = "/attendance", tag = "attendance", params(DayQuery),
    responses((status = 200, body = AttendanceDay), (status = 422, body = ApiError)))]
pub async fn day(a: Auth, Query(q): Query<DayQuery>) -> Res<Json<AttendanceDay>> {
    let now = Utc::now();
    let today = day_of(now).ok_or(NOT_FOUND)?;
    let on = q.on.unwrap_or(today);
    let year = current_year(&a.db).await?;
    check_day(on, today, &year)?;
    let registers = Registers::of(&a, year.id).await?;
    Ok(Json(AttendanceDay {
        now,
        today,
        on,
        year_starts_on: year.starts_on,
        sections: day_sections(&a.db, year.id, &registers, on, today).await?,
    }))
}

/// The registers of one day that somebody may see, in the order of the classes. Without the sections
/// that are empty.
pub(crate) async fn day_sections(
    db: &SchoolDb,
    year: u64,
    registers: &Registers,
    on: NaiveDate,
    today: NaiveDate,
) -> Res<Vec<DaySection>> {
    #[derive(FromQueryResult)]
    struct Count {
        section_id: u64,
        mark: Mark,
        n: i64,
    }
    #[derive(FromQueryResult)]
    struct Without {
        section_id: u64,
        n: i64,
    }
    #[derive(FromQueryResult)]
    struct Newest {
        id: u64,
    }
    let q = classes::Entity::find()
        .order_by_asc(classes::Column::SortOrder)
        .order_by_asc(classes::Column::Id);
    let classes = db.all(q).await?;
    let q = sections::Entity::find().order_by_asc(sections::Column::Name);
    let mut all = db.all(q).await?;
    all.retain(|s| registers.see(s.id));
    let ids: Vec<u64> = all.iter().map(|s| s.id).collect();

    let q = attendance_syncs::Entity::find()
        .filter(Y::OnDate.eq(on))
        .filter(Y::SectionId.is_in(ids.clone()))
        .select_only()
        .column_as(Y::Id.max(), "id")
        .group_by(Y::SectionId);
    let last = db.rows::<_, Newest>(q).await?.into_iter().map(|n| n.id);
    let last = db
        .all(attendance_syncs::Entity::find().filter(Y::Id.is_in(last)))
        .await?;
    let names = names(db, &last).await?;
    let last: HashMap<u64, Sync> = last.into_iter().map(|s| (s.section_id, s)).collect();
    let q = attendance::Entity::find()
        .filter(A::OnDate.eq(on))
        .filter(A::SectionId.is_in(ids.clone()))
        .select_only()
        .column(A::SectionId)
        .column_as(A::Status, "mark")
        .column_as(A::Id.count(), "n")
        .group_by(A::SectionId)
        .group_by(A::Status);
    let mut counts: HashMap<u64, Counts> = HashMap::new();
    for c in db.rows::<_, Count>(q).await? {
        let of = counts.entry(c.section_id).or_default();
        of.add(c.mark, c.n as u32);
    }
    let q = active_enrolled(year)
        .filter(En::SectionId.is_in(ids))
        .join(JoinType::LeftJoin, mark_on(on))
        .filter(A::Id.is_null())
        .select_only()
        .column(En::SectionId)
        .column_as(En::Id.count(), "n")
        .group_by(En::SectionId);
    let without = db.rows::<_, Without>(q).await?.into_iter();
    let without: HashMap<u64, u32> = without.map(|w| (w.section_id, w.n as u32)).collect();
    let calendar = Calendar::load(db, on, on).await?;

    let rows = classes.iter().flat_map(|c| {
        let of_class = all.iter().filter(|s| s.class_id == c.id);
        of_class.filter_map(|s| {
            let (counts, without) = (counts.get(&s.id), without.get(&s.id));
            // Nobody is in it, and nobody was
            if counts.is_none() && without.is_none() {
                return None;
            }
            let last = last.get(&s.id);
            let open = marked(last).is_none();
            let closed = calendar.closed(on, Some(c.id)).filter(|_| open);
            Some(DaySection {
                section_id: s.id,
                class_name: c.name.clone(),
                section_name: s.name.clone(),
                saved: saved(last, &names),
                counts: counts.copied().unwrap_or_default(),
                without: without.copied().unwrap_or_default(),
                closed: closed.cloned(),
                may: registers.may(
                    s.id,
                    last,
                    closed.is_some(),
                    in_time(on, today),
                    on == today,
                ),
            })
        })
    });
    Ok(rows.collect())
}

#[derive(Clone, Serialize, ToSchema)]
pub struct RegisterRow {
    pub id: u64,
    pub student_id: String,
    pub name: String,
    pub name_hi: Option<String>,
    pub roll_no: Option<u16>,
    /// Empty: no mark on this day
    pub mark: Option<Mark>,
    /// The student has approved leave on this day
    pub on_leave: bool,
}

#[derive(Serialize, ToSchema)]
pub struct Register {
    /// The clock of the server
    pub now: DateTime<Utc>,
    /// In India
    pub today: NaiveDate,
    pub section_id: u64,
    pub class_name: String,
    pub section_name: String,
    pub on: NaiveDate,
    /// Goes up with every save. Send it back as `based_on`
    pub version: Option<u64>,
    /// Empty: nobody has marked it, or it was taken back
    pub saved: Option<LastSave>,
    /// No school for this class, says the calendar. Always empty when it is marked
    pub closed: Option<Closed>,
    pub may: MayMark,
    /// By roll number: who was marked here on this day, and who is in the section now and has no
    /// mark on it anywhere
    pub students: Vec<RegisterRow>,
}

/// A child of a register.
#[derive(FromQueryResult)]
struct Child {
    id: u64,
    enrollment_id: u64,
    student_id: String,
    name: String,
    name_hi: Option<String>,
    status: String,
    roll_no: Option<u16>,
    mark: Option<Mark>,
    alerted_at: Option<DateTime<Utc>>,
}

/// Who belongs to a register: everybody marked in this section on this day, also when they have left
/// or moved since, and who is in it now and has no mark on this day in any section.
async fn children(db: &SchoolDb, year: u64, section: u64, on: NaiveDate) -> Res<Vec<Child>> {
    let student: RelationDef = student_enrollments::Entity::belongs_to(students::Entity)
        .from((En::SchoolId, En::StudentId))
        .to((St::SchoolId, St::Id))
        .into();
    let here = student_enrollments::Entity::find()
        .join(JoinType::InnerJoin, student)
        .join(JoinType::InnerJoin, mark_on(on))
        .filter(A::SectionId.eq(section));
    let open = active_enrolled(year)
        .filter(En::SectionId.eq(section))
        .join(JoinType::LeftJoin, mark_on(on))
        .filter(A::Id.is_null());
    let mut all: Vec<Child> = vec![];
    for q in [here, open] {
        let q = q
            .select_only()
            .columns([St::Id, St::Name, St::NameHi, St::Status])
            .column_as(St::AdmissionNo, "student_id")
            .column_as(En::Id, "enrollment_id")
            .column(En::RollNo)
            .column_as(A::Status, "mark")
            .column(A::AlertedAt);
        all.extend(db.rows::<_, Child>(q).await?);
    }
    all.sort_by_key(|c| (c.roll_no.is_none(), c.roll_no, c.id));
    Ok(all)
}

/// One section on one day, with its children
#[utoipa::path(get, path = "/attendance/sections/{id}", tag = "attendance", params(("id" = u64, Path), DayQuery),
    responses((status = 200, body = Register), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn register(
    a: Auth,
    Path(id): Path<u64>,
    Query(q): Query<DayQuery>,
) -> Res<Json<Register>> {
    let db = &a.db;
    let now = Utc::now();
    let today = day_of(now).ok_or(NOT_FOUND)?;
    let on = q.on.unwrap_or(today);
    let year = current_year(db).await?;
    let registers = Registers::of(&a, year.id).await?;
    let q = sections::Entity::find_by_id(id);
    let section = db.one(q).await?.filter(|s| registers.see(s.id));
    let section = section.ok_or(NOT_FOUND)?;
    check_day(on, today, &year)?;
    // Before the marks: a save in between makes this version an old one, and it is refused. The other
    // way round old marks would pass for the new ones
    let last = newest(db, id, on).await?;
    let students = children(db, year.id, id, on).await?;
    let ids: Vec<u64> = students.iter().map(|c| c.id).collect();
    let away = on_leave(db, on, &ids).await?;
    let names = names(db, last.as_slice()).await?;
    let closed = closed_open(db, &section, on, last.as_ref()).await?;
    Ok(Json(Register {
        now,
        today,
        section_id: id,
        class_name: class_of(db, &section).await?,
        section_name: section.name,
        on,
        version: last.as_ref().map(|l| l.id),
        saved: saved(last.as_ref(), &names),
        may: registers.may(
            id,
            last.as_ref(),
            closed.is_some(),
            in_time(on, today),
            on == today,
        ),
        closed,
        students: students
            .into_iter()
            .map(|c| RegisterRow {
                on_leave: away.contains(&c.id),
                id: c.id,
                student_id: c.student_id,
                name: c.name,
                name_hi: c.name_hi,
                roll_no: c.roll_no,
                mark: c.mark,
            })
            .collect(),
    }))
}

/// Why there is no school for this section, when nobody has marked the day.
async fn closed_open(
    db: &SchoolDb,
    section: &sections::Model,
    on: NaiveDate,
    newest: Option<&Sync>,
) -> Res<Option<Closed>> {
    if marked(newest).is_some() {
        return Ok(None);
    }
    let calendar = Calendar::load(db, on, on).await?;
    Ok(calendar.closed(on, Some(section.class_id)).cloned())
}

async fn class_of(db: &SchoolDb, section: &sections::Model) -> Res<String> {
    let q = classes::Entity::find_by_id(section.class_id);
    Ok(db.one(q).await?.ok_or(NOT_FOUND)?.name)
}

// ── Messages to the parents ─────────────────────────────────────────────────

/// What a mark is called, in Hindi and English.
fn words(mark: Mark) -> (&'static str, &'static str) {
    match mark {
        Mark::Present => ("उपस्थित", "present"),
        Mark::Absent => ("अनुपस्थित", "absent"),
        Mark::Late => ("देर से", "late"),
        Mark::HalfDay => ("आधा दिन", "half day"),
        Mark::Leave => ("छुट्टी पर", "on leave"),
    }
}

/// Title and text, for a child who is absent now, or who is not any more: `mark` is empty when there
/// is none for the day any more. In both languages, because the server does not know which one a
/// parent reads. The Hindi speaks of the attendance, so that it says neither "he" nor "she".
fn message_text(child: &Child, on: NaiveDate, mark: Option<Mark>) -> (String, String) {
    let name = &child.name;
    let name_hi = child.name_hi.as_ref().unwrap_or(name);
    let day = on.format("%d/%m/%Y");
    if mark == Some(Mark::Absent) {
        let title = format!("Absent: {name} / अनुपस्थित");
        let body = format!(
            "{name_hi} की {day} की हाज़िरी में अनुपस्थित लिखा गया है। \
             अगर आपको यह पता नहीं था, तो कृपया तुरंत स्कूल को फ़ोन करें।\n\n\
             {name} was marked absent on {day}. \
             If you did not know this, please call the school at once."
        );
        return (title, body);
    }
    let (now_hi, now) = match mark.map(words) {
        Some((hi, en)) => (
            format!("सुधारी गई है। अब लिखा है: {hi}।"),
            format!("corrected. It now says: {en}."),
        ),
        None => ("वापस ले ली गई है।".into(), "taken back.".into()),
    };
    let title = format!("Attendance corrected: {name} / हाज़िरी में सुधार");
    let body = format!(
        "{name_hi} की {day} की हाज़िरी {now_hi} \
         अनुपस्थित होने का संदेश अब लागू नहीं है।\n\n\
         The attendance of {name} for {day} was {now} \
         The message about absence no longer holds."
    );
    (title, body)
}

// ── Saving ──────────────────────────────────────────────────────────────────

/// A child whose mark becomes another one, or none.
type Step<'a> = (&'a Child, Option<Mark>);

/// One section on one day, held until the end of the transaction.
struct Held {
    year: academic_years::Model,
    section: sections::Model,
    on: NaiveDate,
}

impl Held {
    /// The year, then the section, and `write` goes on with the students and the logins, the order of
    /// `lock_users`. So two saves of one section take turns, those of others do not wait, and nobody
    /// is moved, linked or leaves in between.
    async fn take(db: &SchoolDb, section: u64, on: NaiveDate) -> Res<Self> {
        let year = shared_year(db).await?;
        let q = sections::Entity::find_by_id(section).lock_exclusive();
        let section = db.one(q).await?.ok_or(NOT_FOUND)?;
        Ok(Self { year, section, on })
    }

    /// The number of the save that was sent with this ID before, by the same person for the same
    /// register. Any other use of the ID is refused.
    async fn sent_before(&self, a: &Auth, client_id: &str, back: bool) -> Res<Option<u64>> {
        let q = attendance_syncs::Entity::find().filter(Y::ClientId.eq(client_id));
        let Some(sync) = a.db.one(q).await? else {
            return Ok(None);
        };
        let same = (sync.marked_by, sync.section_id, sync.on_date)
            == (a.user.id, self.section.id, self.on);
        match same && back == (sync.kind == SyncKind::TakenBack) {
            true => Ok(Some(sync.id)),
            false => Err(err(StatusCode::CONFLICT, "already_exists")),
        }
    }

    async fn children(&self, db: &SchoolDb) -> Res<Vec<Child>> {
        children(db, self.year.id, self.section.id, self.on).await
    }

    /// Writes these marks and tells the parents. `keeps_marker`: the marks stay those of whoever made
    /// them, because nobody marks them again.
    async fn write(
        &self,
        a: &Auth,
        steps: &[Step<'_>],
        in_time: bool,
        keeps_marker: bool,
    ) -> Res<()> {
        let db = &a.db;
        // Absent, and the parents do not know. Or they were told so, and it holds no longer
        let news = steps.iter().filter(|(c, new)| match new {
            Some(Mark::Absent) => in_time && c.status == "ACTIVE" && c.alerted_at.is_none(),
            _ => c.alerted_at.is_some(),
        });
        let news: Vec<&Step> = news.collect();
        let mut about: Vec<u64> = news.iter().map(|(c, _)| c.id).collect();
        about.sort_unstable();
        let mut parents = parents_of_each(db, &about).await?;
        if !about.is_empty() {
            // Before the first row that names one of them. Shared, because nothing of them changes:
            // sections with brothers and sisters do not wait for each other. A child who logs in on
            // a new phone holds the same in the same order
            let q = students::Entity::find()
                .filter(St::Id.is_in(about))
                .order_by_asc(St::Id);
            db.all(held_in_order(q.lock_shared())).await?;
            let mut logins: BTreeSet<u64> = parents.values().flatten().copied().collect();
            logins.insert(a.user.id);
            let q = users::Entity::find()
                .filter(users::Column::Id.is_in(logins))
                .order_by_asc(users::Column::Id);
            db.all(held_in_order(q.lock_shared())).await?;
        }

        let (there, new): (Vec<&Step>, Vec<&Step>) =
            steps.iter().partition(|(c, _)| c.mark.is_some());
        let rows = new.into_iter().filter_map(|(c, mark)| {
            Some(attendance::ActiveModel {
                enrollment_id: Set(c.enrollment_id),
                section_id: Set(self.section.id),
                on_date: Set(self.on),
                status: Set((*mark)?),
                marked_by: Set(a.user.id),
                ..Default::default()
            })
        });
        db.insert_many(rows.collect()).await?;
        // A child has one row for a day
        let day = || A::OnDate.eq(self.on);
        let of = |mark: Option<Mark>| {
            let these = there.iter().filter(move |(_, new)| *new == mark);
            these.map(|(c, _)| c.enrollment_id).collect::<Vec<_>>()
        };
        let gone = of(None);
        if !gone.is_empty() {
            let q = attendance::Entity::delete_many().filter(day());
            db.delete(q.filter(A::EnrollmentId.is_in(gone))).await?;
        }
        for mark in Mark::iter() {
            let these = of(Some(mark));
            if these.is_empty() {
                continue;
            }
            let mut q = attendance::Entity::update_many()
                .col_expr(A::Status, Expr::value(mark))
                .col_expr(A::AlertedAt, Expr::value(None::<DateTime<Utc>>))
                .filter(day());
            if !keeps_marker {
                q = q.col_expr(A::MarkedBy, Expr::value(a.user.id));
            }
            db.update(q.filter(A::EnrollmentId.is_in(these))).await?;
        }

        // Without a parent who can log in there is nobody to tell
        let told = news.into_iter().filter_map(|(c, new)| {
            let to = parents.remove(&c.id)?.into_iter().collect();
            let (title, body) = message_text(c, self.on, *new);
            let absent = *new == Some(Mark::Absent);
            let message = About {
                kind: if absent { "absent" } else { "absent_corrected" },
                title,
                body,
                student: Some(c.id),
                by: None,
                to,
            };
            Some((absent.then_some(c.enrollment_id), message))
        });
        let (absent, messages): (Vec<_>, Vec<_>) = told.unzip();
        let absent: Vec<u64> = absent.into_iter().flatten().collect();
        if !absent.is_empty() {
            let q = attendance::Entity::update_many()
                .col_expr(A::AlertedAt, Expr::value(Utc::now()))
                .filter(day());
            db.update(q.filter(A::EnrollmentId.is_in(absent))).await?;
        }
        tell(db, messages).await
    }

    /// Notes the save. Its number is the new version.
    async fn note(
        &self,
        a: &Auth,
        client_id: String,
        kind: SyncKind,
        marked_at: DateTime<Utc>,
    ) -> Res<u64> {
        let row = attendance_syncs::ActiveModel {
            client_id: Set(client_id),
            section_id: Set(self.section.id),
            on_date: Set(self.on),
            kind: Set(kind),
            marked_by: Set(a.user.id),
            marked_at: Set(marked_at),
            ..Default::default()
        };
        Ok(a.db.insert(row).await?)
    }

    /// `data` for the log, with the class, the section and the day.
    async fn named(&self, db: &SchoolDb, data: Value) -> Res<Value> {
        let class = class_of(db, &self.section).await?;
        let mut all = json!({ "class": class, "name": self.section.name, "date": self.on });
        if let (Some(all), Value::Object(data)) = (all.as_object_mut(), data) {
            all.extend(data);
        }
        Ok(all)
    }

    async fn log(&self, a: &Auth, action: &str, change: Change, reason: Option<String>) -> Res<()> {
        let (entity, id) = ("section", self.section.id);
        let Change { before, after } = change.clone();
        match reason {
            Some(why) => {
                let about = (entity, id);
                a.db.audit_because(&a.actor, action, about, change, why)
                    .await
            }
            None => {
                a.db.audit(&a.actor, action, entity, Some(id), before, after)
                    .await
            }
        }
    }
}

/// For the log: these children, each with the mark before or after.
fn marks<'a>(steps: &[Step<'a>], of: impl Fn(&Step<'a>) -> Option<Mark>) -> Value {
    let rows = steps.iter();
    let rows =
        rows.map(|s| json!({ "student_id": s.0.student_id, "name": s.0.name, "mark": of(s) }));
    json!({ "marks": rows.collect::<Vec<_>>() })
}

/// The ID that the phone or the browser made for a save, written in one way only.
pub(crate) fn uuid(typed: &str) -> Res<String> {
    let id = Uuid::try_parse(typed).map_err(|_| bad("not_understood"))?;
    Ok(id.hyphenated().to_string())
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct OneMark {
    /// The student, by `id`
    id: u64,
    /// Empty: no mark, such as for a child who was not in the class yet
    mark: Option<Mark>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SaveRegister {
    /// A UUID the phone made for this save. The same one again changes nothing
    client_id: String,
    section_id: u64,
    on: NaiveDate,
    /// When the person pressed save, on the clock of the phone
    marked_at: DateTime<Utc>,
    /// `version` of the register this was made from. Empty: it had none
    based_on: Option<u64>,
    /// Up to 200. Children who are not named keep what they have
    marks: Vec<OneMark>,
    /// For a correction. Up to 300 letters
    reason: Option<String>,
}

#[derive(Serialize, ToSchema)]
pub struct SavedRegister {
    pub version: u64,
    /// Students whose mark was not taken: they are not in this section any more, or were marked in
    /// another one on that day
    pub left_out: Vec<u64>,
    /// Students who were sent as absent and stand as on leave, because their leave is approved
    pub leave_instead: Vec<u64>,
}

/// Mark a section, or correct it with a reason
///
/// A student with approved leave who is sent as absent is saved as on leave, unless somebody who may
/// correct gives a reason.
///
/// 409 `attendance_changed`: somebody else has saved it in the meantime. Load it again.
#[utoipa::path(post, path = "/attendance", tag = "attendance",
    responses((status = 200, body = SavedRegister), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn save(a: Auth, Json(b): Json<SaveRegister>) -> Res<Json<SavedRegister>> {
    let db = &a.db;
    let client_id = uuid(&b.client_id)?;
    if b.marks.len() > MARKS_MAX {
        return Err(bad("too_many_rows"));
    }
    let wanted: BTreeMap<u64, Option<Mark>> = b.marks.iter().map(|m| (m.id, m.mark)).collect();
    if wanted.len() != b.marks.len() {
        return Err(bad("not_understood"));
    }
    let reason = b.reason.as_deref().map(reason_of).transpose()?;
    let left_out = |children: &[Child]| {
        let here: HashSet<u64> = children.iter().map(|c| c.id).collect();
        let marked = wanted.iter().filter(|(_, mark)| mark.is_some());
        marked
            .map(|(id, _)| *id)
            .filter(|id| !here.contains(id))
            .collect()
    };

    let held = Held::take(db, b.section_id, b.on).await?;
    // Before the rights: what was saved is saved, also when the section has another teacher now
    if let Some(version) = held.sent_before(&a, &client_id, false).await? {
        let children = held.children(db).await?;
        // Sent as absent, and it stands as on leave
        let instead = children.iter().filter(|c| {
            wanted.get(&c.id) == Some(&Some(Mark::Absent)) && c.mark == Some(Mark::Leave)
        });
        return Ok(Json(SavedRegister {
            version,
            left_out: left_out(&children),
            leave_instead: instead.map(|c| c.id).collect(),
        }));
    }
    let id = held.section.id;
    let registers = Registers::of(&a, held.year.id).await?;
    if !registers.mark(id) {
        return Err(NOT_FOUND);
    }
    let now = Utc::now();
    let today = day_of(now).ok_or(NOT_FOUND)?;
    check_day(b.on, today, &held.year)?;

    let last = newest(db, id, b.on).await?;
    let was_marked = marked(last.as_ref()).is_some();
    let closed = closed_open(db, &held.section, b.on, last.as_ref())
        .await?
        .is_some();
    let in_time = in_time(b.on, today);
    // Marked on the day itself, and the phone was offline until now
    let own_day = b.on == today || (in_time && day_of(b.marked_at) == Some(b.on));
    // Somebody who may not correct has nothing to give a reason for
    let reason = reason.filter(|_| registers.correct(id));
    let may = registers.may(id, last.as_ref(), closed, in_time, own_day);
    if may == MayMark::No {
        return Err(match (was_marked, closed) {
            (true, _) => bad("attendance_closed"),
            (false, true) => bad("school_closed"),
            (false, false) => bad("day_too_old"),
        });
    }
    // Before the reason: somebody whose screen is old must first see what stands there now
    if b.based_on != last.map(|l| l.id) {
        return Err(err(StatusCode::CONFLICT, "attendance_changed"));
    }
    if may == MayMark::WithReason && reason.is_none() {
        return Err(bad("reason_needed"));
    }

    let children = held.children(db).await?;
    let ids: Vec<u64> = children.iter().map(|c| c.id).collect();
    let away = on_leave(db, b.on, &ids).await?;
    let mut counts = Counts::default();
    let mut steps: Vec<Step> = vec![];
    let mut leave_instead = vec![];
    for c in &children {
        let mut mark = wanted.get(&c.id).copied().unwrap_or(c.mark);
        // A phone that did not know of the leave. With a reason somebody means it
        let sent_absent = wanted.get(&c.id) == Some(&Some(Mark::Absent));
        if sent_absent && reason.is_none() && away.contains(&c.id) {
            mark = Some(Mark::Leave);
            leave_instead.push(c.id);
        }
        if let Some(mark) = mark {
            counts.add(mark, 1);
        }
        if mark != c.mark {
            steps.push((c, mark));
        }
    }
    if counts == Counts::default() {
        return Err(bad("nothing_marked"));
    }
    held.write(&a, &steps, in_time, false).await?;
    let kind = match was_marked && reason.is_some() {
        true => SyncKind::Corrected,
        false => SyncKind::Marked,
    };
    // A clock that is wrong says nothing about when it was
    let possible = b.marked_at <= now && day_of(b.marked_at).is_some_and(|day| day >= b.on);
    // As exact as the column, so that the log says the same
    let marked_at = if possible { b.marked_at } else { now };
    let marked_at = marked_at.trunc_subsecs(3);
    let version = held.note(&a, client_id, kind, marked_at).await?;

    // On a later day the log also says when it was marked, for which there is only the phone's word
    let noted = |mut data: Value| {
        if b.on != today {
            data["marked_at"] = json!(marked_at);
        }
        data
    };
    if !was_marked {
        let counts = serde_json::to_value(counts).map_err(internal)?;
        let change = Change {
            before: None,
            after: Some(noted(held.named(db, counts).await?)),
        };
        held.log(&a, "attendance_marked", change, reason).await?;
    } else if !steps.is_empty() {
        let change = Change {
            before: Some(held.named(db, marks(&steps, |s| s.0.mark)).await?),
            after: Some(noted(held.named(db, marks(&steps, |s| s.1)).await?)),
        };
        held.log(&a, "attendance_changed", change, reason).await?;
    }
    let left_out = left_out(&children);
    a.db.commit().await?;
    Ok(Json(SavedRegister {
        version,
        left_out,
        leave_instead,
    }))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct TakeBack {
    /// A UUID made for this step. The same one again changes nothing
    client_id: String,
    section_id: u64,
    on: NaiveDate,
    based_on: u64,
    /// Up to 300 letters
    reason: String,
}

/// Take back a whole day that was marked by mistake, such as a holiday
#[utoipa::path(post, path = "/attendance/take-back", tag = "attendance",
    responses((status = 204), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn take_back(a: Auth, Json(b): Json<TakeBack>) -> Res<StatusCode> {
    let db = &a.db;
    let client_id = uuid(&b.client_id)?;
    let reason = reason_of(&b.reason)?;
    let held = Held::take(db, b.section_id, b.on).await?;
    if held.sent_before(&a, &client_id, true).await?.is_some() {
        return Ok(StatusCode::NO_CONTENT);
    }
    let registers = Registers::of(&a, held.year.id).await?;
    if !registers.correct(held.section.id) {
        return Err(NOT_FOUND);
    }
    let now = Utc::now();
    let today = day_of(now).ok_or(NOT_FOUND)?;
    check_day(b.on, today, &held.year)?;
    let last = newest(db, held.section.id, b.on).await?;
    if marked(last.as_ref()).is_none_or(|l| l.id != b.based_on) {
        return Err(err(StatusCode::CONFLICT, "attendance_changed"));
    }
    let children = held.children(db).await?;
    let marked = children.iter().filter(|c| c.mark.is_some());
    let steps: Vec<Step> = marked.map(|c| (c, None)).collect();
    held.write(&a, &steps, in_time(b.on, today), false).await?;
    held.note(&a, client_id, SyncKind::TakenBack, now).await?;
    let change = Change {
        before: Some(held.named(db, marks(&steps, |s| s.0.mark)).await?),
        after: None,
    };
    held.log(&a, "attendance_taken_back", change, Some(reason))
        .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// ── Approved leave ──────────────────────────────────────────────────────────

/// A day on which a student stands as absent, in the register of one section.
pub(crate) struct Absence {
    section: u64,
    on: NaiveDate,
    /// The newest save of that register
    last: Option<Sync>,
}

impl Absence {
    /// Who saved that register last. The copy of this save names them again.
    pub(crate) fn marked_by(&self) -> Option<u64> {
        self.last.as_ref().map(|s| s.marked_by)
    }
}

/// Where a student stands as absent on these days. The caller holds the sections.
pub(crate) async fn absences(
    db: &SchoolDb,
    enrollment: u64,
    from: NaiveDate,
    to: NaiveDate,
) -> Res<Vec<Absence>> {
    let q = attendance::Entity::find()
        .filter(A::EnrollmentId.eq(enrollment))
        .filter(A::OnDate.between(from, to))
        .filter(A::Status.eq(Mark::Absent))
        .order_by_asc(A::OnDate);
    let mut all = vec![];
    for mark in db.all(q).await? {
        all.push(Absence {
            section: mark.section_id,
            on: mark.on_date,
            last: newest(db, mark.section_id, mark.on_date).await?,
        });
    }
    Ok(all)
}

/// Leave was approved for days on which this student stands as absent: these marks become "on leave",
/// nothing else changes, and the parents who were told hear that it holds no longer. Each register gets
/// a new version that says what the newest one said, so it locks nothing for the teacher. The caller
/// holds the year, the sections, the student and the logins.
pub(crate) async fn absent_to_leave(
    a: &Auth,
    year: &academic_years::Model,
    sections: &[sections::Model],
    student: u64,
    all: Vec<Absence>,
) -> Res<()> {
    let db = &a.db;
    let today = day_of(Utc::now()).ok_or(NOT_FOUND)?;
    for Absence { section, on, last } in all {
        let section = sections.iter().find(|s| s.id == section);
        let held = Held {
            year: year.clone(),
            section: section.ok_or(NOT_FOUND)?.clone(),
            on,
        };
        let children = held.children(db).await?;
        let child = children.iter().find(|c| c.id == student);
        let steps = [(child.ok_or(NOT_FOUND)?, Some(Mark::Leave))];
        held.write(a, &steps, in_time(on, today), true).await?;
        if let Some(last) = last {
            let row = attendance_syncs::ActiveModel {
                client_id: Set(Uuid::new_v4().to_string()),
                section_id: Set(last.section_id),
                on_date: Set(on),
                kind: Set(last.kind),
                marked_by: Set(last.marked_by),
                marked_at: Set(last.marked_at),
                ..Default::default()
            };
            db.insert(row).await?;
        }
        let change = Change {
            before: Some(held.named(db, marks(&steps, |s| s.0.mark)).await?),
            after: Some(held.named(db, marks(&steps, |s| s.1)).await?),
        };
        held.log(a, "attendance_changed", change, None).await?;
    }
    Ok(())
}

// ── Families ────────────────────────────────────────────────────────────────

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct MonthQuery {
    /// The student, by `id`
    student: u64,
    /// Such as 2026-12. Empty: this month, in India
    month: Option<String>,
}

#[derive(Serialize, FromQueryResult, ToSchema)]
pub struct MyDay {
    pub on: NaiveDate,
    pub mark: Mark,
}

/// A day without school
#[derive(Serialize, ToSchema)]
pub struct MyClosedDay {
    pub on: NaiveDate,
    /// The name of the holiday. Empty for a weekly day off
    pub title: Option<String>,
    pub title_hi: Option<String>,
}

#[derive(Serialize, ToSchema)]
pub struct MyMonth {
    /// In India
    pub today: NaiveDate,
    /// Such as 2026-12
    pub month: String,
    /// The first day of the school year. There is nothing to show before its month
    pub year_starts_on: NaiveDate,
    /// Only the days that were marked, oldest first
    pub days: Vec<MyDay>,
    pub counts: Counts,
    /// Days of the whole month, also ahead, on which the class of the child has no school. Without
    /// those that were marked, oldest first
    pub closed: Vec<MyClosedDay>,
}

/// One month of a child of mine, or of myself as a student
#[utoipa::path(get, path = "/me/attendance", tag = "attendance", params(MonthQuery),
    responses((status = 200, body = MyMonth), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn my_month(a: Auth, Query(q): Query<MonthQuery>) -> Res<Json<MyMonth>> {
    let db = &a.db;
    let today = day_of(Utc::now()).ok_or(NOT_FOUND)?;
    let month = q.month.unwrap_or(today.format("%Y-%m").to_string());
    let (first, last) = days_of(&month).ok_or(bad("not_understood"))?;
    let mine = students::Entity::find_by_id(q.student).filter(my_students(&a).await?);
    let student = db.one(mine).await?.ok_or(NOT_FOUND)?;
    // Of every year: a month can lie in an earlier one
    let q = student_enrollments::Entity::find().filter(En::StudentId.eq(student.id));
    let q = match a.preview.as_ref().and_then(|scope| scope.section) {
        Some((year, section)) => q
            .filter(En::AcademicYearId.eq(year))
            .filter(En::SectionId.eq(section)),
        None => q,
    };
    let enrolled = db.all(q).await?;
    let class_in: HashMap<u64, u64> = enrolled
        .iter()
        .map(|e| (e.academic_year_id, e.class_id))
        .collect();
    let enrolled = enrolled.into_iter().map(|e| e.id);
    let q = attendance::Entity::find()
        .filter(A::EnrollmentId.is_in(enrolled))
        .filter(A::OnDate.between(first, last))
        .select_only()
        .column_as(A::OnDate, "on")
        .column_as(A::Status, "mark")
        .order_by_asc(A::OnDate);
    let days: Vec<MyDay> = db.rows(q).await?;
    let mut counts = Counts::default();
    for day in &days {
        counts.add(day.mark, 1);
    }
    let calendar = Calendar::load(db, first, last).await?;
    let marked: HashSet<NaiveDate> = days.iter().map(|d| d.on).collect();
    let open = first.iter_days().take_while(|day| *day <= last);
    let open = open.filter(|day| !marked.contains(day));
    let closed = open.filter_map(|on| {
        let class = class_in.get(&calendar.year_of(on)?.id)?;
        let why = calendar.closed(on, Some(*class))?.clone();
        Some(MyClosedDay {
            on,
            title: why.title,
            title_hi: why.title_hi,
        })
    });
    let closed = closed.collect();
    Ok(Json(MyMonth {
        today,
        month,
        year_starts_on: current_year(db).await?.starts_on,
        days,
        counts,
        closed,
    }))
}

/// The first and the last day of a month such as 2026-12.
pub(crate) fn days_of(month: &str) -> Option<(NaiveDate, NaiveDate)> {
    let digit = |(i, b): (usize, u8)| {
        if i == 4 {
            b == b'-'
        } else {
            b.is_ascii_digit()
        }
    };
    if month.len() != 7 || !month.bytes().enumerate().all(digit) {
        return None;
    }
    let first = NaiveDate::from_ymd_opt(month[..4].parse().ok()?, month[5..].parse().ok()?, 1)?;
    Some((first, (first + Months::new(1)).pred_opt()?))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn child(name: &str, name_hi: Option<&str>) -> Child {
        Child {
            id: 1,
            enrollment_id: 1,
            student_id: "1001".into(),
            name: name.into(),
            name_hi: name_hi.map(Into::into),
            status: "ACTIVE".into(),
            roll_no: None,
            mark: None,
            alerted_at: None,
        }
    }

    #[test]
    fn the_messages_have_both_languages_and_fit() {
        let asha = child("Asha Kumari", Some("आशा कुमारी"));
        let on: NaiveDate = "2026-12-28".parse().unwrap();
        let read = |mark: Option<Mark>| {
            let (title, body) = message_text(&asha, on, mark);
            let (hindi, english) = body.split_once("\n\n").unwrap();
            for (part, name) in [(hindi, "आशा कुमारी"), (english, "Asha Kumari")]
            {
                assert!(part.contains(name) && part.contains("28/12/2026"), "{part}");
            }
            (title, hindi.to_string(), english.to_string())
        };
        let (title, hindi, english) = read(Some(Mark::Absent));
        assert_eq!(title, "Absent: Asha Kumari / अनुपस्थित");
        assert!(hindi.contains("अनुपस्थित लिखा गया है") && hindi.contains("तुरंत स्कूल को फ़ोन करें"));
        assert_eq!(
            english,
            "Asha Kumari was marked absent on 28/12/2026. \
             If you did not know this, please call the school at once."
        );
        let mut seen = HashSet::new();
        for (mark, hi, en) in [
            (
                Some(Mark::Present),
                "अब लिखा है: उपस्थित।",
                "now says: present.",
            ),
            (Some(Mark::Late), "अब लिखा है: देर से।", "now says: late."),
            (
                Some(Mark::HalfDay),
                "अब लिखा है: आधा दिन।",
                "now says: half day.",
            ),
            (
                Some(Mark::Leave),
                "अब लिखा है: छुट्टी पर।",
                "now says: on leave.",
            ),
            (None, "वापस ले ली गई है।", "was taken back."),
        ] {
            let (title, hindi, english) = read(mark);
            assert_eq!(title, "Attendance corrected: Asha Kumari / हाज़िरी में सुधार");
            assert!(
                hindi.contains(hi) && english.contains(en),
                "{hindi} {english}"
            );
            assert!(hindi.ends_with("अनुपस्थित होने का संदेश अब लागू नहीं है।"));
            assert!(english.ends_with("The message about absence no longer holds."));
            assert!(seen.insert(english));
        }
        // Without a Hindi name the other one, and as long as the columns let a name be
        let long = "ज".repeat(100);
        for c in [child(&long, None), child(&long, Some(&long))] {
            for mark in Mark::iter().map(Some).chain([None]) {
                let (title, body) = message_text(&c, on, mark);
                assert!(title.chars().count() <= 150 && body.chars().count() <= 1000);
                assert_eq!(body.matches(&long).count(), 2);
            }
        }
    }

    #[test]
    fn what_somebody_may_do_with_a_register() {
        let person = |mark: bool, correct: bool| Registers {
            user: 1,
            see: [Sections::All, Sections::Only(vec![5])],
            mark: Sections::Only(if mark { vec![5, 6] } else { vec![] }),
            correct,
        };
        let save = |kind: SyncKind, by: u64| Sync {
            id: 1,
            school_id: 1,
            client_id: String::new(),
            section_id: 5,
            on_date: NaiveDate::MIN,
            kind,
            marked_by: by,
            marked_at: Utc::now(),
        };
        let (teacher, office, principal) =
            (person(true, false), person(true, true), person(false, true));
        use {MayMark::*, SyncKind::*};
        // Newest save, then in time, on the own day: the teacher, the office
        for (newest, in_time, own_day, t, o) in [
            (None, true, true, Save, Save),
            (None, true, false, Save, Save),
            (None, false, false, No, WithReason),
            (Some(save(TakenBack, 2)), true, false, Save, Save),
            (Some(save(TakenBack, 2)), false, false, No, WithReason),
            (Some(save(Marked, 1)), true, true, Save, Save),
            (Some(save(Marked, 1)), true, false, No, WithReason),
            (Some(save(Marked, 2)), true, true, Save, WithReason),
            (Some(save(Marked, 2)), true, false, No, WithReason),
            (Some(save(Corrected, 1)), true, true, No, WithReason),
            (Some(save(Corrected, 2)), true, true, No, WithReason),
        ] {
            let newest = newest.as_ref();
            for closed in [false, true] {
                // A day without marks that the calendar closes, also today. Marks win
                let (t, o) = match closed && marked(newest).is_none() {
                    true => (No, WithReason),
                    false => (t, o),
                };
                let may =
                    |who: &Registers, section| who.may(section, newest, closed, in_time, own_day);
                assert_eq!(may(&teacher, 5), t, "{newest:?} {closed}");
                assert_eq!(may(&office, 5), o, "{newest:?} {closed}");
                assert_eq!(may(&principal, 5), No);
                // Marking works only where the students are seen
                assert_eq!(may(&office, 6), No);
            }
        }
    }

    #[test]
    fn a_month_is_read_only_in_one_way() {
        let days = |m: &str| days_of(m).map(|(a, b)| (a.to_string(), b.to_string()));
        assert_eq!(
            days("2028-02"),
            Some(("2028-02-01".into(), "2028-02-29".into()))
        );
        assert_eq!(days("9999-12").unwrap().1, "9999-12-31");
        for wrong in [
            "",
            "2026",
            "2026-13",
            "2026-00",
            "2026-1",
            "26-12",
            "2026-12-01",
            "+026-12",
            "2026/12",
            "२०-1",
        ] {
            assert_eq!(days(wrong), None, "{wrong}");
        }
        let beyond = DateTime::<Utc>::MAX_UTC;
        assert_eq!(day_of(beyond), None);
    }
}
