//! The code a student logs in with, in place of an ID and a password: eight random signs. Class
//! teachers and the office can look it up and renew it. The login itself is in `auth.rs`.
//!
//! Whoever has a code can log in as that child, so it never stands in a log or an error.

use crate::{
    App,
    auth::{Auth, MyStudent, sign_out_everywhere},
    bus::now_in_india,
    crypto,
    db::{Db, SchoolDb, held_in_order},
    error::*,
    models::*,
    notify::{About, tell},
    people::{active_enrolled, current_year, with_class},
    rights::{Permission, Sections},
    setup::locked_year,
};
use axum::{Json, extract::State};
use chrono::{DateTime, NaiveDateTime, TimeDelta, Utc};
use rand::Rng;
use sea_orm::{sea_query::Expr, *};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{BTreeSet, HashMap, HashSet};
use student_codes::Column as C;
use student_enrollments::Column as En;
use utoipa::ToSchema;

const STUDENTS_MAX: usize = 200;

/// Can be read out or copied from paper: no I L O S 0 1. 656 billion codes: the code alone says who
/// it is, on the whole platform, so among a million students a guess is right once in 650,000.
const SIGNS: &[u8] = b"ABCDEFGHJKMNPQRTUVWXYZ23456789";
const LENGTH: usize = 8;

/// Without `Debug` on purpose, so that it cannot slip into a log.
#[derive(Clone)]
pub struct Code(String);

impl Code {
    pub fn random() -> Self {
        let mut rng = rand::rng();
        let sign = |_| SIGNS[rng.random_range(0..SIGNS.len())] as char;
        Self((0..LENGTH).map(sign).collect())
    }

    /// Small letters, spaces and hyphens are fine. Nothing when this cannot be a code.
    pub fn typed(text: &str) -> Option<Self> {
        let signs = text.chars().filter(|c| !c.is_whitespace() && *c != '-');
        let signs: String = signs.map(|c| c.to_ascii_uppercase()).collect();
        let fine = signs.len() == LENGTH && signs.bytes().all(|b| SIGNS.contains(&b));
        fine.then_some(Self(signs))
    }

    pub fn text(&self) -> &str {
        &self.0
    }

    /// Finds the code at login. With a key: a plain hash of so short a code is tried out in seconds.
    pub fn hash(&self, key: &[u8; 32]) -> String {
        crypto::keyed_hash(key, &format!("student code {}", self.0))
    }
}

// ── Making codes ────────────────────────────────────────────────────────────

/// Gives each of these students a random code. None of them may have one now.
pub async fn give(
    db: &SchoolDb,
    key: &[u8; 32],
    students: &[u64],
    by: Option<u64>,
) -> Res<HashMap<u64, Code>> {
    give_from(db, key, students, by, Code::random).await
}

/// `make` is asked again for each code that any school has had before, also long ago.
pub async fn give_from(
    db: &SchoolDb,
    key: &[u8; 32],
    students: &[u64],
    by: Option<u64>,
    mut make: impl FnMut() -> Code,
) -> Res<HashMap<u64, Code>> {
    let mut seen = HashSet::new();
    let mut next = || loop {
        let code = make();
        let hash = code.hash(key);
        if seen.insert(hash.clone()) {
            return (code, hash);
        }
    };
    let mut given = HashMap::new();
    for part in students.chunks(500) {
        let mut new: Vec<(Code, String)> = part.iter().map(|_| next()).collect();
        let mut clashes = 0;
        loop {
            let hashes: Vec<String> = new.iter().map(|(_, hash)| hash.clone()).collect();
            let taken = db.codes_taken(&hashes).await?;
            if !taken.is_empty() {
                for n in new.iter_mut() {
                    if taken.contains(&n.1) {
                        *n = next();
                    }
                }
                continue;
            }
            let rows = part.iter().zip(&new);
            let rows = rows.map(|(student, (code, hash))| student_codes::ActiveModel {
                student_id: Set(*student),
                code_hash: Set(hash.clone()),
                code_enc: Set(Some(crypto::encrypt(key, code.0.as_bytes()))),
                created_at: Set(Utc::now()),
                created_by: Set(by),
                ..Default::default()
            });
            match db.insert_many(rows.collect()).await {
                Ok(()) => break,
                // Somebody was given one of them this very moment. The next look finds it
                Err(e)
                    if clashes < 5
                        && matches!(e.sql_err(), Some(SqlErr::UniqueConstraintViolation(_))) =>
                {
                    clashes += 1;
                }
                Err(e) => return Err(e.into()),
            }
        }
        given.extend(part.iter().copied().zip(new.into_iter().map(|(c, _)| c)));
    }
    Ok(given)
}

/// Fails when a code that is there now does not open: codes made with another key next to it would
/// hide the mistake, and the old ones would open no login. One is enough, whichever school it is of.
pub async fn check_key(db: &Db, key: &[u8; 32]) -> Result<(), String> {
    for school in db.every_school().await.map_err(|e| e.to_string())? {
        let db = db.school(school).await.map_err(|e| e.to_string())?;
        let q = student_codes::Entity::find()
            .filter(C::ReplacedAt.is_null())
            .limit(1);
        let code = db.one(q).await.map_err(|e| e.to_string())?;
        if let Some(sealed) = code.and_then(|c| c.code_enc) {
            return match crypto::decrypt(key, &sealed) {
                Some(_) => Ok(()),
                None => Err(
                    "DATA_KEY is not the key that the student codes in this database were made \
                     with. Set the right one and run migrate again. No codes were made."
                        .into(),
                ),
            };
        }
    }
    Ok(())
}

/// A code for every student of every school who has none, also for those who have left: they may
/// come back. Can run again, and at the same time as itself. How many it made.
pub async fn fill(db: &Db, key: &[u8; 32]) -> Res<usize> {
    let mut made = 0;
    for school in db.every_school().await? {
        loop {
            let db = db.school(school).await?;
            let have = student_codes::Entity::find()
                .filter(C::SchoolId.eq(school.get()))
                .filter(C::ReplacedAt.is_null())
                .select_only()
                .column(C::StudentId);
            let q = students::Entity::find()
                .filter(students::Column::Id.not_in_subquery(have.into_query()))
                .order_by_asc(students::Column::Id)
                .limit(500);
            let ids: Vec<u64> = db.all(q).await?.into_iter().map(|s| s.id).collect();
            if ids.is_empty() {
                break;
            }
            lock_students(&db, &ids).await?;
            // Another one may have been faster while we waited
            let have = current(&db, &ids).await?;
            let mut without = ids;
            without.retain(|id| !have.contains_key(id));
            made += give(&db, key, &without, None).await?.len();
            db.commit().await?;
        }
    }
    Ok(made)
}

/// The codes these students have now, by student.
async fn current(db: &SchoolDb, students: &[u64]) -> Res<HashMap<u64, student_codes::Model>> {
    let mut found = HashMap::new();
    for part in students.chunks(1000) {
        let q = student_codes::Entity::find()
            .filter(C::StudentId.is_in(part.to_vec()))
            .filter(C::ReplacedAt.is_null());
        found.extend(db.all(q).await?.into_iter().map(|c| (c.student_id, c)));
    }
    Ok(found)
}

/// Holds these students to the end of the transaction, always in the same order, so that two who
/// renew codes at once take turns. Those who exist.
pub(crate) async fn lock_students(db: &SchoolDb, ids: &[u64]) -> Res<Vec<students::Model>> {
    let q = students::Entity::find()
        .filter(students::Column::Id.is_in(ids.iter().copied()))
        .order_by_asc(students::Column::Id)
        .lock_exclusive();
    Ok(db.all(held_in_order(q)).await?)
}

// ── Looking up and renewing ─────────────────────────────────────────────────

/// Where somebody may see codes: only where they also see the students.
pub struct CodeSections(Sections, Sections);

impl CodeSections {
    pub async fn of(a: &Auth, year: u64) -> Res<Self> {
        Ok(Self(
            a.sections(Permission::StudentCodes, year).await?,
            a.sections(Permission::SeeStudents, year).await?,
        ))
    }

    pub fn has(&self, section: Option<u64>) -> bool {
        self.0.has(section) && self.1.has(section)
    }
}

#[derive(Deserialize, ToSchema)]
#[serde(tag = "of", rename_all = "SCREAMING_SNAKE_CASE", deny_unknown_fields)]
pub enum CodesOf {
    /// The present students of a section, this year
    Section { section_id: u64 },
    /// By their `id`, not the student ID. Up to 200.
    Students { student_ids: Vec<u64> },
}

#[derive(Serialize, ToSchema)]
pub struct StudentCode {
    pub student: MyStudent,
    /// Empty when the student has none, or when it cannot be opened any more: make a new one
    pub code: Option<String>,
    pub made_at: Option<DateTime<Utc>>,
    /// Somebody has logged in with it
    pub used: bool,
}

/// These students with their codes, by class and roll number.
pub(crate) async fn list(db: &SchoolDb, key: &[u8; 32], ids: &[u64]) -> Res<Vec<StudentCode>> {
    use student_code_phones::Column as P;
    #[derive(FromQueryResult)]
    struct Used {
        code_id: u64,
    }
    let q = students::Entity::find().filter(students::Column::Id.is_in(ids.iter().copied()));
    let students: Vec<MyStudent> = db.rows(with_class(db, q).await?).await?;
    let mut codes = current(db, ids).await?;
    let q = student_code_phones::Entity::find()
        .filter(P::CodeId.is_in(codes.values().map(|c| c.id)))
        .select_only()
        .column(P::CodeId)
        .distinct();
    let used = db.rows::<_, Used>(q).await?.into_iter();
    let used: HashSet<u64> = used.map(|u| u.code_id).collect();
    let open = |sealed: &[u8]| {
        let code = crypto::decrypt(key, sealed).and_then(|c| String::from_utf8(c).ok());
        if code.is_none() {
            tracing::error!("a student code does not open: was DATA_KEY changed?");
        }
        code
    };
    let rows = students.into_iter().map(|student| {
        let code = codes.remove(&student.id);
        StudentCode {
            student,
            code: code.as_ref().and_then(|c| open(c.code_enc.as_deref()?)),
            made_at: code.as_ref().map(|c| c.created_at),
            used: code.is_some_and(|c| used.contains(&c.id)),
        }
    });
    Ok(rows.collect())
}

/// The students asked for. 404 when one of them is outside what this person may see. `held`: until
/// the end of the transaction, for new codes.
async fn asked_for(a: &Auth, of: &CodesOf, held: bool) -> Res<Vec<u64>> {
    let db = &a.db;
    match of {
        CodesOf::Section { section_id } => {
            let year = match held {
                true => locked_year(db).await?.id,
                false => current_year(db).await?.id,
            };
            if !CodeSections::of(a, year).await?.has(Some(*section_id)) {
                return Err(NOT_FOUND);
            }
            let q = active_enrolled(year).filter(En::SectionId.eq(*section_id));
            let ids: Vec<u64> = db.all(q).await?.into_iter().map(|e| e.student_id).collect();
            if held {
                lock_students(db, &ids).await?;
            }
            Ok(ids)
        }
        CodesOf::Students { student_ids } => {
            if student_ids.len() > STUDENTS_MAX {
                return Err(bad("too_many_rows"));
            }
            let mut ids = student_ids.clone();
            ids.sort_unstable();
            ids.dedup();
            // First, so that somebody just moved to another section is judged by the new one
            let q = students::Entity::find().filter(students::Column::Id.is_in(ids.clone()));
            let found = match held {
                true => lock_students(db, &ids).await?.len(),
                false => db.all(q).await?.len(),
            };
            let year = current_year(db).await?.id;
            let q = student_enrollments::Entity::find()
                .filter(En::AcademicYearId.eq(year))
                .filter(En::StudentId.is_in(ids.clone()));
            let enrolled = db.all(q).await?.into_iter();
            let section_of: HashMap<u64, u64> =
                enrolled.map(|e| (e.student_id, e.section_id)).collect();
            let may = CodeSections::of(a, year).await?;
            let all = ids.iter().all(|id| may.has(section_of.get(id).copied()));
            match all && found == ids.len() {
                true => Ok(ids),
                false => Err(NOT_FOUND),
            }
        }
    }
}

/// Every look counts, so a section is one entry with its size, and single students one each.
async fn log(a: &Auth, action: &str, of: &CodesOf, rows: &[StudentCode]) -> Res<()> {
    let db = &a.db;
    if let CodesOf::Section { section_id } = of {
        let q = sections::Entity::find_by_id(*section_id);
        let section = db.one(q).await?.ok_or(NOT_FOUND)?;
        let q = classes::Entity::find_by_id(section.class_id);
        let class = db.one(q).await?.ok_or(NOT_FOUND)?;
        let after = json!({ "class": class.name, "name": section.name, "students": rows.len() });
        let id = Some(section.id);
        return db
            .audit(&a.actor, action, "section", id, None, Some(after))
            .await;
    }
    for r in rows {
        let after = json!({ "student_id": r.student.student_id, "name": r.student.name });
        let id = Some(r.student.id);
        db.audit(&a.actor, action, "student", id, None, Some(after))
            .await?;
    }
    Ok(())
}

/// Look up the codes of a section or of some students, by roll number
///
/// Whoever has a code can log in as that child, so every look stands in the activity log.
#[utoipa::path(post, path = "/student-codes/show", tag = "codes",
    responses((status = 200, body = Vec<StudentCode>), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn show(
    State(app): State<App>,
    a: Auth,
    Json(of): Json<CodesOf>,
) -> Res<Json<Vec<StudentCode>>> {
    let ids = asked_for(&a, &of, false).await?;
    let rows = list(&a.db, &app.data_key, &ids).await?;
    log(&a, "student_codes_seen", &of, &rows).await?;
    a.db.commit().await?;
    Ok(Json(rows))
}

/// Give new codes. The old ones stop working and every phone of these students is logged out
#[utoipa::path(post, path = "/student-codes/new", tag = "codes",
    responses((status = 200, body = Vec<StudentCode>), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn renew(
    State(app): State<App>,
    a: Auth,
    Json(of): Json<CodesOf>,
) -> Res<Json<Vec<StudentCode>>> {
    let db = &a.db;
    let ids = asked_for(&a, &of, true).await?;
    // The codes before the logins, as at login: one who is logging in with the old code right now
    // is either done, and logged out below, or finds it replaced
    replace(db, &ids).await?;
    give(db, &app.data_key, &ids, Some(a.user.id)).await?;
    let q = students::Entity::find().filter(students::Column::Id.is_in(ids.clone()));
    let logins = db.all(q).await?.into_iter().filter_map(|s| s.user_id);
    sign_out_everywhere(db, &logins.collect::<Vec<_>>()).await?;
    let rows = list(db, &app.data_key, &ids).await?;
    log(&a, "student_codes_renewed", &of, &rows).await?;
    a.db.commit().await?;
    Ok(Json(rows))
}

/// These students have no code any more. Give them others at once.
pub(crate) async fn replace(db: &SchoolDb, students: &[u64]) -> Res<()> {
    for part in students.chunks(1000) {
        let q = student_codes::Entity::update_many()
            .col_expr(C::ReplacedAt, Expr::value(Utc::now()))
            .col_expr(C::CodeEnc, Expr::value(None::<Vec<u8>>))
            .filter(C::StudentId.is_in(part.to_vec()))
            .filter(C::ReplacedAt.is_null());
        db.update(q).await?;
    }
    Ok(())
}

// ── New phones ──────────────────────────────────────────────────────────────

/// On so many new phones may one code be used in 24 hours, because the parents get a message for
/// each. More is no family: then the child needs a new code, which starts from nothing.
pub const NEW_PHONES_A_DAY: u64 = 5;

/// Stands for a phone that does not say what it is.
const SOME_PHONE: &str = "phone";

/// What a phone says about itself. It goes into a message to the parents, and the caller can write
/// anything, so only what the name of a phone needs is left. No digits when there are enough for a
/// phone number; a model such as "Redmi 22101316G" has fewer.
pub fn phone_name(said: Option<&str>) -> String {
    let said = said.unwrap_or_default();
    let digits = said.chars().filter(char::is_ascii_digit).count() <= 9;
    let fine = |c: &char| match c.is_ascii_digit() {
        true => digits,
        false => c.is_ascii_alphabetic() || " -_.()+".contains(*c),
    };
    let name: String = said.chars().filter(fine).collect();
    let words: Vec<&str> = name.split_whitespace().collect();
    let name: String = words.join(" ").chars().take(40).collect();
    match name.contains(|c: char| c.is_ascii_alphanumeric()) {
        true => name.trim_end().into(),
        false => SOME_PHONE.into(),
    }
}

/// The server does not know which language a parent reads, so both.
fn new_phone_text(student: &students::Model, phone: &str, at: NaiveDateTime) -> (String, String) {
    let name = &student.name;
    let name_hi = student.name_hi.as_ref().unwrap_or(name);
    let (day, time) = (at.format("%d/%m/%Y"), at.format("%H:%M"));
    let kind = match phone {
        SOME_PHONE => String::new(),
        phone => format!(" “{phone}”"),
    };
    let title = format!("New phone: {name} / नया फ़ोन");
    let body = format!(
        "{name_hi} के कोड से एक नए फ़ोन{kind} पर लॉग इन हुआ: {day}, {time}। \
         अगर यह आपका बच्चा नहीं था, तो स्कूल से नया कोड माँगें।\n\n\
         The code of {name} was used to log in on a new phone{kind}: {day}, {time}. \
         If this was not your child, ask the school for a new code."
    );
    (title, body)
}

/// The logins of all parents linked to a student, blocked ones too.
pub async fn parents_of(db: &SchoolDb, student: u64) -> Res<Vec<u64>> {
    let mut of = parents_of_each(db, &[student]).await?;
    Ok(of
        .remove(&student)
        .unwrap_or_default()
        .into_iter()
        .collect())
}

/// The same for each of these students, a class at most. Without those who have none.
pub(crate) async fn parents_of_each(
    db: &SchoolDb,
    students: &[u64],
) -> Res<HashMap<u64, BTreeSet<u64>>> {
    let q = student_guardians::Entity::find()
        .filter(student_guardians::Column::StudentId.is_in(students.to_vec()));
    let links = db.all(q).await?;
    let q = guardians::Entity::find()
        .filter(guardians::Column::Id.is_in(links.iter().map(|l| l.guardian_id)));
    let rows = db.all(q).await?.into_iter();
    let login_of: HashMap<u64, u64> = rows.filter_map(|g| Some((g.id, g.user_id?))).collect();
    let mut of: HashMap<u64, BTreeSet<u64>> = HashMap::new();
    for l in links {
        if let Some(login) = login_of.get(&l.guardian_id) {
            of.entry(l.student_id).or_default().insert(*login);
        }
    }
    Ok(of)
}

/// The logins of each of these students: the own one and those of the parents, also blocked ones.
pub(crate) async fn family_of_each(db: &SchoolDb, ids: &[u64]) -> Res<HashMap<u64, BTreeSet<u64>>> {
    let mut of = parents_of_each(db, ids).await?;
    let own = students::Entity::find().filter(students::Column::Id.is_in(ids.to_vec()));
    for s in db.all(own).await? {
        of.entry(s.id).or_default().extend(s.user_id);
    }
    Ok(of)
}

pub async fn knows_phone(db: &SchoolDb, code: u64, phone_hash: &str) -> Res<bool> {
    use student_code_phones::Column as P;
    let q = student_code_phones::Entity::find()
        .filter(P::CodeId.eq(code))
        .filter(P::PhoneHash.eq(phone_hash));
    Ok(db.one(q).await?.is_some())
}

/// The caller holds the code, so that two phones at once do not both take the last place.
pub async fn new_phones_today(db: &SchoolDb, code: u64) -> Res<u64> {
    use student_code_phones::Column as P;
    let q = student_code_phones::Entity::find()
        .filter(P::CodeId.eq(code))
        .filter(P::FirstUsedAt.gt(Utc::now() - TimeDelta::days(1)));
    Ok(db.count(q).await?)
}

/// Remembers the phone and tells these parents. Of no module: it protects the child's login, also in
/// a school that sends no messages. The caller holds the code, so one phone is new only once.
pub async fn add_phone(
    db: &SchoolDb,
    code: u64,
    phone_hash: String,
    name: &str,
    student: &students::Model,
    parents: &[u64],
) -> Res<()> {
    db.insert(student_code_phones::ActiveModel {
        code_id: Set(code),
        phone_hash: Set(phone_hash),
        name: Set(name.into()),
        first_used_at: Set(Utc::now()),
        ..Default::default()
    })
    .await?;
    if parents.is_empty() {
        return Ok(());
    }
    let (title, body) = new_phone_text(student, name, now_in_india());
    let to_parents = About {
        kind: "new_phone",
        title,
        body,
        student: Some(student.id),
        by: None,
        to: parents.to_vec(),
    };
    tell(db, vec![to_parents]).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_code_is_read_as_people_type_it() {
        assert_eq!(SIGNS.len(), 30);
        for _ in 0..1000 {
            let code = Code::random();
            assert_eq!(Code::typed(code.text()).unwrap().text(), code.text());
        }
        for typed in [
            "K7M4XPA2",
            "k7m4xpa2",
            " k7m4-xpa2 ",
            "K 7 M\u{a0}4 X P A 2",
        ] {
            assert_eq!(Code::typed(typed).unwrap().text(), "K7M4XPA2", "{typed}");
        }
        for wrong in [
            "",
            "K7M4XP",
            "K7M4XPA",
            "K7M4XPA2B",
            "K7M4XPA0",
            "K7M4XPA1",
            "KIM4XPA2",
            "K7M4XPA_",
            "क7M4XPA",
            "K7M4XPé",
        ] {
            assert!(Code::typed(wrong).is_none(), "{wrong}");
        }
    }

    #[test]
    fn the_hash_needs_the_key() {
        let code = Code::typed("K7M4XPA2").unwrap();
        let hash = code.hash(&[1; 32]);
        assert_eq!(hash.len(), 64);
        assert_eq!(hash, code.hash(&[1; 32]));
        assert_ne!(hash, code.hash(&[2; 32]));
    }

    #[test]
    fn a_phone_cannot_write_to_the_parents() {
        assert_eq!(
            phone_name(Some("Redmi Note 12 (2023)")),
            "Redmi Note 12 (2023)"
        );
        assert_eq!(phone_name(Some(" SM-A146B/\n<b>x ")), "SM-A146Bbx");
        assert_eq!(phone_name(Some(&"a ".repeat(60))).len(), 39);
        for (said, name) in [
            ("Redmi 22101316G", "Redmi 22101316G"),
            ("Redmi 221013167", "Redmi 221013167"),
            ("Call 98765 43210 now", "Call now"),
            ("Call 9-8-7-6-5-4-3-2-1-0", "Call ---------"),
            ("+91 98765.43210", "phone"),
        ] {
            assert_eq!(phone_name(Some(said)), name);
        }
        for nothing in [None, Some(""), Some(" .-. "), Some("फ़ोन")] {
            assert_eq!(phone_name(nothing), "phone");
        }
    }

    #[test]
    fn the_message_has_both_languages_and_fits() {
        let mut child = students::Model {
            id: 1,
            school_id: 1,
            user_id: None,
            admission_no: "1001".into(),
            name: "Asha Kumari".into(),
            name_hi: Some("आशा कुमारी".into()),
            date_of_birth: None,
            gender: None,
            blood_group: None,
            address: None,
            srn: None,
            ppp_family_id: None,
            pen: None,
            apaar_id: None,
            status: "ACTIVE".into(),
            admitted_on: None,
            left_on: None,
            photo_file_id: None,
        };
        let at = NaiveDateTime::parse_from_str("2026-12-28 09:05", "%Y-%m-%d %H:%M").unwrap();
        let (title, body) = new_phone_text(&child, "Redmi Note 12", at);
        assert_eq!(title, "New phone: Asha Kumari / नया फ़ोन");
        let (hindi, english) = body.split_once("\n\n").unwrap();
        for (part, name) in [(hindi, "आशा कुमारी"), (english, "Asha Kumari")] {
            for text in [name, "“Redmi Note 12”", "28/12/2026, 09:05"] {
                assert!(part.contains(text), "{text}: {part}");
            }
        }
        assert!(
            new_phone_text(&child, SOME_PHONE, at)
                .1
                .contains("a new phone: 28")
        );
        // As long as the columns let a name be
        child.name = "ज".repeat(100);
        child.name_hi = Some("ज".repeat(100));
        let (title, body) = new_phone_text(&child, &"x".repeat(40), at);
        assert!(title.chars().count() <= 150 && body.chars().count() <= 1000);
    }
}
