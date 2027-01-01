//! Report cards (module Exams): step 6 of `docs/PHASE_1_REDESIGN.md`, see `docs/REPORT_CARDS.md`.
//! A card is made from the gradebook of the class, for one exam or for the whole year. The class
//! teacher writes a remark for each child, the office looks at the cards of a section and publishes
//! them once every sheet there is locked. What is published is a copy with every name as printed:
//! a later mark, class name or logo changes nothing until it is published again, with a reason, as the
//! next version. Families read only these copies, the latest version, never `marks`.

use crate::{
    auth::{Auth, my_students, share_users},
    class_subjects::{self, Taken},
    codes::family_of_each,
    db::{Change, SchoolDb},
    error::*,
    gradebook::{Pupil, Year, parts_of, pupils, sees_school, stored, subject_names, year_of},
    models::*,
    notify::{About, TITLE_MAX, cut_both, tell},
    people::current_year,
    rights::Permission,
    setup::shared_year,
    timetable::{clock, section_named},
};
use axum::{
    Json,
    extract::{Path, Query},
    http::StatusCode,
};
use chrono::{DateTime, NaiveDate, Utc};
use rust_decimal::Decimal;
use sea_orm::*;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use utoipa::{IntoParams, ToSchema};

const REMARK_MAX: usize = 300;
const REASON_MAX: usize = 300;
/// Remarks of one save: a section
const REMARKS_MAX: usize = 500;
/// The `exam_id` of a card for the whole year
const WHOLE_YEAR: u64 = 0;

// ── The card ────────────────────────────────────────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum CardKind {
    /// One exam, such as the half-yearly
    Exam,
    /// Every exam of the year, each as much as it counts
    Year,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct CardExam {
    pub name: String,
    pub name_hi: Option<String>,
    /// Percent of the year's result
    #[schema(value_type = f64)]
    pub weight: Decimal,
}

/// One part of a subject in one exam, as printed.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct CardPart {
    /// Empty: the whole subject
    pub part: String,
    #[schema(value_type = Option<f64>)]
    pub max_marks: Option<Decimal>,
    #[schema(value_type = Option<f64>)]
    pub marks: Option<Decimal>,
    #[serde(default)]
    pub absent: bool,
    /// Ill, or came after the exam: not counted
    #[serde(default)]
    pub excused: bool,
    /// Of a subject that has only grades
    pub grade: Option<String>,
}

/// A subject in one exam: its parts, and what they come to.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct CardSubjectExam {
    /// Empty: the subject was not in this exam
    pub parts: Vec<CardPart>,
    /// Absent counts as nothing, excused not at all
    #[schema(value_type = Option<f64>)]
    pub marks: Option<Decimal>,
    #[schema(value_type = Option<f64>)]
    pub max_marks: Option<Decimal>,
    pub grade: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct CardSubject {
    pub subject: String,
    pub subject_hi: Option<String>,
    /// In the order of `exams` of the card
    pub exams: Vec<CardSubjectExam>,
    #[schema(value_type = Option<f64>)]
    pub percent: Option<Decimal>,
    pub grade: Option<String>,
    /// Empty for a subject without passing marks
    pub passed: Option<bool>,
}

/// What a family reads: fixed when it was published.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct Card {
    pub kind: CardKind,
    pub school: String,
    pub school_hi: Option<String>,
    /// The school year, such as 2026-27
    pub year: String,
    /// The exam. Empty for the whole year
    pub title: String,
    pub title_hi: Option<String>,
    pub student: String,
    pub student_hi: Option<String>,
    pub admission_no: String,
    pub roll_no: Option<u16>,
    /// As the class was called that year
    pub class_name: String,
    pub section_name: String,
    pub exams: Vec<CardExam>,
    /// By name
    pub subjects: Vec<CardSubject>,
    /// Of a card for one exam
    #[schema(value_type = Option<f64>)]
    pub total: Option<Decimal>,
    #[schema(value_type = Option<f64>)]
    pub max_total: Option<Decimal>,
    #[schema(value_type = Option<f64>)]
    pub percent: Option<Decimal>,
    pub grade: Option<String>,
    /// Every subject with passing marks was passed
    pub passed: bool,
    /// Of the class teacher
    pub remark: Option<String>,
}

// ── Working it out, without the database ────────────────────────────────────

/// A grade band: from this percent, highest first.
pub(crate) type Band = (Decimal, String);

fn grade_for(bands: &[Band], percent: Decimal) -> Option<String> {
    let band = bands.iter().find(|(min, _)| percent >= *min);
    band.map(|(_, grade)| grade.clone())
}

fn percent(marks: Decimal, max: Decimal) -> Decimal {
    (marks * Decimal::ONE_HUNDRED / max).round_dp(2)
}

/// One part as the gradebook has it, and the mark of the student. `mark` None: nothing entered.
pub(crate) struct PartIn {
    pub part: String,
    pub max_marks: Option<Decimal>,
    pub passing_marks: Option<Decimal>,
    pub mark: Option<marks::Model>,
}

/// What a subject comes to in one exam, and whether it was passed there. None when nothing is counted.
fn subject_in_exam(parts: &[PartIn], bands: &[Band]) -> (CardSubjectExam, Option<bool>, Decimal) {
    let mut out = CardSubjectExam::default();
    let (mut sum, mut max, mut pass, mut counted) =
        (Decimal::ZERO, Decimal::ZERO, Decimal::ZERO, false);
    let mut passed = None;
    for p in parts {
        let m = p.mark.as_ref();
        let printed = CardPart {
            part: p.part.clone(),
            max_marks: p.max_marks,
            marks: m.and_then(|m| m.marks),
            absent: m.is_some_and(|m| m.is_absent),
            excused: m.is_some_and(|m| m.is_excused),
            grade: m.and_then(|m| m.grade.clone()),
        };
        if let (Some(top), false) = (p.max_marks, printed.excused) {
            let got = printed.marks.unwrap_or_default();
            sum += got;
            max += top;
            counted = true;
            if let Some(least) = p.passing_marks {
                pass += least;
                let ok = got >= least;
                passed = Some(passed.unwrap_or(true) && ok);
            }
        }
        out.parts.push(printed);
    }
    match counted && max > Decimal::ZERO {
        true => {
            out.marks = Some(sum);
            out.max_marks = Some(max);
            out.grade = grade_for(bands, percent(sum, max));
        }
        // Only grades: the grade of the subject is the one given
        false => out.grade = out.parts.iter().find_map(|p| p.grade.clone()),
    }
    (out, passed, pass)
}

/// The subjects of a card, then total, highest total, percent and grade of the card, and whether
/// every subject was passed.
pub(crate) type Worked = (
    Vec<CardSubject>,
    Option<Decimal>,
    Option<Decimal>,
    Option<Decimal>,
    Option<String>,
    bool,
);

/// The subjects of a card, by exam in the order of `weights`, and what the card comes to.
/// `subjects`: name, Hindi name and, for each exam, the parts the student takes there.
pub(crate) fn work_out(
    kind: CardKind,
    weights: &[Decimal],
    subjects: Vec<(String, Option<String>, Vec<Vec<PartIn>>)>,
    bands: &[Band],
) -> Worked {
    let mut out = vec![];
    let mut all_passed = true;
    // Per exam: marks and highest marks of every counted subject
    let mut totals = vec![(Decimal::ZERO, Decimal::ZERO); weights.len()];
    for (subject, subject_hi, by_exam) in subjects {
        let mut exams = vec![];
        // Of each exam where the subject counts: its weight, the share of marks, and the share
        // needed to pass where it has passing marks
        let mut counted: Vec<(Decimal, Decimal, Option<Decimal>)> = vec![];
        let mut exam_passed = None;
        for (i, parts) in by_exam.iter().enumerate() {
            let (e, passed, pass) = subject_in_exam(parts, bands);
            if let (Some(m), Some(top)) = (e.marks, e.max_marks) {
                totals[i].0 += m;
                totals[i].1 += top;
                counted.push((weights[i], m / top, passed.map(|_| pass / top)));
            }
            if let Some(p) = passed {
                exam_passed = Some(exam_passed.unwrap_or(true) && p);
            }
            exams.push(e);
        }
        // Exams that all weigh nothing: each the same, as for the card
        if counted.iter().all(|(w, ..)| w.is_zero()) {
            counted.iter_mut().for_each(|c| c.0 = Decimal::ONE);
        }
        let weight: Decimal = counted.iter().map(|(w, ..)| *w).sum();
        let shown = match weight > Decimal::ZERO {
            true => {
                let got: Decimal = counted.iter().map(|(w, share, _)| *w * *share).sum();
                Some((got * Decimal::ONE_HUNDRED / weight).round_dp(2))
            }
            false => None,
        };
        // Only the exams with passing marks, each against its own
        let with_pass = counted
            .iter()
            .filter_map(|(w, share, need)| need.map(|n| (*w, *share, n)));
        let with_pass: Vec<_> = with_pass.collect();
        let passed = match kind {
            CardKind::Exam => exam_passed,
            CardKind::Year if with_pass.is_empty() => None,
            CardKind::Year => {
                let got: Decimal = with_pass.iter().map(|(w, share, _)| *w * *share).sum();
                let need: Decimal = with_pass.iter().map(|(w, _, n)| *w * *n).sum();
                Some(got >= need)
            }
        };
        if passed == Some(false) {
            all_passed = false;
        }
        let grade = match shown {
            Some(p) => grade_for(bands, p),
            None => exams.iter().rev().find_map(|e| e.grade.clone()),
        };
        out.push(CardSubject {
            subject,
            subject_hi,
            exams,
            percent: shown,
            grade,
            passed,
        });
    }
    let (total, max_total, shown) = match kind {
        CardKind::Exam => match totals.first() {
            Some((m, top)) if *top > Decimal::ZERO => {
                (Some(*m), Some(*top), Some(percent(*m, *top)))
            }
            _ => (None, None, None),
        },
        CardKind::Year => {
            let counted = totals
                .iter()
                .zip(weights)
                .filter(|((_, top), _)| *top > Decimal::ZERO);
            let (mut sum, mut weight) = (Decimal::ZERO, Decimal::ZERO);
            for ((m, top), w) in counted.clone() {
                sum += *w * *m / *top;
                weight += *w;
            }
            // Exams that count nothing: each the same
            if weight == Decimal::ZERO {
                for ((m, top), _) in counted {
                    sum += *m / *top;
                    weight += Decimal::ONE;
                }
            }
            let shown =
                (weight > Decimal::ZERO).then(|| (sum * Decimal::ONE_HUNDRED / weight).round_dp(2));
            (None, None, shown)
        }
    };
    let grade = shown.and_then(|p| grade_for(bands, p));
    (out, total, max_total, shown, grade, all_passed)
}

/// The same card always gives the same fingerprint, so publishing again only adds a version when
/// something on it changed.
fn fingerprint(card: &Card) -> String {
    let text = serde_json::to_string(card).unwrap_or_default();
    let hash = Sha256::digest(text.as_bytes());
    hash.iter().map(|b| format!("{b:02x}")).collect()
}

// ── The cards of a section, as they would be now ────────────────────────────

/// What is missing before the cards of a section can go out.
#[derive(Serialize, ToSchema)]
pub struct MissingSheet {
    pub exam: String,
    pub subject: String,
    pub subject_hi: Option<String>,
    pub state: SheetState,
}

struct Draft {
    pupil: Pupil,
    card: Card,
    /// Subjects with a part that has nothing entered for this student
    gaps: Vec<String>,
}

struct Scope {
    book: gradebooks::Model,
    year: Year,
    /// The exams on the card, in their order. One, or all of the year
    exams: Vec<exams::Model>,
    /// The `exam_id` of the card
    key: u64,
}

async fn scope_of(db: &SchoolDb, book: u64, exam: Option<u64>, hold: bool) -> Res<Scope> {
    let q = gradebooks::Entity::find_by_id(book);
    let q = match hold {
        true => q.lock_exclusive(),
        false => q,
    };
    let book = db.one(q).await?.ok_or(NOT_FOUND)?;
    let year = year_of(db, book.academic_year_id).await?;
    let q = exams::Entity::find()
        .filter(exams::Column::GradebookId.eq(book.id))
        .order_by_asc(exams::Column::Position)
        .order_by_asc(exams::Column::Id);
    let mut all = db.all(q).await?;
    if let Some(id) = exam {
        all.retain(|e| e.id == id);
        if all.is_empty() {
            return Err(NOT_FOUND);
        }
    }
    Ok(Scope {
        key: exam.unwrap_or(WHOLE_YEAR),
        book,
        year,
        exams: all,
    })
}

/// Who may look at the cards of a section before and after publishing: the class teacher who sees
/// every subject there, and who publishes or sees every mark of the school.
async fn sees_cards(a: &Auth, year: u64, section: u64) -> Res<bool> {
    if a.rights.has(Permission::PublishReportCards) || sees_school(a) {
        return Ok(true);
    }
    let own = a.sections(Permission::WriteRemarks, year).await?;
    // A card shows every subject: only with the marks of all of them
    let marks = a.subjects(Permission::SeeMarks, year).await?;
    Ok(own.has(Some(section)) && marks.whole(section))
}

async fn bands_of(db: &SchoolDb, scale: Option<u64>) -> Res<Vec<Band>> {
    use grade_bands::Column as Gb;
    let Some(scale) = scale else {
        return Ok(vec![]);
    };
    let q = grade_bands::Entity::find()
        .filter(Gb::GradeScaleId.eq(scale))
        .order_by_desc(Gb::MinPercent);
    let all = db.all(q).await?.into_iter();
    Ok(all.map(|b| (b.min_percent, b.grade)).collect())
}

async fn remarks_of(db: &SchoolDb, scope: &Scope, enrolments: &[u64]) -> Res<HashMap<u64, String>> {
    use report_remarks::Column as R;
    let q = report_remarks::Entity::find()
        .filter(R::GradebookId.eq(scope.book.id))
        .filter(R::ExamId.eq(scope.key))
        .filter(R::EnrollmentId.is_in(enrolments.to_vec()));
    let all = db.all(q).await?.into_iter();
    Ok(all.map(|r| (r.enrollment_id, r.remark)).collect())
}

/// Every card of the section as it would be published now, and the sheets that are not locked yet.
async fn drafts(
    db: &SchoolDb,
    scope: &Scope,
    section: u64,
) -> Res<(Vec<Draft>, Vec<MissingSheet>)> {
    use gradebook_sheets::Column as Gs;
    let y = scope.year.model.id;
    let named = section_named(db, section).await?;
    if named.class_id != scope.book.class_id {
        return Err(NOT_FOUND);
    }
    let school = db.school().await?.ok_or(NOT_FOUND)?;
    let names = subject_names(db).await?;
    let offered = class_subjects::of_sections(db, y, Some(section)).await?;
    let bands = bands_of(db, scope.book.grade_scale_id).await?;
    let pupils = pupils(db, &scope.year, section).await?;
    let enrolments: Vec<u64> = pupils.iter().map(|p| p.enrolment).collect();
    let taken = Taken::of(db, y, &enrolments).await?;
    let remarks = remarks_of(db, scope, &enrolments).await?;
    let mut missing = vec![];
    // For each exam: the parts of the subjects offered here, and what is stored for them
    let mut parts = vec![];
    let mut marks = vec![];
    for exam in &scope.exams {
        let mut own = parts_of(db, exam.id).await?;
        own.retain(|p| offered.contains(&(section, p.subject_id)));
        let ids: Vec<u64> = own.iter().map(|p| p.id).collect();
        marks.push(stored(db, &ids).await?);
        let q = gradebook_sheets::Entity::find()
            .filter(Gs::ExamId.eq(exam.id))
            .filter(Gs::SectionId.eq(section));
        let states: HashMap<u64, SheetState> = db
            .all(q)
            .await?
            .into_iter()
            .map(|s| (s.subject_id, s.state))
            .collect();
        let subjects: std::collections::BTreeSet<u64> = own.iter().map(|p| p.subject_id).collect();
        for subject in subjects {
            let state = states.get(&subject).copied().unwrap_or(SheetState::Open);
            if state != SheetState::Locked {
                let name = names.get(&subject);
                missing.push(MissingSheet {
                    exam: exam.name.clone(),
                    subject: name.map_or(String::new(), |s| s.name.clone()),
                    subject_hi: name.and_then(|s| s.name_hi.clone()),
                    state,
                });
            }
        }
        parts.push(own);
    }
    let mut subjects: Vec<u64> = parts.iter().flatten().map(|p| p.subject_id).collect();
    subjects.sort_by_key(|s| (names.get(s).map(|n| n.name.clone()), *s));
    subjects.dedup();
    let weights: Vec<Decimal> = scope.exams.iter().map(|e| e.weight).collect();
    let kind = match scope.key {
        WHOLE_YEAR => CardKind::Year,
        _ => CardKind::Exam,
    };
    let mut out = vec![];
    for pupil in pupils {
        let mut gaps = vec![];
        let mut rows = vec![];
        for subject in &subjects {
            if !taken.takes(pupil.enrolment, pupil.class_id, *subject) {
                continue;
            }
            let name = names.get(subject);
            let label = name.map_or(String::new(), |s| s.name.clone());
            let mut by_exam = vec![];
            for (i, own) in parts.iter().enumerate() {
                let mine = own.iter().filter(|p| p.subject_id == *subject);
                let mine: Vec<PartIn> = mine
                    .map(|p| PartIn {
                        part: p.part.clone(),
                        max_marks: p.max_marks,
                        passing_marks: p.passing_marks,
                        mark: marks[i].get(&(p.id, pupil.enrolment)).cloned(),
                    })
                    .collect();
                if mine.iter().any(|p| p.mark.is_none()) && !gaps.contains(&label) {
                    gaps.push(label.clone());
                }
                by_exam.push(mine);
            }
            rows.push((label, name.and_then(|s| s.name_hi.clone()), by_exam));
        }
        let (subjects, total, max_total, shown, grade, passed) =
            work_out(kind, &weights, rows, &bands);
        let (title, title_hi) = match (kind, scope.exams.first()) {
            (CardKind::Exam, Some(e)) => (e.name.clone(), e.name_hi.clone()),
            _ => (String::new(), None),
        };
        let card = Card {
            kind,
            school: school.name.clone(),
            school_hi: school.name_hi.clone(),
            year: scope.year.model.name.clone(),
            title,
            title_hi,
            student: pupil.name.clone(),
            student_hi: pupil.name_hi.clone(),
            admission_no: pupil.student_id.clone(),
            roll_no: pupil.roll_no,
            class_name: scope.book.class_name.clone(),
            section_name: named.section_name.clone(),
            exams: scope
                .exams
                .iter()
                .map(|e| CardExam {
                    name: e.name.clone(),
                    name_hi: e.name_hi.clone(),
                    weight: e.weight,
                })
                .collect(),
            subjects,
            total,
            max_total,
            percent: shown,
            grade,
            passed,
            remark: remarks.get(&pupil.enrolment).cloned(),
        };
        out.push(Draft { pupil, card, gaps });
    }
    Ok((out, missing))
}

/// The published versions of these enrolments for the card of this scope, the latest last.
async fn published_of(
    db: &SchoolDb,
    scope: &Scope,
    enrolments: &[u64],
) -> Res<HashMap<u64, Vec<report_cards::Model>>> {
    use report_cards::Column as Rc;
    let q = report_cards::Entity::find()
        .filter(Rc::GradebookId.eq(scope.book.id))
        .filter(Rc::ExamId.eq(scope.key))
        .filter(Rc::EnrollmentId.is_in(enrolments.to_vec()))
        .order_by_asc(Rc::Version);
    let mut of: HashMap<u64, Vec<report_cards::Model>> = HashMap::new();
    for c in db.all(q).await? {
        of.entry(c.enrollment_id).or_default().push(c);
    }
    Ok(of)
}

fn fingerprint_of(stored: &report_cards::Model) -> String {
    stored.card["fingerprint"]
        .as_str()
        .unwrap_or_default()
        .into()
}

/// The copy that is stored: the card and its fingerprint.
fn stored_copy(card: &Card) -> serde_json::Value {
    json!({ "card": card, "fingerprint": fingerprint(card) })
}

pub(crate) fn card_of(stored: &report_cards::Model) -> Res<Card> {
    serde_json::from_value(stored.card["card"].clone()).map_err(internal)
}

#[derive(Serialize, ToSchema)]
pub struct PublishedVersion {
    pub id: u64,
    pub version: u16,
    pub published_at: DateTime<Utc>,
    /// Why it was published again
    pub reason: Option<String>,
}

impl From<&report_cards::Model> for PublishedVersion {
    fn from(c: &report_cards::Model) -> Self {
        Self {
            id: c.id,
            version: c.version,
            published_at: c.published_at,
            reason: c.reason.clone(),
        }
    }
}

#[derive(Serialize, ToSchema)]
pub struct StudentCard {
    pub student_id: u64,
    pub admission_no: String,
    pub name: String,
    pub name_hi: Option<String>,
    pub roll_no: Option<u16>,
    /// As it would be published now
    pub card: Card,
    /// Subjects where something is missing for this student
    pub gaps: Vec<String>,
    /// Every published version, the latest last
    pub published: Vec<PublishedVersion>,
    /// The card now differs from the latest published one, or none was published
    pub changed: bool,
}

#[derive(Serialize, ToSchema)]
pub struct SectionCards {
    pub gradebook_id: u64,
    /// Empty: the whole year
    pub exam_id: Option<u64>,
    pub section_id: u64,
    pub class_name: String,
    pub section_name: String,
    pub closed: bool,
    /// Sheets that are not locked yet. Nothing is published before they are
    pub missing: Vec<MissingSheet>,
    /// This person writes the remarks here
    pub may_remark: bool,
    /// This person publishes
    pub may_publish: bool,
    /// By roll number
    pub students: Vec<StudentCard>,
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct ExamQuery {
    /// The exam, by `id`. Empty: the card of the whole year
    exam: Option<u64>,
}

/// The report cards of a section: as they would be published now, and what was published
///
/// For the class teacher, and those who publish. 404 for everybody else.
#[utoipa::path(get, path = "/gradebooks/{id}/sections/{section}/report-cards", tag = "report cards",
    params(("id" = u64, Path), ("section" = u64, Path), ExamQuery),
    responses((status = 200, body = SectionCards), (status = 404, body = ApiError)))]
pub async fn section_cards(
    a: Auth,
    Path((id, section)): Path<(u64, u64)>,
    Query(q): Query<ExamQuery>,
) -> Res<Json<SectionCards>> {
    let db = &a.db;
    let scope = scope_of(db, id, q.exam, false).await?;
    let y = scope.year.model.id;
    if !sees_cards(&a, y, section).await? {
        return Err(NOT_FOUND);
    }
    let (drafts, missing) = drafts(db, &scope, section).await?;
    let enrolments: Vec<u64> = drafts.iter().map(|d| d.pupil.enrolment).collect();
    let mut published = published_of(db, &scope, &enrolments).await?;
    let named = section_named(db, section).await?;
    let may_remark = !scope.year.closed
        && a.sections(Permission::WriteRemarks, y)
            .await?
            .has(Some(section));
    let students = drafts.into_iter().map(|d| {
        let versions = published.remove(&d.pupil.enrolment).unwrap_or_default();
        let changed = versions
            .last()
            .is_none_or(|last| fingerprint_of(last) != fingerprint(&d.card));
        StudentCard {
            student_id: d.pupil.id,
            admission_no: d.pupil.student_id,
            name: d.pupil.name,
            name_hi: d.pupil.name_hi,
            roll_no: d.pupil.roll_no,
            card: d.card,
            gaps: d.gaps,
            published: versions.iter().map(PublishedVersion::from).collect(),
            changed,
        }
    });
    Ok(Json(SectionCards {
        gradebook_id: id,
        exam_id: q.exam,
        section_id: section,
        class_name: scope.book.class_name.clone(),
        section_name: named.section_name,
        closed: scope.year.closed,
        missing,
        may_remark,
        may_publish: a.rights.has(Permission::PublishReportCards),
        students: students.collect(),
    }))
}

// ── Remarks ─────────────────────────────────────────────────────────────────

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct OneRemark {
    /// The student, by `id`
    pub student_id: u64,
    /// Up to 300 letters. Empty: taken away
    pub remark: Option<String>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SetRemarks {
    /// Empty: for the card of the whole year
    exam_id: Option<u64>,
    /// Students not named keep theirs
    remarks: Vec<OneRemark>,
}

/// The class teacher's remarks for the report cards of a section
///
/// Only in the current year. A remark changed after publishing goes out with the next version.
/// 422 `year_closed`, `remark_too_long`.
#[utoipa::path(put, path = "/gradebooks/{id}/sections/{section}/remarks", tag = "report cards",
    params(("id" = u64, Path), ("section" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn set_remarks(
    a: Auth,
    Path((id, section)): Path<(u64, u64)>,
    Json(b): Json<SetRemarks>,
) -> Res<StatusCode> {
    use report_remarks::Column as R;
    let db = &a.db;
    shared_year(db).await?;
    let scope = scope_of(db, id, b.exam_id, true).await?;
    let y = scope.year.model.id;
    let own = a.sections(Permission::WriteRemarks, y).await?;
    if !own.has(Some(section)) || section_named(db, section).await?.class_id != scope.book.class_id
    {
        return Err(NOT_FOUND);
    }
    if scope.year.closed {
        return Err(bad("year_closed"));
    }
    if b.remarks.len() > REMARKS_MAX {
        return Err(bad("too_many_rows"));
    }
    let pupils = pupils(db, &scope.year, section).await?;
    let enrolment: HashMap<u64, u64> = pupils.iter().map(|p| (p.id, p.enrolment)).collect();
    let mut wanted: BTreeMap<u64, Option<String>> = BTreeMap::new();
    for r in b.remarks {
        let e = *enrolment.get(&r.student_id).ok_or(NOT_FOUND)?;
        let text = r
            .remark
            .map(|t| t.split_whitespace().collect::<Vec<_>>().join(" "));
        let text = text.filter(|t| !t.is_empty());
        if text
            .as_ref()
            .is_some_and(|t| t.chars().count() > REMARK_MAX)
        {
            return Err(bad("remark_too_long"));
        }
        if wanted.insert(e, text).is_some() {
            return Err(bad("not_understood"));
        }
    }
    if wanted.is_empty() {
        return Ok(StatusCode::NO_CONTENT);
    }
    let old = remarks_of(db, &scope, &wanted.keys().copied().collect::<Vec<_>>()).await?;
    let changed: Vec<(u64, Option<String>)> = wanted
        .into_iter()
        .filter(|(e, text)| old.get(e) != text.as_ref())
        .collect();
    if changed.is_empty() {
        return Ok(StatusCode::NO_CONTENT);
    }
    let gone: Vec<u64> = changed.iter().map(|(e, _)| *e).collect();
    let q = report_remarks::Entity::delete_many()
        .filter(R::GradebookId.eq(scope.book.id))
        .filter(R::ExamId.eq(scope.key))
        .filter(R::EnrollmentId.is_in(gone));
    db.delete(q).await?;
    let rows = changed.iter().filter_map(|(e, text)| {
        text.as_ref().map(|t| report_remarks::ActiveModel {
            gradebook_id: Set(scope.book.id),
            exam_id: Set(scope.key),
            enrollment_id: Set(*e),
            remark: Set(t.clone()),
            written_by: Set(a.user.id),
            ..Default::default()
        })
    });
    db.insert_many(rows.collect()).await?;
    // Which children, never what was written about them
    let after = json!({ "section": section, "exam": scope.key, "changed": changed.len() });
    db.audit(
        &a.actor,
        "remarks_written",
        "gradebook",
        Some(id),
        None,
        Some(after),
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// ── Publishing ──────────────────────────────────────────────────────────────

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Publish {
    /// Empty: the card of the whole year
    exam_id: Option<u64>,
    /// Needed when a card that was published changes: why. Up to 300 letters
    reason: Option<String>,
}

#[derive(Serialize, ToSchema)]
pub struct PublishedCards {
    /// Published for the first time
    pub new: usize,
    /// Published again, as the next version
    pub corrected: usize,
    /// The same as what was published: left as it is
    pub unchanged: usize,
}

fn message_text(card: &Card, corrected: bool) -> (String, String) {
    let (title, title_hi) = match card.kind {
        CardKind::Exam => (
            card.title.clone(),
            card.title_hi.clone().unwrap_or(card.title.clone()),
        ),
        CardKind::Year => ("Whole year".into(), "पूरा वर्ष".into()),
    };
    let fixed = "Report card:  / रिपोर्ट कार्ड: ".chars().count();
    let (first, second) = cut_both(&title, &title_hi, TITLE_MAX - fixed);
    let head = format!("Report card: {first} / रिपोर्ट कार्ड: {second}");
    let name = &card.student;
    let name_hi = card.student_hi.as_ref().unwrap_or(name);
    let body = match corrected {
        false => format!(
            "{name_hi} का रिपोर्ट कार्ड ({title_hi}, {year}) ऐप में देखें।\n\n\
             The report card of {name} ({title}, {year}) is in the app.",
            year = card.year
        ),
        true => format!(
            "{name_hi} का रिपोर्ट कार्ड ({title_hi}, {year}) सुधारा गया है। नया ऐप में देखें।\n\n\
             The report card of {name} ({title}, {year}) was corrected. The new one is in the app.",
            year = card.year
        ),
    };
    (head, body)
}

/// Publish the report cards of a section
///
/// Every sheet of the section in the exams of the card must be locked, and every student must have
/// something in each part. A card that is the same as the published one stays as it is; one that
/// differs goes out as the next version, with the reason, and the families get a message.
///
/// 422 `sheets_not_locked`, `marks_missing`, `reason_needed`, `reason_too_long`.
#[utoipa::path(post, path = "/gradebooks/{id}/sections/{section}/report-cards", tag = "report cards",
    params(("id" = u64, Path), ("section" = u64, Path)),
    responses((status = 200, body = PublishedCards), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn publish(
    a: Auth,
    Path((id, section)): Path<(u64, u64)>,
    Json(b): Json<Publish>,
) -> Res<Json<PublishedCards>> {
    let db = &a.db;
    let reason = b
        .reason
        .map(|r| r.trim().to_string())
        .filter(|r| !r.is_empty());
    if reason
        .as_ref()
        .is_some_and(|r| r.chars().count() > REASON_MAX)
    {
        return Err(bad("reason_too_long"));
    }
    // As everybody who saves marks: the year first. The gradebook keeps two who publish apart
    shared_year(db).await?;
    let scope = scope_of(db, id, b.exam_id, true).await?;
    let (drafts, missing) = drafts(db, &scope, section).await?;
    if !missing.is_empty() {
        return Err(bad("sheets_not_locked"));
    }
    if drafts.iter().any(|d| !d.gaps.is_empty()) {
        return Err(bad("marks_missing"));
    }
    let enrolments: Vec<u64> = drafts.iter().map(|d| d.pupil.enrolment).collect();
    let published = published_of(db, &scope, &enrolments).await?;
    let mut out = PublishedCards {
        new: 0,
        corrected: 0,
        unchanged: 0,
    };
    let mut going = vec![];
    for d in drafts {
        let last = published.get(&d.pupil.enrolment).and_then(|v| v.last());
        match last {
            Some(l) if fingerprint_of(l) == fingerprint(&d.card) => out.unchanged += 1,
            Some(l) => going.push((d, l.version + 1)),
            None => going.push((d, 1)),
        }
    }
    let corrections = going.iter().filter(|(_, v)| *v > 1).count();
    if corrections > 0 && reason.is_none() {
        return Err(bad("reason_needed"));
    }
    if going.is_empty() {
        return Ok(Json(out));
    }
    // The families, held before the first row that names them
    let children: Vec<u64> = going.iter().map(|(d, _)| d.pupil.id).collect();
    let mut families = family_of_each(db, &children).await?;
    let all = families.values().flatten().copied().chain([a.user.id]);
    let held = share_users(db, all.collect::<Vec<_>>()).await?;
    let active: HashSet<u64> = held.iter().filter(|u| u.is_active).map(|u| u.id).collect();
    let mut messages = vec![];
    for (d, version) in &going {
        db.insert(report_cards::ActiveModel {
            gradebook_id: Set(scope.book.id),
            academic_year_id: Set(scope.year.model.id),
            exam_id: Set(scope.key),
            student_id: Set(d.pupil.id),
            enrollment_id: Set(d.pupil.enrolment),
            section_id: Set(section),
            version: Set(*version),
            card: Set(stored_copy(&d.card)),
            reason: Set((*version > 1).then(|| reason.clone()).flatten()),
            published_by: Set(a.user.id),
            ..Default::default()
        })
        .await?;
        let family = families.remove(&d.pupil.id).unwrap_or_default();
        let to: Vec<u64> = family.into_iter().filter(|u| active.contains(u)).collect();
        if !to.is_empty() {
            let (title, body) = message_text(&d.card, *version > 1);
            messages.push(About {
                kind: "report_card",
                title,
                body,
                student: Some(d.pupil.id),
                by: Some(a.user.id),
                to,
            });
        }
    }
    tell(db, messages).await?;
    out.new = going.len() - corrections;
    out.corrected = corrections;
    let after = json!({ "section": section, "exam": scope.key, "new": out.new, "corrected": out.corrected });
    match reason {
        Some(reason) if corrections > 0 => {
            let change = Change {
                before: None,
                after: Some(after),
            };
            db.audit_because(
                &a.actor,
                "report_cards_published",
                ("gradebook", id),
                change,
                reason,
            )
            .await?
        }
        _ => {
            db.audit(
                &a.actor,
                "report_cards_published",
                "gradebook",
                Some(id),
                None,
                Some(after),
            )
            .await?
        }
    }
    a.db.commit().await?;
    Ok(Json(out))
}

// ── One published card ──────────────────────────────────────────────────────

#[derive(Serialize, ToSchema)]
pub struct PublishedCard {
    pub id: u64,
    pub version: u16,
    pub published_at: DateTime<Utc>,
    /// Why it was published again
    pub reason: Option<String>,
    pub card: Card,
}

/// One published version of a report card, also an older one
///
/// For the class teacher of the section, and those who publish. 404 for everybody else.
#[utoipa::path(get, path = "/report-cards/{id}", tag = "report cards", params(("id" = u64, Path)),
    responses((status = 200, body = PublishedCard), (status = 404, body = ApiError)))]
pub async fn one_card(a: Auth, Path(id): Path<u64>) -> Res<Json<PublishedCard>> {
    let db = &a.db;
    let c = db
        .one(report_cards::Entity::find_by_id(id))
        .await?
        .ok_or(NOT_FOUND)?;
    if !sees_cards(&a, c.academic_year_id, c.section_id).await? {
        return Err(NOT_FOUND);
    }
    Ok(Json(PublishedCard {
        card: card_of(&c)?,
        id: c.id,
        version: c.version,
        published_at: c.published_at,
        reason: c.reason,
    }))
}

/// The card of a published version, for whoever may read it: with `family`, as `my_card` (only the
/// latest version of an own child), otherwise as `one_card`. 404 for everybody else. For the PDF in
/// `files.rs`.
pub(crate) async fn card_and_access(a: &Auth, id: u64, family: bool) -> Res<Card> {
    let db = &a.db;
    let c = db
        .one(report_cards::Entity::find_by_id(id))
        .await?
        .ok_or(NOT_FOUND)?;
    if !family {
        if !sees_cards(a, c.academic_year_id, c.section_id).await? {
            return Err(NOT_FOUND);
        }
        return card_of(&c);
    }
    let mine = students::Entity::find()
        .filter(my_students(a).await?)
        .filter(students::Column::Id.eq(c.student_id));
    if db.count(mine).await? == 0 || !is_latest(db, &c).await? {
        return Err(NOT_FOUND);
    }
    card_of(&c)
}

/// No newer version of this card was published.
async fn is_latest(db: &SchoolDb, c: &report_cards::Model) -> Res<bool> {
    use report_cards::Column as Rc;
    let newer = report_cards::Entity::find()
        .filter(Rc::EnrollmentId.eq(c.enrollment_id))
        .filter(Rc::GradebookId.eq(c.gradebook_id))
        .filter(Rc::ExamId.eq(c.exam_id))
        .filter(Rc::Version.gt(c.version));
    Ok(db.count(newer).await? == 0)
}

/// For a one-time link, which is opened without the login: whether this login may still read this card
/// as `my_card` lets it. Open, the student or a linked parent, and still the latest version.
pub(crate) async fn still_theirs(db: &SchoolDb, user: u64, c: &report_cards::Model) -> Res<bool> {
    let login = db.one(users::Entity::find_by_id(user)).await?;
    if !login.is_some_and(|u| u.is_active) {
        return Ok(false);
    }
    let student = db.one(students::Entity::find_by_id(c.student_id)).await?;
    let own = student.is_some_and(|s| s.user_id == Some(user));
    let parent = guardians::Entity::find().filter(guardians::Column::UserId.eq(user));
    let parents: Vec<u64> = db.all(parent).await?.into_iter().map(|g| g.id).collect();
    let linked = student_guardians::Entity::find()
        .filter(student_guardians::Column::StudentId.eq(c.student_id))
        .filter(student_guardians::Column::GuardianId.is_in(parents));
    Ok((own || db.count(linked).await? > 0) && is_latest(db, c).await?)
}

// ── For families ────────────────────────────────────────────────────────────

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct ChildQuery {
    /// The child, by `id`. A student leaves it out
    student: Option<u64>,
}

/// One of my children, or myself as a student.
async fn my_student(a: &Auth, student: Option<u64>) -> Res<students::Model> {
    let q = students::Entity::find().filter(my_students(a).await?);
    let q = match student {
        Some(id) => q.filter(students::Column::Id.eq(id)),
        None => q,
    };
    let all = a.db.all(q).await?;
    match (student, all.len()) {
        (Some(_), 1) | (None, 1) => all.into_iter().next().ok_or(NOT_FOUND),
        _ => Err(NOT_FOUND),
    }
}

#[derive(Serialize, ToSchema)]
pub struct MyCard {
    pub id: u64,
    pub kind: CardKind,
    pub year: String,
    /// The exam. Empty for the whole year
    pub title: String,
    pub title_hi: Option<String>,
    pub class_name: String,
    pub section_name: String,
    pub published_at: DateTime<Utc>,
    /// Published again after a correction
    pub corrected: bool,
}

#[derive(Serialize, ToSchema)]
pub struct MyCards {
    /// The latest version of each, the newest year first
    pub cards: Vec<MyCard>,
}

/// The latest version of every card of this enrolment, gradebook and exam.
fn latest(all: Vec<report_cards::Model>) -> Vec<report_cards::Model> {
    let mut of: BTreeMap<(u64, u64, u64), report_cards::Model> = BTreeMap::new();
    for c in all {
        let key = (c.enrollment_id, c.gradebook_id, c.exam_id);
        if of.get(&key).is_none_or(|o| o.version < c.version) {
            of.insert(key, c);
        }
    }
    of.into_values().collect()
}

/// The published report cards of a child of mine, or of myself as a student, of every year
#[utoipa::path(get, path = "/me/report-cards", tag = "report cards", params(ChildQuery),
    responses((status = 200, body = MyCards), (status = 404, body = ApiError)))]
pub async fn my_cards(a: Auth, Query(q): Query<ChildQuery>) -> Res<Json<MyCards>> {
    use report_cards::Column as Rc;
    let db = &a.db;
    let student = my_student(&a, q.student).await?;
    let q = report_cards::Entity::find().filter(Rc::StudentId.eq(student.id));
    let q = match a.preview.as_ref().and_then(|scope| scope.section) {
        Some((year, section)) => q
            .filter(Rc::AcademicYearId.eq(year))
            .filter(Rc::SectionId.eq(section)),
        None => q,
    };
    let all = latest(db.all(q).await?);
    let years: HashMap<u64, NaiveDate> = db
        .all(academic_years::Entity::find())
        .await?
        .into_iter()
        .map(|y| (y.id, y.starts_on))
        .collect();
    let exams: HashMap<u64, (u16, u64)> = db
        .all(exams::Entity::find())
        .await?
        .into_iter()
        .map(|e| (e.id, (e.position, e.id)))
        .collect();
    let mut cards = vec![];
    for c in all {
        let card = card_of(&c)?;
        // The year after its exams, each exam in its place
        let place = match c.exam_id {
            WHOLE_YEAR => (u16::MAX, u64::MAX),
            e => exams.get(&e).copied().unwrap_or((u16::MAX - 1, e)),
        };
        let key = (
            std::cmp::Reverse(years.get(&c.academic_year_id).copied()),
            place,
            c.id,
        );
        cards.push((
            key,
            MyCard {
                id: c.id,
                kind: card.kind,
                year: card.year,
                title: card.title,
                title_hi: card.title_hi,
                class_name: card.class_name,
                section_name: card.section_name,
                published_at: c.published_at,
                corrected: c.version > 1,
            },
        ));
    }
    cards.sort_by_key(|c| c.0);
    Ok(Json(MyCards {
        cards: cards.into_iter().map(|(_, c)| c).collect(),
    }))
}

#[derive(Serialize, ToSchema)]
pub struct MyReportCard {
    pub id: u64,
    pub published_at: DateTime<Utc>,
    /// Published again after a correction: this is the corrected one
    pub corrected: bool,
    pub card: Card,
}

/// One report card of a child of mine, or of myself as a student: only its latest version
///
/// 404 for a card of another child, and for an older version.
#[utoipa::path(get, path = "/me/report-cards/{id}", tag = "report cards", params(("id" = u64, Path)),
    responses((status = 200, body = MyReportCard), (status = 404, body = ApiError)))]
pub async fn my_card(a: Auth, Path(id): Path<u64>) -> Res<Json<MyReportCard>> {
    use report_cards::Column as Rc;
    let db = &a.db;
    let mine = students::Entity::find().filter(my_students(&a).await?);
    let mine: Vec<u64> = db.all(mine).await?.into_iter().map(|s| s.id).collect();
    let c = db
        .one(report_cards::Entity::find_by_id(id))
        .await?
        .filter(|c| mine.contains(&c.student_id))
        .filter(|c| {
            a.preview
                .as_ref()
                .and_then(|scope| scope.section)
                .is_none_or(|key| key == (c.academic_year_id, c.section_id))
        })
        .ok_or(NOT_FOUND)?;
    let newer = report_cards::Entity::find()
        .filter(Rc::EnrollmentId.eq(c.enrollment_id))
        .filter(Rc::GradebookId.eq(c.gradebook_id))
        .filter(Rc::ExamId.eq(c.exam_id))
        .filter(Rc::Version.gt(c.version));
    if db.count(newer).await? > 0 {
        return Err(NOT_FOUND);
    }
    Ok(Json(MyReportCard {
        card: card_of(&c)?,
        id: c.id,
        published_at: c.published_at,
        corrected: c.version > 1,
    }))
}

#[derive(Serialize, ToSchema)]
pub struct DateSheetDay {
    pub subject: String,
    pub subject_hi: Option<String>,
    /// Empty: the whole subject
    pub part: String,
    pub exam_date: NaiveDate,
    /// HH:MM
    pub starts_at: Option<String>,
    pub ends_at: Option<String>,
}

#[derive(Serialize, ToSchema)]
pub struct DateSheetExam {
    pub name: String,
    pub name_hi: Option<String>,
    /// By day and time
    pub days: Vec<DateSheetDay>,
}

#[derive(Serialize, ToSchema)]
pub struct MyDateSheet {
    /// The exams of this year that have days on the date sheet, in their order
    pub exams: Vec<DateSheetExam>,
}

/// The date sheet of a child of mine, or of myself as a student: the subjects the child takes, this
/// year. No marks
#[utoipa::path(get, path = "/me/date-sheet", tag = "report cards", params(ChildQuery),
    responses((status = 200, body = MyDateSheet), (status = 404, body = ApiError)))]
pub async fn my_date_sheet(a: Auth, Query(q): Query<ChildQuery>) -> Res<Json<MyDateSheet>> {
    use student_enrollments::Column as En;
    let db = &a.db;
    let student = my_student(&a, q.student).await?;
    let year = current_year(db).await?.id;
    let q = student_enrollments::Entity::find()
        .filter(En::StudentId.eq(student.id))
        .filter(En::AcademicYearId.eq(year));
    let Some(enrolment) = db.one(q).await?.filter(|_| student.status == "ACTIVE") else {
        return Ok(Json(MyDateSheet { exams: vec![] }));
    };
    let q = gradebooks::Entity::find()
        .filter(gradebooks::Column::AcademicYearId.eq(year))
        .filter(gradebooks::Column::ClassId.eq(enrolment.class_id));
    let Some(book) = db.one(q).await? else {
        return Ok(Json(MyDateSheet { exams: vec![] }));
    };
    let taken = Taken::of(db, year, &[enrolment.id]).await?;
    let names = subject_names(db).await?;
    let q = exams::Entity::find()
        .filter(exams::Column::GradebookId.eq(book.id))
        .order_by_asc(exams::Column::Position)
        .order_by_asc(exams::Column::Id);
    let mut out = vec![];
    for e in db.all(q).await? {
        let parts = parts_of(db, e.id).await?.into_iter();
        let parts = parts.filter(|p| taken.takes(enrolment.id, enrolment.class_id, p.subject_id));
        let mut days: Vec<DateSheetDay> = parts
            .filter_map(|p| {
                let name = names.get(&p.subject_id);
                Some(DateSheetDay {
                    exam_date: p.exam_date?,
                    subject: name.map_or(String::new(), |s| s.name.clone()),
                    subject_hi: name.and_then(|s| s.name_hi.clone()),
                    part: p.part,
                    starts_at: p.starts_at.map(clock),
                    ends_at: p.ends_at.map(clock),
                })
            })
            .collect();
        if days.is_empty() {
            continue;
        }
        days.sort_by(|a, b| {
            (a.exam_date, &a.starts_at, &a.subject).cmp(&(b.exam_date, &b.starts_at, &b.subject))
        });
        out.push(DateSheetExam {
            name: e.name,
            name_hi: e.name_hi,
            days,
        });
    }
    Ok(Json(MyDateSheet { exams: out }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(n: i64) -> Decimal {
        Decimal::from(n)
    }

    fn mark(marks: Option<i64>, absent: bool, excused: bool, grade: Option<&str>) -> marks::Model {
        marks::Model {
            id: 0,
            school_id: 0,
            exam_subject_id: 0,
            enrollment_id: 0,
            marks: marks.map(d),
            is_absent: absent,
            is_excused: excused,
            grade: grade.map(String::from),
            entered_by: 0,
        }
    }

    fn part(name: &str, max: Option<i64>, pass: Option<i64>, m: marks::Model) -> PartIn {
        PartIn {
            part: name.into(),
            max_marks: max.map(d),
            passing_marks: pass.map(d),
            mark: Some(m),
        }
    }

    fn bands() -> Vec<Band> {
        vec![
            (d(91), "A1".into()),
            (d(81), "A2".into()),
            (d(33), "C".into()),
            (d(0), "E".into()),
        ]
    }

    #[test]
    fn one_exam_adds_parts_and_leaves_excused_out() {
        let maths = vec![vec![
            part(
                "Written",
                Some(80),
                Some(26),
                mark(Some(70), false, false, None),
            ),
            part(
                "Internal",
                Some(20),
                Some(7),
                mark(Some(19), false, false, None),
            ),
        ]];
        let hindi = vec![vec![part(
            "",
            Some(100),
            Some(33),
            mark(None, false, true, None),
        )]];
        let art = vec![vec![part(
            "",
            None,
            None,
            mark(None, false, false, Some("A")),
        )]];
        let all = vec![
            ("Art".into(), None, art),
            ("Hindi".into(), None, hindi),
            ("Maths".into(), None, maths),
        ];
        let (subjects, total, max, shown, grade, passed) =
            work_out(CardKind::Exam, &[d(100)], all, &bands());
        assert_eq!(subjects[0].grade.as_deref(), Some("A"));
        assert_eq!(subjects[0].percent, None);
        assert_eq!(
            subjects[1].exams[0].marks, None,
            "excused counts not at all"
        );
        assert_eq!(subjects[1].passed, None);
        assert_eq!(subjects[2].exams[0].marks, Some(d(89)));
        assert_eq!(subjects[2].grade.as_deref(), Some("A2"));
        assert_eq!(subjects[2].passed, Some(true));
        assert_eq!(
            (total, max, shown),
            (Some(d(89)), Some(d(100)), Some(d(89)))
        );
        assert_eq!((grade.as_deref(), passed), (Some("A2"), true));
    }

    #[test]
    fn absent_is_nothing_and_fails() {
        let maths = vec![vec![part(
            "",
            Some(50),
            Some(17),
            mark(None, true, false, None),
        )]];
        let hindi = vec![vec![part(
            "",
            Some(50),
            Some(17),
            mark(Some(40), false, false, None),
        )]];
        let all = vec![("Hindi".into(), None, hindi), ("Maths".into(), None, maths)];
        let (subjects, total, max, shown, _, passed) =
            work_out(CardKind::Exam, &[d(100)], all, &bands());
        assert_eq!(subjects[1].exams[0].marks, Some(d(0)));
        assert_eq!(subjects[1].passed, Some(false));
        assert_eq!(
            (total, max, shown),
            (Some(d(40)), Some(d(100)), Some(d(40)))
        );
        assert!(!passed);
    }

    #[test]
    fn the_year_counts_each_exam_by_its_weight() {
        // Half-yearly counts 40, annual 60
        let maths = vec![
            vec![part(
                "",
                Some(50),
                Some(17),
                mark(Some(25), false, false, None),
            )],
            vec![part(
                "",
                Some(100),
                Some(33),
                mark(Some(100), false, false, None),
            )],
        ];
        let all = vec![("Maths".into(), None, maths)];
        let (subjects, total, _, shown, grade, passed) =
            work_out(CardKind::Year, &[d(40), d(60)], all, &bands());
        // 40 * 50% + 60 * 100% = 80%
        assert_eq!(subjects[0].percent, Some(d(80)));
        assert_eq!(shown, Some(d(80)));
        assert_eq!(total, None);
        assert_eq!((grade.as_deref(), passed), (Some("C"), true));
        // A subject only in the second exam counts there alone
        let hindi = vec![
            vec![],
            vec![part(
                "",
                Some(100),
                Some(33),
                mark(Some(20), false, false, None),
            )],
        ];
        let all = vec![("Hindi".into(), None, hindi)];
        let (subjects, ..) = work_out(CardKind::Year, &[d(40), d(60)], all, &bands());
        assert_eq!(
            (subjects[0].percent, subjects[0].passed),
            (Some(d(20)), Some(false))
        );
        // Exams that weigh nothing count the same, and a fail stays a fail
        let maths = vec![vec![part(
            "",
            Some(100),
            Some(33),
            mark(Some(5), false, false, None),
        )]];
        let all = vec![("Maths".into(), None, maths)];
        let (subjects, _, _, shown, _, passed) = work_out(CardKind::Year, &[d(0)], all, &bands());
        assert_eq!(
            (subjects[0].percent, subjects[0].passed, shown, passed),
            (Some(d(5)), Some(false), Some(d(5)), false)
        );
        // An exam without passing marks does not carry one that was failed
        let maths = vec![
            vec![part(
                "",
                Some(100),
                Some(33),
                mark(Some(10), false, false, None),
            )],
            vec![part(
                "",
                Some(100),
                None,
                mark(Some(50), false, false, None),
            )],
        ];
        let all = vec![("Maths".into(), None, maths)];
        let (subjects, ..) = work_out(CardKind::Year, &[d(40), d(60)], all, &bands());
        assert_eq!(
            (subjects[0].percent, subjects[0].passed),
            (Some(d(34)), Some(false))
        );
    }

    #[test]
    fn the_same_card_has_the_same_fingerprint() {
        let card = Card {
            kind: CardKind::Exam,
            school: "S".into(),
            school_hi: None,
            year: "2026-27".into(),
            title: "Half-yearly".into(),
            title_hi: None,
            student: "Geeta".into(),
            student_hi: None,
            admission_no: "1".into(),
            roll_no: Some(1),
            class_name: "5".into(),
            section_name: "A".into(),
            exams: vec![],
            subjects: vec![],
            total: Some(d(1)),
            max_total: Some(d(2)),
            percent: Some(Decimal::new(5000, 2)),
            grade: None,
            passed: true,
            remark: None,
        };
        let mut other = card.clone();
        assert_eq!(fingerprint(&card), fingerprint(&other));
        other.remark = Some("Good".into());
        assert_ne!(fingerprint(&card), fingerprint(&other));
    }
}
