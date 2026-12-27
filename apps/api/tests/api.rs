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
    let mut body =
        b"--x\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.xlsx\"\r\n\r\n"
            .to_vec();
    body.extend(file);
    body.extend(b"\r\n--x--\r\n");
    let r = Request::post(format!("/api/v1{path}"))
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

    // The same password and ID open only the school whose code was typed
    let a = try_login(&app, "NOSUCH", "ADMIN1", seed::PASSWORD).await;
    assert_eq!(a.body["code"], "bad_login");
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
