//! PDFs, made on request with Typst and Noto Sans (Devanagari for Hindi), see `docs/FILES.md`.
//! Nothing is stored: a PDF is made again each time from what was published. The fonts are in the
//! program itself, so the server needs nothing installed.
//!
//! What a document shows reaches Typst only as data (`/data.json`), never as markup: a name such as
//! `#panic()` stays a name.

use crate::{error::*, report_cards::Card};
use rust_decimal::Decimal;
use serde::Serialize;
use std::sync::LazyLock;
use tokio::sync::Semaphore;
use typst::{
    Library, LibraryExt, World,
    diag::{FileError, FileResult},
    foundations::{Bytes, Datetime, Duration},
    syntax::{FileId, RootedPath, Source, VirtualPath, VirtualRoot},
    text::{Font, FontBook},
    utils::LazyHash,
};
use typst_layout::PagedDocument;

const FONTS: [&[u8]; 4] = [
    include_bytes!("../assets/fonts/NotoSans-Regular.ttf"),
    include_bytes!("../assets/fonts/NotoSans-Bold.ttf"),
    include_bytes!("../assets/fonts/NotoSansDevanagari-Regular.ttf"),
    include_bytes!("../assets/fonts/NotoSansDevanagari-Bold.ttf"),
];

const REPORT_CARD: &str = include_str!("../assets/report-card.typ");

struct Fonts {
    book: LazyHash<FontBook>,
    all: Vec<Font>,
}

static LOADED: LazyLock<Fonts> = LazyLock::new(|| {
    let all: Vec<Font> = FONTS
        .iter()
        .flat_map(|data| Font::iter(Bytes::new(*data)))
        .collect();
    Fonts {
        book: LazyHash::new(FontBook::from_fonts(&all)),
        all,
    }
});

static LIBRARY: LazyLock<LazyHash<Library>> = LazyLock::new(|| LazyHash::new(Library::default()));

fn file(path: &str) -> FileId {
    let vpath = VirtualPath::new(path).expect("a plain path");
    RootedPath::new(VirtualRoot::Project, vpath).intern()
}

static MAIN: LazyLock<FileId> = LazyLock::new(|| file("/main.typ"));
static DATA: LazyLock<FileId> = LazyLock::new(|| file("/data.json"));
static LOGO: LazyLock<FileId> = LazyLock::new(|| file("/logo.png"));

/// One document: the template, its data and the logo. Nothing else can be read.
struct Document {
    main: Source,
    data: Bytes,
    logo: Option<Bytes>,
}

impl World for Document {
    fn library(&self) -> &LazyHash<Library> {
        &LIBRARY
    }
    fn book(&self) -> &LazyHash<FontBook> {
        &LOADED.book
    }
    fn main(&self) -> FileId {
        *MAIN
    }
    fn source(&self, id: FileId) -> FileResult<Source> {
        match id == *MAIN {
            true => Ok(self.main.clone()),
            false => Err(FileError::AccessDenied),
        }
    }
    fn file(&self, id: FileId) -> FileResult<Bytes> {
        match id {
            id if id == *DATA => Ok(self.data.clone()),
            id if id == *LOGO => self.logo.clone().ok_or(FileError::AccessDenied),
            _ => Err(FileError::AccessDenied),
        }
    }
    fn font(&self, index: usize) -> Option<Font> {
        LOADED.all.get(index).cloned()
    }
    // The template sets no date
    fn today(&self, _: Option<Duration>) -> Option<Datetime> {
        None
    }
}

/// Typst takes much memory and goes deep, so only two are made at a time, each on a thread of its own
/// with a big stack.
static WORKERS: Semaphore = Semaphore::const_new(2);

async fn made(document: Document) -> Res<Vec<u8>> {
    let turn = WORKERS.acquire().await.map_err(internal)?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    std::thread::Builder::new()
        .name("pdf".into())
        .stack_size(64 * 1024 * 1024)
        .spawn(move || {
            // Held until the work ends, also when the request is given up
            let _turn = turn;
            tx.send(compiled(&document)).ok();
        })
        .map_err(internal)?;
    rx.await.map_err(internal)?
}

fn compiled(document: &Document) -> Res<Vec<u8>> {
    let laid_out = typst::compile::<PagedDocument>(document).output;
    let pdf = laid_out.and_then(|d| typst_pdf::pdf(&d, &typst_pdf::PdfOptions::default()));
    // Typst remembers work for the next time. Keep only what is used often
    typst::comemo::evict(10);
    pdf.map_err(|errors| {
        // The names stay out of the log: only what Typst says went wrong
        let said: Vec<&str> = errors.iter().map(|e| e.message.as_str()).collect();
        internal(format!("pdf: {}", said.join("; ")))
    })
}

// ── Texts ───────────────────────────────────────────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum Lang {
    En,
    Hi,
}

impl Lang {
    pub fn code(self) -> &'static str {
        match self {
            Lang::En => "en",
            Lang::Hi => "hi",
        }
    }

    pub fn of(code: &str) -> Option<Self> {
        match code {
            "en" => Some(Lang::En),
            "hi" => Some(Lang::Hi),
            _ => None,
        }
    }

    /// A text of `results` in `packages/shared/src/en.json` and `hi.json`. A test keeps them the same.
    fn text(self, key: &str) -> &'static str {
        let row = TEXTS.iter().find(|(k, ..)| *k == key);
        let (_, en, hi) = row.expect("a text of TEXTS");
        match self {
            Lang::En => en,
            Lang::Hi => hi,
        }
    }

    fn with(self, key: &str, values: &[(&str, &str)]) -> String {
        let mut text = self.text(key).to_string();
        for (name, value) in values {
            text = text.replace(&format!("{{{{{name}}}}}"), value);
        }
        text
    }

    /// The Hindi name where there is one.
    fn name(self, name: &str, name_hi: &Option<String>) -> String {
        match (self, name_hi.as_deref().map(str::trim)) {
            (Lang::Hi, Some(hi)) if !hi.is_empty() => hi.into(),
            _ => name.into(),
        }
    }
}

const TEXTS: &[(&str, &str, &str)] = &[
    ("title", "Report card", "रिपोर्ट कार्ड"),
    ("wholeYear", "Whole year", "पूरा वर्ष"),
    (
        "of",
        "Class {{label}}, {{year}}",
        "कक्षा {{label}}, {{year}}",
    ),
    ("admissionNo", "Admission no. {{n}}", "प्रवेश संख्या {{n}}"),
    ("roll", "Roll no. {{n}}", "रोल नं. {{n}}"),
    ("subject", "Subject", "विषय"),
    ("grade", "Grade", "ग्रेड"),
    (
        "total",
        "Total: {{marks}} of {{max}}, {{percent}}%",
        "कुल: {{max}} में से {{marks}}, {{percent}}%",
    ),
    (
        "yearPercent",
        "Whole year: {{percent}}%",
        "पूरा वर्ष: {{percent}}%",
    ),
    ("overallGrade", "Grade {{grade}}", "ग्रेड {{grade}}"),
    ("passed", "Result: passed", "परिणाम: उत्तीर्ण"),
    ("notPassed", "Result: not passed", "परिणाम: अनुत्तीर्ण"),
    ("remark", "Class teacher's remark", "कक्षा अध्यापक की टिप्पणी"),
    (
        "legend",
        "AB absent, EX excused: not counted.",
        "AB अनुपस्थित, EX छूट: गिना नहीं गया।",
    ),
    ("counts", "counts {{n}}%", "{{n}}% गिना जाता है"),
    (
        "signatures",
        "Class teacher · Principal · Parent",
        "कक्षा अध्यापक · प्रधानाचार्य · अभिभावक",
    ),
];

/// A number of marks as it is read: no zeros after the point, as `marksText` in `results.ts`.
fn marks(n: Decimal) -> String {
    n.normalize().to_string()
}

// ── The report card ─────────────────────────────────────────────────────────

#[derive(Serialize)]
struct Cell {
    main: String,
    /// The parts of a subject, in small letters under it
    small: String,
}

#[derive(Serialize)]
struct Printed {
    lang: &'static str,
    logo: bool,
    school: String,
    title: String,
    of: String,
    student: String,
    ids: String,
    head: Vec<String>,
    rows: Vec<Vec<Cell>>,
    total: String,
    legend: String,
    remark: String,
    signatures: String,
}

fn part_text(p: &crate::report_cards::CardPart) -> String {
    if p.absent {
        return "AB".into();
    }
    if p.excused {
        return "EX".into();
    }
    if let Some(g) = &p.grade {
        return g.clone();
    }
    p.marks.map(marks).unwrap_or_default()
}

/// As `subjectExamText` in `results.ts`.
fn subject_exam_text(e: &crate::report_cards::CardSubjectExam) -> String {
    if let (Some(m), Some(max)) = (e.marks, e.max_marks)
        && !max.is_zero()
    {
        return format!("{}/{}", marks(m), marks(max));
    }
    if let [one] = e.parts.as_slice() {
        return part_text(one);
    }
    match &e.grade {
        Some(g) => g.clone(),
        None if !e.parts.is_empty() => "EX".into(),
        None => String::new(),
    }
}

/// What the card says, in one language: the same as the panel's `ReportCard`.
fn printed(card: &Card, lang: Lang, logo: bool) -> Printed {
    use crate::report_cards::CardKind;
    let t = |key| lang.text(key).to_string();
    let exam = match card.kind {
        CardKind::Year => t("wholeYear"),
        CardKind::Exam => lang.name(&card.title, &card.title_hi),
    };
    let label = format!("{}-{}", card.class_name, card.section_name);
    let mut ids = lang.with("admissionNo", &[("n", &card.admission_no)]);
    if let Some(roll) = card.roll_no {
        ids = format!("{ids} · {}", lang.with("roll", &[("n", &roll.to_string())]));
    }
    let many = card.exams.len() > 1;
    let mut head = vec![t("subject")];
    for e in &card.exams {
        let name = lang.name(&e.name, &e.name_hi);
        head.push(match many {
            true => format!(
                "{name} ({})",
                lang.with("counts", &[("n", &marks(e.weight))])
            ),
            false => name,
        });
    }
    if many {
        head.push("%".into());
    }
    head.push(t("grade"));
    let rows = card
        .subjects
        .iter()
        .map(|s| {
            let plain = |main: String| Cell {
                main,
                small: String::new(),
            };
            let mut row = vec![plain(lang.name(&s.subject, &s.subject_hi))];
            for e in &s.exams {
                let small = match e.parts.len() > 1 {
                    true => {
                        let each = e
                            .parts
                            .iter()
                            .map(|p| format!("{} {}", p.part, part_text(p)));
                        each.collect::<Vec<_>>().join(", ")
                    }
                    false => String::new(),
                };
                row.push(Cell {
                    main: subject_exam_text(e),
                    small,
                });
            }
            if many {
                row.push(plain(s.percent.map(marks).unwrap_or_default()));
            }
            row.push(plain(s.grade.clone().unwrap_or_default()));
            row
        })
        .collect();
    let mut total = match (card.total, card.max_total, card.percent) {
        (Some(got), Some(max), Some(percent)) => lang.with(
            "total",
            &[
                ("marks", &marks(got)),
                ("max", &marks(max)),
                ("percent", &marks(percent)),
            ],
        ),
        (_, _, Some(percent)) => lang.with("yearPercent", &[("percent", &marks(percent))]),
        _ => String::new(),
    };
    if let Some(g) = &card.grade {
        let grade = lang.with("overallGrade", &[("grade", g)]);
        total = [total, grade]
            .into_iter()
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(" · ");
    }
    let result = t(if card.passed { "passed" } else { "notPassed" });
    total = [total, result]
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" · ");
    Printed {
        lang: lang.code(),
        logo,
        school: lang.name(&card.school, &card.school_hi),
        title: format!("{} · {exam}", t("title")),
        of: lang.with("of", &[("label", &label), ("year", &card.year)]),
        student: lang.name(&card.student, &card.student_hi),
        ids,
        head,
        rows,
        total,
        legend: t("legend"),
        remark: match &card.remark {
            Some(r) => format!("{}: {r}", t("remark")),
            None => String::new(),
        },
        signatures: t("signatures"),
    }
}

/// A report card as a PDF. `logo`: the school's PNG from `school_logos`.
pub async fn report_card(card: &Card, lang: Lang, logo: Option<Vec<u8>>) -> Res<Vec<u8>> {
    let data = serde_json::to_vec(&printed(card, lang, logo.is_some())).map_err(internal)?;
    made(Document {
        main: Source::new(*MAIN, REPORT_CARD.into()),
        data: Bytes::new(data),
        logo: logo.map(Bytes::new),
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn texts_are_those_of_the_app() {
        let read = |lang: &str| {
            let path = format!(
                "{}/../../packages/shared/src/{lang}.json",
                env!("CARGO_MANIFEST_DIR")
            );
            let all: serde_json::Value =
                serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
            all["results"].clone()
        };
        let (en, hi) = (read("en"), read("hi"));
        for (key, our_en, our_hi) in TEXTS {
            assert_eq!(en[key], *our_en, "en {key}");
            assert_eq!(hi[key], *our_hi, "hi {key}");
        }
    }

    /// Every text a PDF says it shows: what its fonts map their letters to (`ToUnicode`).
    pub(crate) fn letters_of(pdf: &[u8]) -> String {
        use std::io::Read;
        let mut out = String::new();
        let mut rest = pdf;
        while let Some(at) = find(rest, b"stream") {
            let after = &rest[at + 6..];
            let start = after.iter().position(|b| *b == b'\n').map_or(0, |p| p + 1);
            let Some(end) = find(&after[start..], b"endstream") else {
                break;
            };
            let body = &after[start..start + end];
            let mut text = vec![];
            let opened = flate2::read::ZlibDecoder::new(body)
                .read_to_end(&mut text)
                .is_ok();
            let text = if opened { text } else { body.to_vec() };
            let text = String::from_utf8_lossy(&text);
            if text.contains("beginbfchar") || text.contains("beginbfrange") {
                for hex in text.split('<').filter_map(|p| p.split('>').next()) {
                    let units: Vec<u16> = (0..hex.len() / 4)
                        .filter_map(|i| u16::from_str_radix(hex.get(i * 4..i * 4 + 4)?, 16).ok())
                        .collect();
                    out.extend(char::decode_utf16(units).filter_map(Result::ok));
                }
            }
            rest = &after[start + end + 9..];
        }
        out
    }

    fn find(hay: &[u8], needle: &[u8]) -> Option<usize> {
        hay.windows(needle.len()).position(|w| w == needle)
    }

    #[tokio::test]
    async fn a_report_card_in_hindi_has_its_letters() {
        use crate::report_cards::*;
        use std::str::FromStr;
        let d = |s| Some(Decimal::from_str(s).unwrap());
        let part = CardPart {
            part: String::new(),
            max_marks: d("100"),
            marks: d("85"),
            ..Default::default()
        };
        let card = Card {
            kind: CardKind::Exam,
            school: "Model School".into(),
            school_hi: Some("मॉडल स्कूल".into()),
            year: "2026-27".into(),
            title: "Half-yearly".into(),
            title_hi: Some("अर्धवार्षिक".into()),
            student: "Aarav #panic() [x]".into(),
            student_hi: Some("आरव शर्मा".into()),
            admission_no: "1001".into(),
            roll_no: Some(4),
            class_name: "5".into(),
            section_name: "A".into(),
            exams: vec![CardExam {
                name: "Half-yearly".into(),
                name_hi: None,
                weight: Decimal::ONE_HUNDRED,
            }],
            subjects: vec![CardSubject {
                subject: "Hindi".into(),
                subject_hi: Some("हिंदी".into()),
                exams: vec![CardSubjectExam {
                    parts: vec![part],
                    marks: d("85"),
                    max_marks: d("100"),
                    grade: Some("A2".into()),
                }],
                percent: d("85"),
                grade: Some("A2".into()),
                passed: Some(true),
            }],
            total: d("85"),
            max_total: d("100"),
            percent: d("85"),
            grade: Some("A2".into()),
            passed: true,
            remark: Some("मेहनती".into()),
        };
        let hindi = report_card(&card, Lang::Hi, None).await.unwrap();
        assert!(hindi.starts_with(b"%PDF"));
        let letters = letters_of(&hindi);
        for word in ["आरव शर्मा", "हिंदी", "रिपोर्ट कार्ड", "मेहनती"]
        {
            for c in word.chars().filter(|c| !c.is_whitespace()) {
                assert!(letters.contains(c), "{c} of {word} is not in the PDF");
            }
        }
        // In English the names stay as written, also what looks like Typst
        let english = report_card(&card, Lang::En, None).await.unwrap();
        let letters = letters_of(&english);
        for c in "Aarav#panic()[x]Report card"
            .chars()
            .filter(|c| !c.is_whitespace())
        {
            assert!(letters.contains(c), "{c} is not in the PDF");
        }
        assert!(!letters.contains('आ'));
    }

    #[test]
    fn marks_are_read_without_zeros() {
        use std::str::FromStr;
        let d = |s| Decimal::from_str(s).unwrap();
        assert_eq!(marks(d("41.50")), "41.5");
        assert_eq!(marks(d("100.00")), "100");
        assert_eq!(marks(d("0")), "0");
    }
}
