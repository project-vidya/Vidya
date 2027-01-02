//! The school calendar: weekly days off, holidays, extra school days and events, for the whole
//! school or for some classes. `Calendar` is the one place that says whether a class has school on
//! a day. It is the module Calendar: without it nothing is ever closed.

use crate::{
    attendance::marked_registers,
    auth::{Auth, my_students, share_users},
    codes::family_of_each,
    db::{SchoolDb, held_in_order},
    error::*,
    models::*,
    modules::{Module, Modules},
    notify::{FromOffice, TITLE_MAX, cut, cut_both, send_from_office},
    people::{active_enrolled, current_year, year_on},
    rights::{Permission, locked_admins},
    setup::{locked_year, name_of, shared_year},
    staff::{is_staff, roles_now},
    staff_leave::all_held_staff,
    substitutes,
    superadmin::today_in_india,
};
use axum::{
    Json,
    extract::{Path, Query},
    http::StatusCode,
};
use calendar_entries::Column as C;
use calendar_entry_classes::Column as L;
use chrono::{Datelike, NaiveDate, TimeDelta, Utc};
use sea_orm::{sea_query::Expr, *};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashMap};
use student_enrollments::Column as En;
use utoipa::{IntoParams, ToSchema};

const ENTRIES_MAX: u64 = 300;

/// The yearly limit covers all kinds of entries. Callers hold the year and admins.
pub(crate) async fn check_entry_limit(
    db: &SchoolDb,
    year: &academic_years::Model,
    own: Option<u64>,
    adding: u64,
) -> Res<()> {
    let mut others =
        calendar_entries::Entity::find().filter(C::FromDate.between(year.starts_on, year.ends_on));
    if let Some(id) = own {
        others = others.filter(C::Id.ne(id));
    }
    if db.count(others).await? + adding > ENTRIES_MAX {
        return Err(bad("too_many_rows"));
    }
    Ok(())
}
/// Letters of a title
const NAME_MAX: usize = 100;

// ── Which days are off ──────────────────────────────────────────────────────

/// How often a weekday is off
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum DaysOff {
    Never,
    Every,
    /// The second one of the month
    Second,
    SecondAndFourth,
    /// Not the fifth
    FirstAndThird,
}
use DaysOff::*;

/// From Monday to Sunday
type Week = [DaysOff; 7];

impl DaysOff {
    /// As the column `days_off` has it.
    const SIGNS: [(char, DaysOff); 5] = [
        ('-', Never),
        ('E', Every),
        ('2', Second),
        ('4', SecondAndFourth),
        ('1', FirstAndThird),
    ];

    /// `day` is one of its weekday.
    fn is_off(self, day: NaiveDate) -> bool {
        let which = day.day0() / 7 + 1;
        match self {
            Never => false,
            Every => true,
            Second => which == 2,
            SecondAndFourth => which == 2 || which == 4,
            FirstAndThird => which == 1 || which == 3,
        }
    }
}

fn week_of(year: &academic_years::Model) -> Week {
    let mut signs = year.days_off.chars();
    std::array::from_fn(|_| {
        let sign = signs.next();
        let known = DaysOff::SIGNS.iter().find(|(s, _)| Some(*s) == sign);
        // The table takes no other sign
        known.map_or(Never, |(_, off)| *off)
    })
}

fn signs_of(week: &Week) -> String {
    let sign = |off: &DaysOff| DaysOff::SIGNS.iter().find(|(_, o)| o == off);
    week.iter().filter_map(sign).map(|(s, _)| s).collect()
}

/// Why there is no school. Both titles are empty for a weekly day off
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
pub struct Closed {
    #[serde(skip)]
    pub entry: Option<u64>,
    /// The name of the holiday
    pub title: Option<String>,
    pub title_hi: Option<String>,
}

const DAY_OFF: Closed = Closed {
    entry: None,
    title: None,
    title_hi: None,
};

struct Entry {
    row: calendar_entries::Model,
    /// None: the whole school
    classes: BTreeSet<u64>,
    closed: Closed,
}

impl Entry {
    fn applies(&self, class: Option<u64>) -> bool {
        self.classes.is_empty() || class.is_some_and(|c| self.classes.contains(&c))
    }
}

/// The calendar of a school for some days.
#[derive(Default)]
pub struct Calendar {
    /// The school has the module
    on: bool,
    years: Vec<academic_years::Model>,
    /// In their order
    classes: Vec<classes::Model>,
    /// By the first day
    entries: Vec<Entry>,
}

impl Calendar {
    pub async fn load(db: &SchoolDb, from: NaiveDate, to: NaiveDate) -> Res<Self> {
        use academic_years::Column as Y;
        if !Modules::load(db).await?.on(Module::Calendar) {
            return Ok(Self::default());
        }
        let q = academic_years::Entity::find()
            .filter(Y::StartsOn.lte(to))
            .filter(Y::EndsOn.gte(from));
        let years = db.all(q).await?;
        let q = calendar_entries::Entity::find()
            .filter(C::FromDate.lte(to))
            .filter(C::ToDate.gte(from))
            .order_by_asc(C::FromDate)
            .order_by_asc(C::Id);
        let rows = db.all(q).await?;
        let q = calendar_entry_classes::Entity::find()
            .filter(L::EntryId.is_in(rows.iter().map(|e| e.id)));
        let mut of: HashMap<u64, BTreeSet<u64>> = HashMap::new();
        for link in db.all(q).await? {
            of.entry(link.entry_id).or_default().insert(link.class_id);
        }
        let entries = rows.into_iter().map(|row| Entry {
            classes: of.remove(&row.id).unwrap_or_default(),
            closed: Closed {
                entry: Some(row.id),
                title: Some(row.title.clone()),
                title_hi: row.title_hi.clone(),
            },
            row,
        });
        Ok(Self {
            on: true,
            years,
            classes: classes_in_order(db).await?,
            entries: entries.collect(),
        })
    }

    /// Why this class has no school on this day, or nothing when it has. `class` is empty for a
    /// child without one: only what is for the whole school counts.
    pub fn closed(&self, on: NaiveDate, class: Option<u64>) -> Option<&Closed> {
        self.decide(&self.entries_on(on), on, class)
    }

    /// The weekdays of this year that are not off every week, 1 for Monday. Without the module all but
    /// Sunday.
    pub fn weekdays(&self, year: &academic_years::Model) -> Vec<u8> {
        if !self.on {
            return (1..=6).collect();
        }
        let days = (1..).zip(week_of(year));
        days.filter(|(_, off)| *off != Every)
            .map(|(day, _)| day)
            .collect()
    }

    /// The same as `closed` for every class together. A school without classes: what is for the whole
    /// school.
    pub fn all_closed(&self, on: NaiveDate) -> Option<&Closed> {
        let entries = self.entries_on(on);
        let mut why = self.decide(&entries, on, None);
        for c in &self.classes {
            let of_class = self.decide(&entries, on, Some(c.id))?;
            why = why.or(Some(of_class));
        }
        why
    }

    /// Some classes have school on this day and others not.
    fn partly_closed(&self, on: NaiveDate) -> bool {
        let entries = self.entries_on(on);
        let closed = |c: &classes::Model| self.decide(&entries, on, Some(c.id)).is_some();
        let n = self.classes.iter().filter(|c| closed(c)).count();
        n > 0 && n < self.classes.len()
    }

    /// The classes of a holiday that have school on one of its days, because an extra school day
    /// goes before it.
    fn open_in(&self, e: &Said) -> Vec<classes::Model> {
        if e.kind != EntryKind::Holiday {
            return vec![];
        }
        let named = match e.classes.is_empty() {
            true => &self.classes,
            false => &e.classes,
        };
        let open = |c: &&classes::Model| {
            let mut days = e.from.iter_days().take_while(|day| *day <= e.to);
            days.any(|on| self.closed(on, Some(c.id)).is_none())
        };
        named.iter().filter(open).cloned().collect()
    }

    fn entries_on(&self, on: NaiveDate) -> Vec<&Entry> {
        let all = self.entries.iter();
        all.filter(|e| (e.row.from_date..=e.row.to_date).contains(&on))
            .collect()
    }

    /// The order: an extra school day, a holiday, the weekly days off.
    fn decide<'a>(
        &self,
        entries: &[&'a Entry],
        on: NaiveDate,
        class: Option<u64>,
    ) -> Option<&'a Closed> {
        let first = |kind: EntryKind| {
            let mut of_class = entries.iter().filter(|e| e.applies(class));
            of_class.find(|e| e.row.kind == kind)
        };
        if first(EntryKind::SchoolDay).is_some() {
            return None;
        }
        match first(EntryKind::Holiday) {
            Some(holiday) => Some(&holiday.closed),
            None => self.day_off(on).then_some(&DAY_OFF),
        }
    }

    fn day_off(&self, on: NaiveDate) -> bool {
        let year = self.year_of(on).map(week_of);
        year.is_some_and(|w| w[on.weekday().num_days_from_monday() as usize].is_off(on))
    }

    /// The school year a day lies in.
    pub fn year_of(&self, on: NaiveDate) -> Option<&academic_years::Model> {
        self.years
            .iter()
            .find(|y| (y.starts_on..=y.ends_on).contains(&on))
    }
}

async fn classes_in_order(db: &SchoolDb) -> Res<Vec<classes::Model>> {
    let q = classes::Entity::find()
        .order_by_asc(classes::Column::SortOrder)
        .order_by_asc(classes::Column::Id);
    Ok(db.all(q).await?)
}

// ── Looking ─────────────────────────────────────────────────────────────────

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct CalendarQuery {
    /// The school year. Empty: the current one
    year: Option<u64>,
    /// A child of mine, or myself as a student, by `id`: only what is for that class
    student: Option<u64>,
}

#[derive(Clone, Serialize, ToSchema)]
pub struct CalendarYear {
    pub id: u64,
    pub name: String,
    pub starts_on: NaiveDate,
    pub ends_on: NaiveDate,
    pub is_current: bool,
}

#[derive(Clone, Serialize, ToSchema)]
pub struct EntryClass {
    pub id: u64,
    pub name: String,
}

#[derive(Serialize, ToSchema)]
pub struct CalendarEntry {
    pub id: u64,
    pub kind: EntryKind,
    pub title: String,
    pub title_hi: Option<String>,
    pub from_date: NaiveDate,
    pub to_date: NaiveDate,
    /// In their order. Empty: the whole school
    pub classes: Vec<EntryClass>,
}

#[derive(Serialize, ToSchema)]
pub struct ClosedDay {
    pub on: NaiveDate,
    /// The holiday. Empty for a weekly day off
    pub entry_id: Option<u64>,
}

#[derive(Serialize, ToSchema)]
pub struct SchoolCalendar {
    /// In India
    pub today: NaiveDate,
    pub year: CalendarYear,
    /// Those that can be asked for, oldest first
    pub years: Vec<CalendarYear>,
    /// From Monday to Sunday
    pub days_off: [DaysOff; 7],
    /// By the first day
    pub entries: Vec<CalendarEntry>,
    /// Every day without school, oldest first: for the class of the student, or for all classes
    pub closed: Vec<ClosedDay>,
    /// Without a student: days on which some classes have school and others not
    pub partly: Vec<NaiveDate>,
}

/// The classes of these children in this year.
async fn classes_of(db: &SchoolDb, year: u64, children: Vec<u64>) -> Res<BTreeSet<u64>> {
    let q = student_enrollments::Entity::find()
        .filter(En::AcademicYearId.eq(year))
        .filter(En::StudentId.is_in(children));
    Ok(db.all(q).await?.into_iter().map(|e| e.class_id).collect())
}

/// The calendar of a school year. A family sees what is for the whole school or for the own classes
#[utoipa::path(get, path = "/calendar", tag = "calendar", params(CalendarQuery),
    responses((status = 200, body = SchoolCalendar), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn get_calendar(a: Auth, Query(q): Query<CalendarQuery>) -> Res<Json<SchoolCalendar>> {
    let db = &a.db;
    let current = current_year(db).await?;
    let all = academic_years::Entity::find().order_by_asc(academic_years::Column::StartsOn);
    let mut years = db.all(all).await?;
    let earlier = a.rights.has(Permission::SeeSchool);
    years.retain(|y| earlier || y.starts_on >= current.starts_on);
    if let Some((year, _)) = a.preview.as_ref().and_then(|scope| scope.section) {
        years.retain(|y| y.id == year);
    }
    let id = q.year.unwrap_or(current.id);
    let year = years.iter().find(|y| y.id == id).ok_or(NOT_FOUND)?;

    // Empty: every entry
    let mut own = None;
    let mut class = None;
    if let Some(student) = q.student {
        let mine = students::Entity::find_by_id(student).filter(my_students(&a).await?);
        let student = db.one(mine).await?.ok_or(NOT_FOUND)?;
        let classes = classes_of(db, year.id, vec![student.id]).await?;
        class = classes.first().copied();
        own = Some(classes);
    } else if !is_staff(&a.roles) {
        let mine = students::Entity::find().filter(my_students(&a).await?);
        let mine = db.all(mine).await?.into_iter().map(|s| s.id).collect();
        own = Some(classes_of(db, year.id, mine).await?);
    }
    let calendar = Calendar::load(db, year.starts_on, year.ends_on).await?;
    let seen = |e: &&Entry| match &own {
        None => true,
        Some(own) => e.classes.is_empty() || !e.classes.is_disjoint(own),
    };
    let entries: Vec<&Entry> = calendar.entries.iter().filter(seen).collect();

    let days = || {
        let all = year.starts_on.iter_days();
        all.take_while(|day| *day <= year.ends_on)
    };
    let partly = match q.student {
        Some(_) => vec![],
        None => days().filter(|on| calendar.partly_closed(*on)).collect(),
    };
    let closed = days().filter_map(|on| {
        let why = match q.student {
            Some(_) => calendar.closed(on, class),
            None => calendar.all_closed(on),
        };
        // Closed for all by one entry for each class: a family does not see those of others
        let seen = |id: &u64| entries.iter().any(|e| e.row.id == *id);
        let entry_id = why?.entry.filter(seen);
        Some(ClosedDay { on, entry_id })
    });
    let show = |y: &academic_years::Model| CalendarYear {
        id: y.id,
        name: y.name.clone(),
        starts_on: y.starts_on,
        ends_on: y.ends_on,
        is_current: y.is_current,
    };
    Ok(Json(SchoolCalendar {
        today: today_in_india(),
        year: show(year),
        years: years.iter().map(show).collect(),
        days_off: week_of(year),
        closed: closed.collect(),
        partly,
        entries: entries
            .iter()
            .map(|Entry { row, classes, .. }| {
                let named = calendar.classes.iter().filter(|c| classes.contains(&c.id));
                CalendarEntry {
                    id: row.id,
                    kind: row.kind,
                    title: row.title.clone(),
                    title_hi: row.title_hi.clone(),
                    from_date: row.from_date,
                    to_date: row.to_date,
                    classes: named
                        .map(|c| EntryClass {
                            id: c.id,
                            name: c.name.clone(),
                        })
                        .collect(),
                }
            })
            .collect(),
    }))
}

// ── The message about an entry ──────────────────────────────────────────────

/// What an entry says, checked.
struct Said {
    kind: EntryKind,
    title: String,
    title_hi: Option<String>,
    from: NaiveDate,
    to: NaiveDate,
    /// None: the whole school
    classes: Vec<classes::Model>,
}

/// What it says in one sentence, in Hindi and English. Names have `name_max` letters at most, the
/// list of classes `list_max`.
fn sentence(e: &Said, name_max: usize, list_max: usize) -> (String, String) {
    let name = cut(&e.title, name_max);
    let name_hi = cut(e.title_hi.as_ref().unwrap_or(&e.title), name_max);
    let day = |d: NaiveDate| d.format("%d/%m/%Y");
    let (from, to) = (day(e.from), day(e.to));
    let (when_hi, when) = match e.from == e.to {
        true => (format!("{from} को"), format!("on {from}")),
        false => (format!("{from} से {to} तक"), format!("from {from} to {to}")),
    };
    let (whom_hi, whom) = match e.classes.is_empty() {
        true => (String::new(), String::new()),
        false => {
            let (hi, en) = named(&e.classes, list_max);
            (format!("{hi} के लिए "), format!(" for {en}"))
        }
    };
    match e.kind {
        EntryKind::Holiday => (
            format!("{name_hi}: {whom_hi}{when_hi} स्कूल बंद रहेगा।"),
            format!("{name}: the school is closed{whom} {when}."),
        ),
        EntryKind::SchoolDay => (
            format!("{name_hi}: {whom_hi}{when_hi} स्कूल खुला रहेगा।"),
            format!("{name}: the school is open{whom} {when}."),
        ),
        EntryKind::Event => (
            format!("स्कूल में {whom_hi}कार्यक्रम: {name_hi}, {when_hi}।"),
            format!("Event at school{whom}: {name}, {when}."),
        ),
    }
}

/// These classes, in Hindi and English.
fn named(classes: &[classes::Model], max: usize) -> (String, String) {
    let names: Vec<&str> = classes.iter().map(|c| c.name.as_str()).collect();
    let list = cut(&names.join(", "), max);
    let class = if names.len() == 1 { "class" } else { "classes" };
    (format!("कक्षा {list}"), format!("{class} {list}"))
}

fn title_of(e: &Said, changed: bool) -> String {
    let (hi, en) = match (changed, e.kind) {
        (true, _) => ("कैलेंडर में बदलाव", "Calendar changed"),
        (_, EntryKind::Holiday) => ("अवकाश", "Holiday"),
        (_, EntryKind::SchoolDay) => ("स्कूल खुला", "School day"),
        (_, EntryKind::Event) => ("कार्यक्रम", "Event"),
    };
    let name = &e.title;
    let name_hi = e.title_hi.as_ref().unwrap_or(name);
    let fixed = format!("{en}:  / {hi}: ").chars().count();
    let (first, second) = cut_both(name, name_hi, TITLE_MAX - fixed);
    format!("{en}: {first} / {hi}: {second}")
}

/// Title and text. In both languages, because the server does not know which one somebody reads.
/// `was`: what stood there before, so that whoever heard that knows what holds no longer. `open`:
/// classes of a holiday that have school on some of its days all the same.
fn message_text(e: &Said, was: Option<&Said>, open: &[classes::Model]) -> (String, String) {
    let (name_max, list_max) = if was.is_some() {
        (50, 40)
    } else {
        (NAME_MAX, 150)
    };
    let (mut hindi, mut english) = sentence(e, name_max, list_max);
    if !open.is_empty() {
        let (hi, en) = named(open, 30);
        hindi += &format!(" {hi} का इनमें से किसी दिन स्कूल है: कैलेंडर देखें।");
        english += &format!(" There is school for {en} on some of these days: see the calendar.");
    }
    if let Some(was) = was {
        let (hi, en) = sentence(was, name_max, list_max);
        hindi = format!("स्कूल के कैलेंडर में बदलाव हुआ है। {hindi} पहले लिखा था: {hi}");
        english = format!("The school calendar has changed. {english} Before, it said: {en}");
    }
    (title_of(e, was.is_some()), format!("{hindi}\n\n{english}"))
}

/// Whom these entries concern, each with its year: everybody, or the children of the classes, their
/// parents and who works here. Only open logins. They are held until the end, in the order of
/// `lock_users`, so call it before the first row that names one of them. Shared, because nothing of
/// them changes.
async fn concerned(db: &SchoolDb, entries: &[(u64, &Said)]) -> Res<BTreeSet<u64>> {
    use {user_roles::Column as R, users::Column as U};
    let mut q = users::Entity::find()
        .filter(U::IsActive.eq(true))
        .order_by_asc(U::Id);
    if entries.iter().all(|(_, e)| !e.classes.is_empty()) {
        let mut children = BTreeSet::new();
        for (year, e) in entries {
            let classes = e.classes.iter().map(|c| c.id);
            let q = active_enrolled(*year).filter(En::ClassId.is_in(classes));
            children.extend(db.all(q).await?.into_iter().map(|e| e.student_id));
        }
        let children: Vec<u64> = children.into_iter().collect();
        let families = family_of_each(db, &children).await?;
        let staff = roles_now(db).filter(R::Role.is_in(STAFF.iter().copied()));
        let mut to: BTreeSet<u64> = families.into_values().flatten().collect();
        to.extend(db.all(staff).await?.into_iter().map(|r| r.user_id));
        q = q.filter(U::Id.is_in(to));
    }
    let held = db.all(held_in_order(q.lock_shared())).await?;
    // Staff who have left are still active logins. Taken out only here, because a second table in the
    // query could change the order of the locks
    let open = db.all(roles_now(db)).await?.into_iter();
    let open: BTreeSet<u64> = open.map(|r| r.user_id).collect();
    let held = held.into_iter().map(|u| u.id);
    Ok(held.filter(|id| open.contains(id)).collect())
}

/// How many got a message with one of these titles that this person has sent in the last minutes.
async fn just_told(a: &Auth, titles: [String; 2]) -> Res<Option<u64>> {
    use {notification_deliveries::Column as D, notifications::Column as N};
    let q = notifications::Entity::find()
        .filter(N::Kind.eq("manual"))
        .filter(N::CreatedBy.eq(a.user.id))
        .filter(N::Title.is_in(titles))
        .filter(N::CreatedAt.gt(Utc::now() - TimeDelta::minutes(10)))
        .order_by_desc(N::Id);
    let Some(last) = a.db.one(q.limit(1)).await? else {
        return Ok(None);
    };
    let q = notification_deliveries::Entity::find().filter(D::NotificationId.eq(last.id));
    Ok(Some(a.db.count(q).await?))
}

// ── Changing ────────────────────────────────────────────────────────────────

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SaveEntry {
    kind: EntryKind,
    /// Up to 100 letters
    title: String,
    title_hi: Option<String>,
    from_date: NaiveDate,
    /// The same day for one day only
    to_date: NaiveDate,
    /// By `id`. Empty: the whole school
    classes: Vec<u64>,
    /// Also send a message to everybody it concerns. Needs the right to send notifications and the
    /// module Notices
    tell: bool,
}

#[derive(Serialize, ToSchema)]
pub struct SavedEntry {
    pub id: u64,
    /// For a holiday: registers of these days that are marked already. They stay and count
    pub marked: u64,
    /// The first day of these registers
    pub marked_from: Option<NaiveDate>,
    /// How many people got the message
    pub told: u64,
}

/// The current year, held against a new one being started, and then the admins: two people who
/// change the calendar take turns. Teachers who save attendance share the year and do not wait. Then
/// everybody who works here, so that nobody chooses a substitute for a day that closes now.
async fn hold(db: &SchoolDb) -> Res<academic_years::Model> {
    let year = shared_year(db).await?;
    locked_admins(db).await?;
    all_held_staff(db).await?;
    Ok(year)
}

/// An entry with its classes. One that was over before the current year stays as it is.
async fn changeable(
    db: &SchoolDb,
    current: &academic_years::Model,
    id: u64,
) -> Res<(calendar_entries::Model, Vec<classes::Model>)> {
    let entry = db.one(calendar_entries::Entity::find_by_id(id)).await?;
    let entry = entry.ok_or(NOT_FOUND)?;
    if entry.to_date < current.starts_on {
        return Err(bad("old_year"));
    }
    let q = calendar_entry_classes::Entity::find().filter(L::EntryId.eq(id));
    let named: BTreeSet<u64> = db.all(q).await?.into_iter().map(|l| l.class_id).collect();
    let mut classes = classes_in_order(db).await?;
    classes.retain(|c| named.contains(&c.id));
    Ok((entry, classes))
}

impl SaveEntry {
    /// Also the year it lies in. `own`: the entry that is changed.
    async fn check(
        self,
        db: &SchoolDb,
        current: &academic_years::Model,
        own: Option<u64>,
    ) -> Res<(Said, academic_years::Model)> {
        use academic_years::Column as Y;
        let title = name_of(&self.title, NAME_MAX)?;
        let title_hi = self.title_hi.filter(|t| !t.trim().is_empty());
        let title_hi = title_hi.map(|t| name_of(&t, NAME_MAX)).transpose()?;
        let (from, to) = (self.from_date, self.to_date);
        if to < from {
            return Err(bad("dates_wrong"));
        }
        let q = academic_years::Entity::find()
            .filter(Y::StartsOn.lte(from))
            .filter(Y::EndsOn.gte(to));
        let year = db.one(q).await?.ok_or(bad("day_outside_year"))?;
        if year.starts_on < current.starts_on {
            return Err(bad("old_year"));
        }
        let wanted: BTreeSet<u64> = self.classes.into_iter().collect();
        let mut classes = classes_in_order(db).await?;
        classes.retain(|c| wanted.contains(&c.id));
        if classes.len() != wanted.len() {
            return Err(NOT_FOUND);
        }
        check_entry_limit(db, &year, own, 1).await?;
        let said = Said {
            kind: self.kind,
            title,
            title_hi,
            from,
            to,
            classes,
        };
        Ok((said, year))
    }
}

/// For the log.
fn logged(e: &Said) -> Value {
    let classes: Vec<&str> = e.classes.iter().map(|c| c.name.as_str()).collect();
    json!({ "kind": e.kind, "title": e.title, "title_hi": e.title_hi, "from_date": e.from,
        "to_date": e.to, "classes": classes })
}

fn stored(row: calendar_entries::Model, classes: Vec<classes::Model>) -> Said {
    Said {
        kind: row.kind,
        title: row.title,
        title_hi: row.title_hi,
        from: row.from_date,
        to: row.to_date,
        classes,
    }
}

/// The very same entry. Sent again because the first answer was lost, it must not send a second
/// message.
async fn is_there(db: &SchoolDb, new: &Said) -> Res<bool> {
    let q = calendar_entries::Entity::find()
        .filter(C::Kind.eq(new.kind))
        .filter(C::FromDate.eq(new.from))
        .filter(C::ToDate.eq(new.to));
    let mut same = db.all(q).await?;
    same.retain(|e| e.title == new.title && e.title_hi == new.title_hi);
    let q =
        calendar_entry_classes::Entity::find().filter(L::EntryId.is_in(same.iter().map(|e| e.id)));
    let mut of: HashMap<u64, BTreeSet<u64>> = HashMap::new();
    for link in db.all(q).await? {
        of.entry(link.entry_id).or_default().insert(link.class_id);
    }
    let wanted: BTreeSet<u64> = new.classes.iter().map(|c| c.id).collect();
    let named = |e: &calendar_entries::Model| of.remove(&e.id).unwrap_or_default();
    Ok(same.iter().map(named).any(|classes| classes == wanted))
}

/// Adds an entry, or writes over the one with this ID.
async fn save(a: Auth, id: Option<u64>, b: SaveEntry) -> Res<Json<SavedEntry>> {
    let db = &a.db;
    let tell = b.tell;
    if tell && !a.rights.has(Permission::SendNotifications) {
        return Err(FORBIDDEN);
    }
    // A message of the office, whichever page sends it
    if tell && !Modules::load(db).await?.on(Module::Notices) {
        return Err(err(StatusCode::FORBIDDEN, "module_off"));
    }
    let current = hold(db).await?;
    let before = match id {
        Some(id) => {
            let (row, classes) = changeable(db, &current, id).await?;
            Some(stored(row, classes))
        }
        None => None,
    };
    let (new, year) = b.check(db, &current, id).await?;
    // The photos of an event would no longer have an album
    if let (Some(id), Some(was)) = (id, &before)
        && was.kind == EntryKind::Event
        && new.kind != EntryKind::Event
    {
        crate::events::no_photos(db, id).await?;
    }
    let (was, after) = (before.as_ref().map(logged), logged(&new));
    // Saved again as it was is no change
    let changed = was.as_ref() != Some(&after);
    if id.is_none() && is_there(db, &new).await? {
        return Err(err(StatusCode::CONFLICT, "calendar_entry_exists"));
    }
    // Saved again because the answer was lost: nobody hears it twice
    let told_before = match tell && !changed {
        true => just_told(&a, [title_of(&new, true), title_of(&new, false)]).await?,
        false => None,
    };
    // Whoever heard the old one has to know that it holds no longer
    let old = before.as_ref().filter(|_| changed);
    let to = match tell && new.to >= today_in_india() && told_before.is_none() {
        true => {
            let mut about = vec![(year.id, &new)];
            if let Some(old) = old {
                about.push((year_on(db, old.from).await?.map_or(year.id, |y| y.id), old));
            }
            concerned(db, &about).await?
        }
        false => BTreeSet::new(),
    };
    // Who may not have to take a lesson any more hears of it too: everybody who gets a message, before
    // the first row that names somebody
    let covering = substitutes::covering(db, substitutes::from_today()).await?;
    if !covering.is_empty() {
        let all = covering.into_iter().chain(to.iter().copied());
        share_users(db, all.chain([a.user.id])).await?;
    }

    let entry = match id {
        Some(id) => {
            let q = calendar_entries::Entity::update_many()
                .col_expr(C::Kind, Expr::value(new.kind))
                .col_expr(C::Title, Expr::value(new.title.clone()))
                .col_expr(C::TitleHi, Expr::value(new.title_hi.clone()))
                .col_expr(C::FromDate, Expr::value(new.from))
                .col_expr(C::ToDate, Expr::value(new.to))
                .filter(C::Id.eq(id));
            db.update(q).await?;
            let q = calendar_entry_classes::Entity::delete_many().filter(L::EntryId.eq(id));
            db.delete(q).await?;
            id
        }
        None => {
            let row = calendar_entries::ActiveModel {
                kind: Set(new.kind),
                title: Set(new.title.clone()),
                title_hi: Set(new.title_hi.clone()),
                from_date: Set(new.from),
                to_date: Set(new.to),
                created_by: Set(Some(a.user.id)),
                ..Default::default()
            };
            db.insert(row).await?
        }
    };
    let links = new
        .classes
        .iter()
        .map(|c| calendar_entry_classes::ActiveModel {
            entry_id: Set(entry),
            class_id: Set(c.id),
            ..Default::default()
        });
    db.insert_many(links.collect()).await?;
    substitutes::tidy(&a, substitutes::from_today(), None).await?;

    if changed {
        let action = match id {
            Some(_) => "calendar_changed",
            None => "calendar_added",
        };
        let (about, after) = ("calendar_entry", Some(after));
        db.audit(&a.actor, action, about, Some(entry), was, after)
            .await?;
    }
    let calendar = Calendar::load(db, new.from, new.to).await?;
    let told = match to.is_empty() {
        true => told_before.unwrap_or(0),
        false => {
            let (title, body) = message_text(&new, old, &calendar.open_in(&new));
            let whole = new.classes.is_empty() || old.is_some_and(|o| o.classes.is_empty());
            let message = FromOffice {
                title,
                body,
                audience: if whole { "SCHOOL" } else { "PEOPLE" },
                role: None,
                section: None,
                to,
            };
            send_from_office(&a, message).await?
        }
    };
    let marked = match new.kind {
        EntryKind::Holiday => marked_now_closed(db, &calendar, &new).await?,
        _ => vec![],
    };
    a.db.commit().await?;
    Ok(Json(SavedEntry {
        id: entry,
        marked: marked.len() as u64,
        marked_from: marked.into_iter().min(),
        told,
    }))
}

/// The days of the registers of this holiday, which is saved already, that have marks although the
/// class is closed.
async fn marked_now_closed(db: &SchoolDb, calendar: &Calendar, e: &Said) -> Res<Vec<NaiveDate>> {
    let registers = marked_registers(db, e.from, e.to).await?;
    if registers.is_empty() {
        return Ok(vec![]);
    }
    let all = db.all(sections::Entity::find()).await?.into_iter();
    let class_of: HashMap<u64, u64> = all.map(|s| (s.id, s.class_id)).collect();
    let closed = registers.into_iter().filter(|(section, on)| {
        let class = class_of.get(section).copied();
        let named = e.classes.is_empty() || e.classes.iter().any(|c| Some(c.id) == class);
        named && calendar.closed(*on, class).is_some()
    });
    Ok(closed.map(|(_, on)| on).collect())
}

/// Add a holiday, an extra school day or an event
///
/// 409 `calendar_entry_exists`: the same one is there already, and nobody gets a second message.
#[utoipa::path(post, path = "/calendar", tag = "calendar",
    responses((status = 200, body = SavedEntry), (status = 403, body = ApiError), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn add_entry(a: Auth, Json(b): Json<SaveEntry>) -> Res<Json<SavedEntry>> {
    save(a, None, b).await
}

/// Change an entry
#[utoipa::path(put, path = "/calendar/{id}", tag = "calendar", params(("id" = u64, Path)),
    responses((status = 200, body = SavedEntry), (status = 403, body = ApiError), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn change_entry(
    a: Auth,
    Path(id): Path<u64>,
    Json(b): Json<SaveEntry>,
) -> Res<Json<SavedEntry>> {
    save(a, Some(id), b).await
}

/// Remove an entry
#[utoipa::path(delete, path = "/calendar/{id}", tag = "calendar", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn delete_entry(a: Auth, Path(id): Path<u64>) -> Res<StatusCode> {
    let db = &a.db;
    let current = hold(db).await?;
    let (row, classes) = changeable(db, &current, id).await?;
    crate::events::no_photos(db, id).await?;
    let q = calendar_entry_classes::Entity::delete_many().filter(L::EntryId.eq(id));
    db.delete(q).await?;
    db.delete(calendar_entries::Entity::delete_many().filter(C::Id.eq(id)))
        .await?;
    // An extra school day goes, and with it its lessons
    substitutes::tidy(&a, substitutes::from_today(), None).await?;
    db.audit(
        &a.actor,
        "calendar_deleted",
        "calendar_entry",
        Some(id),
        Some(logged(&stored(row, classes))),
        None,
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// ── Entries of other parts ──────────────────────────────────────────────────

/// An event that another part adds with what it saves, such as a PTM: for the whole school, or for one
/// class. It sends no message, the part sends its own. An event closes no day, so substitutes stay as they
/// are. The caller holds `shared_year`, then `locked_admins`, as whoever changes an entry.
pub(crate) async fn add_event(
    a: &Auth,
    title: String,
    title_hi: Option<String>,
    on: NaiveDate,
    class: Option<u64>,
) -> Res<u64> {
    let db = &a.db;
    let year = year_on(db, on).await?.ok_or(bad("day_outside_year"))?;
    let q =
        calendar_entries::Entity::find().filter(C::FromDate.between(year.starts_on, year.ends_on));
    if db.count(q).await? >= ENTRIES_MAX {
        return Err(bad("too_many_rows"));
    }
    let row = calendar_entries::ActiveModel {
        kind: Set(EntryKind::Event),
        title: Set(title.clone()),
        title_hi: Set(title_hi.clone()),
        from_date: Set(on),
        to_date: Set(on),
        created_by: Set(Some(a.user.id)),
        ..Default::default()
    };
    let id = db.insert(row).await?;
    if let Some(class) = class {
        let link = calendar_entry_classes::ActiveModel {
            entry_id: Set(id),
            class_id: Set(class),
            ..Default::default()
        };
        db.insert_many(vec![link]).await?;
    }
    let after = json!({ "kind": EntryKind::Event, "title": title, "title_hi": title_hi,
        "from_date": on, "to_date": on, "class_id": class });
    db.audit(
        &a.actor,
        "calendar_added",
        "calendar_entry",
        Some(id),
        None,
        Some(after),
    )
    .await?;
    Ok(id)
}

/// Takes away an entry that `add_event` added, if it is still there. The same holds as there.
pub(crate) async fn remove_event(a: &Auth, id: u64) -> Res<()> {
    let db = &a.db;
    let q = calendar_entries::Entity::find_by_id(id);
    let Some(row) = db.one(q).await? else {
        return Ok(());
    };
    crate::events::no_photos(db, id).await?;
    let q = calendar_entry_classes::Entity::delete_many().filter(L::EntryId.eq(id));
    db.delete(q).await?;
    db.delete(calendar_entries::Entity::delete_many().filter(C::Id.eq(id)))
        .await?;
    let before = json!({ "kind": row.kind, "title": row.title, "title_hi": row.title_hi,
        "from_date": row.from_date, "to_date": row.to_date });
    db.audit(
        &a.actor,
        "calendar_deleted",
        "calendar_entry",
        Some(id),
        Some(before),
        None,
    )
    .await?;
    Ok(())
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SetDaysOff {
    /// The current school year or a later one
    year: u64,
    /// From Monday to Sunday
    days_off: [DaysOff; 7],
}

/// Say which weekdays are off in a school year
#[utoipa::path(put, path = "/calendar/days-off", tag = "calendar",
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn set_days_off(a: Auth, Json(b): Json<SetDaysOff>) -> Res<StatusCode> {
    use academic_years::Column as Y;
    let db = &a.db;
    // Not `hold`: the row of the year itself changes, and nobody may share it then
    let current = locked_year(db).await?;
    let year = db.one(academic_years::Entity::find_by_id(b.year)).await?;
    let year = year.ok_or(NOT_FOUND)?;
    if year.starts_on < current.starts_on {
        return Err(bad("old_year"));
    }
    let old = week_of(&year);
    // Twice is no mistake
    if old == b.days_off {
        return Ok(StatusCode::NO_CONTENT);
    }
    let q = academic_years::Entity::update_many()
        .col_expr(Y::DaysOff, Expr::value(signs_of(&b.days_off)))
        .filter(Y::Id.eq(year.id));
    db.update(q).await?;
    substitutes::tidy(&a, substitutes::from_today(), None).await?;
    let data = |week: Week| Some(json!({ "year": year.name, "days_off": week }));
    db.audit(
        &a.actor,
        "days_off_changed",
        "academic_year",
        Some(year.id),
        data(old),
        data(b.days_off),
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(s: &str) -> NaiveDate {
        s.parse().unwrap()
    }

    fn class(id: u64, name: &str) -> classes::Model {
        classes::Model {
            id,
            school_id: 1,
            name: name.into(),
            sort_order: 1,
            is_active: true,
        }
    }

    fn year(days_off: &str) -> academic_years::Model {
        academic_years::Model {
            id: 1,
            school_id: 1,
            name: "2026-27".into(),
            starts_on: day("2026-04-01"),
            ends_on: day("2027-03-31"),
            days_off: days_off.into(),
            is_current: true,
        }
    }

    fn entry(id: u64, kind: EntryKind, on: &str, classes: &[u64]) -> Entry {
        Entry {
            row: calendar_entries::Model {
                id,
                school_id: 1,
                kind,
                title: "x".into(),
                title_hi: None,
                from_date: day(on),
                to_date: day(on),
                created_by: None,
                created_at: Utc::now(),
            },
            classes: classes.iter().copied().collect(),
            closed: Closed {
                entry: Some(id),
                ..DAY_OFF
            },
        }
    }

    #[test]
    fn weekly_days_off_follow_the_month() {
        // Which days of the month are off, for one weekday
        let off = |month: &str, weekday: usize, sign: &str| {
            let mut signs = "-------".to_string();
            signs.replace_range(weekday..=weekday, sign);
            let calendar = Calendar {
                years: vec![year(&signs)],
                ..Default::default()
            };
            let first = day(&format!("{month}-01"));
            let days = first.iter_days().take_while(|d| d.month() == first.month());
            let off = days.filter(|d| calendar.closed(*d, None).is_some());
            off.map(|d| d.day()).collect::<Vec<_>>()
        };
        let (saturday, sunday) = (5, 6);
        // Begins on a Tuesday, a Saturday (five of them), a Sunday, and a Monday with four full weeks
        for (month, saturdays, sundays) in [
            ("2026-12", vec![5, 12, 19, 26], vec![6, 13, 20, 27]),
            ("2026-08", vec![1, 8, 15, 22, 29], vec![2, 9, 16, 23, 30]),
            ("2026-11", vec![7, 14, 21, 28], vec![1, 8, 15, 22, 29]),
            ("2027-02", vec![6, 13, 20, 27], vec![7, 14, 21, 28]),
        ] {
            for (weekday, all) in [(saturday, saturdays), (sunday, sundays)] {
                assert_eq!(off(month, weekday, "-"), Vec::<u32>::new());
                assert_eq!(off(month, weekday, "E"), all);
                assert_eq!(off(month, weekday, "2"), all[1..2]);
                assert_eq!(off(month, weekday, "4"), [all[1], all[3]]);
                assert_eq!(off(month, weekday, "1"), [all[0], all[2]]);
            }
        }
        // A day of no school year has no weekly day off
        assert_eq!(off("2027-04", sunday, "E"), Vec::<u32>::new());
        let all = "-E241-E";
        assert_eq!(signs_of(&week_of(&year(all))), all);
        // Only what is off every week is no weekday of the school. Without the module it is Sunday
        let (off, mut calendar) = (year(all), Calendar::default());
        assert_eq!(calendar.weekdays(&off), [1, 2, 3, 4, 5, 6]);
        calendar.on = true;
        assert_eq!(calendar.weekdays(&off), [1, 3, 4, 5, 6]);
    }

    #[test]
    fn a_school_day_goes_before_a_holiday_and_that_before_the_week() {
        use EntryKind::*;
        let (sunday, monday) = ("2026-12-27", "2026-12-28");
        let with = |entries: Vec<Entry>, classes: &[u64]| Calendar {
            on: true,
            years: vec![year("------E")],
            classes: classes.iter().map(|id| class(*id, "x")).collect(),
            entries,
        };
        let why = |c: &Calendar, on: &str, class: Option<u64>| c.closed(day(on), class).cloned();
        let of = |id: u64| {
            Some(Closed {
                entry: Some(id),
                ..DAY_OFF
            })
        };
        let all = |c: &Calendar, on: &str| c.all_closed(day(on)).cloned();

        let c = with(vec![], &[5, 6]);
        assert_eq!((why(&c, monday, Some(5)), all(&c, monday)), (None, None));
        assert_eq!(why(&c, sunday, Some(5)), Some(DAY_OFF));
        assert_eq!(all(&c, sunday), Some(DAY_OFF));
        // For one class, and an event changes nothing
        let c = with(
            vec![
                entry(1, Event, monday, &[]),
                entry(2, Holiday, monday, &[5]),
            ],
            &[5, 6],
        );
        assert_eq!(why(&c, monday, Some(5)), of(2));
        assert_eq!((why(&c, monday, Some(6)), all(&c, monday)), (None, None));
        assert_eq!(why(&c, monday, None), None);
        // Each class by its own holiday
        let c = with(
            vec![
                entry(1, Holiday, monday, &[5]),
                entry(2, Holiday, monday, &[6]),
            ],
            &[5, 6],
        );
        assert_eq!((why(&c, monday, Some(6)), all(&c, monday)), (of(2), of(1)));
        // The holiday has a name also on a Sunday, and a school day opens it for one class
        let c = with(
            vec![
                entry(1, Holiday, sunday, &[]),
                entry(2, SchoolDay, sunday, &[6]),
            ],
            &[5, 6],
        );
        assert_eq!(why(&c, sunday, Some(5)), of(1));
        assert_eq!((why(&c, sunday, Some(6)), all(&c, sunday)), (None, None));
        // Without a class only what is for all
        let c = with(
            vec![
                entry(1, SchoolDay, sunday, &[5]),
                entry(2, Holiday, monday, &[5]),
            ],
            &[],
        );
        assert_eq!((all(&c, sunday), all(&c, monday)), (Some(DAY_OFF), None));
    }

    #[test]
    fn the_messages_have_both_languages_and_fit() {
        use EntryKind::*;
        let said = |kind, title: &str, title_hi: Option<&str>, to: &str, names: &[&str]| Said {
            kind,
            title: title.into(),
            title_hi: title_hi.map(Into::into),
            from: day("2026-12-28"),
            to: day(to),
            classes: names.iter().map(|n| class(1, n)).collect(),
        };
        let one = "2026-12-28";
        for (e, changed, title, body) in [
            (
                said(Holiday, "Diwali", Some("दिवाली"), one, &[]),
                false,
                "Holiday: Diwali / अवकाश: दिवाली",
                "दिवाली: 28/12/2026 को स्कूल बंद रहेगा।\n\n\
                 Diwali: the school is closed on 28/12/2026.",
            ),
            (
                said(Holiday, "Diwali", Some("दिवाली"), "2026-12-30", &["5"]),
                true,
                "Calendar changed: Diwali / कैलेंडर में बदलाव: दिवाली",
                "स्कूल के कैलेंडर में बदलाव हुआ है। \
                 दिवाली: कक्षा 5 के लिए 28/12/2026 से 30/12/2026 तक स्कूल बंद रहेगा। \
                 पहले लिखा था: दिवाली: 28/12/2026 को स्कूल बंद रहेगा।\n\n\
                 The school calendar has changed. \
                 Diwali: the school is closed for class 5 from 28/12/2026 to 30/12/2026. \
                 Before, it said: Diwali: the school is closed on 28/12/2026.",
            ),
            (
                said(SchoolDay, "Extra day", None, one, &["5", "6"]),
                false,
                "School day: Extra day / स्कूल खुला: Extra day",
                "Extra day: कक्षा 5, 6 के लिए 28/12/2026 को स्कूल खुला रहेगा।\n\n\
                 Extra day: the school is open for classes 5, 6 on 28/12/2026.",
            ),
            (
                said(Event, "Sports day", Some("खेल दिवस"), one, &["5"]),
                false,
                "Event: Sports day / कार्यक्रम: खेल दिवस",
                "स्कूल में कक्षा 5 के लिए कार्यक्रम: खेल दिवस, 28/12/2026 को।\n\n\
                 Event at school for class 5: Sports day, on 28/12/2026.",
            ),
        ] {
            let was = said(Holiday, "Diwali", Some("दिवाली"), one, &[]);
            let was = changed.then_some(&was);
            assert_eq!(message_text(&e, was, &[]), (title.into(), body.into()));
        }
        // An extra school day goes before the holiday
        let e = said(Holiday, "Winter break", None, "2026-12-30", &[]);
        let (_, body) = message_text(&e, None, &[class(1, "10")]);
        let (hindi, english) = body.split_once("\n\n").unwrap();
        assert!(hindi.ends_with("कक्षा 10 का इनमें से किसी दिन स्कूल है: कैलेंडर देखें।"));
        assert!(
            english
                .ends_with("There is school for class 10 on some of these days: see the calendar.")
        );
        // As long as the columns let everything be
        let (long, short) = ("ज".repeat(150), "ज".repeat(NAME_MAX));
        let long_class = "क".repeat(40);
        let classes = vec![long_class.as_str(); 60];
        let open = vec![class(1, &long_class); 60];
        for kind in EntryKind::iter() {
            for changed in [false, true] {
                for (name, hi) in [
                    (&long, None),
                    (&long, Some("दिवाली")),
                    (&short, Some(&*long)),
                ] {
                    let e = said(kind, name, hi, "2026-12-30", &classes);
                    let was = changed.then_some(&e);
                    let (title, body) = message_text(&e, was, &open);
                    let letters = title.chars().count();
                    assert_eq!(letters, TITLE_MAX, "{title}");
                    assert!(title.contains("दिवाली") || hi != Some("दिवाली"), "{title}");
                    assert!(body.chars().count() <= crate::notify::BODY_MAX, "{body}");
                    let days = if changed { 4 } else { 2 };
                    assert_eq!(body.matches("28/12/2026").count(), days);
                }
            }
        }
    }
}
