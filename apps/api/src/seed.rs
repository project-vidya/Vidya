//! Two demo schools, so mixed-up data or branding is easy to see. Refused in production.

use crate::{
    codes::{self, Code},
    crypto,
    db::{Db, SchoolDb, SchoolId},
    error::Res,
    models::*,
    pay::PartKind,
    people::current_year,
    staff::is_staff,
    superadmin::{subscribe_to_all, today_in_india, year_of},
};
use chrono::{Datelike, NaiveDate};
use rust_decimal::Decimal;
use sea_orm::{sea_query::Expr, *};

/// Demo password of every seeded login but the students, also in the README.
pub const PASSWORD: &str = "Demo-School-1";
/// The two schools have the same IDs on purpose, so that the wrong school is easy to see. Student ID,
/// and the code at ABC01 and XYZ01.
const CODES: [(&str, [&str; 2]); 3] = [
    ("1001", ["AAAA2222", "DDDD5555"]),
    ("1002", ["BBBB3333", "EEEE6666"]),
    ("1003", ["CCCC4444", "FFFF7777"]),
];
/// Staff or parent ID, and the number to log in with at both. Real ones are made at random.
const NUMBERS: [(&str, [&str; 2]); 8] = [
    ("ADMIN1", ["100001", "200001"]),
    ("PRIN1", ["100002", "200002"]),
    ("ACC1", ["100003", "200003"]),
    ("T1", ["100004", "200004"]),
    ("D1", ["100005", "200005"]),
    ("H1", ["100006", "200006"]),
    ("P1001", ["100007", "200007"]),
    ("P1001-2", ["100008", "200008"]),
];
const SCHOOLS: [&str; 2] = ["ABC01", "XYZ01"];
/// What the demo classes have: name and Hindi name
const SUBJECTS: [(&str, &str); 4] = [
    ("English", "अंग्रेज़ी"),
    ("Environmental Studies", "पर्यावरण अध्ययन"),
    ("Hindi", "हिंदी"),
    ("Maths", "गणित"),
];

fn of(all: &[(&str, [&'static str; 2])], school: &str, id: &str) -> Option<&'static str> {
    let place = SCHOOLS.iter().position(|s| *s == school)?;
    all.iter()
        .find(|(i, _)| *i == id)
        .map(|(_, both)| both[place])
}

/// The code of a demo student.
pub fn code(school: &str, student_id: &str) -> Option<&'static str> {
    of(&CODES, school, student_id)
}

/// What somebody else at a demo school logs in with.
pub fn number(school: &str, login_id: &str) -> Option<&'static str> {
    of(&NUMBERS, school, login_id)
}

pub const SUPER_EMAIL: &str = "owner@example.com";

pub async fn run(db: &Db, key: &[u8; 32]) -> Res<()> {
    if db.school_by_code("ABC01").await?.is_some() {
        tracing::info!("demo data is already there");
        return keep_up(db, key).await;
    }
    let hash = crypto::hash(PASSWORD.into()).await?;
    let p = db.platform().await?;
    p.insert(super_admins::ActiveModel {
        email: Set(SUPER_EMAIL.into()),
        name: Set("Platform Owner".into()),
        password_hash: Set(hash.clone()),
        is_active: Set(true),
        ..Default::default()
    })
    .await?;
    let mut ids = vec![];
    for (code, slug, name, name_hi, board, district) in [
        (
            "ABC01",
            "demo-abc",
            "ABC Public School",
            "एबीसी पब्लिक स्कूल",
            "HBSE",
            "Hisar",
        ),
        (
            "XYZ01",
            "demo-xyz",
            "XYZ Senior Secondary School",
            "एक्सवाईज़ेड सीनियर सेकेंडरी स्कूल",
            "CBSE",
            "Rohtak",
        ),
    ] {
        ids.push(
            p.insert(schools::ActiveModel {
                code: Set(code.into()),
                slug: Set(slug.into()),
                name: Set(name.into()),
                name_hi: Set(Some(name_hi.into())),
                board: Set(board.into()),
                district: Set(Some(district.into())),
                status: Set("ACTIVE".into()),
                ..Default::default()
            })
            .await?,
        );
    }
    for id in &ids {
        subscribe_to_all(&p, *id).await?;
    }
    p.commit().await?;
    school(db, key, (ids[0], "ABC01"), "#0A0C11", &hash).await?;
    school(db, key, (ids[1], "XYZ01"), "#08704E", &hash).await
}

/// Demo data from before the logins had numbers and codes of eight signs: `migrate` gave its people
/// others, and now they get those of the README. One from before classes had subjects gets them.
/// Changes nothing the second time.
async fn keep_up(db: &Db, key: &[u8; 32]) -> Res<()> {
    for school in SCHOOLS {
        let Some(id) = db.school_by_code(school).await?.map(|s| s.id) else {
            continue;
        };
        let db = db.school(SchoolId::trusted(id)).await?;
        for (login, _) in NUMBERS {
            let to = number(school, login).expect("listed above");
            if !db.numbers_taken(&[to.into()]).await?.is_empty() {
                continue;
            }
            let q = users::Entity::update_many()
                .col_expr(users::Column::LoginNumber, Expr::value(to))
                .filter(users::Column::LoginId.eq(login));
            db.update(q).await?;
        }
        for (student_id, _) in CODES {
            let to = code(school, student_id).and_then(Code::typed);
            let to = to.expect("listed above");
            let q = students::Entity::find().filter(students::Column::AdmissionNo.eq(student_id));
            let Some(student) = db.one(q).await? else {
                continue;
            };
            // Also when it was replaced since
            if !db.codes_taken(&[to.hash(key)]).await?.is_empty() {
                continue;
            }
            codes::replace(&db, &[student.id]).await?;
            codes::give_from(&db, key, &[student.id], None, || to.clone()).await?;
        }
        give_subjects(&db, current_year(&db).await?.id).await?;
        db.commit().await?;
    }
    Ok(())
}

/// Gives every class of a demo school its subjects in this year. Nothing where the school has a
/// subject already: then somebody has set them up.
async fn give_subjects(db: &SchoolDb, year: u64) -> Res<()> {
    if db.one(subjects::Entity::find()).await?.is_some() {
        return Ok(());
    }
    let classes = db.all(classes::Entity::find()).await?;
    for (name, name_hi) in SUBJECTS {
        let subject = db
            .insert(subjects::ActiveModel {
                name: Set(name.into()),
                name_hi: Set(Some(name_hi.into())),
                ..Default::default()
            })
            .await?;
        let rows = classes.iter().map(|c| class_subjects::ActiveModel {
            academic_year_id: Set(year),
            class_id: Set(c.id),
            subject_id: Set(subject),
            optional: Set(false),
            ..Default::default()
        });
        db.insert_many(rows.collect()).await?;
    }
    Ok(())
}

async fn school(
    db: &Db,
    key: &[u8; 32],
    (id, school_code): (u64, &str),
    color: &str,
    hash: &str,
) -> Res<()> {
    let tag = &school_code[..3];
    let db = db.school(SchoolId::trusted(id)).await?;
    db.insert(school_branding::ActiveModel {
        app_name: Set(format!("{tag} School")),
        primary_color: Set(color.into()),
        secondary_color: Set("#000000".into()),
        phone: Set(Some("01662-000000".into())),
        ..Default::default()
    })
    .await?;
    crate::look::save_logo(&db, Some(include_bytes!("../demo/logo.png").to_vec())).await?;
    let (name, starts_on, ends_on) = year_of(today_in_india()).expect("a valid date");
    let year = db
        .insert(academic_years::ActiveModel {
            name: Set(name),
            starts_on: Set(starts_on),
            ends_on: Set(ends_on),
            is_current: Set(true),
            ..Default::default()
        })
        .await?;

    // Few of them, so that attendance can be tried on most days
    for (day, month, kind, title, title_hi) in [
        (26, 1, EntryKind::Holiday, "Republic Day", "गणतंत्र दिवस"),
        (
            15,
            8,
            EntryKind::Holiday,
            "Independence Day",
            "स्वतंत्रता दिवस",
        ),
        (2, 10, EntryKind::Holiday, "Gandhi Jayanti", "गांधी जयंती"),
        (14, 11, EntryKind::Event, "Sports day", "खेल दिवस"),
    ] {
        let on = [starts_on, ends_on].map(|d| NaiveDate::from_ymd_opt(d.year(), month, day));
        let on = on.into_iter().flatten();
        for on in on.filter(|d| (starts_on..=ends_on).contains(d)) {
            db.insert(calendar_entries::ActiveModel {
                kind: Set(kind),
                title: Set(title.into()),
                title_hi: Set(Some(title_hi.into())),
                from_date: Set(on),
                to_date: Set(on),
                ..Default::default()
            })
            .await?;
        }
    }

    let user = async |login: &str, name: &str, roles: &[Role]| -> Res<u64> {
        let id = db
            .insert(users::ActiveModel {
                login_id: Set(login.into()),
                login_number: Set(number(school_code, login).map(String::from)),
                name: Set(format!("{name} ({tag})")),
                phone: Set(Some("01662-000000".into())),
                password_hash: Set((roles != [Role::Student]).then(|| hash.into())),
                must_change_password: Set(false),
                is_active: Set(true),
                ..Default::default()
            })
            .await?;
        for r in roles {
            db.insert(user_roles::ActiveModel {
                user_id: Set(id),
                role: Set(*r),
                ..Default::default()
            })
            .await?;
        }
        if is_staff(roles) {
            db.insert(staff_members::ActiveModel {
                user_id: Set(id),
                job_title: Set((roles == [Role::OtherStaff]).then(|| "Peon".into())),
                ..Default::default()
            })
            .await?;
        }
        Ok(id)
    };
    let admin = user("ADMIN1", "Office Admin", &[Role::SchoolAdmin]).await?;
    let principal = user("PRIN1", "Principal", &[Role::Principal]).await?;
    let accountant = user("ACC1", "Accountant", &[Role::Accountant]).await?;
    let driver = user("D1", "Driver", &[Role::Driver]).await?;
    let helper = user("H1", "Helper", &[Role::OtherStaff]).await?;
    // A teacher whose own child studies here: one login, both roles
    let teacher = user("T1", "Kavita Rani", &[Role::Teacher, Role::Parent]).await?;
    db.insert(teachers::ActiveModel {
        user_id: Set(teacher),
        employee_no: Set("T1".into()),
        qualification: Set(Some("M.A., B.Ed.".into())),
        ..Default::default()
    })
    .await?;

    // Invented numbers, and nobody has asked for anything yet
    for (name, name_hi, days) in [
        ("Casual leave", "आकस्मिक अवकाश", Some(10)),
        ("Sick leave", "बीमारी की छुट्टी", Some(7)),
        ("Unpaid leave", "बिना वेतन की छुट्टी", None),
    ] {
        db.insert(leave_types::ActiveModel {
            name: Set(name.into()),
            name_hi: Set(Some(name_hi.into())),
            is_paid: Set(days.is_some()),
            days_per_year: Set(days.map(Decimal::from)),
            counts_days_off: Set(false),
            is_active: Set(true),
            ..Default::default()
        })
        .await?;
    }
    db.insert(payroll_settings::ActiveModel {
        pf: Set(true),
        esi: Set(false),
        pt: Set(serde_json::json!([])),
        ..Default::default()
    })
    .await?;
    // Basic pay and house rent, all invented
    for (who, basic, rent) in [
        (admin, 26_000, 8_000),
        (principal, 42_000, 14_000),
        (accountant, 20_000, 6_000),
        (driver, 13_000, 0),
        (helper, 11_000, 0),
        (teacher, 18_000, 6_000),
    ] {
        let id = db
            .insert(salaries::ActiveModel {
                user_id: Set(who),
                from_month: Set(NaiveDate::from_ymd_opt(2026, 10, 1).expect("a valid date")),
                created_by: Set(admin),
                ..Default::default()
            })
            .await?;
        let parts = [
            ("Basic pay", PartKind::Basic, basic),
            ("House rent", PartKind::Hra, rent),
        ];
        let rows = (0..).zip(parts).filter(|(_, (.., monthly))| *monthly > 0);
        let rows = rows.map(
            |(position, (name, kind, monthly))| salary_parts::ActiveModel {
                salary_id: Set(id),
                position: Set(position),
                name: Set(name.into()),
                kind: Set(kind),
                monthly: Set(monthly.into()),
                ..Default::default()
            },
        );
        db.insert_many(rows.collect()).await?;
    }

    let class = db
        .insert(classes::ActiveModel {
            name: Set("5".into()),
            sort_order: Set(5),
            is_active: Set(true),
            ..Default::default()
        })
        .await?;
    let section = db
        .insert(sections::ActiveModel {
            class_id: Set(class),
            name: Set("A".into()),
            is_active: Set(true),
            ..Default::default()
        })
        .await?;
    let guardian = async |user: u64, name: &str, phone: &str| {
        db.insert(guardians::ActiveModel {
            user_id: Set(Some(user)),
            name: Set(format!("{name} ({tag})")),
            phone: Set(Some(phone.into())),
            ..Default::default()
        })
        .await
    };
    // The same phone in both schools on purpose: they must stay two different people
    let parent = user("P1001", "Sunita Devi", &[Role::Parent]).await?;
    let parent = guardian(parent, "Sunita Devi", "9000000001").await?;
    // Father and mother with a login each. He sees one of her two children
    let father = user("P1001-2", "Ramesh Kumar", &[Role::Parent]).await?;
    let father = guardian(father, "Ramesh Kumar", "9000000003").await?;
    let kavita = guardian(teacher, "Kavita Rani", "9000000002").await?;
    for (no, name, name_hi, who) in [
        ("1001", "Asha Kumari", "आशा कुमारी", parent),
        ("1002", "Aman Kumar", "अमन कुमार", parent),
        ("1003", "Riya", "रिया", kavita),
    ] {
        let login = user(no, name, &[Role::Student]).await?;
        let student = db
            .insert(students::ActiveModel {
                user_id: Set(Some(login)),
                admission_no: Set(no.into()),
                name: Set(format!("{name} ({tag})")),
                name_hi: Set(Some(name_hi.into())),
                status: Set("ACTIVE".into()),
                ..Default::default()
            })
            .await?;
        db.insert(student_enrollments::ActiveModel {
            student_id: Set(student),
            academic_year_id: Set(year),
            class_id: Set(class),
            section_id: Set(section),
            roll_no: Set(no.parse::<u16>().ok().map(|n| n - 1000)),
            ..Default::default()
        })
        .await?;
        let mut parents = vec![(who, "MOTHER", true)];
        if no == "1001" {
            parents.push((father, "FATHER", false));
        }
        for (guardian, relation, first) in parents {
            db.insert(student_guardians::ActiveModel {
                student_id: Set(student),
                guardian_id: Set(guardian),
                relation: Set(relation.into()),
                is_primary: Set(first),
                ..Default::default()
            })
            .await?;
        }
        let fixed = || {
            let code = code(school_code, no).and_then(Code::typed);
            code.expect("one code for each demo student")
        };
        codes::give_from(&db, key, &[student], None, fixed).await?;
    }
    give_subjects(&db, year).await?;
    Ok(db.commit().await?)
}
