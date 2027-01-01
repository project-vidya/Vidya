//! The new school year in six steps (docs/NEW_YEAR.md), before `setup::start_year` makes it the current
//! one: 1 dates and holidays, 2 moving up, 3 students who leave, 4 sections and class teachers, 5 subjects,
//! teachers and timetable, 6 fees. Moving up is done when nobody is left to decide (`setup::not_moved`);
//! each other step is stored in `year_steps` once the office has done it. The start waits for all six.
//!
//! A step copies only into the new year and only what is not there yet, so last year stays as it was and
//! a step can be done again after a change. Holidays move by one year, the subjects of the classes and the
//! syllabus are copied now, and the fees of each class with their cycle, amount and last day, which make
//! no dues until the year starts and the office presses "Make dues". Optional subject choices,
//! teachers and the timetable are copied when the year starts (`start_year`).
//!
//! What is held, in this order: the current year, the admins and the staff (for holidays, as the
//! calendar does), then the new year's rows.

use crate::{
    auth::Auth,
    calendar, class_subjects,
    db::SchoolDb,
    error::*,
    models::*,
    modules::{Module, Modules},
    people::current_year,
    rights::{
        Permission::{ChangeCalendar, ChangeSyllabus, ManageFees},
        Reach, locked_admins,
    },
    setup::{locked_year, next_year, teaching},
    staff_leave::all_held_staff,
    substitutes, syllabus,
};
use axum::{Json, extract::Path, http::StatusCode};
use chrono::{DateTime, Datelike, NaiveDate, Utc};
use sea_orm::*;
use serde::Serialize;
use serde_json::json;
use std::collections::{HashMap, HashSet};
use student_enrollments::Column as En;
use utoipa::ToSchema;

/// So many students who leave are named; the count says how many there are.
const LEAVERS_SHOWN: usize = 200;

/// The current year, held for a step, and the next one, which the steps are for. Anything else is
/// refused.
async fn the_two(
    db: &SchoolDb,
    id: u64,
    hold: bool,
) -> Res<(academic_years::Model, academic_years::Model)> {
    let old = match hold {
        true => locked_year(db).await?,
        false => current_year(db).await?,
    };
    let new = next_year(db, &old).await?.ok_or(NOT_FOUND)?;
    if new.id != id {
        let q = academic_years::Entity::find_by_id(id);
        return Err(match db.one(q).await? {
            Some(_) => bad("year_order"),
            None => NOT_FOUND,
        });
    }
    Ok((old, new))
}

/// The steps stored for this year.
pub(crate) async fn done(db: &SchoolDb, year: u64) -> Res<Vec<year_steps::Model>> {
    let q = year_steps::Entity::find().filter(year_steps::Column::AcademicYearId.eq(year));
    Ok(db.all(q).await?)
}

/// Every step that is stored is done, for `start_year`.
pub(crate) async fn all_done(db: &SchoolDb, year: u64) -> Res<bool> {
    let stored: HashSet<YearStep> = done(db, year).await?.iter().map(|s| s.step).collect();
    Ok(YearStep::iter().all(|s| stored.contains(&s)))
}

// ── What each step shows ────────────────────────────────────────────────────

#[derive(Serialize, ToSchema)]
pub struct StepState {
    pub step: YearStep,
    pub done: bool,
    pub done_at: Option<DateTime<Utc>>,
    /// Who did it
    pub done_by: Option<String>,
}

#[derive(Serialize, ToSchema)]
pub struct Leaver {
    pub id: u64,
    pub admission_no: String,
    pub name: String,
    pub class_name: String,
    pub section_name: String,
    /// LEFT or PASSED_OUT
    pub outcome: String,
    /// A transfer certificate was issued
    pub tc: bool,
}

#[derive(Serialize, ToSchema)]
pub struct ClassTeacherRow {
    pub class_name: String,
    pub section_id: u64,
    pub section_name: String,
    /// Of the current year. Empty: nobody
    pub class_teacher: Option<String>,
}

#[derive(Serialize, ToSchema)]
pub struct YearSteps {
    pub year_id: u64,
    pub name: String,
    pub starts_on: NaiveDate,
    pub ends_on: NaiveDate,
    /// The current year, which the steps copy from
    pub from_name: String,
    /// The five steps that are stored, in their order. Moving up is `not_moved`
    pub steps: Vec<StepState>,
    /// 1: holidays of the current year, and those already in the new one
    pub holidays_before: u64,
    pub holidays_now: u64,
    /// 2: present students for whom nothing is decided yet
    pub not_moved: u64,
    /// 3: who leaves at the start: the first ones, and how many in all
    pub leavers: Vec<Leaver>,
    pub leavers_total: u64,
    /// 4
    pub sections: Vec<ClassTeacherRow>,
    /// 5: subjects of the classes, now and in the new year, lessons and subject teachers of now, and
    /// classes with a syllabus, now and in the new year
    pub subjects_before: u64,
    pub subjects_now: u64,
    pub lessons: u64,
    pub teachers: u64,
    pub syllabus_before: u64,
    pub syllabus_now: u64,
    /// 6: fees of the classes, now and in the new year. Fees are not counted while the school does not
    /// keep them in Vidya
    pub uses_fees: bool,
    pub fees_before: u64,
    pub fees_now: u64,
    /// Every step is done: the year can start
    pub ready: bool,
}

fn holidays(year: &academic_years::Model) -> Select<calendar_entries::Entity> {
    use calendar_entries::Column as C;
    calendar_entries::Entity::find()
        .filter(C::Kind.eq(EntryKind::Holiday))
        .filter(C::FromDate.gte(year.starts_on))
        .filter(C::FromDate.lte(year.ends_on))
}

/// Who ends the year as leaving or passed out: also those who have gone already with a TC.
async fn leavers(db: &SchoolDb, year: u64) -> Res<(Vec<Leaver>, u64)> {
    let q = student_enrollments::Entity::find()
        .filter(En::AcademicYearId.eq(year))
        .filter(En::Outcome.is_in(["LEFT", "PASSED_OUT"]));
    let rows = db.all(q).await?;
    let total = rows.len() as u64;
    let rows: Vec<_> = rows.into_iter().take(LEAVERS_SHOWN).collect();
    let ids: Vec<u64> = rows.iter().map(|e| e.student_id).collect();
    let q = students::Entity::find().filter(students::Column::Id.is_in(ids.clone()));
    let people: HashMap<u64, students::Model> =
        db.all(q).await?.into_iter().map(|s| (s.id, s)).collect();
    use certificate_requests::Column as Cr;
    let q = certificate_requests::Entity::find()
        .filter(Cr::Kind.eq(CertificateKind::Tc))
        .filter(Cr::State.eq(CertificateState::Issued))
        .filter(Cr::StudentId.is_in(ids));
    let tc: HashSet<u64> = db.all(q).await?.iter().map(|c| c.student_id).collect();
    let (classes, sections) = names(db).await?;
    let mut shown: Vec<Leaver> = rows
        .into_iter()
        .filter_map(|e| {
            let s = people.get(&e.student_id)?;
            Some(Leaver {
                id: s.id,
                admission_no: s.admission_no.clone(),
                name: s.name.clone(),
                class_name: classes.get(&e.class_id).cloned().unwrap_or_default(),
                section_name: sections.get(&e.section_id).cloned().unwrap_or_default(),
                outcome: e.outcome,
                tc: tc.contains(&s.id),
            })
        })
        .collect();
    shown.sort_by(|a, b| {
        (&a.class_name, &a.section_name, &a.name).cmp(&(&b.class_name, &b.section_name, &b.name))
    });
    Ok((shown, total))
}

async fn names(db: &SchoolDb) -> Res<(HashMap<u64, String>, HashMap<u64, String>)> {
    let classes = db.all(classes::Entity::find()).await?;
    let sections = db.all(sections::Entity::find()).await?;
    Ok((
        classes.into_iter().map(|c| (c.id, c.name)).collect(),
        sections.into_iter().map(|s| (s.id, s.name)).collect(),
    ))
}

async fn class_teachers(db: &SchoolDb, year: u64) -> Res<Vec<ClassTeacherRow>> {
    use teacher_assignments::Column as Ta;
    let q = classes::Entity::find().order_by_asc(classes::Column::SortOrder);
    let classes = db.all(q).await?;
    let q = sections::Entity::find().order_by_asc(sections::Column::Name);
    let sections = db.all(q).await?;
    let q = teacher_assignments::Entity::find()
        .filter(Ta::AcademicYearId.eq(year))
        .filter(Ta::SubjectId.is_null());
    let of_section: HashMap<u64, u64> = db
        .all(q)
        .await?
        .into_iter()
        .map(|t| (t.section_id, t.teacher_id))
        .collect();
    let q = teachers::Entity::find()
        .filter(teachers::Column::Id.is_in(of_section.values().copied().collect::<Vec<_>>()));
    let user_of: HashMap<u64, u64> = db
        .all(q)
        .await?
        .into_iter()
        .map(|t| (t.id, t.user_id))
        .collect();
    let eligible = teaching(db, user_of.values().copied().collect()).await?;
    let q = users::Entity::find().filter(users::Column::Id.is_in(eligible.keys().copied()));
    let name_of: HashMap<u64, String> = db
        .all(q)
        .await?
        .into_iter()
        .map(|u| (u.id, u.name))
        .collect();
    let mut rows = vec![];
    for c in classes.iter().filter(|c| c.is_active) {
        for s in sections.iter().filter(|s| s.class_id == c.id) {
            let teacher = of_section.get(&s.id).and_then(|t| user_of.get(t));
            rows.push(ClassTeacherRow {
                class_name: c.name.clone(),
                section_id: s.id,
                section_name: s.name.clone(),
                class_teacher: teacher.and_then(|u| name_of.get(u)).cloned(),
            });
        }
    }
    Ok(rows)
}

async fn syllabus_classes(db: &SchoolDb, year: u64) -> Res<u64> {
    let q = syllabus_chapters::Entity::find()
        .filter(syllabus_chapters::Column::AcademicYearId.eq(year));
    let classes: HashSet<u64> = db.all(q).await?.iter().map(|c| c.class_id).collect();
    Ok(classes.len() as u64)
}

/// The six steps to the next school year, and what each one shows
#[utoipa::path(get, path = "/years/{id}/steps", tag = "school set-up", params(("id" = u64, Path)),
    responses((status = 200, body = YearSteps), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn steps(a: Auth, Path(id): Path<u64>) -> Res<Json<YearSteps>> {
    let db = &a.db;
    let (old, new) = the_two(db, id, false).await?;
    let stored = done(db, new.id).await?;
    let q = users::Entity::find()
        .filter(users::Column::Id.is_in(stored.iter().map(|s| s.done_by).collect::<Vec<_>>()));
    let who: HashMap<u64, String> = db
        .all(q)
        .await?
        .into_iter()
        .map(|u| (u.id, u.name))
        .collect();
    let steps: Vec<StepState> = YearStep::iter()
        .map(|step| {
            let s = stored.iter().find(|s| s.step == step);
            StepState {
                step,
                done: s.is_some(),
                done_at: s.map(|s| s.done_at),
                done_by: s.and_then(|s| who.get(&s.done_by).cloned()),
            }
        })
        .collect();
    let not_moved = crate::setup::not_moved(db, &old).await?;
    let (leavers, leavers_total) = leavers(db, old.id).await?;
    use crate::models::class_subjects as cs;
    let subjects = |year: u64| cs::Entity::find().filter(cs::Column::AcademicYearId.eq(year));
    let lessons = timetable_entries::Entity::find()
        .filter(timetable_entries::Column::AcademicYearId.eq(old.id));
    let teachers = teacher_assignments::Entity::find()
        .filter(teacher_assignments::Column::AcademicYearId.eq(old.id))
        .filter(teacher_assignments::Column::SubjectId.is_not_null());
    let modules = Modules::load(db).await?;
    let uses_fees = modules.on(Module::FeeRecords);
    let fees = |year: u64| {
        fee_structures::Entity::find().filter(fee_structures::Column::AcademicYearId.eq(year))
    };
    let (holidays_before, holidays_now) = if modules.on(Module::Calendar) {
        (
            db.count(holidays(&old)).await?,
            db.count(holidays(&new)).await?,
        )
    } else {
        (0, 0)
    };
    let (syllabus_before, syllabus_now) = if modules.on(Module::Study) {
        (
            syllabus_classes(db, old.id).await?,
            syllabus_classes(db, new.id).await?,
        )
    } else {
        (0, 0)
    };
    let ready = not_moved == 0 && steps.iter().all(|s| s.done);
    Ok(Json(YearSteps {
        year_id: new.id,
        name: new.name.clone(),
        starts_on: new.starts_on,
        ends_on: new.ends_on,
        from_name: old.name.clone(),
        holidays_before,
        holidays_now,
        not_moved,
        leavers,
        leavers_total,
        sections: class_teachers(db, old.id).await?,
        subjects_before: db.count(subjects(old.id)).await?,
        subjects_now: db.count(subjects(new.id)).await?,
        lessons: db.count(lessons).await?,
        teachers: db.count(teachers).await?,
        syllabus_before,
        syllabus_now,
        uses_fees,
        fees_before: match uses_fees {
            true => db.count(fees(old.id)).await?,
            false => 0,
        },
        fees_now: match uses_fees {
            true => db.count(fees(new.id)).await?,
            false => 0,
        },
        steps,
        ready,
    }))
}

// ── Doing a step ────────────────────────────────────────────────────────────

/// Last year's holidays, a year later, while the new year has none. One that would fall outside the new
/// year, or on a day that does not exist then (29 February), is left out. Returns how many.
async fn move_holidays(
    a: &Auth,
    old: &academic_years::Model,
    new: &academic_years::Model,
) -> Res<u64> {
    use calendar_entry_classes::Column as L;
    let db = &a.db;
    // The admins are held by the caller. Hold the staff too, as on any calendar change.
    all_held_staff(db).await?;
    if db.count(holidays(new)).await? > 0 {
        return Ok(0);
    }
    let later = |d: NaiveDate| d.with_year(d.year() + 1);
    let before: Vec<_> = db
        .all(holidays(old))
        .await?
        .into_iter()
        .filter_map(|e| {
            let (from, to) = (later(e.from_date)?, later(e.to_date)?);
            (from >= new.starts_on && to <= new.ends_on).then_some((e, from, to))
        })
        .collect();
    let moved = before.len() as u64;
    if moved == 0 {
        return Ok(0);
    }
    calendar::check_entry_limit(db, new, None, moved).await?;
    let q = calendar_entry_classes::Entity::find()
        .filter(L::EntryId.is_in(before.iter().map(|(e, _, _)| e.id)));
    let mut classes: HashMap<u64, Vec<u64>> = HashMap::new();
    for l in db.all(q).await? {
        classes.entry(l.entry_id).or_default().push(l.class_id);
    }
    for (e, from, to) in before {
        let id = db
            .insert(calendar_entries::ActiveModel {
                kind: Set(EntryKind::Holiday),
                title: Set(e.title),
                title_hi: Set(e.title_hi),
                from_date: Set(from),
                to_date: Set(to),
                created_by: Set(Some(a.user.id)),
                ..Default::default()
            })
            .await?;
        let links = classes.remove(&e.id).unwrap_or_default().into_iter();
        let links = links.map(|class_id| calendar_entry_classes::ActiveModel {
            entry_id: Set(id),
            class_id: Set(class_id),
            ..Default::default()
        });
        db.insert_many(links.collect()).await?;
    }
    substitutes::tidy(a, substitutes::from_today(), None).await?;
    Ok(moved)
}

/// The fees of each class for the new year, as they are now, where the new year has none of that head
/// for that class. No dues are made. Returns how many.
async fn copy_fees(db: &SchoolDb, old: u64, new: u64) -> Res<u64> {
    use fee_structures::Column as F;
    let of = |year: u64| fee_structures::Entity::find().filter(F::AcademicYearId.eq(year));
    let there: HashSet<(u64, u64)> = db
        .all(of(new))
        .await?
        .into_iter()
        .map(|f| (f.class_id, f.fee_head_id))
        .collect();
    let rows: Vec<_> = db
        .all(of(old))
        .await?
        .into_iter()
        .filter(|f| !there.contains(&(f.class_id, f.fee_head_id)))
        .map(|f| fee_structures::ActiveModel {
            academic_year_id: Set(new),
            class_id: Set(f.class_id),
            fee_head_id: Set(f.fee_head_id),
            cycle: Set(f.cycle),
            amount: Set(f.amount),
            due_day: Set(f.due_day),
            fine_type: Set(f.fine_type),
            fine_amount: Set(f.fine_amount),
            fine_cap: Set(f.fine_cap),
            grace_days: Set(f.grace_days),
            ..Default::default()
        })
        .collect();
    let n = rows.len() as u64;
    db.insert_many(rows).await?;
    Ok(n)
}

/// Do one step of the new year
///
/// Copies what the step copies, only into the new year and only what is not there yet, and notes the
/// step as done. Calendar, Study and fee records must be enabled for their data to be copied and
/// need the respective `CHANGE_CALENDAR`, `CHANGE_SYLLABUS` or `MANAGE_FEES` right.
#[utoipa::path(post, path = "/years/{id}/steps/{step}", tag = "school set-up",
    params(("id" = u64, Path), ("step" = YearStep, Path)),
    responses((status = 204), (status = 403, body = ApiError), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn do_step(a: Auth, Path((id, step)): Path<(u64, YearStep)>) -> Res<StatusCode> {
    let db = &a.db;
    let (old, new) = the_two(db, id, true).await?;
    if matches!(step, YearStep::Dates | YearStep::Subjects | YearStep::Fees) {
        // Local changes to the module switches also hold the admins.
        locked_admins(db).await?;
    }
    let modules = Modules::load(db).await?;
    let needed = match step {
        YearStep::Dates if modules.on(Module::Calendar) => Some(ChangeCalendar),
        YearStep::Subjects if modules.on(Module::Study) => Some(ChangeSyllabus),
        YearStep::Fees if modules.on(Module::FeeRecords) => Some(ManageFees),
        _ => None,
    };
    if needed.is_some_and(|right| a.rights.reach(right) != Reach::School) {
        return Err(FORBIDDEN);
    }
    let copied = match step {
        YearStep::Dates if needed.is_some() => {
            json!({ "holidays": move_holidays(&a, &old, &new).await? })
        }
        YearStep::Subjects => {
            let subjects = class_subjects::copy_offerings(db, old.id, new.id).await?;
            let chapters = match needed.is_some() {
                true => syllabus::copy_to(db, old.id, new.id).await?,
                false => 0,
            };
            json!({ "subjects": subjects, "chapters": chapters })
        }
        YearStep::Fees if needed.is_some() => {
            json!({ "fees": copy_fees(db, old.id, new.id).await? })
        }
        _ => json!({}),
    };
    let row = year_steps::ActiveModel {
        academic_year_id: Set(new.id),
        step: Set(step),
        done_by: Set(a.user.id),
        done_at: Set(Utc::now()),
        ..Default::default()
    };
    db.insert_or_keep(row, year_steps::Column::Step).await?;
    let mut after = json!({ "year": new.name, "step": step });
    after["copied"] = copied;
    db.audit(
        &a.actor,
        "year_step_done",
        "academic_year",
        Some(new.id),
        None,
        Some(after),
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
