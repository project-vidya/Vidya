//! Term marks that wait (module Exams), for the card "Term marks missing" on the panel's To do today
//! (`docs/PANEL_OFFICE.md`). A sheet waits when its exam was held, by the date sheet, before today and
//! it is neither handed in nor locked. It only reads and names no student: each person counts only the
//! sheets they see with `SeeMarks`, a teacher those of the own sections and subjects.

use crate::{
    auth::Auth,
    class_subjects::{self, Taken},
    db::SchoolDb,
    error::*,
    gradebook::subject_names,
    models::*,
    rights::Permission,
    superadmin::today_in_india,
};
use axum::Json;
use chrono::NaiveDate;
use sea_orm::*;
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use utoipa::ToSchema;

/// Sheets sent back at most: the card names a few, the count is of all
const SHOWN: usize = 100;

/// A student at school now, in a section of the current year.
#[derive(FromQueryResult)]
struct Pupil {
    section_id: u64,
    enrolment: u64,
    class_id: u64,
}

async fn pupils_in(db: &SchoolDb, year: u64, sections: BTreeSet<u64>) -> Res<Vec<Pupil>> {
    use {student_enrollments::Column as En, students::Column as St};
    if sections.is_empty() {
        return Ok(vec![]);
    }
    let student: RelationDef = student_enrollments::Entity::belongs_to(students::Entity)
        .from((En::SchoolId, En::StudentId))
        .to((St::SchoolId, St::Id))
        .into();
    let q = student_enrollments::Entity::find()
        .filter(En::AcademicYearId.eq(year))
        .filter(En::SectionId.is_in(sections))
        .join(JoinType::InnerJoin, student)
        .filter(St::Status.eq("ACTIVE"))
        .select_only()
        .column(En::SectionId)
        .column_as(En::Id, "enrolment")
        .column(En::ClassId);
    Ok(db.rows(q).await?)
}

#[derive(Serialize, ToSchema)]
pub struct WaitingSheet {
    pub exam_id: u64,
    pub exam: String,
    pub exam_hi: Option<String>,
    pub section_id: u64,
    /// As the class was called in the gradebook
    pub class_name: String,
    pub section_name: String,
    pub subject_id: u64,
    pub subject: String,
    pub subject_hi: Option<String>,
    /// The day of the subject on the date sheet, else the last day of the exam
    pub held_on: NaiveDate,
}

#[derive(Serialize, ToSchema)]
pub struct WaitingMarks {
    /// Every sheet that waits
    pub total: usize,
    /// The first 100, the oldest exam day first
    pub sheets: Vec<WaitingSheet>,
}

/// The term marks that wait in the current school year: sheets that this person sees, of an exam held
/// before today by the date sheet, not handed in or locked yet
///
/// A subject without a day counts from the last day of its exam; an exam without any day counts not
/// at all. A sheet of a subject that nobody in the section takes does not count. Empty without a
/// current year.
#[utoipa::path(get, path = "/marks-missing", tag = "gradebook",
    responses((status = 200, body = WaitingMarks)))]
pub async fn missing_marks(a: Auth) -> Res<Json<WaitingMarks>> {
    use gradebook_sheets::Column as Gs;
    let db = &a.db;
    let none = || {
        Json(WaitingMarks {
            total: 0,
            sheets: vec![],
        })
    };
    let q = academic_years::Entity::find().filter(academic_years::Column::IsCurrent.eq(true));
    let Some(current) = db.one(q).await? else {
        return Ok(none());
    };
    let y = current.id;
    let today = today_in_india();
    let q = exams::Entity::find()
        .filter(exams::Column::AcademicYearId.eq(y))
        .order_by_asc(exams::Column::Position)
        .order_by_asc(exams::Column::Id);
    let exams = db.all(q).await?;
    if exams.is_empty() {
        return Ok(none());
    }
    let ids: Vec<u64> = exams.iter().map(|e| e.id).collect();
    // The day of each subject of an exam, the last of its parts, and the last day of each exam
    let q = exam_subjects::Entity::find().filter(exam_subjects::Column::ExamId.is_in(ids.clone()));
    let mut days: BTreeMap<(u64, u64), Option<NaiveDate>> = BTreeMap::new();
    let mut last: HashMap<u64, NaiveDate> = HashMap::new();
    for p in db.all(q).await? {
        let day = days.entry((p.exam_id, p.subject_id)).or_default();
        *day = Ord::max(*day, p.exam_date);
        if let Some(on) = p.exam_date {
            let end = last.entry(p.exam_id).or_insert(on);
            *end = Ord::max(*end, on);
        }
    }
    let q = gradebooks::Entity::find().filter(gradebooks::Column::AcademicYearId.eq(y));
    let books: HashMap<u64, gradebooks::Model> =
        db.all(q).await?.into_iter().map(|g| (g.id, g)).collect();
    let classes: Vec<u64> = books.values().map(|b| b.class_id).collect();
    let q = sections::Entity::find()
        .filter(sections::Column::ClassId.is_in(classes))
        .filter(sections::Column::IsActive.eq(true))
        .order_by_asc(sections::Column::Name)
        .order_by_asc(sections::Column::Id);
    let sections = db.all(q).await?;
    let offered = class_subjects::of_sections(db, y, None).await?;
    let seen = a.subjects(Permission::SeeMarks, y).await?;
    let q = gradebook_sheets::Entity::find().filter(Gs::ExamId.is_in(ids));
    let done: HashMap<(u64, u64, u64), SheetState> = db
        .all(q)
        .await?
        .into_iter()
        .map(|s| ((s.exam_id, s.section_id, s.subject_id), s.state))
        .collect();
    // What waits, before asking who takes the subject
    let mut waiting = vec![];
    for exam in &exams {
        let Some(book) = books.get(&exam.gradebook_id) else {
            continue;
        };
        let own = days.range((exam.id, 0)..=(exam.id, u64::MAX));
        for (&(_, subject), day) in own {
            let Some(held) = day.or(last.get(&exam.id).copied()) else {
                continue;
            };
            if held >= today {
                continue;
            }
            for s in sections.iter().filter(|s| s.class_id == book.class_id) {
                let state = done.get(&(exam.id, s.id, subject)).copied();
                let open = state.is_none_or(|st| st == SheetState::Open);
                if open && offered.contains(&(s.id, subject)) && seen.has(s.id, subject) {
                    waiting.push((exam, book, s, subject, held));
                }
            }
        }
    }
    // Who is in each of those sections, in one query, and who takes which subject
    let asked: BTreeSet<u64> = waiting.iter().map(|(_, _, s, _, _)| s.id).collect();
    let mut pupils_of: HashMap<u64, Vec<Pupil>> = HashMap::new();
    for p in pupils_in(db, y, asked).await? {
        pupils_of.entry(p.section_id).or_default().push(p);
    }
    let enrolments: Vec<u64> = pupils_of.values().flatten().map(|p| p.enrolment).collect();
    let taken = Taken::of(db, y, &enrolments).await?;
    let names = subject_names(db).await?;
    let mut sheets: Vec<WaitingSheet> = waiting
        .into_iter()
        .filter(|(_, _, s, subject, _)| {
            let all = pupils_of.get(&s.id).map_or(&[][..], Vec::as_slice);
            all.iter()
                .any(|p| taken.takes(p.enrolment, p.class_id, *subject))
        })
        .map(|(exam, book, s, subject, held)| {
            let name = names.get(&subject);
            WaitingSheet {
                exam_id: exam.id,
                exam: exam.name.clone(),
                exam_hi: exam.name_hi.clone(),
                section_id: s.id,
                class_name: book.class_name.clone(),
                section_name: s.name.clone(),
                subject_id: subject,
                subject: name.map_or(String::new(), |n| n.name.clone()),
                subject_hi: name.and_then(|n| n.name_hi.clone()),
                held_on: held,
            }
        })
        .collect();
    // The oldest first; the order of the exams and the sections stays for one day
    sheets.sort_by_key(|m| m.held_on);
    let total = sheets.len();
    sheets.truncate(SHOWN);
    Ok(Json(WaitingMarks { total, sheets }))
}
