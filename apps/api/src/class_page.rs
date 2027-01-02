//! Schools think in classes, so everybody who works here starts from them: `my_classes` has every class
//! this person can open, with what is going on there today, and `activity` what happened in one of them.
//! Neither gives a right: each part shows what its own page would show, asked in the same places, and
//! a part that is off is not there.

use crate::{
    attendance::{Counts, DaySection, LastSave, MayMark, Registers, day_of, day_sections},
    auth::Auth,
    calendar::{Calendar, Closed},
    db::SchoolDb,
    error::*,
    homework::{HomeworkSubject, Places, of_year, subject_of_homework, teacher_of_homework},
    models::*,
    modules::{Module, Modules},
    people::{active_enrolled, current_year},
    rights::{Permission, Sections, Subjects},
    student_leave::LeaveRights,
    substitutes,
    timetable::{Lesson, Period, SectionName, all_sections, lessons, section_named, shown_periods},
};
use axum::{
    Json,
    extract::{Path, Query},
};
use chrono::{DateTime, Datelike, FixedOffset, NaiveDate, NaiveTime, TimeZone, Utc};
use sea_orm::{
    sea_query::{Condition, Expr, ExprTrait},
    *,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap};
use utoipa::{IntoParams, ToSchema};

/// Of what happened, at a time
const PAGE: usize = 20;

// ── What somebody sees of a class ───────────────────────────────────────────

/// A part of a class that this person can open
#[derive(Clone, Copy, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ClassPart {
    Students,
    Attendance,
    Assignments,
    /// In at least one subject
    NewAssignment,
    Timetable,
    /// Leave of the students
    Leave,
    /// Class tests of the subjects this person sees here
    ClassTests,
    /// Term exam marks of the gradebook, of the subjects this person sees here
    TermMarks,
    /// Set up a PTM for the section: where this person may. The page says when the office sets one day
    Ptm,
}

/// What this person may see where, for the parts that the school has now.
struct Reach {
    named: Vec<teacher_assignments::Model>,
    /// The set-up of the school: every class with its teachers and the number of students
    school: bool,
    students: Sections,
    attendance: Option<Registers>,
    /// Belongs to the module of the attendance
    leave: Option<LeaveRights>,
    homework: Option<Places>,
    timetable: Option<Sections>,
    calendar: bool,
    /// Of the module Exams: the subjects whose marks this person sees
    marks: Option<Subjects>,
    /// Of the module Ptm: where this person may set up a PTM
    ptm: Option<Sections>,
}

impl Reach {
    async fn of(a: &Auth, year: u64) -> Res<Self> {
        let modules = Modules::load(&a.db).await?;
        let named = a.named(year).await?;
        Ok(Self {
            school: a.rights.has(Permission::SeeSchool),
            students: a.sections(Permission::SeeStudents, year).await?,
            attendance: match modules.on(Module::Attendance) {
                true => Some(Registers::of(a, year).await?),
                false => None,
            },
            leave: match modules.on(Module::Attendance) {
                true => Some(LeaveRights::of(a, year).await?),
                false => None,
            },
            homework: match modules.on(Module::Assignments) {
                true => Some(Places::of(a, year).await?),
                false => None,
            },
            // A teacher sees the whole week of the own sections without the right
            timetable: modules.on(Module::Timetable).then(|| {
                match a.rights.has(Permission::SeeTimetable) {
                    true => Sections::All,
                    false => Sections::Only(named.iter().map(|n| n.section_id).collect()),
                }
            }),
            calendar: modules.on(Module::Calendar),
            marks: match modules.on(Module::Exams) {
                true => Some(a.subjects(Permission::SeeMarks, year).await?),
                false => None,
            },
            ptm: match modules.on(Module::Ptm) {
                true => Some(a.sections(Permission::SetupPtm, year).await?),
                false => None,
            },
            named,
        })
    }

    fn teaches(&self, section: u64) -> bool {
        self.named.iter().any(|n| n.section_id == section)
    }

    fn students(&self, section: u64) -> bool {
        self.students.has(Some(section))
    }

    fn attendance(&self, section: u64) -> bool {
        self.attendance.as_ref().is_some_and(|r| r.see(section))
    }

    fn homework(&self, section: u64) -> bool {
        self.homework.as_ref().is_some_and(|p| p.see(section))
    }

    fn marks(&self, section: u64) -> bool {
        self.marks.as_ref().is_some_and(|m| m.any(section))
    }

    fn timetable(&self, section: u64) -> bool {
        let of = self.timetable.as_ref();
        of.is_some_and(|s| s.has(Some(section)))
    }

    fn parts(&self, section: u64) -> Vec<ClassPart> {
        let sets = |p: &Places| p.set_any(section);
        [
            (ClassPart::Students, self.students(section)),
            (ClassPart::Attendance, self.attendance(section)),
            (ClassPart::Assignments, self.homework(section)),
            (
                ClassPart::NewAssignment,
                self.homework.as_ref().is_some_and(sets),
            ),
            (ClassPart::Timetable, self.timetable(section)),
            (
                ClassPart::Leave,
                self.leave.as_ref().is_some_and(|l| l.see(section)),
            ),
            (ClassPart::ClassTests, self.marks(section)),
            (ClassPart::TermMarks, self.marks(section)),
            (
                ClassPart::Ptm,
                self.ptm.as_ref().is_some_and(|s| s.has(Some(section))),
            ),
        ]
        .into_iter()
        .filter_map(|(part, open)| open.then_some(part))
        .collect()
    }

    /// The one place that says who can open the page of a class.
    fn opens(&self, section: u64) -> bool {
        self.school || self.teaches(section) || !self.parts(section).is_empty()
    }
}

// ── The classes ─────────────────────────────────────────────────────────────

/// A lesson of today
#[derive(Serialize, ToSchema)]
pub struct TodayLesson {
    pub period_id: u64,
    pub subject: String,
    pub subject_hi: Option<String>,
    /// Empty: nobody teaches it yet
    pub teacher: Option<String>,
    pub room: Option<String>,
    /// Who takes it today instead
    pub covered_by: Option<String>,
}

/// The attendance of today
#[derive(Serialize, ToSchema)]
pub struct ClassAttendance {
    /// Empty: nobody has marked it
    pub saved: Option<LastSave>,
    pub counts: Counts,
    /// Children without a mark
    pub without: u32,
    pub may: MayMark,
}

impl From<DaySection> for ClassAttendance {
    fn from(d: DaySection) -> Self {
        Self {
            saved: d.saved,
            counts: d.counts,
            without: d.without,
            may: d.may,
        }
    }
}

#[derive(Serialize, ToSchema)]
pub struct ClassCard {
    pub section_id: u64,
    pub class_id: u64,
    pub class_name: String,
    pub section_name: String,
    /// I teach here or am class teacher
    pub mine: bool,
    /// I am class teacher
    pub class_teacher_is_me: bool,
    /// What I teach here, by name
    pub subjects: Vec<HomeworkSubject>,
    /// Empty also for those who see neither the set-up of the school nor teach here
    pub class_teacher: Option<String>,
    /// Empty for those who may not see them
    pub students: Option<u64>,
    /// What this person can open here. A part that the school does not have now is not in it
    pub parts: Vec<ClassPart>,
    /// No school for this class today, says the calendar
    pub closed: Option<Closed>,
    /// By time. Empty also on a day without school, and for those who may not see the timetable
    pub lessons: Vec<TodayLesson>,
    /// Empty for those who may not see it, and for a class without students
    pub attendance: Option<ClassAttendance>,
}

#[derive(Serialize, ToSchema)]
pub struct MyClasses {
    /// In India
    pub today: NaiveDate,
    /// By time. Empty without a timetable
    pub periods: Vec<Period>,
    /// In the order of the classes
    pub classes: Vec<ClassCard>,
}

/// The class teacher of each section, by name.
async fn class_teachers(db: &SchoolDb, year: u64) -> Res<HashMap<u64, String>> {
    use teacher_assignments::Column as Ta;
    let q = teacher_assignments::Entity::find()
        .filter(Ta::AcademicYearId.eq(year))
        .filter(Ta::SubjectId.is_null());
    let rows = db.all(q).await?;
    let q = teachers::Entity::find()
        .filter(teachers::Column::Id.is_in(rows.iter().map(|r| r.teacher_id)));
    let user_of = db.all(q).await?.into_iter();
    let user_of: HashMap<u64, u64> = user_of.map(|t| (t.id, t.user_id)).collect();
    let q = users::Entity::find().filter(users::Column::Id.is_in(user_of.values().copied()));
    let names = db.all(q).await?.into_iter();
    let names: HashMap<u64, String> = names.map(|u| (u.id, u.name)).collect();
    let named = rows.into_iter().filter_map(|r| {
        let name = names.get(user_of.get(&r.teacher_id)?)?;
        Some((r.section_id, name.clone()))
    });
    Ok(named.collect())
}

/// How many students are in each section.
async fn numbers(db: &SchoolDb, year: u64) -> Res<HashMap<u64, u64>> {
    use student_enrollments::Column as En;
    #[derive(FromQueryResult)]
    struct Count {
        section_id: u64,
        n: i64,
    }
    let q = active_enrolled(year)
        .select_only()
        .column(En::SectionId)
        .column_as(En::Id.count(), "n")
        .group_by(En::SectionId);
    let rows = db.rows::<_, Count>(q).await?.into_iter();
    Ok(rows.map(|c| (c.section_id, c.n as u64)).collect())
}

/// The classes I can open, each with its lessons and its attendance of today. A teacher gets the own
/// ones, the office all of them, and a driver none
#[utoipa::path(get, path = "/me/classes", tag = "classes", responses((status = 200, body = MyClasses)))]
pub async fn my_classes(a: Auth) -> Res<Json<MyClasses>> {
    use timetable_entries::Column as T;
    let db = &a.db;
    let year = current_year(db).await?;
    let today = day_of(Utc::now()).ok_or(NOT_FOUND)?;
    let reach = Reach::of(&a, year.id).await?;
    let mut sections = all_sections(db).await?;
    sections.retain(|s| reach.opens(s.section_id));

    let calendar = Calendar::load(db, today, today).await?;
    let weekday = today.weekday().number_from_monday() as u8;
    let ids = sections.iter().map(|s| s.section_id);
    let shown: Vec<u64> = ids.filter(|s| reach.timetable(*s)).collect();
    let mut all: Vec<Lesson> = vec![];
    if !shown.is_empty() {
        let of_today = T::Weekday.eq(weekday).and(T::SectionId.is_in(shown));
        all = lessons(db, year.id, of_today).await?;
        substitutes::next_days(db, year.id, a.user.id, &mut all).await?;
    }
    // Once the year is over there is no register until the next one begins
    let mut registers: HashMap<u64, DaySection> = HashMap::new();
    if let Some(r) = &reach.attendance
        && (year.starts_on..=year.ends_on).contains(&today)
    {
        let rows = day_sections(db, year.id, r, today, today).await?;
        registers.extend(rows.into_iter().map(|d| (d.section_id, d)));
    }
    let class_teachers = class_teachers(db, year.id).await?;
    let numbers = numbers(db, year.id).await?;
    let taught = reach.named.iter().filter_map(|n| n.subject_id);
    let q = subjects::Entity::find()
        .filter(subjects::Column::Id.is_in(taught.collect::<BTreeSet<_>>()))
        .order_by_asc(subjects::Column::Name)
        .order_by_asc(subjects::Column::Id);
    let taught = db.all(q).await?;

    let card = |s: SectionName| {
        let id = s.section_id;
        let mine = reach.teaches(id);
        let named = |subject: Option<u64>| {
            let mut all = reach.named.iter();
            all.any(|n| (n.section_id, n.subject_id) == (id, subject))
        };
        let closed = calendar.closed(today, Some(s.class_id));
        let of_class = all.iter().filter(|l| l.section_id == id);
        let subjects = taught.iter().filter(|x| named(Some(x.id)));
        let office = reach.school || a.rights.has(Permission::SeeStaff);
        ClassCard {
            mine,
            class_teacher_is_me: named(None),
            subjects: subjects
                .map(|x| HomeworkSubject {
                    id: x.id,
                    name: x.name.clone(),
                    name_hi: x.name_hi.clone(),
                })
                .collect(),
            class_teacher: class_teachers.get(&id).filter(|_| office || mine).cloned(),
            students: (reach.school || reach.students(id))
                .then(|| numbers.get(&id).copied().unwrap_or(0)),
            parts: reach.parts(id),
            closed: closed.cloned(),
            lessons: match closed {
                Some(_) => vec![],
                None => of_class
                    .map(|l| TodayLesson {
                        period_id: l.period_id,
                        subject: l.subject.clone(),
                        subject_hi: l.subject_hi.clone(),
                        teacher: l.teacher.clone(),
                        room: l.room.clone(),
                        covered_by: l.covered_by.clone(),
                    })
                    .collect(),
            },
            attendance: registers.remove(&id).map(ClassAttendance::from),
            section_id: id,
            class_id: s.class_id,
            class_name: s.class_name,
            section_name: s.section_name,
        }
    };
    Ok(Json(MyClasses {
        today,
        periods: match reach.timetable {
            Some(_) => shown_periods(db).await?,
            None => vec![],
        },
        classes: sections.into_iter().map(card).collect(),
    }))
}

// ── What happened in a class ────────────────────────────────────────────────

#[derive(Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Happened {
    /// An assignment was set
    Assignment {
        id: u64,
        title: String,
        subject: String,
        subject_hi: Option<String>,
        due_on: NaiveDate,
        by: String,
    },
    /// The attendance of a day was marked. Only the newest save of each day, and no names of children
    Attendance {
        on: NaiveDate,
        counts: Counts,
        by: String,
        /// By the office
        corrected: bool,
    },
    /// The office wrote to this class. Only for those who got it, and those who may send messages
    Message { title: String, body: String },
    /// Something new in the calendar for this class, not for the whole school
    Calendar {
        entry: EntryKind,
        title: String,
        title_hi: Option<String>,
        from_date: NaiveDate,
        to_date: NaiveDate,
    },
}

#[derive(Serialize, ToSchema)]
pub struct ActivityRow {
    /// To ask for what was before it
    pub key: String,
    pub at: DateTime<Utc>,
    pub what: Happened,
}

#[derive(Serialize, ToSchema)]
pub struct Activity {
    /// The newest first
    pub rows: Vec<ActivityRow>,
    /// There are older ones
    pub more: bool,
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct ActivityQuery {
    /// Only what was before the row with this `key`
    before: Option<String>,
}

/// The place of a row in the order: time, kind and ID, so that no two are the same.
type Place = (DateTime<Utc>, u8, u64);

fn key_of((at, kind, id): Place) -> String {
    format!("{}.{kind}.{id}", at.timestamp_millis())
}

fn place_of(key: &str) -> Option<Place> {
    let mut parts = key.split('.');
    let at = DateTime::from_timestamp_millis(parts.next()?.parse().ok()?)?;
    let place = (at, parts.next()?.parse().ok()?, parts.next()?.parse().ok()?);
    // MySQL does not take every day that a number can stand for
    let known = (2000..3000).contains(&at.year());
    (known && parts.next().is_none()).then_some(place)
}

/// Rows of one kind that come after this place in the list, so before it in time.
fn older(at: impl ColumnTrait, id: impl ColumnTrait, kind: u8, than: Option<Place>) -> Condition {
    let Some((time, of, last)) = than else {
        return Condition::all();
    };
    let same = match kind.cmp(&of) {
        std::cmp::Ordering::Less => Some(at.eq(time)),
        std::cmp::Ordering::Equal => Some(at.eq(time).and(id.lt(last))),
        std::cmp::Ordering::Greater => None,
    };
    Condition::any().add(at.lt(time)).add_option(same)
}

/// One question for each kind of thing.
struct Ask<'a> {
    a: &'a Auth,
    year: &'a academic_years::Model,
    section: &'a SectionName,
    before: Option<Place>,
}

type Found = Vec<(Place, Happened)>;
/// One more than a page, to know whether there are more
const ASK: u64 = PAGE as u64 + 1;

impl Ask<'_> {
    /// The same section goes on in the next year with other children.
    fn begin(&self) -> DateTime<Utc> {
        let india = FixedOffset::east_opt(330 * 60).expect("less than a day");
        let start = self.year.starts_on.and_time(NaiveTime::MIN);
        let start = india.from_local_datetime(&start).single();
        start.expect("one offset all year").to_utc()
    }

    async fn assignments(&self) -> Res<Found> {
        use {homework::Column as H, subjects::Column as Su};
        #[derive(FromQueryResult)]
        struct Row {
            id: u64,
            title: String,
            subject: String,
            subject_hi: Option<String>,
            due_on: NaiveDate,
            by: String,
            created_at: DateTime<Utc>,
        }
        let q = of_year(self.year.id)
            .filter(H::SectionId.eq(self.section.section_id))
            .filter(older(H::CreatedAt, H::Id, 1, self.before))
            .join(JoinType::InnerJoin, subject_of_homework())
            .join(JoinType::InnerJoin, teacher_of_homework())
            .select_only()
            .columns([H::Id, H::Title, H::DueOn, H::CreatedAt])
            .column_as(Su::Name, "subject")
            .column_as(Su::NameHi, "subject_hi")
            .column_as(users::Column::Name, "by")
            .order_by_desc(H::CreatedAt)
            .order_by_desc(H::Id)
            .limit(ASK);
        let rows = self.a.db.rows::<_, Row>(q).await?.into_iter();
        let shown = rows.map(|r| {
            let what = Happened::Assignment {
                id: r.id,
                title: r.title,
                subject: r.subject,
                subject_hi: r.subject_hi,
                due_on: r.due_on,
                by: r.by,
            };
            ((r.created_at, 1, r.id), what)
        });
        Ok(shown.collect())
    }

    async fn attendance(&self) -> Res<Found> {
        use {attendance::Column as A, attendance_syncs::Column as Y};
        #[derive(FromQueryResult)]
        struct Newest {
            id: u64,
        }
        #[derive(FromQueryResult)]
        struct Count {
            on_date: NaiveDate,
            mark: Mark,
            n: i64,
        }
        let db = &self.a.db;
        let section = self.section.section_id;
        // One for each day of a year at most
        let q = attendance_syncs::Entity::find()
            .filter(Y::SectionId.eq(section))
            .filter(Y::OnDate.between(self.year.starts_on, self.year.ends_on))
            .select_only()
            .column_as(Y::Id.max(), "id")
            .group_by(Y::OnDate);
        let newest = db.rows::<_, Newest>(q).await?.into_iter().map(|n| n.id);
        let q = attendance_syncs::Entity::find()
            .filter(Y::Id.is_in(newest))
            .filter(Y::Kind.ne(SyncKind::TakenBack))
            .filter(older(Y::MarkedAt, Y::Id, 2, self.before))
            .order_by_desc(Y::MarkedAt)
            .order_by_desc(Y::Id)
            .limit(ASK);
        let saves = db.all(q).await?;
        let q = attendance::Entity::find()
            .filter(A::SectionId.eq(section))
            .filter(A::OnDate.is_in(saves.iter().map(|s| s.on_date)))
            .select_only()
            .column(A::OnDate)
            .column_as(A::Status, "mark")
            .column_as(A::Id.count(), "n")
            .group_by(A::OnDate)
            .group_by(A::Status);
        let mut counts: HashMap<NaiveDate, Counts> = HashMap::new();
        for c in db.rows::<_, Count>(q).await? {
            counts.entry(c.on_date).or_default().add(c.mark, c.n as u32);
        }
        let by: BTreeSet<u64> = saves.iter().map(|s| s.marked_by).collect();
        let q = users::Entity::find().filter(users::Column::Id.is_in(by));
        let names = db.all(q).await?.into_iter();
        let names: HashMap<u64, String> = names.map(|u| (u.id, u.name)).collect();
        let shown = saves.into_iter().map(|s| {
            let what = Happened::Attendance {
                on: s.on_date,
                counts: counts.get(&s.on_date).copied().unwrap_or_default(),
                by: names.get(&s.marked_by).cloned().unwrap_or_default(),
                corrected: s.kind == SyncKind::Corrected,
            };
            ((s.marked_at, 2, s.id), what)
        });
        Ok(shown.collect())
    }

    async fn messages(&self) -> Res<Found> {
        use {notification_deliveries::Column as D, notifications::Column as N};
        let db = &self.a.db;
        let mut q = notifications::Entity::find()
            .filter(N::Audience.eq("SECTION"))
            .filter(N::SectionId.eq(self.section.section_id))
            .filter(N::CreatedAt.gte(self.begin()))
            .filter(older(N::CreatedAt, N::Id, 3, self.before));
        // A message is for whom it was meant, also inside the class
        if !self.a.rights.has(Permission::SendNotifications) {
            let mine = notification_deliveries::Entity::find()
                .filter(D::SchoolId.eq(db.school_id()))
                .filter(D::UserId.eq(self.a.user.id))
                .select_only()
                .column(D::NotificationId);
            q = q.filter(N::Id.in_subquery(mine.into_query()));
        }
        let q = q
            .order_by_desc(N::CreatedAt)
            .order_by_desc(N::Id)
            .limit(ASK);
        let shown = db.all(q).await?.into_iter().map(|m| {
            let what = Happened::Message {
                title: m.title,
                body: m.body,
            };
            ((m.created_at, 3, m.id), what)
        });
        Ok(shown.collect())
    }

    async fn calendar(&self) -> Res<Found> {
        use {calendar_entries::Column as C, calendar_entry_classes::Column as L};
        let db = &self.a.db;
        let of_class = calendar_entry_classes::Entity::find()
            .filter(L::SchoolId.eq(db.school_id()))
            .filter(L::ClassId.eq(self.section.class_id))
            .select_only()
            .column(L::EntryId);
        let q = calendar_entries::Entity::find()
            .filter(Expr::col((calendar_entries::Entity, C::Id)).in_subquery(of_class.into_query()))
            .filter(C::ToDate.gte(self.year.starts_on))
            .filter(C::FromDate.lte(self.year.ends_on))
            .filter(older(C::CreatedAt, C::Id, 4, self.before))
            .order_by_desc(C::CreatedAt)
            .order_by_desc(C::Id)
            .limit(ASK);
        let shown = db.all(q).await?.into_iter().map(|e| {
            let what = Happened::Calendar {
                entry: e.kind,
                title: e.title,
                title_hi: e.title_hi,
                from_date: e.from_date,
                to_date: e.to_date,
            };
            ((e.created_at, 4, e.id), what)
        });
        Ok(shown.collect())
    }
}

/// What happened in a class this year, the newest first: assignments, attendance, messages to the
/// class and its entries in the calendar. Only what this person may see, and nothing about one child
#[utoipa::path(get, path = "/sections/{id}/activity", tag = "classes", params(("id" = u64, Path), ActivityQuery),
    responses((status = 200, body = Activity), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn activity(
    a: Auth,
    Path(id): Path<u64>,
    Query(q): Query<ActivityQuery>,
) -> Res<Json<Activity>> {
    let year = current_year(&a.db).await?;
    let reach = Reach::of(&a, year.id).await?;
    let section = section_named(&a.db, id).await?;
    if !reach.opens(id) {
        return Err(NOT_FOUND);
    }
    let before = q
        .before
        .map(|key| place_of(&key).ok_or(bad("not_understood")));
    let ask = Ask {
        a: &a,
        year: &year,
        section: &section,
        before: before.transpose()?,
    };
    let mut all = ask.messages().await?;
    if reach.homework(id) {
        all.extend(ask.assignments().await?);
    }
    if reach.attendance(id) {
        all.extend(ask.attendance().await?);
    }
    if reach.calendar {
        all.extend(ask.calendar().await?);
    }
    all.sort_by_key(|(place, _)| std::cmp::Reverse(*place));
    let more = all.len() > PAGE;
    all.truncate(PAGE);
    let rows = all.into_iter().map(|(place, what)| ActivityRow {
        key: key_of(place),
        at: place.0,
        what,
    });
    Ok(Json(Activity {
        rows: rows.collect(),
        more,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_says_the_same_place_again() {
        let at = DateTime::from_timestamp_millis(1_767_085_200_123).expect("a time");
        assert_eq!(place_of(&key_of((at, 2, 7))), Some((at, 2, 7)));
        for wrong in [
            "",
            "1",
            "1.2",
            "1767085200123.2.7.1",
            "x.2.7",
            "99999999999999999.1.1",
            "253402300800000.1.1",
        ] {
            assert_eq!(place_of(wrong), None, "{wrong}");
        }
    }
}
