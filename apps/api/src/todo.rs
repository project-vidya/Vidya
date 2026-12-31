//! What the office still has to do. For now the set-up checklist: in the order a school sets up,
//! how far each step is. It only counts, and names no person.

use crate::{auth::Auth, error::*, models::*, people::active_enrolled};
use axum::Json;
use sea_orm::*;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use utoipa::ToSchema;

#[derive(Serialize, ToSchema)]
pub struct SetupChecklist {
    /// The name of the current school year. Empty: there is none, and every count of a year is 0
    pub year: Option<String>,
    /// Classes that have at least one section
    pub classes: u64,
    pub sections: u64,
    /// Subjects of the school
    pub subjects: u64,
    /// Classes with a section that have their subjects for the current year
    pub classes_with_subjects: u64,
    /// Sections whose class has subjects this year, and each that is not optional a teacher there
    pub sections_with_teachers: u64,
    /// Sections with at least one lesson in this year's timetable
    pub sections_with_lessons: u64,
    /// Active students in a section this year
    pub students: u64,
}

/// The set-up checklist: school year, classes, subjects, subjects of each class, subject teachers,
/// timetable, students
#[utoipa::path(get, path = "/setup/checklist", tag = "school set-up", responses((status = 200, body = SetupChecklist)))]
pub async fn setup_checklist(a: Auth) -> Res<Json<SetupChecklist>> {
    use {
        class_subjects::Column as Cs, teacher_assignments::Column as Ta,
        timetable_entries::Column as T,
    };
    let db = &a.db;
    let all = db.all(sections::Entity::find()).await?;
    let classes: HashSet<u64> = all.iter().map(|s| s.class_id).collect();
    let subjects = db.count(subjects::Entity::find()).await?;
    let q = academic_years::Entity::find().filter(academic_years::Column::IsCurrent.eq(true));
    let Some(year) = db.one(q).await? else {
        return Ok(Json(SetupChecklist {
            year: None,
            classes: classes.len() as u64,
            sections: all.len() as u64,
            subjects,
            classes_with_subjects: 0,
            sections_with_teachers: 0,
            sections_with_lessons: 0,
            students: 0,
        }));
    };

    // The subjects of each class this year, and those that every student takes. An optional one may
    // have nobody in a section, so it needs no teacher there for the step to be done
    let q = class_subjects::Entity::find().filter(Cs::AcademicYearId.eq(year.id));
    let mut of_class: HashMap<u64, HashSet<u64>> = HashMap::new();
    let mut for_all: HashMap<u64, HashSet<u64>> = HashMap::new();
    for s in db.all(q).await? {
        of_class.entry(s.class_id).or_default().insert(s.subject_id);
        let all = for_all.entry(s.class_id).or_default();
        if !s.optional {
            all.insert(s.subject_id);
        }
    }
    let with_subjects = classes.iter().filter(|c| of_class.contains_key(c));

    // Who teaches which subject in which section this year
    let q = teacher_assignments::Entity::find()
        .filter(Ta::AcademicYearId.eq(year.id))
        .filter(Ta::SubjectId.is_not_null());
    let taught: HashSet<(u64, u64)> = db
        .all(q)
        .await?
        .into_iter()
        .filter_map(|t| Some((t.section_id, t.subject_id?)))
        .collect();
    let with_teachers = all.iter().filter(|s| {
        for_all.get(&s.class_id).is_some_and(|subjects| {
            subjects
                .iter()
                .all(|subject| taught.contains(&(s.id, *subject)))
        })
    });

    #[derive(FromQueryResult)]
    struct Section {
        section_id: u64,
    }
    let q = timetable_entries::Entity::find()
        .filter(T::AcademicYearId.eq(year.id))
        .select_only()
        .column(T::SectionId)
        .distinct();
    let with_lessons: HashSet<u64> = db
        .rows::<_, Section>(q)
        .await?
        .into_iter()
        .map(|s| s.section_id)
        .collect();
    let with_lessons = all.iter().filter(|s| with_lessons.contains(&s.id));

    Ok(Json(SetupChecklist {
        classes: classes.len() as u64,
        sections: all.len() as u64,
        subjects,
        classes_with_subjects: with_subjects.count() as u64,
        sections_with_teachers: with_teachers.count() as u64,
        sections_with_lessons: with_lessons.count() as u64,
        students: db.count(active_enrolled(year.id)).await?,
        year: Some(year.name),
    }))
}
