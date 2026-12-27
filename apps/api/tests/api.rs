//! Runs against the demo schools ABC and XYZ in a real MySQL. Start it with `npm test`.

use axum::{
    Router,
    body::Body,
    extract::connect_info::MockConnectInfo,
    http::{Method, Request, StatusCode},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{collections::BTreeMap, net::SocketAddr, sync::Arc};
use tower::ServiceExt;
use vidya_api::{
    Settings,
    import::{list_file, student_file},
    openapi, router, seed,
};

/// One client address, so the guessing limits of one test do not reach another.
async fn app(ip: u8) -> Router {
    tracing_subscriber::fmt().with_test_writer().try_init().ok();
    let s = Settings::from_env().await.expect("run this with npm test");
    router(Arc::new(s)).layer(MockConnectInfo(SocketAddr::from(([10, 0, 0, ip], 1))))
}

struct Answer {
    status: StatusCode,
    body: Value,
    cookie: Option<String>,
}

async fn send(app: &Router, method: &str, path: &str, token: &str, body: Option<Value>) -> Answer {
    let mut r = Request::builder()
        .method(method)
        .uri(format!("/api/v1{path}"));
    if !token.is_empty() {
        r = r.header("authorization", format!("Bearer {token}"));
    }
    let r = match body {
        Some(b) => r
            .header("content-type", "application/json")
            .body(b.to_string().into()),
        None => r.body(Body::empty()),
    };
    raw(app, r.unwrap()).await
}

async fn raw(app: &Router, r: Request<Body>) -> Answer {
    let r = app.clone().oneshot(r).await.unwrap();
    let status = r.status();
    let cookie = r
        .headers()
        .get("set-cookie")
        .map(|c| c.to_str().unwrap().into());
    let bytes = axum::body::to_bytes(r.into_body(), 50_000_000)
        .await
        .unwrap();
    Answer {
        status,
        body: serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        cookie,
    }
}

async fn get(app: &Router, path: &str, token: &str) -> Value {
    let a = send(app, "GET", path, token, None).await;
    assert_eq!(a.status, 200, "GET {path}: {}", a.body);
    a.body
}

async fn try_login(app: &Router, school: &str, id: &str, password: &str) -> Answer {
    let b = json!({ "school_code": school, "login_id": id, "password": password });
    send(app, "POST", "/auth/login", "", Some(b)).await
}

async fn login(app: &Router, school: &str, id: &str) -> String {
    let a = try_login(app, school, id, seed::PASSWORD).await;
    assert_eq!(a.body["status"], "ok", "{school} {id}: {}", a.body);
    a.body["access_token"].as_str().unwrap().into()
}

async fn upload(app: &Router, path: &str, token: &str, file: &[u8]) -> Answer {
    send_file(app, "POST", path, token, file).await
}

async fn send_file(app: &Router, method: &str, path: &str, token: &str, file: &[u8]) -> Answer {
    let mut body =
        b"--x\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.xlsx\"\r\n\r\n"
            .to_vec();
    body.extend(file);
    body.extend(b"\r\n--x--\r\n");
    let r = Request::builder()
        .method(method)
        .uri(format!("/api/v1{path}"))
        .header("authorization", format!("Bearer {token}"))
        .header("content-type", "multipart/form-data; boundary=x")
        .body(body.into())
        .unwrap();
    raw(app, r).await
}

fn totp_now(secret: &str) -> String {
    let s = totp_rs::Secret::try_from_base32(secret).unwrap();
    let t = vidya_api::crypto::totp(s.as_bytes().to_vec(), "x", "x").unwrap();
    t.generate_current().to_string()
}

/// Student rows with the columns: ID, name, class, section, roll, parent, relation, phone.
fn students(rows: &[[&str; 8]]) -> Vec<u8> {
    let rows: Vec<Vec<&str>> = rows
        .iter()
        .map(
            |[id, name, class, section, roll, parent, relation, phone]| {
                let mut r = vec![""; 19];
                (r[0], r[1], r[3], r[4], r[5]) = (id, name, class, section, roll);
                (r[10], r[11], r[12]) = (parent, relation, phone);
                r
            },
        )
        .collect();
    student_file(&rows)
}

/// The password column of the sheet that saving returns, by login ID.
fn passwords(result: &Value) -> BTreeMap<String, String> {
    use calamine::{Reader, Xlsx};
    let file = STANDARD
        .decode(result["logins_xlsx"].as_str().unwrap())
        .unwrap();
    let mut book = Xlsx::new(std::io::Cursor::new(file)).unwrap();
    let sheet = book.worksheet_range_at(0).unwrap().unwrap();
    let cell = |r: &[calamine::Data], i: usize| r[i].to_string();
    sheet
        .rows()
        .skip(1)
        .flat_map(|r| [(cell(r, 4), cell(r, 5)), (cell(r, 7), cell(r, 8))])
        .collect()
}

const ROLES: [(&str, &str); 7] = [
    ("SCHOOL_ADMIN", "ADMIN1"),
    ("PRINCIPAL", "PRIN1"),
    ("ACCOUNTANT", "ACC1"),
    ("TEACHER", "T1"),
    ("DRIVER", "D1"),
    ("PARENT", "P1001"),
    ("STUDENT", "1001"),
];

#[tokio::test]
async fn every_role_can_log_in_at_both_schools() {
    let app = app(1).await;
    for school in ["ABC01", "XYZ01"] {
        for (role, id) in ROLES {
            let me = get(&app, "/me", &login(&app, school, id).await).await;
            assert!(me["roles"].as_array().unwrap().contains(&json!(role)));
            assert_eq!(me["school"]["code"], school);
            let tag = &school[..3];
            assert!(me["name"].as_str().unwrap().ends_with(&format!("({tag})")));
        }
    }
    // A parent sees their own children only, a student only themself
    let ids = async |id: &str| {
        let me = get(&app, "/me", &login(&app, "ABC01", id).await).await;
        let all = me["students"].as_array().unwrap().clone();
        all.iter()
            .map(|s| s["student_id"].as_str().unwrap().to_string())
            .collect::<Vec<_>>()
    };
    assert_eq!(ids("P1001").await, ["1001", "1002"]);
    assert_eq!(
        ids("p1002").await,
        ["1001", "1002"],
        "P + the second child opens the same login"
    );
    assert_eq!(ids("T1").await, ["1003"], "a teacher who is also a parent");
    assert_eq!(ids("1002").await, ["1002"]);
    assert!(ids("ADMIN1").await.is_empty());
}

/// Who may call what, written down a second time so that a slip in `lib.rs` shows up here.
/// `open` works without login, `super` only for the platform owner, otherwise the first letters of
/// the roles: Admin, pRincipal, aCcountant, Teacher, Driver, Parent, Student.
const RIGHTS: &[(&str, &str)] = &[
    ("GET /health", "open"),
    ("GET /schools/{code}/branding", "open"),
    ("GET /schools/{code}/logo", "open"),
    ("POST /auth/login", "open"),
    ("POST /auth/refresh", "open"),
    ("POST /auth/logout", "open"),
    ("POST /auth/forgot", "open"),
    ("POST /super/auth/login", "open"),
    ("POST /super/auth/refresh", "open"),
    ("POST /super/auth/logout", "super"),
    ("GET /super/schools", "super"),
    ("POST /super/schools", "super"),
    ("GET /super/schools/{id}/admins", "super"),
    (
        "POST /super/schools/{id}/admins/{user_id}/reset-password",
        "super",
    ),
    ("GET /super/audit-logs", "super"),
    ("GET /me", "ARCTDPS"),
    ("POST /auth/change-password", "ARCTDPS"),
    ("POST /auth/logout-all", "ARCTDPS"),
    ("POST /me/two-step/setup", "ARCTDPS"),
    ("PUT /me/two-step", "ARCTDPS"),
    ("GET /me/notifications", "ARCTDPS"),
    ("PUT /me/notifications/seen", "ARCTDPS"),
    ("GET /dashboard", "ARC"),
    ("GET /classes", "ARC"),
    ("GET /students", "ARC"),
    ("GET /staff", "ARC"),
    ("GET /audit-logs", "AR"),
    ("PUT /staff/{user_id}/roles", "A"),
    ("PUT /users/{user_id}/active", "A"),
    ("POST /users/reset-passwords", "A"),
    ("GET /password-requests", "A"),
    ("GET /notifications", "A"),
    ("POST /notifications", "A"),
    ("GET /imports/students/template", "A"),
    ("GET /imports/staff/template", "A"),
    ("POST /imports/students", "A"),
    ("POST /imports/staff", "A"),
    ("GET /imports/recipients/template", "A"),
    ("POST /imports/recipients", "A"),
    ("GET /bus-trips", "ARC"),
    ("POST /bus-trips", "A"),
    ("PUT /bus-trips/{id}", "A"),
    ("GET /me/bus-trips", "ARCTDPS"),
    ("POST /me/bus-trips/{id}/start", "D"),
    ("POST /me/bus-trips/{id}/stop", "D"),
    ("POST /me/bus-trips/{id}/place", "D"),
    ("GET /years", "ARC"),
    ("POST /years", "A"),
    ("POST /years/{id}/start", "A"),
    ("POST /classes", "A"),
    ("PUT /classes/{id}", "A"),
    ("DELETE /classes/{id}", "A"),
    ("POST /classes/{id}/sections", "A"),
    ("PUT /sections/{id}", "A"),
    ("DELETE /sections/{id}", "A"),
    ("GET /subjects", "ARC"),
    ("POST /subjects", "A"),
    ("PUT /subjects/{id}", "A"),
    ("DELETE /subjects/{id}", "A"),
    ("GET /sections/{id}/teachers", "ARC"),
    ("PUT /sections/{id}/teachers", "A"),
    ("GET /sections/{id}/move-up", "ARC"),
    ("PUT /sections/{id}/move-up", "A"),
    ("POST /students", "A"),
    ("GET /students/{id}", "ARC"),
    ("PUT /students/{id}", "A"),
    ("PUT /students/{id}/status", "A"),
    ("POST /staff", "A"),
    ("GET /staff/{user_id}", "ARC"),
    ("PUT /staff/{user_id}", "A"),
    // Whose photo: decided in the handler, see `pictures_are_small_private_and_replaced`
    ("GET /students/{id}/photo", "ARCTDPS"),
    ("PUT /students/{id}/photo", "A"),
    ("DELETE /students/{id}/photo", "A"),
    ("GET /staff/{user_id}/photo", "ARCTDPS"),
    ("PUT /staff/{user_id}/photo", "A"),
    ("DELETE /staff/{user_id}/photo", "A"),
    ("PUT /school/logo", "A"),
    ("DELETE /school/logo", "A"),
    ("PUT /school/contact", "A"),
];

#[tokio::test]
async fn every_route_refuses_the_wrong_role() {
    let doc = serde_json::to_value(openapi()).unwrap();
    let routes: Vec<String> = doc["paths"]
        .as_object()
        .unwrap()
        .iter()
        .flat_map(|(path, item)| {
            let path = path.strip_prefix("/api/v1").unwrap().to_string();
            let methods = item.as_object().unwrap().keys();
            methods
                .filter(|m| Method::from_bytes(m.to_uppercase().as_bytes()).is_ok())
                .filter(|m| ["get", "post", "put", "patch", "delete"].contains(&m.as_str()))
                .map(move |m| format!("{} {path}", m.to_uppercase()))
                .collect::<Vec<_>>()
        })
        .collect();
    let rights: BTreeMap<_, _> = RIGHTS.iter().copied().collect();
    for r in &routes {
        assert!(
            rights.contains_key(r.as_str()),
            "{r} is missing from RIGHTS"
        );
    }
    assert_eq!(
        routes.len(),
        rights.len(),
        "RIGHTS names a route that is gone"
    );

    let app = app(2).await;
    let mut tokens = vec![];
    for (role, id) in ROLES {
        tokens.push((role, login(&app, "XYZ01", id).await));
    }
    // Harmless bodies: user 0 does not exist, and an empty one is refused after the role check
    let body = |route: &str| match route {
        r if r.starts_with("GET") => None,
        r if r.ends_with("/roles") => Some(json!({ "roles": ["TEACHER"] })),
        r if r.ends_with("/active") => Some(json!({ "is_active": true })),
        r if r.ends_with("reset-passwords") => Some(json!({ "user_ids": [0] })),
        _ => Some(json!({})),
    };
    for (route, who) in RIGHTS {
        let (method, path) = route.split_once(' ').unwrap();
        let path = path
            .replace("{code}", "NONE")
            .replace("{id}", "0")
            .replace("{user_id}", "0");
        let nobody = send(&app, method, &path, "", body(route)).await.status;
        if *who == "open" {
            assert_ne!(nobody, 403, "{route}");
            continue;
        }
        assert_eq!(nobody, 401, "{route} without login");
        for (role, token) in &tokens {
            let letter = match *role {
                "PRINCIPAL" => 'R',
                "ACCOUNTANT" => 'C',
                "SCHOOL_ADMIN" => 'A',
                r => r.chars().next().unwrap(),
            };
            let may = who.contains(letter) && *who != "super"
                // The demo teacher is a parent too
                || (*role == "TEACHER" && who.contains('P') && *who != "super");
            if may && ["POST /auth/logout-all", "POST /me/two-step/setup"].contains(route) {
                continue; // tested on their own, they change the login used here
            }
            let s = send(&app, method, &path, token, body(route)).await.status;
            let refused = s == 403 || s == 401;
            assert_eq!(refused, !may, "{route} as {role}: {s}");
            assert_ne!(s, 500, "{route} as {role}");
        }
    }
}

#[tokio::test]
async fn abc_cannot_reach_xyz() {
    let app = app(3).await;
    let abc = login(&app, "ABC01", "ADMIN1").await;
    let xyz = login(&app, "XYZ01", "ADMIN1").await;
    let x_student = &get(&app, "/students?search=1001", &xyz).await["rows"][0];
    let x_staff = &get(&app, "/staff?search=PRIN1", &xyz).await["rows"][0];
    let x_class = &get(&app, "/classes", &xyz).await[0];
    let (student, staff) = (&x_student["user_id"], &x_staff["user_id"]);
    let parent = &x_student["parents"][0]["user_id"];
    assert!(student.is_u64() && staff.is_u64() && parent.is_u64());

    // Read: no list, search or filter returns a row of the other school
    let class = x_class["id"].as_u64().unwrap();
    let section = x_class["sections"][0]["id"].as_u64().unwrap();
    for path in [
        "/students",
        "/students?search=1001",
        "/students?search=XYZ",
        "/students?search=%25",
        "/staff",
        "/staff?search=XYZ",
        "/staff?role=TEACHER",
        "/classes",
        "/dashboard",
        "/password-requests",
        "/audit-logs",
        "/me",
    ] {
        let text = get(&app, path, &abc).await.to_string();
        assert!(!text.contains("(XYZ)"), "{path} shows XYZ: {text}");
    }
    for path in [
        format!("/students?class_id={class}"),
        format!("/students?section_id={section}"),
        "/students?search=XYZ".into(),
        "/staff?search=XYZ".into(),
    ] {
        assert_eq!(get(&app, &path, &abc).await["total"], 0, "{path}");
    }

    // Change: the other school's people do not exist here
    for id in [student, staff, parent] {
        let active = json!({ "is_active": false });
        let roles = json!({ "roles": ["DRIVER"] });
        let a = send(
            &app,
            "PUT",
            &format!("/users/{id}/active"),
            &abc,
            Some(active),
        )
        .await;
        assert_eq!(a.status, 404);
        let a = send(
            &app,
            "PUT",
            &format!("/staff/{id}/roles"),
            &abc,
            Some(roles),
        )
        .await;
        assert_eq!(a.status, 404);
        let ids = json!({ "user_ids": [id] });
        let a = send(&app, "POST", "/users/reset-passwords", &abc, Some(ids)).await;
        assert_eq!(
            (a.status, a.body["password"].is_null()),
            (StatusCode::NOT_FOUND, true)
        );
    }
    // One own and one foreign ID together: nothing happens to either
    let own = &get(&app, "/students?search=1003", &abc).await["rows"][0]["user_id"];
    let ids = json!({ "user_ids": [own, student] });
    let a = send(&app, "POST", "/users/reset-passwords", &abc, Some(ids)).await;
    assert_eq!(a.status, 404);
    login(&app, "ABC01", "1003").await;
    for id in ["1001", "PRIN1", "P1001"] {
        login(&app, "XYZ01", id).await; // still active, still the same password
    }

    // Naming the other school does not help
    let b = json!({ "is_active": false, "school_id": 2 });
    let a = send(&app, "PUT", &format!("/users/{own}/active"), &abc, Some(b)).await;
    assert_eq!(a.status, 422, "school_id in a body is refused");
    assert_eq!(
        send(&app, "GET", "/students?school_id=2", &abc, None)
            .await
            .status,
        400
    );
    let r = Request::get("/api/v1/students")
        .header("authorization", format!("Bearer {abc}"))
        .header("x-school-id", "2")
        .header("x-school-code", "XYZ01");
    let a = raw(&app, r.body(Body::empty()).unwrap()).await;
    assert!(!a.body.to_string().contains("(XYZ)"));

    // A token cannot be rewritten to another school
    let (head, rest) = abc.split_once('.').unwrap();
    let (_, sign) = rest.split_once('.').unwrap();
    let (_, x_rest) = xyz.split_once('.').unwrap();
    let forged = format!("{head}.{}.{sign}", x_rest.split_once('.').unwrap().0);
    assert_eq!(send(&app, "GET", "/me", &forged, None).await.status, 401);

    // Photos: the other school's people do not exist here
    let picture = png(100, 100);
    for path in [
        format!("/students/{}/photo", x_student["id"]),
        format!("/staff/{staff}/photo"),
    ] {
        let a = send_file(&app, "PUT", &path, &xyz, &picture).await;
        assert_eq!(a.status, 204, "{path}: {}", a.body);
        let a = send_file(&app, "PUT", &path, &abc, &picture).await;
        assert_eq!(a.status, 404, "PUT {path}");
        for method in ["GET", "DELETE"] {
            let a = send(&app, method, &path, &abc, None).await;
            assert_eq!(a.status, 404, "{method} {path}");
        }
        let teacher = login(&app, "ABC01", "T1").await;
        assert_eq!(send(&app, "GET", &path, &teacher, None).await.status, 404);
        assert_eq!(fetch(&app, &path, &xyz, "").await.status, 200);
        assert_eq!(send(&app, "DELETE", &path, &xyz, None).await.status, 204);
    }

    // The same password and ID open only the school whose code was typed
    let a = try_login(&app, "NOSUCH", "ADMIN1", seed::PASSWORD).await;
    assert_eq!(a.body["code"], "bad_login");

    // School set-up and typing by hand: the other school's IDs do not exist here
    let subject = ok(
        &app,
        "POST",
        "/subjects",
        &xyz,
        json!({ "name": "Punjabi (XYZ)" }),
    )
    .await;
    let subject = subject["id"].clone();
    let x_year = get(&app, "/years", &xyz).await[0]["id"].clone();
    let x_id = x_student["id"].clone();
    let guardian = get(&app, &format!("/students/{x_id}"), &xyz).await["parents"][0].clone();
    let teacher = get(&app, "/staff?search=T1", &xyz).await["rows"][0]["user_id"].clone();
    let before = [
        get(&app, "/classes", &xyz).await,
        get(&app, "/subjects", &xyz).await,
        get(&app, &format!("/students/{x_id}"), &xyz).await,
        get(&app, &format!("/staff/{staff}"), &xyz).await,
        get(&app, &format!("/sections/{section}/teachers"), &xyz).await,
    ];
    // ABC needs a next year before anybody can be moved up
    send(&app, "POST", "/years", &abc, None).await;
    let own_section = get(&app, "/classes", &abc).await[0]["sections"][0]["id"].clone();
    let own_student = get(&app, "/students?search=1001", &abc).await["rows"][0]["id"].clone();
    let change = json!({ "name": "Taken", "class": "5" });
    let nobody = json!({ "class_teacher": null, "subjects": [] });
    let moves = |id: &Value| json!({ "students": [{ "id": id, "outcome": "LEFT" }] });
    for (method, path, body) in [
        ("POST", format!("/years/{x_year}/start"), json!({})),
        ("PUT", format!("/classes/{class}"), json!({ "name": "9" })),
        ("DELETE", format!("/classes/{class}"), json!({})),
        (
            "POST",
            format!("/classes/{class}/sections"),
            json!({ "name": "Z" }),
        ),
        (
            "PUT",
            format!("/sections/{section}"),
            json!({ "name": "Z" }),
        ),
        ("DELETE", format!("/sections/{section}"), json!({})),
        (
            "PUT",
            format!("/subjects/{subject}"),
            json!({ "name": "Taken" }),
        ),
        ("DELETE", format!("/subjects/{subject}"), json!({})),
        ("GET", format!("/sections/{section}/teachers"), json!({})),
        ("PUT", format!("/sections/{section}/teachers"), nobody),
        (
            "PUT",
            format!("/sections/{own_section}/teachers"),
            json!({ "class_teacher": null, "subjects": [{ "subject_id": subject, "user_id": 0 }] }),
        ),
        ("GET", format!("/sections/{section}/move-up"), json!({})),
        ("PUT", format!("/sections/{section}/move-up"), moves(&x_id)),
        (
            "PUT",
            format!("/sections/{own_section}/move-up"),
            moves(&x_id),
        ),
        (
            "PUT",
            format!("/sections/{own_section}/move-up"),
            json!({ "students": [{ "id": own_student, "outcome": "REPEATED", "section_id": section }] }),
        ),
        ("GET", format!("/students/{x_id}"), json!({})),
        ("PUT", format!("/students/{x_id}"), change.clone()),
        (
            "PUT",
            format!("/students/{x_id}/status"),
            json!({ "status": "LEFT" }),
        ),
        (
            "PUT",
            format!("/students/{own_student}"),
            json!({ "name": "Asha", "class": "5", "parents": [{ "guardian_id": guardian["guardian_id"], "name": "Taken" }] }),
        ),
        ("GET", format!("/staff/{staff}"), json!({})),
        ("PUT", format!("/staff/{staff}"), json!({ "name": "Taken" })),
    ] {
        let body = (method != "GET").then_some(body);
        let a = send(&app, method, &path, &abc, body).await;
        // A teacher of another school is no teacher here
        let refused = a.status == 404 || a.body["code"] == "not_a_teacher";
        assert!(refused, "{method} {path}: {} {}", a.status, a.body);
    }
    let body = json!({ "class_teacher": teacher, "subjects": [] });
    let path = format!("/sections/{own_section}/teachers");
    let a = send(&app, "PUT", &path, &abc, Some(body)).await;
    assert_eq!(a.body["code"], "not_a_teacher");
    let after = [
        get(&app, "/classes", &xyz).await,
        get(&app, "/subjects", &xyz).await,
        get(&app, &format!("/students/{x_id}"), &xyz).await,
        get(&app, &format!("/staff/{staff}"), &xyz).await,
        get(&app, &format!("/sections/{section}/teachers"), &xyz).await,
    ];
    assert_eq!(before, after);
    assert!(
        !get(&app, "/subjects", &abc)
            .await
            .to_string()
            .contains("XYZ")
    );
    login(&app, "XYZ01", "1001").await;
}

/// The rule in `db.rs` is only as good as the places that may name a school.
#[test]
fn only_a_few_files_may_choose_a_school() {
    for f in std::fs::read_dir("src").unwrap() {
        let path = f.unwrap().path();
        let text = std::fs::read_to_string(&path).unwrap();
        let name = path.file_name().unwrap().to_str().unwrap();
        if !["db.rs", "auth.rs", "superadmin.rs", "seed.rs"].contains(&name) {
            assert!(
                !text.contains("SchoolId::trusted"),
                "{name} chooses a school by itself"
            );
        }
        for raw in [
            "Statement::",
            "execute_unprepared",
            "query_all_raw",
            "sqlx::query",
            "Expr::cust",
        ] {
            assert!(!text.contains(raw), "{name} uses raw SQL ({raw})");
        }
    }
}

#[tokio::test]
async fn excel_to_first_login() {
    let app = app(4).await;
    let admin = login(&app, "ABC01", "ADMIN1").await;
    let good = students(&[
        [
            "2001",
            "Meena",
            "6",
            "B",
            "1",
            "Geeta",
            "Mother",
            "9111111111",
        ],
        [
            "2002",
            "Mohan",
            "6",
            "B",
            "2",
            "geeta ",
            "Mother",
            "+91 91111 11111",
        ],
        // Same phone, other name: the school put one number for two families
        [
            "2003",
            "Rahul",
            "Nursery",
            "",
            "",
            "Suresh",
            "Father",
            "9111111111",
        ],
        // Already a parent in this school (seed): gets no second login
        [
            "2004",
            "Nisha",
            "5",
            "A",
            "44",
            "Sunita Devi (ABC)",
            "Mother",
            "9000000001",
        ],
    ]);
    let check = upload(&app, "/imports/students?save=false", &admin, &good)
        .await
        .body;
    assert_eq!(
        (&check["rows"], &check["error_count"]),
        (&json!(4), &json!(0)),
        "{check}"
    );
    assert_eq!(check["new_classes"], json!(["Nursery-A", "6-B"]));
    assert_eq!(check["new_parents"], 2);
    assert!(check["logins_xlsx"].is_null());
    assert_eq!(
        get(&app, "/students?search=2001", &admin).await["total"],
        0,
        "only checked"
    );

    let saved = upload(&app, "/imports/students?save=true", &admin, &good)
        .await
        .body;
    assert_eq!(saved["saved"], true, "{saved}");
    let list = get(&app, "/students?search=200", &admin).await;
    assert_eq!(list["total"], 4);
    assert_eq!(list["rows"][0]["student_id"], "2003", "Nursery comes first");
    assert_eq!(list["rows"][0]["has_logged_in"], false);

    // First login: nothing works until the password is replaced
    let pw = passwords(&saved);
    let a = try_login(&app, "ABC01", "P2001", &pw["P2001"]).await;
    assert_eq!(a.body["must_change_password"], true);
    let token = a.body["access_token"].as_str().unwrap().to_string();
    let me = get(&app, "/me", &token).await;
    assert_eq!(
        me["students"].as_array().unwrap().len(),
        2,
        "brother and sister, one login"
    );
    let blocked = send(&app, "POST", "/me/two-step/setup", &token, None).await;
    assert_eq!(blocked.body["code"], "change_password_first");
    let change = |old: &str, new: &str| Some(json!({ "old_password": old, "new_password": new }));
    let path = "/auth/change-password";
    let a = send(
        &app,
        "POST",
        path,
        &token,
        change(&pw["P2001"], "p2001-abc"),
    )
    .await;
    assert_eq!(a.body["code"], "password_easy");
    let a = send(&app, "POST", path, &token, change("wrong", "mango tree 7")).await;
    assert_eq!(a.body["code"], "old_password_wrong");
    let a = send(
        &app,
        "POST",
        path,
        &token,
        change(&pw["P2001"], "mango tree 7"),
    )
    .await;
    assert_eq!(
        (a.status, &a.body["must_change_password"]),
        (StatusCode::OK, &json!(false))
    );
    assert_eq!(
        send(&app, "GET", "/me", &token, None).await.status,
        401,
        "old login has ended"
    );
    assert_eq!(
        try_login(&app, "ABC01", "P2001", &pw["P2001"]).await.status,
        401
    );
    assert_eq!(
        try_login(&app, "ABC01", "P2002", "mango tree 7").await.body["status"],
        "ok"
    );
    // The student's own password is a different one
    assert_ne!(pw["2001"], pw["P2001"]);
    assert_eq!(
        try_login(&app, "ABC01", "2001", &pw["2001"]).await.body["status"],
        "ok"
    );
    let me = try_login(&app, "ABC01", "P2003", &pw["P2003"]).await;
    let me = get(&app, "/me", me.body["access_token"].as_str().unwrap()).await;
    assert_eq!(
        me["students"].as_array().unwrap().len(),
        1,
        "not the other family's children"
    );

    // Wrong rows: named, and nothing at all is saved
    let bad = students(&[
        ["2001", "Again", "6", "B", "9", "X", "", ""],
        ["2010", "Roll taken", "6", "B", "1", "X", "", ""],
        ["2011", "Fine", "6", "B", "11", "X", "", ""],
    ]);
    let a = upload(&app, "/imports/students?save=true", &admin, &bad)
        .await
        .body;
    let found: Vec<_> = a["errors"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| {
            (
                e["row"].as_u64().unwrap(),
                e["column"].as_str().unwrap(),
                e["code"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        found,
        [
            (2, "Student ID", "already_exists"),
            (3, "Roll no", "already_exists")
        ]
    );
    assert_eq!(
        (&a["saved"], &a["logins_xlsx"]),
        (&json!(false), &Value::Null)
    );
    assert_eq!(get(&app, "/students?search=2011", &admin).await["total"], 0);
    let a = upload(&app, "/imports/students?save=true", &admin, b"not excel").await;
    assert_eq!(a.body["code"], "not_excel");

    // The same file is fine in the other school, and lands only there
    let xyz = login(&app, "XYZ01", "ADMIN1").await;
    let a = upload(&app, "/imports/students?save=true", &xyz, &good).await;
    assert_eq!(a.body["saved"], true, "{}", a.body);
    assert_eq!(get(&app, "/students?search=200", &admin).await["total"], 4);
    let log = get(&app, "/audit-logs", &admin).await.to_string();
    assert!(log.contains("students_imported") && !log.contains(&pw["2001"]));
}

#[tokio::test]
async fn forgotten_password_goes_through_the_office() {
    let app = app(5).await;
    let admin = login(&app, "XYZ01", "ADMIN1").await;
    let forgot = |id: &str| Some(json!({ "school_code": "XYZ01", "login_id": id }));
    for id in ["ACC1", "ACC1", "NOBODY"] {
        let a = send(&app, "POST", "/auth/forgot", "", forgot(id)).await;
        assert_eq!(a.status, 204, "same answer whether or not {id} exists");
    }
    let waiting = async || {
        let r = get(&app, "/password-requests", &admin).await["rows"].clone();
        r.as_array()
            .unwrap()
            .iter()
            .filter(|r| r["login_id"] == "ACC1")
            .cloned()
            .collect::<Vec<_>>()
    };
    let list = waiting().await;
    assert_eq!(list.len(), 1, "asking twice is one request");
    let old = login(&app, "XYZ01", "ACC1").await;
    let ids = json!({ "user_ids": [list[0]["user_id"]] });
    let a = send(&app, "POST", "/users/reset-passwords", &admin, Some(ids)).await;
    let new = a.body[0]["password"].as_str().unwrap();
    assert!(waiting().await.is_empty());
    assert_eq!(
        send(&app, "GET", "/me", &old, None).await.status,
        401,
        "old login has ended"
    );
    assert_eq!(
        try_login(&app, "XYZ01", "ACC1", seed::PASSWORD)
            .await
            .status,
        401
    );
    assert_eq!(
        try_login(&app, "XYZ01", "ACC1", new).await.body["must_change_password"],
        true
    );
    // Put it back for the other tests
    let t = try_login(&app, "XYZ01", "ACC1", new).await.body["access_token"]
        .as_str()
        .unwrap()
        .to_string();
    let b = json!({ "old_password": new, "new_password": seed::PASSWORD });
    assert_eq!(
        send(&app, "POST", "/auth/change-password", &t, Some(b))
            .await
            .status,
        200
    );
}

#[tokio::test]
async fn notifications_reach_the_chosen_people_only() {
    let app = app(13).await;
    let admin = login(&app, "ABC01", "ADMIN1").await;
    let post = async |audience: Value, title: &str| {
        let b = json!({ "title": title, "body": "कल छुट्टी है", "audience": audience });
        send(&app, "POST", "/notifications", &admin, Some(b)).await
    };
    let titles = async |school: &str, id: &str| {
        let i = get(&app, "/me/notifications", &login(&app, school, id).await).await;
        let rows = i["rows"].as_array().unwrap().clone();
        rows.iter()
            .map(|r| r["title"].as_str().unwrap().to_string())
            .collect::<Vec<_>>()
    };

    // P1001 and P1002 are one parent, who gets it once
    let list = json!({ "to": "PEOPLE", "login_ids": ["1001", " p1001 ", "P1002", "T1", ""] });
    assert_eq!(post(list, "List").await.body["people"], 3);
    let students = json!({ "to": "ROLE", "role": "STUDENT" });
    let all_students = get(&app, "/dashboard", &admin).await["students"].clone();
    assert_eq!(
        post(students, "Students").await.body["people"],
        all_students
    );
    let all = post(json!({ "to": "SCHOOL" }), "All").await.body["people"].clone();
    assert!(all.as_u64().unwrap() >= 9);
    assert_eq!(titles("ABC01", "1001").await, ["All", "Students", "List"]);
    assert_eq!(titles("ABC01", "1002").await, ["All", "Students"]);
    assert_eq!(titles("ABC01", "P1001").await, ["All", "List"]);
    assert_eq!(titles("ABC01", "T1").await, ["All", "List"]);
    assert!(titles("XYZ01", "1001").await.is_empty(), "another school");

    // One wrong ID: it is named, and nobody gets anything
    let wrong = post(
        json!({ "to": "PEOPLE", "login_ids": ["1001", "NOPE"] }),
        "Wrong",
    )
    .await;
    assert_eq!(wrong.body, json!({ "people": 0, "unknown": ["NOPE"] }));
    assert_eq!(titles("ABC01", "1001").await.len(), 3);
    let nobody = json!({ "to": "PEOPLE", "login_ids": [] });
    assert_eq!(post(nobody, "x").await.body["code"], "nobody_to_send");
    let empty = post(json!({ "to": "SCHOOL" }), "  ").await;
    assert_eq!(empty.body["code"], "empty_message");
    let long = post(json!({ "to": "SCHOOL" }), &"ा".repeat(151)).await;
    assert_eq!(long.body["code"], "message_too_long");

    // Seen counts for the one who looked, and only up to what was on the screen
    let asha = login(&app, "ABC01", "1001").await;
    let i = get(&app, "/me/notifications", &asha).await;
    assert_eq!(i["unseen"], 3);
    let b = json!({ "up_to_id": i["rows"][1]["id"] });
    let a = send(&app, "PUT", "/me/notifications/seen", &asha, Some(b)).await;
    assert_eq!(a.status, 204);
    let i = get(&app, "/me/notifications", &asha).await;
    assert_eq!(i["unseen"], 1);
    let older = format!("/me/notifications?before_id={}", i["rows"][1]["id"]);
    assert_eq!(get(&app, &older, &asha).await["rows"][0]["title"], "List");
    let sent = get(&app, "/notifications", &admin).await;
    let row = |n: usize| {
        (
            sent["rows"][n]["people"].clone(),
            sent["rows"][n]["seen"].clone(),
        )
    };
    assert_eq!(row(0), (all, json!(0)));
    assert_eq!(row(1), (all_students, json!(1)));
    let xyz = login(&app, "XYZ01", "ADMIN1").await;
    assert_eq!(get(&app, "/notifications", &xyz).await["total"], 0);
}

#[tokio::test]
async fn an_excel_list_is_checked_row_by_row() {
    let app = app(14).await;
    let admin = login(&app, "ABC01", "ADMIN1").await;
    let check = async |rows: &[Vec<&str>]| {
        upload(&app, "/imports/recipients", &admin, &list_file(rows)).await
    };
    let good = check(&[vec!["1001", ""], vec![" p1002 ", "Mother"]])
        .await
        .body;
    assert_eq!(good["error_count"], 0);
    assert_eq!(good["people"][0]["name"], "Asha Kumari (ABC)");
    assert_eq!(good["people"][1]["login_id"], "P1002");

    let rows = [
        ["1001", ""],
        ["1001", ""],
        ["", "Asha"],
        ["10 01", ""],
        ["9999", ""],
    ];
    let bad = check(&rows.map(|r| r.to_vec())).await.body;
    let found: Vec<_> = bad["errors"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| (e["row"].as_u64().unwrap(), e["code"].as_str().unwrap()))
        .collect();
    assert_eq!(
        found,
        [
            (3, "twice_in_file"),
            (4, "empty"),
            (5, "not_understood"),
            (6, "id_unknown")
        ]
    );
    let many: Vec<String> = (0..501).map(|n| n.to_string()).collect();
    let many: Vec<_> = many.iter().map(|n| vec![n.as_str(), ""]).collect();
    assert_eq!(check(&many).await.body["code"], "too_many_rows");
    assert_eq!(check(&[]).await.body["code"], "empty_file");
}

#[tokio::test]
async fn only_the_right_people_see_the_bus() {
    let app = app(16).await;
    let admin = login(&app, "ABC01", "ADMIN1").await;
    // Open all day, every day: the hours themselves are tested in bus.rs
    let trip = |ids: Value, from: &str, to: &str| {
        json!({ "bus_name": "Bus 4", "registration_no": "hr-39 a 1234", "direction": "PICKUP",
            "driver_login_id": "D1", "weekdays": 127, "track_from": from, "track_to": to,
            "is_active": true, "student_ids": ids })
    };
    let post = async |b: Value| send(&app, "POST", "/bus-trips", &admin, Some(b)).await.body;
    let mut wrong = trip(json!([]), "00:00", "23:59");
    wrong["driver_login_id"] = json!("T1");
    assert_eq!(post(wrong).await["code"], "not_a_driver");
    assert_eq!(
        post(trip(json!([]), "10:00", "06:00")).await["code"],
        "hours_wrong"
    );
    let unknown = post(trip(json!(["1001", "आशा"]), "00:00", "23:59")).await;
    assert_eq!(unknown, json!({ "id": null, "unknown": ["आशा"] }));
    let id = post(trip(json!([" 1001 ", "1001", "1002"]), "00:00", "23:59")).await["id"].clone();

    let driver = login(&app, "ABC01", "D1").await;
    let act = async |who: &str, what: &str| {
        let b = json!({ "lat": 29.15, "lng": 75.72 });
        let path = format!("/me/bus-trips/{id}/{what}");
        send(&app, "POST", &path, who, Some(b)).await
    };
    let bus = async |school: &str, who: &str| {
        get(&app, "/me/bus-trips", &login(&app, school, who).await).await
    };
    assert_eq!(act(&driver, "place").await.body["code"], "bus_not_started");
    assert_eq!(act(&driver, "start").await.status, 204);
    assert_eq!(bus("ABC01", "P1001").await[0]["live"]["lat"], Value::Null);
    assert_eq!(act(&driver, "place").await.status, 204);

    let parent = bus("ABC01", "P1001").await;
    assert_eq!(parent[0]["live"]["lat"], 29.15);
    assert_eq!(parent[0]["registration_no"], "HR39A1234");
    assert!(parent[0]["driver_phone"].is_string());
    assert_eq!(parent[0]["students"].as_array().unwrap().len(), 2);
    // A child sees only itself on the bus
    let child = bus("ABC01", "1002").await;
    assert_eq!(child[0]["students"].as_array().unwrap().len(), 1);
    for (school, who) in [
        ("ABC01", "1003"),
        ("ABC01", "T1"),
        ("XYZ01", "P1001"),
        ("XYZ01", "D1"),
    ] {
        assert_eq!(bus(school, who).await, json!([]), "{school} {who}");
    }
    let other = login(&app, "XYZ01", "D1").await;
    assert_eq!(act(&other, "start").await.status, 404);
    assert_eq!(
        get(&app, "/bus-trips", &admin).await[0]["live"]["lng"],
        75.72
    );

    // Stopped: the place is gone, and a late one is refused. Starting again on the same day works
    assert_eq!(act(&driver, "stop").await.status, 204);
    assert_eq!(bus("ABC01", "P1001").await[0]["live"], Value::Null);
    assert_eq!(act(&driver, "place").await.body["code"], "bus_not_started");
    assert_eq!(act(&driver, "start").await.status, 204);

    // Outside the hours nothing is taken or shown, also when the driver forgot to press Stop
    let path = format!("/bus-trips/{id}");
    let b = trip(json!(["1001"]), "00:00", "00:01");
    assert_eq!(send(&app, "PUT", &path, &admin, Some(b)).await.status, 200);
    assert_eq!(
        act(&driver, "place").await.body["code"],
        "bus_outside_hours"
    );
    assert_eq!(bus("ABC01", "P1001").await[0]["live"], Value::Null);
    assert_eq!(bus("ABC01", "1002").await, json!([]), "taken off the bus");
}

#[tokio::test]
async fn hindi_can_be_typed_everywhere() {
    let app = app(15).await;
    let admin = login(&app, "ABC01", "ADMIN1").await;
    let hindi = "%E0%A4%86%E0%A4%B6%E0%A4%BE"; // आशा
    let found = get(&app, &format!("/students?search={hindi}"), &admin).await;
    assert_eq!(found["rows"][0]["student_id"], "1001");
    let staff = get(&app, &format!("/staff?search={hindi}"), &admin).await;
    assert_eq!(staff["total"], 0);
    for (school, id) in [("ABC01", "आशा"), ("ABC01", "P१००१"), ("आशा", "1001")]
    {
        let a = try_login(&app, school, id, "x").await;
        assert_eq!(a.body["code"], "bad_login", "{school} {id}");
        let b = json!({ "school_code": school, "login_id": id });
        assert_eq!(
            send(&app, "POST", "/auth/forgot", "", Some(b)).await.status,
            204
        );
    }
    let a = send(&app, "GET", &format!("/schools/{hindi}/branding"), "", None).await;
    assert_eq!(a.status, 404);
    let b =
        json!({ "title": "x", "body": "y", "audience": { "to": "PEOPLE", "login_ids": ["आशा"] } });
    let a = send(&app, "POST", "/notifications", &admin, Some(b)).await;
    assert_eq!(a.body["unknown"], json!(["आशा"]));
}

#[tokio::test]
async fn blocking_and_roles_work_at_once() {
    let app = app(6).await;
    let admin = login(&app, "ABC01", "ADMIN1").await;
    let me = get(&app, "/me", &admin).await["id"].clone();
    let driver = login(&app, "ABC01", "D1").await;
    let id = get(&app, "/me", &driver).await["id"].clone();
    let put = async |path: String, b: Value| send(&app, "PUT", &path, &admin, Some(b)).await;

    assert_eq!(
        send(&app, "GET", "/dashboard", &driver, None).await.status,
        403
    );
    let a = put(
        format!("/staff/{id}/roles"),
        json!({ "roles": ["DRIVER", "ACCOUNTANT"] }),
    )
    .await;
    assert_eq!(a.status, 204);
    get(&app, "/dashboard", &driver).await;
    put(format!("/staff/{id}/roles"), json!({ "roles": ["DRIVER"] })).await;
    assert_eq!(
        send(&app, "GET", "/dashboard", &driver, None).await.status,
        403
    );

    put(format!("/users/{id}/active"), json!({ "is_active": false })).await;
    assert_eq!(send(&app, "GET", "/me", &driver, None).await.status, 401);
    assert_eq!(
        try_login(&app, "ABC01", "D1", seed::PASSWORD).await.status,
        401
    );
    put(format!("/users/{id}/active"), json!({ "is_active": true })).await;
    login(&app, "ABC01", "D1").await;

    // An admin cannot shut themself out, and a parent cannot be made staff
    let a = put(format!("/users/{me}/active"), json!({ "is_active": false })).await;
    assert_eq!(a.body["code"], "not_yourself");
    let a = put(
        format!("/staff/{me}/roles"),
        json!({ "roles": ["TEACHER"] }),
    )
    .await;
    assert_eq!(a.body["code"], "not_yourself");
    let parent = get(&app, "/me", &login(&app, "ABC01", "P1001").await).await["id"].clone();
    let a = put(
        format!("/staff/{parent}/roles"),
        json!({ "roles": ["SCHOOL_ADMIN"] }),
    )
    .await;
    assert_eq!(a.status, 404);
}

#[tokio::test]
async fn sessions_rotate_and_end() {
    let app = app(7).await;
    let a = try_login(&app, "ABC01", "PRIN1", seed::PASSWORD).await.body;
    let first = a["refresh_token"].as_str().unwrap().to_string();
    let refresh = async |t: &str| {
        send(
            &app,
            "POST",
            "/auth/refresh",
            "",
            Some(json!({ "refresh_token": t })),
        )
        .await
    };
    let second = refresh(&first).await.body["refresh_token"]
        .as_str()
        .unwrap()
        .to_string();
    assert_ne!(first, second);
    // A made-up school number in front of a real secret finds nothing
    let (school, secret) = second.split_once('.').unwrap();
    let other = if school == "1" { "2" } else { "1" };
    assert_eq!(refresh(&format!("{other}.{secret}")).await.status, 401);
    let third = refresh(&second).await;
    assert_eq!(third.status, 200);
    let token = third.body["access_token"].as_str().unwrap();
    assert_eq!(
        send(&app, "POST", "/auth/logout-all", token, None)
            .await
            .status,
        204
    );
    assert_eq!(send(&app, "GET", "/me", token, None).await.status, 401);
    assert_eq!(
        refresh(third.body["refresh_token"].as_str().unwrap())
            .await
            .status,
        401
    );

    // A browser gets a cookie that scripts cannot read, and no token in the answer
    let web = |path: &str, cookie: &str, b: Value| {
        Request::post(format!("/api/v1{path}"))
            .header("content-type", "application/json")
            .header("x-client", "web")
            .header("cookie", cookie)
            .body(b.to_string().into())
            .unwrap()
    };
    let b = json!({ "school_code": "ABC01", "login_id": "PRIN1", "password": seed::PASSWORD });
    let a = raw(&app, web("/auth/login", "", b)).await;
    assert!(a.body["refresh_token"].is_null());
    let set = a.cookie.unwrap();
    assert!(set.contains("HttpOnly") && set.contains("SameSite=Strict"));
    let cookie = set.split(';').next().unwrap();
    assert_eq!(
        raw(&app, web("/auth/refresh", cookie, json!({})))
            .await
            .status,
        200
    );
    // Without the header another website cannot send, the cookie is ignored
    let r = Request::post("/api/v1/auth/refresh")
        .header("content-type", "application/json")
        .header("cookie", cookie)
        .body("{}".into())
        .unwrap();
    assert_eq!(raw(&app, r).await.status, 401);
}

#[tokio::test]
async fn guessing_is_slowed_down_without_locking_others_out() {
    let guesser = app(8).await;
    for _ in 0..5 {
        assert_eq!(
            try_login(&guesser, "ABC01", "1002", "wrong").await.status,
            401
        );
    }
    assert_eq!(
        try_login(&guesser, "ABC01", "1002", seed::PASSWORD)
            .await
            .status,
        429
    );
    let child_at_home = app(9).await;
    login(&child_at_home, "ABC01", "1002").await;
}

#[tokio::test]
async fn two_step_login() {
    let app = app(10).await;
    let admin = login(&app, "ABC01", "ADMIN1").await;
    let file = students(&[["2101", "Two Step", "6", "C", "1", "Parent", "", ""]]);
    let saved = upload(&app, "/imports/students?save=true", &admin, &file)
        .await
        .body;
    let pw = passwords(&saved)["2101"].clone();
    let t = try_login(&app, "ABC01", "2101", &pw).await.body["access_token"]
        .as_str()
        .unwrap()
        .to_string();
    let b = json!({ "old_password": pw, "new_password": seed::PASSWORD });
    let t = send(&app, "POST", "/auth/change-password", &t, Some(b))
        .await
        .body;
    let t = t["access_token"].as_str().unwrap();
    let secret = send(&app, "POST", "/me/two-step/setup", t, None).await.body["secret"].clone();
    let secret = secret.as_str().unwrap();
    let on = |code: &str| Some(json!({ "enabled": true, "code": code }));
    assert_eq!(
        send(&app, "PUT", "/me/two-step", t, on("000000"))
            .await
            .body["code"],
        "bad_code"
    );
    let code = totp_now(secret);
    assert_eq!(
        send(&app, "PUT", "/me/two-step", t, on(&code)).await.status,
        204
    );

    assert_eq!(
        try_login(&app, "ABC01", "2101", seed::PASSWORD).await.body["status"],
        "code_needed"
    );
    let b = json!({ "school_code": "ABC01", "login_id": "2101", "password": seed::PASSWORD, "code": code });
    let a = send(&app, "POST", "/auth/login", "", Some(b)).await;
    assert_eq!(a.body["code"], "bad_code", "a code works once");
}

#[tokio::test]
async fn super_admin_adds_a_school() {
    let app = app(11).await;
    let try_super = async |code: Option<&str>| {
        let b = json!({ "email": seed::SUPER_EMAIL, "password": seed::PASSWORD, "code": code });
        send(&app, "POST", "/super/auth/login", "", Some(b))
            .await
            .body
    };
    let setup = try_super(None).await;
    assert_eq!(
        setup["status"], "set_up_code",
        "no login without a second step"
    );
    assert_eq!(try_super(Some("000000")).await["code"], "bad_code");
    let code = totp_now(setup["secret"].as_str().unwrap());
    let a = try_super(Some(&code)).await;
    let owner = a["access_token"].as_str().unwrap();
    assert_eq!(try_super(None).await["status"], "code_needed");

    // The two kinds of login do not open each other's doors
    assert_eq!(
        send(&app, "GET", "/students", owner, None).await.status,
        401
    );
    let abc = login(&app, "ABC01", "ADMIN1").await;
    assert_eq!(
        send(&app, "GET", "/super/schools", &abc, None).await.status,
        401
    );

    let school = |code: &str, slug: &str| {
        Some(
            json!({ "code": code, "slug": slug, "name": "New School", "board": "HBSE",
            "admin_name": "First Admin", "admin_login_id": "office" }),
        )
    };
    let a = send(
        &app,
        "POST",
        "/super/schools",
        owner,
        school("NEW 1", "new"),
    )
    .await;
    assert_eq!(a.body["code"], "code_wrong");
    let a = send(
        &app,
        "POST",
        "/super/schools",
        owner,
        school("ABC01", "new"),
    )
    .await;
    assert_eq!(a.body["code"], "already_exists");
    let a = send(
        &app,
        "POST",
        "/super/schools",
        owner,
        school("new01", "new-school"),
    )
    .await;
    assert_eq!(a.status, 200, "{}", a.body);
    let (id, admin) = (&a.body["id"], &a.body["admin"]);
    let first = try_login(&app, "NEW01", "OFFICE", admin["password"].as_str().unwrap()).await;
    assert_eq!(first.body["must_change_password"], true);
    let t = first.body["access_token"].as_str().unwrap().to_string();
    let b = json!({ "old_password": admin["password"], "new_password": seed::PASSWORD });
    let t = send(&app, "POST", "/auth/change-password", &t, Some(b))
        .await
        .body;
    let empty = get(&app, "/dashboard", t["access_token"].as_str().unwrap()).await;
    assert_eq!(
        (&empty["students"], &empty["classes"]),
        (&json!(0), &json!([]))
    );

    let path = format!(
        "/super/schools/{id}/admins/{}/reset-password",
        admin["user_id"]
    );
    let new = send(&app, "POST", &path, owner, None).await.body;
    assert_eq!(
        try_login(&app, "NEW01", "office", seed::PASSWORD)
            .await
            .status,
        401
    );
    assert_eq!(
        try_login(&app, "NEW01", "office", new["password"].as_str().unwrap())
            .await
            .status,
        200
    );
    let log = get(&app, "/super/audit-logs", owner).await.to_string();
    assert!(log.contains("school_created") && log.contains("admin_password_reset"));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_whole_school_logs_in_at_once() {
    let app = app(12).await;
    let mut work = tokio::task::JoinSet::new();
    for i in 0..120u8 {
        let app = app.clone();
        work.spawn(async move {
            let (_, id) = ROLES[i as usize % 7];
            if i % 5 == 0 {
                try_login(&app, "XYZ01", &format!("X{i}"), "wrong").await;
            }
            try_login(&app, "XYZ01", id, seed::PASSWORD).await.status
        });
    }
    while let Some(s) = work.join_next().await {
        assert_eq!(s.unwrap(), 200);
    }
}

// ── School set-up ───────────────────────────────────────────────────────────

/// A call that must work: 200, or 204 with no answer.
async fn ok(app: &Router, method: &str, path: &str, token: &str, body: Value) -> Value {
    let a = send(app, method, path, token, Some(body)).await;
    assert!(
        a.status.is_success(),
        "{method} {path}: {} {}",
        a.status,
        a.body
    );
    a.body
}

/// A call that must be refused with this code.
async fn refused(app: &Router, method: &str, path: &str, token: &str, body: Value, code: &str) {
    let a = send(app, method, path, token, Some(body)).await;
    assert_eq!(
        a.body["code"], code,
        "{method} {path}: {} {}",
        a.status, a.body
    );
}

/// A way into one school's data, past the API.
async fn school_db(code: &str) -> vidya_api::db::SchoolDb {
    let db = Settings::from_env().await.unwrap().db;
    let school = db.school_by_code(code).await.unwrap().unwrap();
    db.school(vidya_api::db::SchoolId::trusted(school.id))
        .await
        .unwrap()
}

/// Gives or takes the TEACHER role, also for a parent, which the panel cannot do.
async fn teacher_role(school: &str, user: &Value, has: bool) {
    use sea_orm::{ColumnTrait, EntityTrait, QueryFilter, Set};
    use vidya_api::models::{Role, user_roles as ur};
    let db = school_db(school).await;
    let user = user.as_u64().unwrap();
    if has {
        db.insert(ur::ActiveModel {
            user_id: Set(user),
            role: Set(Role::Teacher),
            ..Default::default()
        })
        .await
        .unwrap();
    } else {
        let q = ur::Entity::delete_many()
            .filter(ur::Column::UserId.eq(user))
            .filter(ur::Column::Role.eq(Role::Teacher));
        db.delete(q).await.unwrap();
    }
    db.commit().await.unwrap();
}

/// Sends the request while another admin is starting the next year, which goes through first.
async fn during_year_change(
    school: &str,
    from: u64,
    to: u64,
    call: impl std::future::Future<Output = Answer>,
) -> Answer {
    use sea_orm::{ColumnTrait, EntityTrait, QueryFilter, sea_query::Expr};
    use vidya_api::models::academic_years as y;
    let make = async |id: u64, current: bool, db: &vidya_api::db::SchoolDb| {
        let q = y::Entity::update_many()
            .col_expr(y::Column::IsCurrent, Expr::value(current))
            .filter(y::Column::Id.eq(id));
        assert_eq!(db.update(q).await.unwrap(), 1);
    };
    let db = school_db(school).await;
    make(from, false, &db).await;
    make(to, true, &db).await;
    let (answer, _) = tokio::join!(call, async {
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        db.commit().await.unwrap();
    });
    let db = school_db(school).await;
    make(to, false, &db).await;
    make(from, true, &db).await;
    db.commit().await.unwrap();
    answer
}

#[tokio::test]
async fn nothing_is_saved_into_a_year_that_is_being_closed() {
    let app = app(20).await;
    let t = new_school(&app, "LOCK1").await;
    let class = json!({ "name": "5", "sections": ["A"] });
    ok(&app, "POST", "/classes", &t, class).await;
    let section = get(&app, "/classes", &t).await[0]["sections"][0]["id"].clone();
    let next = ok(&app, "POST", "/years", &t, json!({})).await["id"]
        .as_u64()
        .unwrap();
    let old = get(&app, "/years", &t).await[0]["id"].as_u64().unwrap();

    let b = json!({ "id": "1", "name": "Meena", "class": "5", "parent": "Geeta" });
    let call = send(&app, "POST", "/students", &t, Some(b));
    let a = during_year_change("LOCK1", old, next, call).await;
    assert_eq!(a.body["code"], "year_order", "by hand: {}", a.body);

    let file = students(&[["2", "Mohan", "5", "A", "", "Geeta", "", ""]]);
    let call = upload(&app, "/imports/students?save=true", &t, &file);
    let a = during_year_change("LOCK1", old, next, call).await;
    assert_eq!(a.body["code"], "year_order", "Excel: {}", a.body);

    let path = format!("/sections/{section}/teachers");
    let b = json!({ "class_teacher": null, "subjects": [] });
    let call = send(&app, "PUT", &path, &t, Some(b));
    let a = during_year_change("LOCK1", old, next, call).await;
    assert_eq!(a.body["code"], "year_order", "teachers: {}", a.body);
    assert_eq!(get(&app, "/students", &t).await["total"], 0);

    // A link to a row that is not there is a fault of the server, not "in use"
    use sea_orm::Set;
    use vidya_api::{error::ApiError, models::sections};
    let db = school_db("LOCK1").await;
    let orphan = db
        .insert(sections::ActiveModel {
            class_id: Set(0),
            name: Set("Q".into()),
            is_active: Set(true),
            ..Default::default()
        })
        .await
        .unwrap_err();
    assert_eq!(ApiError::from(orphan).code, "server_error");
}

/// An empty school of its own, so that changing its year disturbs no other test. Its admin's token.
async fn new_school(app: &Router, code: &str) -> String {
    use sea_orm::Set;
    use vidya_api::{db::SchoolId, models::*, superadmin};
    let db = Settings::from_env().await.unwrap().db;
    let p = db.platform().await.unwrap();
    let id = p
        .insert(schools::ActiveModel {
            code: Set(code.into()),
            slug: Set(code.to_lowercase()),
            name: Set(code.into()),
            board: Set("HBSE".into()),
            status: Set("ACTIVE".into()),
            ..Default::default()
        })
        .await
        .unwrap();
    p.commit().await.unwrap();
    let db = db.school(SchoolId::trusted(id)).await.unwrap();
    db.insert(school_branding::ActiveModel {
        app_name: Set(code.into()),
        primary_color: Set("#CC4A00".into()),
        secondary_color: Set("#000000".into()),
        ..Default::default()
    })
    .await
    .unwrap();
    let (name, starts_on, ends_on) = superadmin::year_of(superadmin::today_in_india()).unwrap();
    db.insert(academic_years::ActiveModel {
        name: Set(name),
        starts_on: Set(starts_on),
        ends_on: Set(ends_on),
        is_current: Set(true),
        ..Default::default()
    })
    .await
    .unwrap();
    let user = db
        .insert(users::ActiveModel {
            name: Set("Office".into()),
            login_id: Set("ADMIN1".into()),
            password_hash: Set(vidya_api::crypto::hash(seed::PASSWORD.into())
                .await
                .unwrap()),
            must_change_password: Set(false),
            is_active: Set(true),
            ..Default::default()
        })
        .await
        .unwrap();
    db.insert(user_roles::ActiveModel {
        user_id: Set(user),
        role: Set(Role::SchoolAdmin),
        ..Default::default()
    })
    .await
    .unwrap();
    db.commit().await.unwrap();
    login(app, code, "ADMIN1").await
}

/// A student typed by hand, with the parent's phone. Returns the answer.
async fn add_student(
    app: &Router,
    token: &str,
    id: &str,
    class: &str,
    parent: (&str, &str),
) -> Value {
    let b = json!({ "id": id, "name": format!("Child {id}"), "class": class,
        "parent": parent.0, "phone": parent.1 });
    ok(app, "POST", "/students", token, b).await
}

/// Database ID of a student, by the student ID.
async fn student_id(app: &Router, token: &str, id: &str) -> u64 {
    let list = get(app, &format!("/students?search={id}"), token).await;
    let rows = list["rows"].as_array().unwrap();
    let row = rows.iter().find(|r| r["student_id"] == id).unwrap();
    row["id"].as_u64().unwrap()
}

/// Logs in with a first password that was just handed out.
async fn first_login(app: &Router, school: &str, login: &Value) -> StatusCode {
    let (id, password) = (&login["login_id"], &login["password"]);
    let a = try_login(
        app,
        school,
        id.as_str().unwrap(),
        password.as_str().unwrap(),
    )
    .await;
    a.status
}

#[tokio::test]
async fn a_school_is_set_up() {
    let app = app(17).await;
    let t = new_school(&app, "SET01").await;

    let class = json!({ "name": " Class 5 ", "sections": ["a", "B"] });
    let class = ok(&app, "POST", "/classes", &t, class).await["id"].clone();
    let twice = json!({ "name": "class-5", "sections": [] });
    refused(&app, "POST", "/classes", &t, twice, "already_exists").await;
    let empty = json!({ "name": " - ", "sections": [] });
    refused(&app, "POST", "/classes", &t, empty, "name_wrong").await;
    let path = format!("/classes/{class}");
    ok(&app, "PUT", &path, &t, json!({ "name": "5" })).await;

    let sections = format!("{path}/sections");
    let c = ok(&app, "POST", &sections, &t, json!({ "name": "c" })).await["id"].clone();
    let again = json!({ "name": "C" });
    refused(&app, "POST", &sections, &t, again, "already_exists").await;
    let c = format!("/sections/{c}");
    let taken = json!({ "name": "a" });
    refused(&app, "PUT", &c, &t, taken, "already_exists").await;
    ok(&app, "PUT", &c, &t, json!({ "name": "d" })).await;
    let list = get(&app, "/classes", &t).await;
    assert_eq!(list[0]["name"], "5");
    let names: Vec<_> = list[0]["sections"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| &s["name"])
        .collect();
    assert_eq!(names, ["A", "B", "D"]);
    ok(&app, "DELETE", &c, &t, json!({})).await;
    refused(&app, "DELETE", &path, &t, json!({}), "in_use").await;
    let first = list[0]["sections"][0]["id"].clone();

    let maths = json!({ "name": "Maths", "name_hi": "गणित", "code": "M1" });
    let maths = ok(&app, "POST", "/subjects", &t, maths).await["id"].clone();
    let twice = json!({ "name": "maths" });
    refused(&app, "POST", "/subjects", &t, twice, "already_exists").await;
    let spare = ok(&app, "POST", "/subjects", &t, json!({ "name": "Art" })).await["id"].clone();
    let long = json!({ "name": "Art", "code": "x".repeat(21) });
    refused(
        &app,
        "PUT",
        &format!("/subjects/{spare}"),
        &t,
        long,
        "too_long",
    )
    .await;
    ok(
        &app,
        "PUT",
        &format!("/subjects/{spare}"),
        &t,
        json!({ "name": "Drawing" }),
    )
    .await;
    let names = get(&app, "/subjects", &t).await;
    assert_eq!(
        (&names[0]["name"], &names[1]["name_hi"]),
        (&json!("Drawing"), &json!("गणित"))
    );
    ok(&app, "DELETE", &format!("/subjects/{spare}"), &t, json!({})).await;

    // Staff by hand
    let teacher = json!({ "id": "t1", "name": "Ravi", "role": "Teacher", "phone": "9222222222",
        "qualification": "B.Ed." });
    let teacher = ok(&app, "POST", "/staff", &t, teacher).await;
    assert_eq!(first_login(&app, "SET01", &teacher["logins"][0]).await, 200);
    let user = teacher["logins"][0]["user_id"].clone();
    let driver = json!({ "id": "D1", "name": "Sonu", "role": "Driver" });
    let driver = ok(&app, "POST", "/staff", &t, driver).await["logins"][0]["user_id"].clone();
    let b = json!({ "id": "D2", "name": "Bus man", "role": "Driver",
        "qualification": "ITI", "joined": "01/04/2024" });
    let a = ok(&app, "POST", "/staff", &t, b).await;
    assert_eq!(
        a["errors"],
        json!([{ "field": "qualification", "code": "teachers_only" },
            { "field": "joined", "code": "teachers_only" }])
    );
    assert_eq!(get(&app, "/staff?search=D2", &t).await["total"], 0);
    let b = json!({ "name": "Sonu", "joined": "01/04/2024" });
    let a = ok(&app, "PUT", &format!("/staff/{driver}"), &t, b).await;
    assert_eq!(
        a["errors"],
        json!([{ "field": "joined", "code": "teachers_only" }])
    );
    let wrong = json!({ "id": "T1", "name": "Again", "role": "Cook" });
    let a = ok(&app, "POST", "/staff", &t, wrong).await;
    assert_eq!(
        a["errors"],
        json!([{ "field": "role", "code": "not_understood" }, { "field": "id", "code": "already_exists" }])
    );
    assert_eq!(a["logins"], json!([]));

    let path = format!("/staff/{user}");
    let b = json!({ "name": "Ravi Sharma", "phone": "123" });
    let a = ok(&app, "PUT", &path, &t, b).await;
    assert_eq!(
        a["errors"],
        json!([{ "field": "phone", "code": "not_understood" }])
    );
    let b = json!({ "name": "Ravi Sharma", "phone": "9333333333", "joined": "01/04/2024",
        "email": "ravi@example.com" });
    assert_eq!(ok(&app, "PUT", &path, &t, b).await["errors"], json!([]));
    let s = get(&app, &path, &t).await;
    assert_eq!(
        (
            &s["name"],
            &s["login_id"],
            &s["joined_on"],
            &s["qualification"],
            &s["roles"]
        ),
        (
            &json!("Ravi Sharma"),
            &json!("T1"),
            &json!("2024-04-01"),
            &Value::Null,
            &json!(["TEACHER"])
        )
    );

    // Who teaches what
    let path = format!("/sections/{first}/teachers");
    let lesson = json!({ "subject_id": maths, "user_id": user });
    let b = json!({ "class_teacher": driver, "subjects": [] });
    refused(&app, "PUT", &path, &t, b, "not_a_teacher").await;
    let b = json!({ "class_teacher": null, "subjects": [lesson, lesson] });
    refused(&app, "PUT", &path, &t, b, "already_exists").await;
    let b = json!({ "class_teacher": user, "subjects": [lesson] });
    ok(&app, "PUT", &path, &t, b.clone()).await;
    ok(&app, "PUT", &path, &t, b).await;
    assert_eq!(
        get(&app, &path, &t).await,
        json!({ "class_teacher": { "user_id": user, "name": "Ravi Sharma" },
            "subjects": [{ "subject_id": maths, "subject": "Maths", "user_id": user, "teacher": "Ravi Sharma" }] })
    );
    let subject = format!("/subjects/{maths}");
    refused(&app, "DELETE", &subject, &t, json!({}), "in_use").await;
    refused(
        &app,
        "DELETE",
        &format!("/sections/{first}"),
        &t,
        json!({}),
        "in_use",
    )
    .await;

    // Written down, without phone numbers
    let log = get(&app, "/audit-logs", &t).await.to_string();
    assert!(log.contains("staff_changed") && log.contains("teachers_set"));
    assert!(!log.contains("9333333333") && !log.contains("9222222222"));
    assert!(log.contains("\"email\"") && !log.contains("ravi@example.com"));
}

#[tokio::test]
async fn a_student_typed_by_hand() {
    let app = app(18).await;
    let t = new_school(&app, "HAND1").await;
    let class = json!({ "name": "5", "sections": ["A"] });
    ok(&app, "POST", "/classes", &t, class).await;

    let b = json!({ "id": "1", "name": "Meena", "class": "5", "roll": "1", "dob": "14/08/2015",
        "parent": "Geeta", "relation": "Mother", "phone": "9111111111", "srn": "SRN-777" });
    let a = ok(&app, "POST", "/students", &t, b.clone()).await;
    assert_eq!(a["errors"], json!([]));
    let (child, mother) = (a["logins"][0].clone(), a["logins"][1].clone());
    assert_eq!(
        (&child["login_id"], &mother["login_id"]),
        (&json!("1"), &json!("P1"))
    );
    assert_eq!(first_login(&app, "HAND1", &child).await, 200);
    assert_eq!(first_login(&app, "HAND1", &mother).await, 200);

    // The same checks as the Excel file, and no new class by the way
    let errors = async |change: Value| {
        let mut wrong = b.clone();
        wrong["id"] = json!("9");
        wrong["srn"] = Value::Null;
        wrong["roll"] = Value::Null;
        for (k, v) in change.as_object().unwrap() {
            wrong[k] = v.clone();
        }
        ok(&app, "POST", "/students", &t, wrong).await["errors"].clone()
    };
    let one = |field: &str, code: &str| json!([{ "field": field, "code": code }]);
    assert_eq!(
        errors(json!({ "dob": "31/02/2015" })).await,
        one("dob", "not_understood")
    );
    assert_eq!(
        errors(json!({ "class": "9" })).await,
        one("class", "not_found")
    );
    assert_eq!(
        errors(json!({ "section": "Z" })).await,
        one("section", "not_found")
    );
    assert_eq!(
        errors(json!({ "roll": "1" })).await,
        one("roll", "already_exists")
    );
    assert_eq!(
        errors(json!({ "srn": "srn-777" })).await,
        one("srn", "already_exists")
    );
    assert_eq!(
        errors(json!({ "id": "1" })).await,
        one("id", "already_exists")
    );
    assert_eq!(errors(json!({ "name": " " })).await, one("name", "empty"));
    assert_eq!(get(&app, "/students", &t).await["total"], 1);
    assert_eq!(get(&app, "/classes", &t).await.as_array().unwrap().len(), 1);

    // A sister: the same parent, no second parent login
    let a = add_student(&app, &t, "2", "5", ("geeta ", "+91 91111 11111")).await;
    assert_eq!(a["logins"].as_array().unwrap().len(), 1, "{a}");

    // Changing
    let id = student_id(&app, &t, "1").await;
    let path = format!("/students/{id}");
    let s = get(&app, &path, &t).await;
    assert_eq!(
        (
            &s["student_id"],
            &s["dob"],
            &s["class_name"],
            &s["section_name"],
            &s["roll_no"]
        ),
        (
            &json!("1"),
            &json!("2015-08-14"),
            &json!("5"),
            &json!("A"),
            &json!(1)
        )
    );
    let guardian = s["parents"][0]["guardian_id"].clone();
    // What was read goes back as it is, with a new name and phone
    let mut change = json!({ "name": "Meena Kumari", "class": "5", "section": "A", "roll": "1",
        "dob": s["dob"], "srn": "SRN-777",
        "parents": [{ "guardian_id": guardian, "name": "Geeta Devi", "phone": "9444444444", "relation": "MOTHER" }] });
    assert_eq!(
        ok(&app, "PUT", &path, &t, change.clone()).await["errors"],
        json!([])
    );
    let row = get(&app, "/students?search=Meena", &t).await["rows"][0].clone();
    assert_eq!(row["parents"][0]["name"], "Geeta Devi");
    assert_eq!(row["parents"][0]["phone"], "9444444444");
    let me = try_login(&app, "HAND1", "1", child["password"].as_str().unwrap()).await;
    let me = get(&app, "/me", me.body["access_token"].as_str().unwrap()).await;
    assert_eq!(me["name"], "Meena Kumari");
    let sister = student_id(&app, &t, "2").await;
    let b2 = json!({ "name": "Child 2", "class": "5", "section": "A", "roll": "1" });
    let a = ok(&app, "PUT", &format!("/students/{sister}"), &t, b2).await;
    assert_eq!(a["errors"], one("roll", "already_exists"));
    // No section is not the default section
    let b3 = json!({ "name": "Child 2", "class": "5", "roll": "1" });
    let a = ok(&app, "PUT", &format!("/students/{sister}"), &t, b3).await;
    assert_eq!(a["errors"], one("section", "empty"));
    // An error of a parent says which one
    change["parents"][0]["phone"] = json!("12");
    assert_eq!(
        ok(&app, "PUT", &path, &t, change.clone()).await["errors"],
        json!([{ "field": "phone", "code": "not_understood", "parent": guardian }])
    );
    change["parents"][0]["phone"] = json!("9444444444");
    // Personal details are named in the log, never shown
    change["dob"] = json!("03/03/2016");
    change["address"] = json!("Gali Number Seven");
    change["blood"] = json!("AB+");
    assert_eq!(
        ok(&app, "PUT", &path, &t, change.clone()).await["errors"],
        json!([])
    );
    let log = get(&app, "/audit-logs", &t).await.to_string();
    assert!(log.contains("\"address\"") && log.contains("\"dob\""));
    for secret in ["2016-03-03", "2015-08-14", "Gali Number Seven", "AB+"] {
        assert!(!log.contains(secret), "{secret} is in the log");
    }
    let doc = serde_json::to_value(openapi()).unwrap();
    assert!(doc["components"]["schemas"]["StudentChange"]["properties"]["parents"].is_object());
    change["parents"][0]["guardian_id"] = json!(0);
    assert_eq!(
        send(&app, "PUT", &path, &t, Some(change.clone()))
            .await
            .status,
        404
    );
    change["id"] = json!("7");
    assert_eq!(
        send(&app, "PUT", &path, &t, Some(change.clone()))
            .await
            .status,
        422,
        "the ID never changes"
    );

    // Leaving: the parent stays while one child does
    let status = async |id: u64, to: &str| {
        let path = format!("/students/{id}/status");
        ok(&app, "PUT", &path, &t, json!({ "status": to })).await
    };
    let token = try_login(&app, "HAND1", "1", child["password"].as_str().unwrap()).await;
    let token = token.body["access_token"].as_str().unwrap().to_string();
    status(id, "LEFT").await;
    status(id, "LEFT").await;
    assert_eq!(send(&app, "GET", "/me", &token, None).await.status, 401);
    assert_eq!(first_login(&app, "HAND1", &child).await, 401);
    assert_eq!(first_login(&app, "HAND1", &mother).await, 200);
    let s = get(&app, &path, &t).await;
    assert_eq!(s["status"], "LEFT");
    assert!(s["left_on"].is_string());
    status(sister, "LEFT").await;
    assert_eq!(first_login(&app, "HAND1", &mother).await, 401);
    assert_eq!(get(&app, "/students", &t).await["total"], 0);
    assert_eq!(get(&app, "/students?left=true", &t).await["total"], 2);
    assert_eq!(
        get(&app, "/classes", &t).await[0]["sections"][0]["students"],
        0
    );
    status(id, "ACTIVE").await;
    assert_eq!(first_login(&app, "HAND1", &child).await, 200);
    assert_eq!(first_login(&app, "HAND1", &mother).await, 200);
    assert_eq!(get(&app, &path, &t).await["left_on"], Value::Null);

    // Coming back opens no login that was blocked for another reason
    let block = format!("/users/{}/active", mother["user_id"]);
    let allow = json!({ "is_active": true });
    ok(&app, "PUT", &block, &t, json!({ "is_active": false })).await;
    status(sister, "ACTIVE").await;
    assert_eq!(
        first_login(&app, "HAND1", &mother).await,
        401,
        "another child was here"
    );
    ok(&app, "PUT", &block, &t, allow.clone()).await;
    status(sister, "LEFT").await;
    teacher_role("HAND1", &mother["user_id"], true).await;
    ok(&app, "PUT", &block, &t, json!({ "is_active": false })).await;
    status(id, "LEFT").await;
    status(id, "ACTIVE").await;
    assert_eq!(
        first_login(&app, "HAND1", &mother).await,
        401,
        "she works here"
    );
    ok(&app, "PUT", &block, &t, allow).await;

    // Changed as staff or as a parent, it is the same person
    let staff = format!("/staff/{}", mother["user_id"]);
    let b = json!({ "name": "Geeta Rani", "phone": "9555555555" });
    assert_eq!(ok(&app, "PUT", &staff, &t, b).await["errors"], json!([]));
    let parent = get(&app, &path, &t).await["parents"][0].clone();
    assert_eq!(
        (&parent["name"], &parent["phone"]),
        (&json!("Geeta Rani"), &json!("9555555555"))
    );
    change["parents"][0]["guardian_id"] = guardian;
    change.as_object_mut().unwrap().remove("id");
    assert_eq!(
        ok(&app, "PUT", &path, &t, change).await["errors"],
        json!([])
    );
    let s = get(&app, &staff, &t).await;
    assert_eq!(
        (&s["name"], &s["phone"]),
        (&json!("Geeta Devi"), &json!("9444444444"))
    );

    // A new child of a parent whose login was stopped opens it again. Not a teacher any more
    teacher_role("HAND1", &mother["user_id"], false).await;
    status(id, "LEFT").await;
    add_student(&app, &t, "3", "5", ("Geeta Devi", "9444444444")).await;
    assert_eq!(first_login(&app, "HAND1", &mother).await, 200);
    let log = get(&app, "/audit-logs", &t).await.to_string();
    assert!(log.contains("student_left") && log.contains("student_changed"));
    for secret in [
        "9444444444",
        "9111111111",
        "SRN-777",
        child["password"].as_str().unwrap(),
    ] {
        assert!(!log.contains(secret), "{secret} is in the log");
    }
}

#[tokio::test]
async fn the_school_moves_to_the_next_year() {
    let app = app(19).await;
    let t = new_school(&app, "YEAR1").await;
    for class in ["5", "6"] {
        let b = json!({ "name": class, "sections": ["A"] });
        ok(&app, "POST", "/classes", &t, b).await;
    }
    let classes = get(&app, "/classes", &t).await;
    let five = classes[0]["sections"][0]["id"].clone();
    let six = classes[1]["sections"][0]["id"].clone();
    let b = json!({ "id": "T1", "name": "Ravi", "role": "Teacher" });
    let teacher = ok(&app, "POST", "/staff", &t, b).await["logins"][0]["user_id"].clone();
    // T2's login will be blocked and T3 will stop teaching before the new year starts
    let mut gone = vec![];
    for (id, subject) in [("T2", "Maths"), ("T3", "Hindi")] {
        let b = json!({ "id": id, "name": id, "role": "Teacher" });
        let user = ok(&app, "POST", "/staff", &t, b).await["logins"][0]["user_id"].clone();
        let subject = ok(&app, "POST", "/subjects", &t, json!({ "name": subject })).await;
        gone.push(json!({ "subject_id": subject["id"], "user_id": user }));
    }
    let path = format!("/sections/{five}/teachers");
    let b = json!({ "class_teacher": teacher, "subjects": gone });
    ok(&app, "PUT", &path, &t, b).await;
    let url = format!("/users/{}/active", gone[0]["user_id"]);
    ok(&app, "PUT", &url, &t, json!({ "is_active": false })).await;
    let url = format!("/staff/{}/roles", gone[1]["user_id"]);
    ok(&app, "PUT", &url, &t, json!({ "roles": ["DRIVER"] })).await;

    // 1 to 4 are in class 5, 5 and 6 in class 6
    let mut logins = vec![];
    for n in 1..=6 {
        let (id, class) = (n.to_string(), if n < 5 { "5" } else { "6" });
        let phone = format!("900000000{n}");
        let a = add_student(&app, &t, &id, class, (&format!("Parent {n}"), &phone)).await;
        logins.push(a["logins"].clone());
    }
    let mut ids = vec![];
    for n in 1..=6 {
        ids.push(student_id(&app, &t, &n.to_string()).await);
    }
    let years = get(&app, "/years", &t).await;
    assert_eq!(
        (&years[0]["students"], &years[0]["not_moved"]),
        (&json!(6), &json!(6))
    );
    let old = years[0]["id"].clone();

    let up5 = format!("/sections/{five}/move-up");
    let up6 = format!("/sections/{six}/move-up");
    let one = |n: usize, outcome: &str, to: Option<&Value>| json!({ "students": [{ "id": ids[n - 1], "outcome": outcome, "section_id": to }] });
    refused(&app, "PUT", &up5, &t, one(1, "LEFT", None), "no_next_year").await;
    let next = ok(&app, "POST", "/years", &t, json!({})).await["id"].clone();
    refused(&app, "POST", "/years", &t, json!({}), "next_year_exists").await;
    for (n, outcome, to) in [
        (1, "PROMOTED", Some(&five)),
        (1, "PROMOTED", None),
        (1, "REPEATED", Some(&six)),
        (1, "PASSED_OUT", Some(&six)),
        (1, "STUDYING", Some(&five)),
    ] {
        refused(&app, "PUT", &up5, &t, one(n, outcome, to), "move_up_wrong").await;
    }
    let twice = json!({ "students": [
        { "id": ids[0], "outcome": "LEFT", "section_id": null },
        { "id": ids[0], "outcome": "LEFT", "section_id": null },
    ] });
    refused(&app, "PUT", &up5, &t, twice, "move_up_wrong").await;
    // A student of another section
    let a = send(&app, "PUT", &up5, &t, Some(one(5, "LEFT", None))).await;
    assert_eq!(a.status, 404);
    let start = format!("/years/{next}/start");
    refused(&app, "POST", &start, &t, json!({}), "students_not_moved").await;

    let plan = json!({ "students": [
        { "id": ids[0], "outcome": "PROMOTED", "section_id": six },
        { "id": ids[1], "outcome": "REPEATED", "section_id": five },
        { "id": ids[2], "outcome": "LEFT", "section_id": null },
        { "id": ids[3], "outcome": "PROMOTED", "section_id": six },
    ] });
    ok(&app, "PUT", &up5, &t, plan.clone()).await;
    ok(&app, "PUT", &up5, &t, plan).await;
    let outcomes = async |path: &str| {
        let a = get(&app, path, &t).await;
        let rows = a["students"].as_array().unwrap();
        rows.iter()
            .map(|r| {
                (
                    r["outcome"].as_str().unwrap().to_string(),
                    r["to_class"].clone(),
                )
            })
            .collect::<Vec<_>>()
    };
    let to = |outcome: &str, class: Option<&str>| (outcome.to_string(), json!(class));
    assert_eq!(
        outcomes(&up5).await,
        [
            to("PROMOTED", Some("6")),
            to("REPEATED", Some("5")),
            to("LEFT", None),
            to("PROMOTED", Some("6"))
        ]
    );
    assert_eq!(
        get(&app, "/students", &t).await["total"],
        6,
        "nothing has changed yet"
    );
    ok(&app, "PUT", &up5, &t, one(4, "STUDYING", None)).await;
    assert_eq!(outcomes(&up5).await[3], to("STUDYING", None));

    // A plan made for the old class is taken back when the class is changed by hand
    ok(&app, "PUT", &up5, &t, one(4, "PROMOTED", Some(&six))).await;
    let b = json!({ "name": "Child 4", "class": "6", "section": "A" });
    let a = ok(&app, "PUT", &format!("/students/{}", ids[3]), &t, b).await;
    assert_eq!(a["errors"], json!([]));
    let b = json!({ "students": [
        { "id": ids[4], "outcome": "PASSED_OUT", "section_id": null },
        { "id": ids[5], "outcome": "REPEATED", "section_id": six },
    ] });
    ok(&app, "PUT", &up6, &t, b).await;
    refused(&app, "POST", &start, &t, json!({}), "students_not_moved").await;
    assert_eq!(outcomes(&up6).await[0], to("STUDYING", None), "student 4");
    ok(&app, "PUT", &up6, &t, one(4, "REPEATED", Some(&six))).await;

    // A student without a class this year has not been moved either
    {
        use sea_orm::{ColumnTrait, EntityTrait, QueryFilter};
        use vidya_api::models::student_enrollments as en;
        let db = school_db("YEAR1").await;
        let q = en::Entity::delete_many()
            .filter(en::Column::StudentId.eq(ids[5]))
            .filter(en::Column::AcademicYearId.eq(old.as_u64().unwrap()));
        assert_eq!(db.delete(q).await.unwrap(), 1);
        db.commit().await.unwrap();
    }
    assert_eq!(get(&app, "/years", &t).await[0]["not_moved"], 1);
    refused(&app, "POST", &start, &t, json!({}), "students_not_moved").await;
    let b = json!({ "name": "Child 6", "class": "6", "section": "A" });
    let a = ok(&app, "PUT", &format!("/students/{}", ids[5]), &t, b).await;
    assert_eq!(a["errors"], json!([]));
    ok(&app, "PUT", &up6, &t, one(6, "REPEATED", Some(&six))).await;

    let first = format!("/years/{old}/start");
    refused(&app, "POST", &first, &t, json!({}), "year_order").await;
    ok(&app, "POST", &start, &t, json!({})).await;
    refused(&app, "POST", &start, &t, json!({}), "year_order").await;

    let years = get(&app, "/years", &t).await;
    assert_eq!(
        (&years[0]["is_current"], &years[0]["students"]),
        (&json!(false), &json!(6))
    );
    assert_eq!(
        (
            &years[1]["is_current"],
            &years[1]["students"],
            &years[1]["not_moved"]
        ),
        (&json!(true), &json!(4), &json!(4))
    );
    let list = get(&app, "/students", &t).await;
    let now: Vec<_> = list["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| {
            (
                r["student_id"].as_str().unwrap(),
                r["class_name"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(now, [("2", "5"), ("1", "6"), ("4", "6"), ("6", "6")]);
    assert_eq!(get(&app, "/students?left=true", &t).await["total"], 2);
    for (n, status) in [(3, "LEFT"), (5, "ALUMNI")] {
        let s = get(&app, &format!("/students/{}", ids[n - 1]), &t).await;
        assert_eq!(s["status"], status);
        assert!(s["left_on"].is_string());
        for login in logins[n - 1].as_array().unwrap() {
            assert_eq!(first_login(&app, "YEAR1", login).await, 401, "{n}");
        }
    }
    for login in logins[0].as_array().unwrap() {
        assert_eq!(first_login(&app, "YEAR1", login).await, 200);
    }
    let now = get(&app, &path, &t).await;
    assert_eq!(now["class_teacher"]["name"], "Ravi");
    assert_eq!(now["subjects"], json!([]), "they do not teach any more");

    // Passed out is not "left", and an edit puts nobody who has gone into a class
    let alumni = format!("/students/{}", ids[4]);
    let gone = json!({ "status": "LEFT" });
    refused(
        &app,
        "PUT",
        &format!("{alumni}/status"),
        &t,
        gone,
        "already_gone",
    )
    .await;
    let b = json!({ "name": "Child 5", "class": "6", "section": "A" });
    assert_eq!(ok(&app, "PUT", &alumni, &t, b).await["errors"], json!([]));
    assert_eq!(get(&app, &alumni, &t).await["class_id"], Value::Null);

    // Coming back in a later year needs a class
    let three = format!("/students/{}", ids[2]);
    let status = format!("{three}/status");
    let back = |section: Value| json!({ "status": "ACTIVE", "section_id": section });
    refused(&app, "PUT", &status, &t, back(Value::Null), "class_needed").await;
    refused(&app, "PUT", &status, &t, back(json!(0)), "not_found").await;
    assert_eq!(get(&app, &three, &t).await["status"], "LEFT");
    ok(&app, "PUT", &status, &t, back(six.clone())).await;
    // With a class already, the section is not looked at
    ok(&app, "PUT", &status, &t, json!({ "status": "LEFT" })).await;
    ok(&app, "PUT", &status, &t, back(five.clone())).await;
    let s = get(&app, &three, &t).await;
    assert_eq!(
        (
            &s["status"],
            &s["class_name"],
            &s["section_id"],
            &s["roll_no"]
        ),
        (&json!("ACTIVE"), &json!("6"), &six, &Value::Null)
    );
    let a = get(&app, &up5, &t).await;
    assert_eq!(
        (&a["next_year"], &a["students"][0]["outcome"]),
        (&Value::Null, &json!("STUDYING"))
    );
}

// ── Pictures ────────────────────────────────────────────────────────────────

struct File {
    status: StatusCode,
    headers: axum::http::HeaderMap,
    bytes: Vec<u8>,
}

impl File {
    fn header(&self, name: &str) -> &str {
        self.headers.get(name).map_or("", |v| v.to_str().unwrap())
    }
    fn size(&self) -> (u32, u32) {
        let picture = image::load_from_memory(&self.bytes).unwrap();
        (picture.width(), picture.height())
    }
}

async fn fetch(app: &Router, path: &str, token: &str, etag: &str) -> File {
    let mut r = Request::get(format!("/api/v1{path}"));
    if !token.is_empty() {
        r = r.header("authorization", format!("Bearer {token}"));
    }
    if !etag.is_empty() {
        r = r.header("if-none-match", etag);
    }
    let r = app
        .clone()
        .oneshot(r.body(Body::empty()).unwrap())
        .await
        .unwrap();
    let (status, headers) = (r.status(), r.headers().clone());
    let bytes = axum::body::to_bytes(r.into_body(), 50_000_000)
        .await
        .unwrap()
        .to_vec();
    File {
        status,
        headers,
        bytes,
    }
}

fn encoded(picture: image::DynamicImage, format: image::ImageFormat) -> Vec<u8> {
    let mut out = std::io::Cursor::new(vec![]);
    picture.write_to(&mut out, format).unwrap();
    out.into_inner()
}

/// Transparent, with a solid square in the middle.
fn png(width: u32, height: u32) -> Vec<u8> {
    let picture = image::RgbaImage::from_fn(width, height, |x, y| {
        let inside = |v: u32, of: u32| v >= of / 4 && v < of * 3 / 4;
        let solid = inside(x, width) && inside(y, height);
        image::Rgba([200, 60, 0, if solid { 255 } else { 0 }])
    });
    encoded(picture.into(), image::ImageFormat::Png)
}

/// Something like a camera's photo: soft light, a few shapes and grain.
fn photo(width: u32, height: u32) -> image::RgbImage {
    let mut seed = 1u32;
    image::RgbImage::from_fn(width, height, |x, y| {
        seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
        let grain = (seed >> 16) % 13;
        let (fx, fy) = (x as f32 / width as f32, y as f32 / height as f32);
        let near = |cx: f32, cy: f32, r: f32| ((fx - cx).hypot(fy - cy) < r) as u32 as f32;
        let face = near(0.5, 0.4, 0.18);
        let shirt = near(0.5, 1.0, 0.4);
        let wave = (fx * 40.0).sin() * (fy * 31.0).cos() * 12.0;
        let pixel = |v: f32| (v + wave + grain as f32).clamp(0.0, 255.0) as u8;
        image::Rgb([
            pixel(60.0 + 100.0 * fx + 90.0 * face - 40.0 * shirt),
            pixel(90.0 + 80.0 * fy + 40.0 * face - 40.0 * shirt),
            pixel(150.0 - 60.0 * face + 60.0 * shirt),
        ])
    })
}

/// A JPEG with what a phone writes into it: how it was held (turned a quarter), and where it was.
fn with_exif(jpeg: &[u8]) -> Vec<u8> {
    let mut exif =
        b"Exif\0\0MM\0\x2a\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06\0\0\0\0\0\0".to_vec();
    exif.extend(b"SECRET-PLACE 29.1492N 75.7217E");
    let length = (exif.len() as u16 + 2).to_be_bytes();
    [&jpeg[..2], &[0xff, 0xe1], &length, &exif, &jpeg[2..]].concat()
}

fn has(bytes: &[u8], text: &str) -> bool {
    bytes.windows(text.len()).any(|w| w == text.as_bytes())
}

/// Where the test server keeps a key.
fn on_disk(key: &str) -> std::path::PathBuf {
    let dir = std::env::var("FILES_DIR").unwrap_or(".data/files".into());
    std::path::Path::new(&dir).join(key)
}

/// The photo of a student as the database has it: its id and row.
async fn photo_row(school: &str, student: u64) -> (u64, vidya_api::models::files::Model) {
    use sea_orm::EntityTrait;
    use vidya_api::models::{files, students};
    let db = school_db(school).await;
    let q = students::Entity::find_by_id(student);
    let id = db.one(q).await.unwrap().unwrap().photo_file_id.unwrap();
    let q = files::Entity::find_by_id(id);
    (id, db.one(q).await.unwrap().unwrap())
}

#[tokio::test]
async fn pictures_are_small_private_and_replaced() {
    let app = app(30).await;
    let admin = login(&app, "ABC01", "ADMIN1").await;
    let (own, other) = (
        student_id(&app, &admin, "1003").await,
        student_id(&app, &admin, "1001").await,
    );
    let path = format!("/students/{own}/photo");
    assert_eq!(fetch(&app, &path, &admin, "").await.status, 404);

    // Left red, right blue, and the phone was held so that red is the top
    let halves = image::RgbImage::from_fn(1200, 900, |x, _| {
        image::Rgb(if x < 600 { [220, 0, 0] } else { [0, 0, 220] })
    });
    let upload = with_exif(&encoded(halves.into(), image::ImageFormat::Jpeg));
    assert!(has(&upload, "Exif") && has(&upload, "SECRET-PLACE"));
    let a = send_file(&app, "PUT", &path, &admin, &upload).await;
    assert_eq!(a.status, 204, "{}", a.body);
    let (first, row) = photo_row("ABC01", own).await;
    let small_key = row.storage_key.replace(".webp", "-s.webp");
    let (big, small) = (
        std::fs::read(on_disk(&row.storage_key)).unwrap(),
        std::fs::read(on_disk(&small_key)).unwrap(),
    );
    assert!(row.storage_key.starts_with("schools/") && row.storage_key.contains("/photos/"));
    assert_eq!(
        (
            row.original_name.as_str(),
            row.mime.as_str(),
            row.purpose.as_str()
        ),
        ("photo.webp", "image/webp", "STUDENT_PHOTO")
    );
    assert_eq!(row.size_bytes as usize, big.len() + small.len());
    for stored in [&big, &small] {
        for left_over in ["Exif", "EXIF", "SECRET-PLACE"] {
            assert!(!has(stored, left_over), "{left_over} was kept");
        }
    }
    let turned = image::load_from_memory(&big).unwrap().into_rgb8();
    assert_eq!(turned.dimensions(), (512, 512));
    let (top, bottom) = (turned.get_pixel(256, 20), turned.get_pixel(256, 490));
    assert!(top[0] > 150 && top[2] < 80, "top is red: {top:?}");
    assert!(
        bottom[2] > 150 && bottom[0] < 80,
        "bottom is blue: {bottom:?}"
    );

    // Served as stored, never for the next person at the same computer
    let got = fetch(&app, &path, &admin, "").await;
    assert_eq!((got.status.as_u16(), &got.bytes), (200, &big));
    assert_eq!(got.header("content-type"), "image/webp");
    assert_eq!(got.header("cache-control"), "private, no-cache");
    assert_eq!(got.header("vary"), "Authorization");
    assert_eq!(got.header("x-content-type-options"), "nosniff");
    let little = fetch(&app, &format!("{path}?size=small"), &admin, "").await;
    assert_eq!((little.size(), &little.bytes), ((128, 128), &small));
    assert_ne!(little.header("etag"), got.header("etag"));
    // A browser that has it is answered without asking storage
    let away = on_disk(&format!("{}.away", row.storage_key));
    std::fs::rename(on_disk(&row.storage_key), &away).unwrap();
    let again = fetch(&app, &path, &admin, got.header("etag")).await;
    assert_eq!((again.status.as_u16(), again.bytes.len()), (304, 0));
    assert_eq!(again.header("cache-control"), "private, no-cache");
    std::fs::rename(away, on_disk(&row.storage_key)).unwrap();
    // But not without the right to see it
    let stranger = login(&app, "ABC01", "P1001").await;
    let refused = fetch(&app, &path, &stranger, got.header("etag")).await;
    assert_eq!(refused.status, 404);
    // Everything else still must not be kept anywhere
    for (path, token) in [
        ("/me", &admin),
        (path.as_str(), &stranger),
        (path.as_str(), &String::new()),
    ] {
        let r = fetch(&app, path, token, "").await;
        assert_eq!(r.header("cache-control"), "no-store", "{path}");
    }

    // The size of a normal photo
    let a = send_file(
        &app,
        "PUT",
        &path,
        &admin,
        &encoded(photo(1600, 1200).into(), image::ImageFormat::Jpeg),
    )
    .await;
    assert_eq!(a.status, 204, "{}", a.body);
    let big = fetch(&app, &path, &admin, "").await;
    let little = fetch(&app, &format!("{path}?size=small"), &admin, "").await;
    assert_eq!((big.size(), little.size()), ((512, 512), (128, 128)));
    assert!(big.bytes.len() < 50_000, "{}", big.bytes.len());
    assert!(little.bytes.len() < 6_000, "{}", little.bytes.len());
    // The one before is gone, from the database and from storage
    let (second, replaced) = photo_row("ABC01", own).await;
    assert_ne!(first, second);
    assert!(!on_disk(&row.storage_key).exists() && !on_disk(&small_key).exists());
    {
        use sea_orm::EntityTrait;
        let db = school_db("ABC01").await;
        let q = vidya_api::models::files::Entity::find_by_id(first);
        assert!(db.one(q).await.unwrap().is_none());
    }

    // What the lists say
    let listed = get(&app, "/students?search=1003", &admin).await;
    assert_eq!(listed["rows"][0]["photo"], second);
    assert_eq!(
        get(&app, &format!("/students/{own}"), &admin).await["photo"],
        second
    );
    let me = get(&app, "/me", &login(&app, "ABC01", "1003").await).await;
    assert_eq!(me["students"][0]["photo"], second);

    // Who sees whose. 1001 and 1002 are children of P1001, 1003 of the teacher T1
    let a = send_file(
        &app,
        "PUT",
        &format!("/students/{other}/photo"),
        &admin,
        &png(200, 300),
    )
    .await;
    assert_eq!(a.status, 204, "{}", a.body);
    let mut tokens = BTreeMap::new();
    for id in [
        "ADMIN1", "PRIN1", "ACC1", "T1", "D1", "P1001", "1001", "1002", "1003",
    ] {
        tokens.insert(id, login(&app, "ABC01", id).await);
    }
    let sees = async |path: &str, who: &[&str]| {
        for (id, token) in &tokens {
            let status = fetch(&app, path, token, "").await.status.as_u16();
            let may = if who.contains(id) { 200 } else { 404 };
            assert_eq!(status, may, "{path} as {id}");
        }
        assert_eq!(fetch(&app, path, "", "").await.status, 401);
    };
    sees(&path, &["ADMIN1", "PRIN1", "ACC1", "T1", "1003"]).await;
    sees(
        &format!("/students/{other}/photo"),
        &["ADMIN1", "PRIN1", "ACC1", "T1", "P1001", "1001"],
    )
    .await;
    sees("/students/0/photo", &[]).await;

    // Staff
    let staff = async |id: &str| {
        let found = get(&app, &format!("/staff?search={id}"), &admin).await;
        found["rows"][0].clone()
    };
    for id in ["D1", "PRIN1"] {
        let path = format!("/staff/{}/photo", staff(id).await["user_id"]);
        let a = send_file(&app, "PUT", &path, &admin, &png(90, 90)).await;
        assert_eq!(a.status, 204, "{}", a.body);
        sees(&path, &["ADMIN1", "PRIN1", "ACC1", id]).await;
    }
    let driver = staff("D1").await;
    assert!(driver["photo"].is_u64());
    let detail = format!("/staff/{}", driver["user_id"]);
    assert_eq!(get(&app, &detail, &admin).await["photo"], driver["photo"]);
    let gone = format!("{detail}/photo");
    assert_eq!(send(&app, "DELETE", &gone, &admin, None).await.status, 204);
    assert_eq!(staff("D1").await["photo"], Value::Null);
    let child = get(&app, "/students?search=1001", &admin).await["rows"][0]["user_id"].clone();
    let not_staff = format!("/staff/{child}/photo");
    let a = send_file(&app, "PUT", &not_staff, &admin, &png(90, 90)).await;
    assert_eq!(a.status, 404);
    let a = send_file(&app, "PUT", "/students/0/photo", &admin, &png(90, 90)).await;
    assert_eq!(a.status, 404);

    // What is no picture
    for (file, code) in [
        (b"hello".to_vec(), "picture_wrong"),
        (b"GIF89a\x01\0\x01\0\0\0\0;".to_vec(), "picture_wrong"),
        (png(100, 100)[..60].to_vec(), "picture_wrong"),
        (png(8001, 4), "picture_wrong"),
        (vec![0; 5 * 1024 * 1024 + 1], "file_too_big"),
    ] {
        let a = send_file(&app, "PUT", &path, &admin, &file).await;
        assert_eq!(
            (a.status.as_u16(), a.body["code"].as_str()),
            (422, Some(code))
        );
    }
    // A very long one is cut before it is scaled
    let a = send_file(&app, "PUT", &path, &admin, &png(8000, 2)).await;
    assert_eq!(a.status, 204, "{}", a.body);
    assert!(!on_disk(&replaced.storage_key).exists());

    // Removed
    let (_, last) = photo_row("ABC01", own).await;
    assert_eq!(send(&app, "DELETE", &path, &admin, None).await.status, 204);
    assert!(!on_disk(&last.storage_key).exists());
    assert_eq!(fetch(&app, &path, &admin, "").await.status, 404);
    assert_eq!(send(&app, "DELETE", &path, &admin, None).await.status, 204);
    let listed = get(&app, "/students?search=1003", &admin).await;
    assert_eq!(listed["rows"][0]["photo"], Value::Null);

    let log = get(&app, "/audit-logs", &admin).await.to_string();
    assert!(log.contains("photo_changed") && log.contains("photo_removed"));
}

#[tokio::test]
async fn a_school_has_a_logo_and_a_phone() {
    let app = app(31).await;
    let t = new_school(&app, "LOGO1").await;
    let brand = async || get(&app, "/schools/LOGO1/branding", "").await;
    let open = "/schools/LOGO1/logo";
    assert_eq!(brand().await["logo"], Value::Null);
    assert_eq!(fetch(&app, open, "", "").await.status, 404);

    let a = send_file(&app, "PUT", "/school/logo", &t, &png(63, 200)).await;
    assert_eq!(a.body["code"], "picture_small");
    let a = send_file(&app, "PUT", "/school/logo", &t, b"<svg/>").await;
    assert_eq!(a.body["code"], "picture_wrong");

    // Open before login, keeps its shape and what can be seen through
    let a = send_file(&app, "PUT", "/school/logo", &t, &png(300, 200)).await;
    assert_eq!(a.status, 204, "{}", a.body);
    let first = brand().await["logo"].as_str().unwrap().to_string();
    assert!(first.starts_with("/api/v1/schools/LOGO1/logo?v="));
    assert_eq!(get(&app, "/me", &t).await["school"]["logo"], first);
    let versioned = first.strip_prefix("/api/v1").unwrap();
    let got = fetch(&app, versioned, "", "").await;
    assert_eq!((got.status.as_u16(), got.size()), (200, (300, 200)));
    assert_eq!(got.header("content-type"), "image/webp");
    assert_eq!(
        got.header("cache-control"),
        "public, max-age=31536000, immutable"
    );
    let seen = image::load_from_memory(&got.bytes).unwrap().into_rgba8();
    assert_eq!(
        (seen.get_pixel(2, 2)[3], seen.get_pixel(150, 100)[3]),
        (0, 255)
    );
    for other in [open, "/schools/LOGO1/logo?v=old"] {
        let got = fetch(&app, other, "", "").await;
        assert_eq!(got.header("cache-control"), "public, max-age=300");
    }
    let again = fetch(&app, open, "", got.header("etag")).await;
    assert_eq!(again.status, 304);

    // A new one has a new address, and a big one is made to fit
    let a = send_file(&app, "PUT", "/school/logo", &t, &png(2000, 1000)).await;
    assert_eq!(a.status, 204, "{}", a.body);
    assert_ne!(brand().await["logo"], first.as_str());
    assert_eq!(fetch(&app, open, "", "").await.size(), (512, 256));
    let dir = fetch(&app, open, "", "")
        .await
        .header("etag")
        .replace('"', "");
    let school = school_db("LOGO1").await.school_id();
    let logos = on_disk(&format!("schools/{school}/logo"));
    let kept: Vec<_> = std::fs::read_dir(logos)
        .unwrap()
        .map(|f| f.unwrap().file_name().into_string().unwrap())
        .collect();
    assert_eq!(kept, [dir], "the old logo is deleted");

    assert_eq!(
        send(&app, "DELETE", "/school/logo", &t, None).await.status,
        204
    );
    assert_eq!(brand().await["logo"], Value::Null);
    assert_eq!(fetch(&app, open, "", "").await.status, 404);

    // The phone number
    let phone = json!({ "phone": "+91 98765 43210" });
    ok(&app, "PUT", "/school/contact", &t, phone).await;
    assert_eq!(brand().await["phone"], "9876543210");
    let wrong = json!({ "phone": "123" });
    refused(&app, "PUT", "/school/contact", &t, wrong, "phone_wrong").await;
    let a = send(&app, "PUT", "/school/contact", &t, Some(json!({}))).await;
    assert_eq!(a.status, 422, "a missing field removes nothing");
    assert_eq!(brand().await["phone"], "9876543210");
    ok(&app, "PUT", "/school/contact", &t, json!({ "phone": null })).await;
    assert_eq!(brand().await["phone"], Value::Null);

    let log = get(&app, "/audit-logs", &t).await.to_string();
    for action in ["logo_changed", "logo_removed", "contact_changed"] {
        assert!(log.contains(action), "{action}");
    }
    assert!(!log.contains("9876543210"));
}
