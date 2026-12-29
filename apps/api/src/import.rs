//! Excel in, logins out. Admins never type students one by one.
//!
//! The same file is sent twice: first only to be checked, then to be saved. Nothing is saved while
//! any row is wrong. Saving returns a sheet with every new ID, student code and first password, once.

use crate::{
    App,
    auth::{Auth, find_login},
    byhand::{lonely_parents, set_logins},
    codes::{self, Code},
    crypto::{self, FirstPassword},
    db::SchoolDb,
    error::*,
    models::*,
    notify::IDS_MAX,
    people::current_year,
    rights::{Changes, Permission, Rights},
    setup::locked_year,
};
use axum::{
    Json,
    extract::{Multipart, Query, State},
    http::header,
    response::IntoResponse,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use calamine::{Data, DataRef, DataType, Reader, Xlsx, XlsxError as ReadError};
use chrono::NaiveDate;
use rust_xlsxwriter::{Color, Format, Workbook, XlsxError};
use sea_orm::*;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    io::{Cursor, Read},
};
use tokio::sync::Semaphore;
use utoipa::{IntoParams, ToSchema};

pub const MAX_FILE: usize = 5 * 1024 * 1024;
const MAX_ROWS: usize = 5000;
/// All parts of an Excel file together, unpacked.
const MAX_UNPACKED: u64 = 30 * 1024 * 1024;
/// Every five letters of it can become a format that takes a hundred times as much memory.
const MAX_STYLES: u64 = 2 * 1024 * 1024;
/// Letters kept of a cell, well above the longest field, so a longer one is still `too_long`.
const MAX_CELL: usize = 1000;
const XLSX: &str = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

pub(crate) struct Column {
    pub(crate) key: &'static str,
    pub(crate) title: &'static str,
    required: bool,
    example: &'static str,
}
const fn col(
    key: &'static str,
    title: &'static str,
    required: bool,
    example: &'static str,
) -> Column {
    Column {
        key,
        title,
        required,
        example,
    }
}

pub(crate) const STUDENT_COLUMNS: &[Column] = &[
    col("id", "Student ID", true, "1001"),
    col("name", "Student name", true, "Asha Kumari"),
    col("name_hi", "Name in Hindi", false, "आशा कुमारी"),
    col("class", "Class", true, "5"),
    col("section", "Section", false, "A"),
    col("roll", "Roll no", false, "12"),
    col("dob", "Date of birth", false, "14/08/2015"),
    col("gender", "Gender", false, "Female"),
    col("blood", "Blood group", false, "B+"),
    col("address", "Address", false, "Ward 4, Hisar"),
    col("parent", "Parent name", true, "Sunita Devi"),
    col("relation", "Relation", false, "Mother"),
    col("phone", "Parent phone", false, "9876543210"),
    col("srn", "SRN", false, ""),
    col("ppp", "Family ID", false, ""),
    col("pen", "PEN", false, ""),
    col("apaar", "APAAR ID", false, ""),
    col("parent_password", "Parent password", false, ""),
];
pub(crate) const STAFF_COLUMNS: &[Column] = &[
    col("id", "Staff ID", true, "T12"),
    col("name", "Name", true, "Ravi Sharma"),
    col("role", "Role", true, "Teacher"),
    col("phone", "Phone", false, "9876543210"),
    col("email", "Email", false, ""),
    col("qualification", "Qualification", false, "M.Sc., B.Ed."),
    col("joined", "Joining date", false, "01/04/2024"),
    col("password", "Password", false, ""),
];
/// No example row: its ID could belong to a real student, who would then get the message.
const LIST_COLUMNS: &[Column] = &[col("id", "ID", true, ""), col("name", "Name", false, "")];

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
pub struct RowError {
    /// Row number as Excel shows it.
    pub row: usize,
    pub column: &'static str,
    pub code: &'static str,
    pub value: String,
}

#[derive(Serialize, ToSchema)]
pub struct ImportResult {
    pub rows: usize,
    pub saved: bool,
    /// The first 200. Nothing is saved while there is one.
    pub errors: Vec<RowError>,
    pub error_count: usize,
    /// Classes that are in the file but not in the school yet. Saving adds them.
    pub new_classes: Vec<String>,
    pub new_parents: usize,
    /// First rows as the server understood them.
    pub sample: Vec<Vec<String>>,
    /// Excel file with IDs, student codes and first passwords, base64. Only when saved, and only this once.
    pub logins_xlsx: Option<String>,
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct ImportQuery {
    /// false: only check the file. true: save it.
    save: bool,
}

#[derive(ToSchema)]
#[allow(dead_code)] // describes the form for Swagger
pub struct ImportForm {
    #[schema(value_type = String, format = Binary)]
    file: Vec<u8>,
}

// ── Reading cells ───────────────────────────────────────────────────────────

pub(crate) fn plain(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn text(d: &Data) -> String {
    match d {
        // 1001 typed as a number arrives as 1001.0
        Data::Float(f) if f.fract() == 0.0 && f.abs() < 1e15 => format!("{f:.0}"),
        Data::DateTime(_) | Data::DateTimeIso(_) => d
            .as_date()
            .map_or_else(|| d.to_string(), |d| d.format("%d/%m/%Y").to_string()),
        Data::Error(_) => String::new(),
        d => d.to_string().trim().to_string(),
    }
}

pub(crate) struct Sheet {
    /// Row number in Excel, and its cells by column key.
    pub(crate) rows: Vec<(usize, HashMap<&'static str, String>)>,
    /// Columns this file has.
    pub(crate) columns: Vec<&'static Column>,
}

/// A small file can unpack to gigabytes, and the sizes written in it can say anything, so the real
/// bytes are counted before it is read.
fn unpacks_small(file: &[u8]) -> Res<()> {
    let mut zip = zip::ZipArchive::new(Cursor::new(file)).map_err(|_| bad("not_excel"))?;
    let mut left = MAX_UNPACKED;
    for i in 0..zip.len() {
        let part = zip.by_index(i).map_err(|_| bad("not_excel"))?;
        let styles = part
            .name_raw()
            .to_ascii_lowercase()
            .ends_with(b"styles.xml");
        let most = std::cmp::min(left, if styles { MAX_STYLES } else { MAX_UNPACKED });
        let size = std::io::copy(&mut part.take(most + 1), &mut std::io::sink())
            .map_err(|_| bad("not_excel"))?;
        if size > most {
            return Err(bad("file_too_big"));
        }
        left -= size;
    }
    Ok(())
}

/// `text` of a cell, cut while it is still borrowed: one long text can stand in every cell.
fn cell_text(d: &DataRef) -> String {
    let d = match d {
        DataRef::SharedString(s) => {
            let end = s.char_indices().nth(MAX_CELL).map_or(s.len(), |(i, _)| i);
            Data::String(s[..end].into())
        }
        d => d.clone().into(),
    };
    text(&d)
}

fn has_required(at: &BTreeMap<u32, &Column>, known: &[Column]) -> Res<()> {
    let mut required = known.iter().filter(|c| c.required);
    match required.all(|c| at.values().any(|d| d.key == c.key)) {
        true => Ok(()),
        false => Err(bad("columns_missing")),
    }
}

/// The first sheet. Read cell by cell: a grid up to the furthest cell, as calamine builds it, can
/// take gigabytes for a file of a few bytes.
fn read(file: Vec<u8>, known: &'static [Column]) -> Res<Sheet> {
    unpacks_small(&file)?;
    let mut book = Xlsx::new(Cursor::new(file)).map_err(|_| bad("not_excel"))?;
    let name = book
        .sheet_names()
        .first()
        .cloned()
        .ok_or(bad("not_excel"))?;
    let mut cells = match book.worksheet_cells_reader(&name) {
        Ok(cells) => cells,
        Err(ReadError::NotAWorksheet(_)) => return Err(bad("empty_file")),
        Err(_) => return Err(bad("not_excel")),
    };
    // The titles are in the first row that has a cell
    let titles: HashMap<String, &'static Column> =
        known.iter().map(|c| (plain(c.title), c)).collect();
    let mut head = None;
    let mut at: BTreeMap<u32, &'static Column> = BTreeMap::new();
    let mut rows: BTreeMap<u32, HashMap<&'static str, String>> = BTreeMap::new();
    let mut below = false;
    while let Some(cell) = cells.next_cell().map_err(|_| bad("not_excel"))? {
        if matches!(cell.get_value(), DataRef::Empty) {
            continue;
        }
        let (row, column) = cell.get_position();
        let top = *head.get_or_insert(row);
        if row < top || (below && row == top) {
            return Err(bad("not_excel"));
        }
        if row == top {
            if let Some(c) = titles.get(&plain(&cell_text(cell.get_value()))) {
                at.insert(column, c);
            }
            continue;
        }
        if !below {
            has_required(&at, known)?;
            below = true;
        }
        let Some(c) = at.get(&column) else { continue };
        let t = cell_text(cell.get_value());
        if !t.is_empty() {
            rows.entry(row).or_default().insert(c.key, t);
            if rows.len() > MAX_ROWS {
                return Err(bad("too_many_rows"));
            }
        }
    }
    if head.is_none() {
        return Err(bad("empty_file"));
    }
    has_required(&at, known)?;
    if rows.is_empty() {
        return Err(bad("empty_file"));
    }
    Ok(Sheet {
        rows: rows.into_iter().map(|(i, c)| (i as usize + 1, c)).collect(),
        columns: at.into_values().collect(),
    })
}

/// Letters, digits and - / _ . in capitals, so P1001 and p1001 are one login.
pub fn clean_id(s: &str) -> Option<String> {
    let s = s.trim().to_uppercase();
    let fine = (1..=30).contains(&s.len())
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || "-/_.".contains(c));
    fine.then_some(s)
}

/// Ten digits, whatever was typed around them.
pub(crate) fn clean_phone(s: &str) -> Option<String> {
    let digits: String = s.chars().filter(char::is_ascii_digit).collect();
    let ten = match digits.len() {
        10 => &digits[..],
        11 => digits.strip_prefix('0')?,
        12 => digits.strip_prefix("91")?,
        _ => return None,
    };
    ten.starts_with(['6', '7', '8', '9'])
        .then(|| ten.to_string())
}

fn clean_date(s: &str) -> Option<NaiveDate> {
    let s = s.replace(['-', '.'], "/");
    let day = NaiveDate::parse_from_str(&s, "%d/%m/%Y")
        .or_else(|_| NaiveDate::parse_from_str(&s, "%Y/%m/%d"))
        .ok()?;
    let today = crate::superadmin::today_in_india();
    (day >= NaiveDate::from_ymd_opt(1930, 1, 1)? && day <= today).then_some(day)
}

/// "Class 5" is class "5": the word stands on every screen already.
pub(crate) fn bare_class(name: &str) -> String {
    let name = name.trim();
    let low = name.to_lowercase();
    let rest = ["class", "कक्षा"]
        .iter()
        .find_map(|w| low.strip_prefix(w))
        .filter(|r| !r.starts_with(char::is_alphabetic))
        // Lower case can be of another length, so count from the end
        .and_then(|r| name.get(name.len().checked_sub(r.len())?..))
        .map(|r| r.trim_start_matches([' ', '-', '.', ':', '_']))
        .filter(|r| !r.is_empty());
    rest.unwrap_or(name).into()
}

/// The same for every way of writing one class.
pub(crate) fn class_key(name: &str) -> String {
    plain(&bare_class(name))
}

/// Nursery comes before 1. Unknown names go last.
pub(crate) fn class_order(name: &str) -> i16 {
    let p = plain(name);
    if let Some(i) = ["playgroup", "prenursery", "nursery", "lkg", "ukg"]
        .iter()
        .position(|c| *c == p)
    {
        return i as i16 - 5;
    }
    let digits: String = p.chars().filter(char::is_ascii_digit).collect();
    if let Ok(n) = digits.parse::<i16>() {
        return if n > 900 { 900 } else { n };
    }
    let roman = [
        "i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x", "xi", "xii",
    ];
    roman
        .iter()
        .position(|r| *r == p)
        .map_or(999, |i| i as i16 + 1)
}

/// Reads one row and collects what is wrong with it.
pub(crate) struct Row<'a> {
    pub(crate) number: usize,
    pub(crate) cells: &'a HashMap<&'static str, String>,
    pub(crate) columns: &'static [Column],
    pub(crate) errors: &'a mut Vec<RowError>,
}
impl Row<'_> {
    fn wrong(&mut self, key: &str, code: &'static str) {
        let column = self.columns.iter().find(|c| c.key == key);
        self.errors.push(RowError {
            row: self.number,
            column: column.map_or("", |c| c.title),
            code,
            // Never send a password back, not even a refused one
            value: match key.ends_with("password") {
                true => String::new(),
                false => self.cells.get(key).cloned().unwrap_or_default(),
            },
        });
    }
    fn get(&mut self, key: &'static str, max: usize) -> Option<String> {
        let v = self.cells.get(key)?;
        if v.chars().count() > max {
            self.wrong(key, "too_long");
            return None;
        }
        Some(v.clone())
    }
    pub(crate) fn need(&mut self, key: &'static str, max: usize) -> String {
        if !self.cells.contains_key(key) {
            self.wrong(key, "empty");
        }
        self.get(key, max).unwrap_or_default()
    }
    pub(crate) fn parse<T>(
        &mut self,
        key: &'static str,
        f: impl Fn(&str) -> Option<T>,
    ) -> Option<T> {
        let parsed = f(self.cells.get(key)?);
        if parsed.is_none() {
            self.wrong(key, "not_understood");
        }
        parsed
    }
    fn id(&mut self) -> String {
        if !self.cells.contains_key("id") {
            self.wrong("id", "empty");
            return String::new();
        }
        self.parse("id", clean_id).unwrap_or_default()
    }
    fn password(&mut self, key: &'static str) -> FirstPassword {
        match self.cells.get(key) {
            None => FirstPassword::random(),
            Some(p) if (6..=64).contains(&p.chars().count()) => FirstPassword::typed(p.clone()),
            Some(_) => {
                self.wrong(key, "password_length");
                FirstPassword::random()
            }
        }
    }
}

async fn file_of(mut form: Multipart) -> Res<Vec<u8>> {
    while let Some(f) = form.next_field().await.map_err(|_| bad("file_too_big"))? {
        if f.name() == Some("file") {
            return Ok(f.bytes().await.map_err(|_| bad("file_too_big"))?.into());
        }
    }
    Err(bad("no_file"))
}

/// The uploaded sheet. Read without a database connection, off the threads that answer requests, and
/// one file at a time: each takes much memory and a core.
async fn sheet_of(
    a: Auth,
    app: &App,
    form: Multipart,
    known: &'static [Column],
) -> Res<(Auth, Sheet)> {
    let file = file_of(form).await?;
    let work = async {
        static ONE: Semaphore = Semaphore::const_new(1);
        let turn = ONE.acquire().await.map_err(internal)?;
        // The turn goes with the thread, which goes on when the caller hangs up
        let reading = tokio::task::spawn_blocking(move || {
            let _turn = turn;
            read(file, known)
        });
        reading.await.map_err(internal)?
    };
    a.away(app, work).await
}

fn result(sheet: &Sheet, mut errors: Vec<RowError>) -> ImportResult {
    errors.sort_by_key(|e| e.row);
    let hidden = |c: &Column| c.key.ends_with("password");
    let shown: Vec<_> = sheet.columns.iter().filter(|c| !hidden(c)).collect();
    let mut sample = vec![shown.iter().map(|c| c.title.to_string()).collect()];
    sample.extend(sheet.rows.iter().take(5).map(|(_, cells)| {
        shown
            .iter()
            .map(|c| cells.get(c.key).cloned().unwrap_or_default())
            .collect()
    }));
    let error_count = errors.len();
    errors.truncate(200);
    ImportResult {
        rows: sheet.rows.len(),
        saved: false,
        errors,
        error_count,
        new_classes: vec![],
        new_parents: 0,
        sample,
        logins_xlsx: None,
    }
}

// ── Students ────────────────────────────────────────────────────────────────

pub(crate) struct NewStudent {
    pub(crate) row: usize,
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) name_hi: Option<String>,
    pub(crate) class: String,
    pub(crate) section: String,
    pub(crate) roll: Option<u16>,
    pub(crate) dob: Option<NaiveDate>,
    pub(crate) gender: Option<&'static str>,
    pub(crate) blood: Option<String>,
    pub(crate) address: Option<String>,
    pub(crate) parent: String,
    pub(crate) relation: &'static str,
    pub(crate) phone: Option<String>,
    pub(crate) srn: Option<String>,
    pub(crate) ppp: Option<String>,
    pub(crate) pen: Option<String>,
    pub(crate) apaar: Option<String>,
    pub(crate) parent_password: FirstPassword,
}

pub(crate) fn relation_of(v: &str) -> Option<&'static str> {
    match plain(v).as_str() {
        "mother" | "माता" | "माँ" => Some("MOTHER"),
        "father" | "पिता" => Some("FATHER"),
        "guardian" | "अभिभावक" => Some("GUARDIAN"),
        _ => None,
    }
}

fn check_students(sheet: &Sheet) -> (Vec<NewStudent>, Vec<RowError>) {
    let mut errors = vec![];
    let mut students = vec![];
    let (mut ids, mut rolls, mut srns) = (HashSet::new(), HashSet::new(), HashSet::new());
    for (number, cells) in &sheet.rows {
        let mut r = Row {
            number: *number,
            cells,
            columns: STUDENT_COLUMNS,
            errors: &mut errors,
        };
        let s = NewStudent {
            row: *number,
            id: r.id(),
            name: r.need("name", 100),
            name_hi: r.get("name_hi", 100),
            class: bare_class(&r.need("class", 40)),
            section: r.get("section", 20).unwrap_or("A".into()).to_uppercase(),
            roll: r.parse("roll", |v| v.parse().ok().filter(|n| *n > 0)),
            dob: r.parse("dob", clean_date),
            gender: r.parse("gender", |v| match plain(v).as_str() {
                "f" | "female" | "girl" | "महिला" | "लड़की" => Some("FEMALE"),
                "m" | "male" | "boy" | "पुरुष" | "लड़का" => Some("MALE"),
                "o" | "other" | "अन्य" => Some("OTHER"),
                _ => None,
            }),
            blood: r.get("blood", 5),
            address: r.get("address", 300),
            parent: r.need("parent", 100),
            relation: r.parse("relation", relation_of).unwrap_or("GUARDIAN"),
            phone: r.parse("phone", clean_phone),
            srn: r.get("srn", 30),
            ppp: r.get("ppp", 20),
            pen: r.get("pen", 20),
            apaar: r.get("apaar", 20),
            parent_password: r.password("parent_password"),
        };
        if !s.id.is_empty() && !ids.insert(s.id.clone()) {
            r.wrong("id", "twice_in_file");
        }
        if let Some(n) = s.roll
            && !rolls.insert((class_key(&s.class), s.section.clone(), n))
        {
            r.wrong("roll", "twice_in_file");
        }
        if let Some(n) = &s.srn
            && !srns.insert(n.to_lowercase())
        {
            r.wrong("srn", "twice_in_file");
        }
        students.push(s);
    }
    (students, errors)
}

/// Same phone and same name: the same parent, who gets one login for all their children. A phone alone
/// is not enough. Schools put the office number where one is missing, and that must never show one
/// family another family's child.
fn parent_key(name: &str, phone: &Option<String>) -> Option<(String, String)> {
    Some((plain(name), phone.clone()?))
}

async fn taken_logins(db: &SchoolDb, ids: Vec<String>) -> Res<HashSet<String>> {
    let mut taken = HashSet::new();
    for part in ids.chunks(1000) {
        let q = users::Entity::find().filter(users::Column::LoginId.is_in(part.to_vec()));
        taken.extend(
            db.all(q)
                .await?
                .into_iter()
                .map(|u| u.login_id.to_uppercase()),
        );
    }
    Ok(taken)
}

async fn login_ids(db: &SchoolDb, ids: Vec<String>) -> Res<HashMap<String, u64>> {
    let mut found = HashMap::new();
    for part in ids.chunks(1000) {
        let q = users::Entity::find().filter(users::Column::LoginId.is_in(part.to_vec()));
        found.extend(db.all(q).await?.into_iter().map(|u| (u.login_id, u.id)));
    }
    Ok(found)
}

pub(crate) struct NewLogin {
    pub(crate) login_id: String,
    pub(crate) name: String,
    pub(crate) phone: Option<String>,
    pub(crate) email: Option<String>,
    /// None for a student, who gets a code
    pub(crate) password: Option<FirstPassword>,
    pub(crate) roles: Vec<Role>,
}

impl NewLogin {
    /// To hand out. Only this once.
    pub(crate) fn password_text(&self) -> String {
        let password = self.password.as_ref();
        password.map_or(String::new(), |p| p.text.clone())
    }
}

async fn add_logins(db: &SchoolDb, logins: &[NewLogin]) -> Res<HashMap<String, u64>> {
    let passwords = logins.iter().filter_map(|l| l.password.clone()).collect();
    let mut hashes = crypto::hash_all(passwords).await?.into_iter();
    let rows = logins.iter().map(|l| users::ActiveModel {
        name: Set(l.name.clone()),
        login_id: Set(l.login_id.clone()),
        password_hash: Set(l.password.as_ref().and_then(|_| hashes.next())),
        must_change_password: Set(l.password.is_some()),
        phone: Set(l.phone.clone()),
        email: Set(l.email.clone()),
        is_active: Set(true),
        ..Default::default()
    });
    db.insert_many(rows.collect()).await?;
    let ids = login_ids(db, logins.iter().map(|l| l.login_id.clone()).collect()).await?;
    let roles = logins.iter().flat_map(|l| {
        l.roles.iter().map(|r| user_roles::ActiveModel {
            user_id: Set(ids[&l.login_id]),
            role: Set(*r),
            ..Default::default()
        })
    });
    db.insert_many(roles.collect()).await?;
    Ok(ids)
}

/// Rows that passed through every check, ready to save.
pub(crate) struct Students {
    pub(crate) new: Vec<NewStudent>,
    pub(crate) errors: Vec<RowError>,
    /// Class and section pairs that the school does not have yet.
    pub(crate) added: Vec<(String, String)>,
    /// The rows in `new` whose parent has no login yet.
    new_parents: Vec<usize>,
    /// Parents already in the school, by name and phone.
    parents: HashMap<(String, String), u64>,
    class_ids: HashMap<String, u64>,
    section_ids: HashMap<(u64, String), u64>,
}

impl Students {
    /// The column of a row that names a class or section the school does not have.
    pub(crate) fn unknown_class(&self, s: &NewStudent) -> Option<&'static str> {
        if s.class.is_empty() || self.section_of(s).is_some() {
            return None;
        }
        let has_class = self.class_ids.contains_key(&class_key(&s.class));
        Some(if has_class { "section" } else { "class" })
    }
    /// Class and section ID of a row, when the school has them.
    pub(crate) fn section_of(&self, s: &NewStudent) -> Option<(u64, u64)> {
        let class = *self.class_ids.get(&class_key(&s.class))?;
        Some((class, *self.section_ids.get(&(class, s.section.clone()))?))
    }
    /// For those who may not change the classes: a new one is a mistake in its row.
    fn refuse_new_classes(&mut self) {
        let unknown = self.new.iter().filter_map(|s| {
            let key = self.unknown_class(s)?;
            let value = if key == "class" { &s.class } else { &s.section };
            Some(RowError {
                row: s.row,
                column: STUDENT_COLUMNS.iter().find(|c| c.key == key)?.title,
                code: "not_found",
                value: value.clone(),
            })
        });
        let unknown: Vec<_> = unknown.collect();
        self.errors.extend(unknown);
        self.added.clear();
    }
}

/// Every rule for a student, for the Excel file and for one typed by hand.
/// `editing`: the student being changed, whose own ID, roll number and SRN are no clash.
pub(crate) async fn check_against_school(
    db: &SchoolDb,
    year: u64,
    sheet: &Sheet,
    editing: Option<u64>,
) -> Res<Students> {
    let (new, mut errors) = check_students(sheet);
    let mut wrong = |row: usize, key: &str, code: &'static str, value: &str| {
        let column = STUDENT_COLUMNS.iter().find(|c| c.key == key);
        errors.push(RowError {
            row,
            column: column.map_or("", |c| c.title),
            code,
            value: value.into(),
        });
    };

    // Parents already in the school, by name and phone
    let mut parents: HashMap<(String, String), u64> = HashMap::new();
    let phones: HashSet<String> = new.iter().filter_map(|s| s.phone.clone()).collect();
    for part in phones.into_iter().collect::<Vec<_>>().chunks(1000) {
        let q = guardians::Entity::find()
            .filter(guardians::Column::Phone.is_in(part.to_vec()))
            .filter(guardians::Column::UserId.is_not_null());
        for g in db.all(q).await? {
            if let Some(key) = parent_key(&g.name, &g.phone) {
                parents.insert(key, g.id);
            }
        }
    }
    let mut first_child: HashMap<(String, String), String> = HashMap::new();
    let mut new_parents: Vec<usize> = vec![];
    for (i, s) in new.iter().enumerate() {
        let key = parent_key(&s.parent, &s.phone);
        if key
            .as_ref()
            .is_some_and(|k| parents.contains_key(k) || first_child.contains_key(k))
        {
            continue;
        }
        if let Some(k) = key {
            first_child.insert(k, s.id.clone());
        }
        new_parents.push(i);
    }

    let wanted = new.iter().map(|s| s.id.clone());
    let wanted = wanted.chain(new_parents.iter().map(|i| format!("P{}", new[*i].id)));
    let taken = taken_logins(db, wanted.collect()).await?;
    let own: HashSet<&String> = new.iter().map(|s| &s.id).collect();
    // A student who is being edited has these already
    for s in new.iter().filter(|_| editing.is_none()) {
        if taken.contains(&s.id) {
            wrong(s.row, "id", "already_exists", &s.id);
        }
    }
    for s in new_parents
        .iter()
        .map(|i| &new[*i])
        .filter(|_| editing.is_none())
    {
        let p = format!("P{}", s.id);
        // One message is enough when the student is already there
        if !taken.contains(&s.id) && (taken.contains(&p) || own.contains(&p)) {
            wrong(s.row, "id", "parent_id_taken", &p);
        }
    }

    let classes = db.all(classes::Entity::find()).await?;
    let sections = db.all(sections::Entity::find()).await?;
    let class_ids: HashMap<String, u64> =
        classes.iter().map(|c| (class_key(&c.name), c.id)).collect();
    let section_ids: HashMap<(u64, String), u64> = sections
        .iter()
        .map(|s| ((s.class_id, s.name.to_uppercase()), s.id))
        .collect();
    let mut rolls = HashSet::new();
    let enrolled = student_enrollments::Entity::find()
        .filter(student_enrollments::Column::AcademicYearId.eq(year));
    for e in db.all(enrolled).await? {
        if Some(e.student_id) == editing {
            continue;
        }
        rolls.insert((e.section_id, e.roll_no));
    }
    let srns = new.iter().filter_map(|s| s.srn.clone());
    let srns = students::Entity::find().filter(students::Column::Srn.is_in(srns));
    let srns: HashSet<String> = db
        .all(srns)
        .await?
        .into_iter()
        .filter(|s| Some(s.id) != editing)
        .filter_map(|s| Some(s.srn?.to_lowercase()))
        .collect();
    let mut added: Vec<(String, String)> = vec![];
    for s in &new {
        let section = class_ids
            .get(&class_key(&s.class))
            .and_then(|c| section_ids.get(&(*c, s.section.clone())));
        match section {
            Some(id) if s.roll.is_some() && rolls.contains(&(*id, s.roll)) => {
                wrong(
                    s.row,
                    "roll",
                    "already_exists",
                    &s.roll.unwrap_or(0).to_string(),
                );
            }
            Some(_) => {}
            None if s.class.is_empty() => {}
            None => {
                let same = |a: &(String, String)| {
                    class_key(&a.0) == class_key(&s.class) && a.1 == s.section
                };
                if !added.iter().any(same) {
                    added.push((s.class.clone(), s.section.clone()));
                }
            }
        }
        if s.srn
            .as_ref()
            .is_some_and(|n| srns.contains(&n.to_lowercase()))
        {
            wrong(
                s.row,
                "srn",
                "already_exists",
                s.srn.as_deref().unwrap_or(""),
            );
        }
    }
    added.sort_by_key(|(c, s)| (class_order(c), s.clone()));

    Ok(Students {
        new,
        errors,
        added,
        new_parents,
        parents,
        class_ids,
        section_ids,
    })
}

/// What saving students has made.
pub(crate) struct SavedStudents {
    /// The new logins' user IDs, by login ID
    pub(crate) users: HashMap<String, u64>,
    /// By student ID
    pub(crate) codes: HashMap<String, Code>,
}

/// Saves rows without errors: classes, logins, students with their codes, parents.
pub(crate) async fn save_students(
    a: &Auth,
    key: &[u8; 32],
    year: u64,
    checked: &Students,
) -> Res<SavedStudents> {
    let db = &a.db;
    let Students { new, added, .. } = checked;
    let new_parents: Vec<&NewStudent> = checked.new_parents.iter().map(|i| &new[*i]).collect();
    let (mut parents, mut class_ids, mut section_ids) = (
        checked.parents.clone(),
        checked.class_ids.clone(),
        checked.section_ids.clone(),
    );

    // A parent whose login was stopped when the last child left gets it back with a new child
    let known: Vec<u64> = new
        .iter()
        .filter_map(|s| parents.get(&parent_key(&s.parent, &s.phone)?).copied())
        .collect();
    let q = guardians::Entity::find().filter(guardians::Column::Id.is_in(known));
    let known: Vec<u64> = db
        .all(q)
        .await?
        .into_iter()
        .filter_map(|g| g.user_id)
        .collect();
    let back = lonely_parents(db, &known).await?;
    set_logins(db, &back.into_iter().collect::<Vec<_>>(), true).await?;

    for (class, section) in added {
        let class_id = match class_ids.get(&class_key(class)) {
            Some(id) => *id,
            None => {
                let id = db
                    .insert(classes::ActiveModel {
                        name: Set(class.clone()),
                        sort_order: Set(class_order(class)),
                        is_active: Set(true),
                        ..Default::default()
                    })
                    .await?;
                class_ids.insert(class_key(class), id);
                id
            }
        };
        let id = db
            .insert(sections::ActiveModel {
                class_id: Set(class_id),
                name: Set(section.clone()),
                is_active: Set(true),
                ..Default::default()
            })
            .await?;
        section_ids.insert((class_id, section.clone()), id);
    }

    let mut logins: Vec<NewLogin> = new
        .iter()
        .map(|s| NewLogin {
            login_id: s.id.clone(),
            name: s.name.clone(),
            phone: None,
            email: None,
            password: None,
            roles: vec![Role::Student],
        })
        .collect();
    logins.extend(new_parents.iter().map(|s| NewLogin {
        login_id: format!("P{}", s.id),
        name: s.parent.clone(),
        phone: s.phone.clone(),
        email: None,
        password: Some(s.parent_password.clone()),
        roles: vec![Role::Parent],
    }));
    let users = add_logins(db, &logins).await?;

    let rows = new.iter().map(|s| students::ActiveModel {
        user_id: Set(Some(users[&s.id])),
        admission_no: Set(s.id.clone()),
        name: Set(s.name.clone()),
        name_hi: Set(s.name_hi.clone()),
        date_of_birth: Set(s.dob),
        gender: Set(s.gender.map(String::from)),
        blood_group: Set(s.blood.clone()),
        address: Set(s.address.clone()),
        srn: Set(s.srn.clone()),
        ppp_family_id: Set(s.ppp.clone()),
        pen: Set(s.pen.clone()),
        apaar_id: Set(s.apaar.clone()),
        status: Set("ACTIVE".into()),
        ..Default::default()
    });
    db.insert_many(rows.collect()).await?;
    let rows = new_parents.iter().map(|s| guardians::ActiveModel {
        user_id: Set(Some(users[&format!("P{}", s.id)])),
        name: Set(s.parent.clone()),
        phone: Set(s.phone.clone()),
        ..Default::default()
    });
    db.insert_many(rows.collect()).await?;

    // Look the new rows up by their login, which is unique in the school
    let logins: Vec<u64> = users.values().copied().collect();
    let (mut student_of, mut guardian_of) = (HashMap::new(), HashMap::new());
    for part in logins.chunks(1000) {
        let q = students::Entity::find().filter(students::Column::UserId.is_in(part.to_vec()));
        student_of.extend(db.all(q).await?.into_iter().map(|s| (s.admission_no, s.id)));
        let q = guardians::Entity::find().filter(guardians::Column::UserId.is_in(part.to_vec()));
        for g in db.all(q).await? {
            if let Some(key) = parent_key(&g.name, &g.phone) {
                parents.insert(key, g.id);
            }
            guardian_of.insert(g.user_id, g.id);
        }
    }
    let ids: Vec<u64> = new.iter().map(|s| student_of[&s.id]).collect();
    let mut codes = codes::give(db, key, &ids, Some(a.user.id)).await?;
    let codes = student_of
        .iter()
        .filter_map(|(no, id)| Some((no.clone(), codes.remove(id)?)))
        .collect();
    let rows = new.iter().map(|s| {
        let class_id = class_ids[&class_key(&s.class)];
        student_enrollments::ActiveModel {
            student_id: Set(student_of[&s.id]),
            academic_year_id: Set(year),
            class_id: Set(class_id),
            section_id: Set(section_ids[&(class_id, s.section.clone())]),
            roll_no: Set(s.roll),
            ..Default::default()
        }
    });
    db.insert_many(rows.collect()).await?;
    let guardian = |s: &NewStudent| match users.get(&format!("P{}", s.id)) {
        Some(user) => guardian_of[&Some(*user)],
        None => parent_key(&s.parent, &s.phone).map_or(0, |k| parents[&k]),
    };
    let rows = new.iter().map(|s| student_guardians::ActiveModel {
        student_id: Set(student_of[&s.id]),
        guardian_id: Set(guardian(s)),
        relation: Set(s.relation.into()),
        is_primary: Set(true),
        ..Default::default()
    });
    db.insert_many(rows.collect()).await?;
    Ok(SavedStudents { users, codes })
}

/// Check or save an Excel file of students and parents
#[utoipa::path(post, path = "/imports/students", tag = "excel", params(ImportQuery),
    request_body(content = ImportForm, content_type = "multipart/form-data"),
    responses((status = 200, body = ImportResult), (status = 422, body = ApiError)))]
pub async fn import_students(
    State(app): State<App>,
    a: Auth,
    Query(q): Query<ImportQuery>,
    form: Multipart,
) -> Res<Json<ImportResult>> {
    let (a, sheet) = sheet_of(a, &app, form, STUDENT_COLUMNS).await?;
    let db = &a.db;
    // Saving holds the year, so that no new one starts between the checks and the rows
    let year = match q.save {
        true => locked_year(db).await?.id,
        false => current_year(db).await?.id,
    };
    let mut checked = check_against_school(db, year, &sheet, None).await?;
    if !a.rights.has(Permission::ChangeClasses) {
        checked.refuse_new_classes();
    }

    let mut out = result(&sheet, checked.errors.clone());
    out.new_classes = checked
        .added
        .iter()
        .map(|(c, s)| format!("{c}-{s}"))
        .collect();
    out.new_parents = checked.new_parents.len();
    if !q.save || out.error_count > 0 {
        return Ok(Json(out));
    }

    let SavedStudents { users, codes } = save_students(&a, &app.data_key, year, &checked).await?;
    let new = &checked.new;
    let after = json!({ "students": new.len(), "parents": checked.new_parents.len(), "new_classes": out.new_classes });
    db.audit(
        &a.actor,
        "students_imported",
        "student",
        None,
        None,
        Some(after),
    )
    .await?;

    let lines = new.iter().map(|s| {
        let own_parent = users.contains_key(&format!("P{}", s.id));
        vec![
            s.class.clone(),
            s.section.clone(),
            s.roll.map_or(String::new(), |r| r.to_string()),
            s.name.clone(),
            s.id.clone(),
            codes[&s.id].text().into(),
            s.parent.clone(),
            format!("P{}", s.id),
            match own_parent {
                true => s.parent_password.text.clone(),
                false => "Same password as brother or sister".into(),
            },
        ]
    });
    let head = [
        "Class",
        "Section",
        "Roll no",
        "Student name",
        "Student ID",
        "Student code",
        "Parent name",
        "Parent ID",
        "Parent password",
    ];
    out.logins_xlsx = Some(STANDARD.encode(write_sheet(&head, lines).map_err(internal)?));
    out.saved = true;
    a.db.commit().await?;
    Ok(Json(out))
}

// ── Staff ───────────────────────────────────────────────────────────────────

pub(crate) struct NewStaff {
    pub(crate) row: usize,
    pub(crate) login: NewLogin,
    pub(crate) qualification: Option<String>,
    pub(crate) joined: Option<NaiveDate>,
}

fn staff_roles(s: &str) -> Option<Vec<Role>> {
    let mut roles = s
        .split([',', '/', '+'])
        .map(|r| {
            Some(match plain(r).as_str() {
                "teacher" | "शिक्षक" | "अध्यापक" => Role::Teacher,
                "principal" | "प्रधानाचार्य" => Role::Principal,
                "accountant" | "लेखाकार" => Role::Accountant,
                "driver" | "चालक" | "ड्राइवर" => Role::Driver,
                "admin" | "schooladmin" | "एडमिन" => Role::SchoolAdmin,
                _ => return None,
            })
        })
        .collect::<Option<Vec<_>>>()?;
    roles.sort_by_key(|r| *r as u8);
    roles.dedup();
    Some(roles)
}

pub(crate) fn check_staff(sheet: &Sheet) -> (Vec<NewStaff>, Vec<RowError>) {
    let (mut errors, mut staff, mut ids) = (vec![], vec![], HashSet::new());
    for (number, cells) in &sheet.rows {
        let mut r = Row {
            number: *number,
            cells,
            columns: STAFF_COLUMNS,
            errors: &mut errors,
        };
        let login_id = r.id();
        if !login_id.is_empty() && !ids.insert(login_id.clone()) {
            r.wrong("id", "twice_in_file");
        }
        if !cells.contains_key("role") {
            r.wrong("role", "empty");
        }
        staff.push(NewStaff {
            row: *number,
            login: NewLogin {
                login_id,
                name: r.need("name", 100),
                phone: r.parse("phone", clean_phone),
                email: r.parse("email", |e| {
                    let ok = e.len() <= 190
                        && e.split_once('@')
                            .is_some_and(|(a, b)| !a.is_empty() && b.contains('.'))
                        && !e.contains(' ');
                    ok.then(|| e.to_lowercase())
                }),
                password: Some(r.password("password")),
                roles: r.parse("role", staff_roles).unwrap_or_default(),
            },
            qualification: r.get("qualification", 150),
            joined: r.parse("joined", clean_date),
        });
    }
    (staff, errors)
}

/// `check_staff`, that the IDs are free, and that nobody can get more rights than `by` has.
pub(crate) async fn check_staff_against_school(
    db: &SchoolDb,
    sheet: &Sheet,
    by: &Rights,
) -> Res<(Vec<NewStaff>, Vec<RowError>)> {
    let (new, mut errors) = check_staff(sheet);
    let taken = taken_logins(db, new.iter().map(|s| s.login.login_id.clone()).collect()).await?;
    for s in new.iter().filter(|s| taken.contains(&s.login.login_id)) {
        errors.push(RowError {
            row: s.row,
            column: STAFF_COLUMNS[0].title,
            code: "already_exists",
            value: s.login.login_id.clone(),
        });
    }
    let changes = Changes::load(db, &[]).await?;
    for ((number, cells), s) in sheet.rows.iter().zip(&new) {
        if !by.covers(&changes.most(None, &s.login.roles)) {
            let mut r = Row {
                number: *number,
                cells,
                columns: STAFF_COLUMNS,
                errors: &mut errors,
            };
            r.wrong("role", "more_rights_than_you");
        }
    }
    Ok((new, errors))
}

/// Saves rows without errors. Gives back the logins and their user IDs.
pub(crate) async fn save_staff(
    db: &SchoolDb,
    new: Vec<NewStaff>,
) -> Res<(Vec<NewLogin>, HashMap<String, u64>)> {
    let (logins, details): (Vec<_>, Vec<_>) = new
        .into_iter()
        .map(|s| (s.login, (s.qualification, s.joined)))
        .unzip();
    let users = add_logins(db, &logins).await?;
    let rows = logins
        .iter()
        .zip(details)
        .filter(|(l, _)| l.roles.contains(&Role::Teacher))
        .map(|(l, (qualification, joined_on))| teachers::ActiveModel {
            user_id: Set(users[&l.login_id]),
            employee_no: Set(l.login_id.clone()),
            qualification: Set(qualification),
            joined_on: Set(joined_on),
            ..Default::default()
        });
    db.insert_many(rows.collect()).await?;
    Ok((logins, users))
}

/// Check or save an Excel file of teachers, office staff and drivers
#[utoipa::path(post, path = "/imports/staff", tag = "excel", params(ImportQuery),
    request_body(content = ImportForm, content_type = "multipart/form-data"),
    responses((status = 200, body = ImportResult), (status = 422, body = ApiError)))]
pub async fn import_staff(
    State(app): State<App>,
    a: Auth,
    Query(q): Query<ImportQuery>,
    form: Multipart,
) -> Res<Json<ImportResult>> {
    let (a, sheet) = sheet_of(a, &app, form, STAFF_COLUMNS).await?;
    let db = &a.db;
    let (new, errors) = check_staff_against_school(db, &sheet, &a.rights).await?;
    let mut out = result(&sheet, errors);
    if !q.save || out.error_count > 0 {
        return Ok(Json(out));
    }
    let (logins, _) = save_staff(db, new).await?;
    let after = json!({ "staff": logins.len() });
    db.audit(&a.actor, "staff_imported", "user", None, None, Some(after))
        .await?;
    let lines = logins
        .iter()
        .map(|l| vec![l.name.clone(), l.login_id.clone(), l.password_text()]);
    let file = write_sheet(&["Name", "Staff ID", "Password"], lines).map_err(internal)?;
    out.logins_xlsx = Some(STANDARD.encode(file));
    out.saved = true;
    a.db.commit().await?;
    Ok(Json(out))
}

// ── List of people for a notification ───────────────────────────────────────

#[derive(Serialize, ToSchema)]
pub struct Recipient {
    pub login_id: String,
    /// As the school knows this person, so that the sender can compare.
    pub name: String,
}

#[derive(Serialize, ToSchema)]
pub struct Recipients {
    pub rows: usize,
    pub errors: Vec<RowError>,
    pub error_count: usize,
    pub people: Vec<Recipient>,
}

/// Check an Excel list of IDs for a notification. Sends nothing.
#[utoipa::path(post, path = "/imports/recipients", tag = "excel",
    request_body(content = ImportForm, content_type = "multipart/form-data"),
    responses((status = 200, body = Recipients), (status = 422, body = ApiError)))]
pub async fn check_recipients(
    State(app): State<App>,
    a: Auth,
    form: Multipart,
) -> Res<Json<Recipients>> {
    let (a, sheet) = sheet_of(a, &app, form, LIST_COLUMNS).await?;
    if sheet.rows.len() > IDS_MAX {
        return Err(bad("too_many_rows"));
    }
    let (mut errors, mut people, mut seen) = (vec![], vec![], HashSet::new());
    for (number, cells) in &sheet.rows {
        let mut r = Row {
            number: *number,
            cells,
            columns: LIST_COLUMNS,
            errors: &mut errors,
        };
        let login_id = r.id();
        if login_id.is_empty() {
            continue; // `id` has noted why
        }
        if !seen.insert(login_id.clone()) {
            r.wrong("id", "twice_in_file");
            continue;
        }
        match find_login(&a.db, &login_id).await? {
            Some(u) if u.is_active => people.push(Recipient {
                login_id,
                name: u.name,
            }),
            Some(_) => r.wrong("id", "login_blocked"),
            None => r.wrong("id", "id_unknown"),
        }
    }
    Ok(Json(Recipients {
        rows: sheet.rows.len(),
        error_count: errors.len(),
        errors,
        people,
    }))
}

/// Empty Excel file for a list of people
#[utoipa::path(get, path = "/imports/recipients/template", tag = "excel",
    responses((status = 200, body = Vec<u8>, content_type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")))]
pub async fn list_template(_a: Auth) -> Res<impl IntoResponse> {
    template(LIST_COLUMNS, "notification-list")
}

// ── Writing sheets ──────────────────────────────────────────────────────────

fn write_sheet(
    head: &[&str],
    lines: impl Iterator<Item = Vec<String>>,
) -> Result<Vec<u8>, XlsxError> {
    let bold = Format::new()
        .set_bold()
        .set_font_color(Color::White)
        .set_background_color(Color::RGB(0xCC4A00));
    // Text, so Excel keeps 0012 and 9876543210 as they are
    let as_text = Format::new().set_num_format("@");
    let mut book = Workbook::new();
    let sheet = book.add_worksheet();
    sheet.set_freeze_panes(1, 0)?;
    for (c, title) in head.iter().enumerate() {
        sheet.set_column_width(c as u16, 20)?;
        sheet.set_column_format(c as u16, &as_text)?;
        sheet.write_string_with_format(0, c as u16, *title, &bold)?;
    }
    for (r, line) in lines.enumerate() {
        for (c, cell) in line.iter().enumerate() {
            sheet.write_string_with_format(r as u32 + 1, c as u16, cell, &as_text)?;
        }
    }
    book.save_to_buffer()
}

fn template(columns: &[Column], name: &str) -> Res<impl IntoResponse + use<>> {
    let head: Vec<&str> = columns.iter().map(|c| c.title).collect();
    let example = columns.iter().map(|c| c.example.to_string()).collect();
    let file = write_sheet(&head, std::iter::once(example)).map_err(internal)?;
    let headers = [
        (header::CONTENT_TYPE, XLSX.to_string()),
        (
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{name}.xlsx\""),
        ),
    ];
    Ok((headers, file))
}

/// Empty Excel file for students, with one example row
#[utoipa::path(get, path = "/imports/students/template", tag = "excel",
    responses((status = 200, body = Vec<u8>, content_type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")))]
pub async fn student_template(_a: Auth) -> Res<impl IntoResponse> {
    template(STUDENT_COLUMNS, "students")
}

/// Empty Excel file for staff, with one example row
#[utoipa::path(get, path = "/imports/staff/template", tag = "excel",
    responses((status = 200, body = Vec<u8>, content_type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")))]
pub async fn staff_template(_a: Auth) -> Res<impl IntoResponse> {
    template(STAFF_COLUMNS, "staff")
}

/// Builds a file in tests, with the same titles as the template.
pub fn student_file(rows: &[Vec<&str>]) -> Vec<u8> {
    test_file(STUDENT_COLUMNS, rows)
}
pub fn staff_file(rows: &[Vec<&str>]) -> Vec<u8> {
    test_file(STAFF_COLUMNS, rows)
}
pub fn list_file(rows: &[Vec<&str>]) -> Vec<u8> {
    test_file(LIST_COLUMNS, rows)
}
fn test_file(columns: &[Column], rows: &[Vec<&str>]) -> Vec<u8> {
    let head: Vec<&str> = columns.iter().map(|c| c.title).collect();
    let lines = rows
        .iter()
        .map(|r| r.iter().map(|c| String::from(*c)).collect());
    write_sheet(&head, lines).expect("test sheet")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cells_are_read_the_way_people_type_them() {
        assert_eq!(clean_phone("+91 98765-43210").unwrap(), "9876543210");
        assert_eq!(clean_phone("09876543210").unwrap(), "9876543210");
        assert!(clean_phone("12345").is_none() && clean_phone("1234567890").is_none());
        assert_eq!(clean_id(" p1001 ").unwrap(), "P1001");
        assert!(clean_id("10 01").is_none() && clean_id("१००").is_none());
        let day = NaiveDate::from_ymd_opt(2015, 8, 14);
        assert_eq!(clean_date("14-08-2015"), day);
        assert_eq!(clean_date("2015-08-14"), day);
        assert!(clean_date("31/02/2015").is_none() && clean_date("14/08/2095").is_none());
        assert_eq!(text(&Data::Float(9876543210.0)), "9876543210");
        assert!(class_order("Nursery") < class_order("1"));
        assert!(class_order("Class 9") < class_order("10"));
        assert_eq!(class_order("VIII"), 8);
        for (typed, class) in [
            ("Class 5", "5"),
            ("CLASS-5", "5"),
            ("class5", "5"),
            ("कक्षा 5", "5"),
            ("Classic", "Classic"),
            ("Class", "Class"),
            ("Nursery", "Nursery"),
        ] {
            assert_eq!(bare_class(typed), class);
        }
        assert_eq!(
            staff_roles("Teacher, driver").unwrap(),
            [Role::Teacher, Role::Driver]
        );
        assert!(staff_roles("Parent").is_none());
    }

    /// A file that write_sheet cannot make: cells anywhere, of any kind.
    fn file_with(write: impl FnOnce(&mut rust_xlsxwriter::Worksheet)) -> Vec<u8> {
        let mut book = Workbook::new();
        let sheet = book.add_worksheet();
        for (c, title) in ["ID", "Name"].iter().enumerate() {
            sheet.write_string(0, c as u16, *title).unwrap();
        }
        write(sheet);
        book.save_to_buffer().unwrap()
    }

    fn refusal(file: Vec<u8>) -> &'static str {
        read(file, LIST_COLUMNS).err().unwrap().code
    }

    #[test]
    fn a_file_that_unpacks_huge_is_refused() {
        use std::io::Write;
        for (part, megabytes) in [("xl/worksheets/sheet1.xml", 31), ("XL/Styles.xml", 3)] {
            let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
            let deflated = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated);
            zip.start_file(part, deflated).unwrap();
            for _ in 0..megabytes {
                zip.write_all(&[0; 1024 * 1024]).unwrap();
            }
            let file = zip.finish().unwrap().into_inner();
            assert!(file.len() < 100_000);
            assert_eq!(refusal(file), "file_too_big", "{part}");
        }
    }

    #[test]
    fn only_the_cells_that_are_there_are_read() {
        // A grid up to this cell would have 17 billion places
        let far = file_with(|s| {
            s.write_string(1, 0, "1").unwrap();
            s.write_string(1_048_575, 16_383, "x").unwrap();
        });
        let sheet = read(far, LIST_COLUMNS).unwrap();
        assert_eq!(sheet.rows.len(), 1);
        assert_eq!(sheet.rows[0].0, 2);

        let many = file_with(|s| {
            for r in 1..=MAX_ROWS as u32 + 1 {
                s.write_number(r, 0, r).unwrap();
            }
        });
        assert_eq!(refusal(many), "too_many_rows");

        let long = "क".repeat(30_000);
        let long = file_with(|s| {
            s.write_string(1, 0, "1").unwrap();
            s.write_string(1, 1, &long).unwrap();
            s.write_string(2, 1, &long).unwrap();
        });
        let sheet = read(long, LIST_COLUMNS).unwrap();
        assert_eq!(sheet.rows.len(), 2);
        assert_eq!(sheet.rows[1].1["name"].chars().count(), MAX_CELL);
    }

    #[test]
    fn numbers_dates_and_gaps_are_read_as_before() {
        let file = file_with(|s| {
            let date = Format::new().set_num_format("dd/mm/yyyy");
            s.write_number(3, 0, 1001).unwrap();
            let day = rust_xlsxwriter::ExcelDateTime::from_ymd(2015, 8, 14).unwrap();
            s.write_datetime_with_format(3, 1, &day, &date).unwrap();
            // An empty row, a column nobody knows, and a row with nothing else
            s.write_string(5, 0, " T1 ").unwrap();
            s.write_string(5, 2, "ignored").unwrap();
            s.write_string(6, 2, "ignored").unwrap();
        });
        let sheet = read(file, LIST_COLUMNS).unwrap();
        let cell = |i: usize, key: &str| sheet.rows[i].1.get(key).map(String::as_str);
        assert_eq!(sheet.rows.len(), 2);
        assert_eq!((sheet.rows[0].0, sheet.rows[1].0), (4, 6));
        assert_eq!(cell(0, "id"), Some("1001"));
        assert_eq!(cell(0, "name"), Some("14/08/2015"));
        assert_eq!((cell(1, "id"), cell(1, "name")), (Some("T1"), None));
        assert_eq!(refusal(file_with(|_| {})), "empty_file");
        let no_id = |s: &mut rust_xlsxwriter::Worksheet| {
            s.write_string(0, 0, "Name").unwrap();
        };
        assert_eq!(refusal(file_with(no_id)), "columns_missing");
    }

    #[test]
    fn wrong_rows_are_named_with_their_excel_row() {
        let mut good = vec![""; STUDENT_COLUMNS.len()];
        (good[0], good[1], good[3], good[5], good[10]) = ("1", "Asha", "5", "1", "Sunita");
        let mut bad = good.clone();
        (bad[1], bad[12], bad[17]) = ("", "123", "abc");
        let sheet = read(student_file(&[good, bad]), STUDENT_COLUMNS).unwrap();
        let (_, errors) = check_students(&sheet);
        let found: Vec<_> = errors.iter().map(|e| (e.row, e.column, e.code)).collect();
        assert_eq!(
            found,
            [
                (3, "Student name", "empty"),
                (3, "Parent phone", "not_understood"),
                (3, "Parent password", "password_length"),
                (3, "Student ID", "twice_in_file"),
                (3, "Roll no", "twice_in_file"),
            ]
        );
        assert!(errors.iter().all(|e| e.value != "abc"));
        assert_eq!(
            read(vec![1, 2], STUDENT_COLUMNS).err().unwrap().code,
            "not_excel"
        );
    }
}
