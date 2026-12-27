pub mod auth;
pub mod bus;
pub mod byhand;
pub mod crypto;
pub mod db;
pub mod error;
pub mod files;
pub mod import;
pub mod models;
pub mod notify;
pub mod people;
pub mod seed;
pub mod setup;
pub mod superadmin;

use auth::{Allowed, BeforePasswordChange};
use axum::{
    Extension, Router,
    extract::DefaultBodyLimit,
    http::{HeaderName, HeaderValue, header},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use models::Role::{self, *};
use std::sync::Arc;
use tower_http::set_header::SetResponseHeaderLayer;
use utoipa::openapi::security::{Http, HttpAuthScheme, SecurityRequirement, SecurityScheme};
use utoipa_axum::{
    router::{OpenApiRouter, UtoipaMethodRouterExt as _},
    routes,
};

pub struct Settings {
    pub db: db::Db,
    pub jwt_secret: String,
    /// Opens the columns ending in `_enc`. Losing it means setting two-step login up again.
    pub data_key: [u8; 32],
    pub production: bool,
    pub trust_proxy: bool,
    pub files: files::Files,
}
pub type App = Arc<Settings>;

impl Settings {
    /// Refuses to start on a missing or weak setting instead of running unsafely.
    pub async fn from_env() -> Result<Self, String> {
        let get =
            |k: &str| std::env::var(k).map_err(|_| format!("{k} is not set, see .env.example"));
        let production = match get("APP_ENV")?.as_str() {
            "production" => true,
            "development" => false,
            _ => return Err("APP_ENV must be development or production".into()),
        };
        let jwt_secret = get("JWT_SECRET")?;
        if jwt_secret.len() < 32 {
            return Err("JWT_SECRET needs at least 32 characters".into());
        }
        let data_key = STANDARD
            .decode(get("DATA_KEY")?)
            .ok()
            .and_then(|k| k.try_into().ok())
            .ok_or("DATA_KEY must be 32 bytes in base64: openssl rand -base64 32")?;
        let storage = files::Storage::read(production, |k| std::env::var(k).ok())?;
        let files = files::Files::open(storage)?;
        let db = db::Db::connect(&get("DATABASE_URL")?)
            .await
            .map_err(|e| format!("database: {e}"))?;
        Ok(Self {
            db,
            jwt_secret,
            data_key,
            production,
            trust_proxy: std::env::var("TRUST_PROXY").is_ok_and(|v| v == "1"),
            files,
        })
    }
}

const EVERYONE: &[Role] = &[
    SchoolAdmin,
    Principal,
    Accountant,
    Teacher,
    Driver,
    Parent,
    Student,
];
const ADMIN: &[Role] = &[SchoolAdmin];
const HEADS: &[Role] = &[SchoolAdmin, Principal];
pub(crate) const OFFICE: &[Role] = &[SchoolAdmin, Principal, Accountant];

/// Every route and who may use it. A school route without `Allowed` answers 500, never data.
fn api() -> OpenApiRouter<App> {
    let first = OpenApiRouter::new()
        .routes(routes!(auth::me))
        .routes(routes!(auth::change_password))
        .routes(routes!(auth::logout_all))
        .layer(Extension(Allowed(EVERYONE)))
        .layer(Extension(BeforePasswordChange));
    let everyone = OpenApiRouter::new()
        .routes(routes!(auth::two_step_setup))
        .routes(routes!(auth::two_step))
        .routes(routes!(notify::inbox))
        .routes(routes!(notify::seen))
        .routes(routes!(bus::my_trips))
        // Who sees whose photo is decided in the handler
        .routes(routes!(files::student_photo))
        .routes(routes!(files::staff_photo))
        .layer(Extension(Allowed(EVERYONE)));
    let office = OpenApiRouter::new()
        .routes(routes!(people::dashboard))
        .routes(routes!(people::list_classes))
        .routes(routes!(people::list_students))
        .routes(routes!(people::list_staff))
        .routes(routes!(bus::list_trips))
        .routes(routes!(setup::list_years))
        .routes(routes!(setup::list_subjects))
        .routes(routes!(setup::section_teachers))
        .routes(routes!(setup::move_up_plan))
        .routes(routes!(byhand::get_student))
        .routes(routes!(byhand::get_staff))
        .layer(Extension(Allowed(OFFICE)));
    let heads = OpenApiRouter::new()
        .routes(routes!(people::list_audit))
        .layer(Extension(Allowed(HEADS)));
    let admin = OpenApiRouter::new()
        .routes(
            routes!(files::set_student_photo, files::remove_student_photo)
                .layer(DefaultBodyLimit::max(import::MAX_FILE)),
        )
        .routes(
            routes!(files::set_staff_photo, files::remove_staff_photo)
                .layer(DefaultBodyLimit::max(import::MAX_FILE)),
        )
        .routes(
            routes!(files::set_logo, files::remove_logo)
                .layer(DefaultBodyLimit::max(import::MAX_FILE)),
        )
        .routes(routes!(setup::set_contact))
        .routes(routes!(people::set_roles))
        .routes(routes!(people::set_active))
        .routes(routes!(people::reset_passwords))
        .routes(routes!(people::list_requests))
        .routes(routes!(notify::list_sent, notify::send))
        .routes(routes!(bus::add_trip))
        .routes(routes!(bus::change_trip))
        .routes(routes!(setup::add_year))
        .routes(routes!(setup::start_year))
        .routes(routes!(setup::add_class))
        .routes(routes!(setup::rename_class, setup::delete_class))
        .routes(routes!(setup::add_section))
        .routes(routes!(setup::rename_section, setup::delete_section))
        .routes(routes!(setup::add_subject))
        .routes(routes!(setup::change_subject, setup::delete_subject))
        .routes(routes!(setup::set_section_teachers))
        .routes(routes!(setup::move_up))
        .routes(routes!(byhand::add_student))
        .routes(routes!(byhand::change_student))
        .routes(routes!(byhand::set_status))
        .routes(routes!(byhand::add_staff))
        .routes(routes!(byhand::change_staff))
        .routes(routes!(import::student_template))
        .routes(routes!(import::staff_template))
        .routes(routes!(import::list_template))
        .routes(routes!(import::check_recipients).layer(DefaultBodyLimit::max(import::MAX_FILE)))
        .routes(routes!(import::import_students).layer(DefaultBodyLimit::max(import::MAX_FILE)))
        .routes(routes!(import::import_staff).layer(DefaultBodyLimit::max(import::MAX_FILE)))
        .layer(Extension(Allowed(ADMIN)));
    let driver = OpenApiRouter::new()
        .routes(routes!(bus::start))
        .routes(routes!(bus::stop))
        .routes(routes!(bus::place))
        .layer(Extension(Allowed(&[Driver])));
    // Before login
    let open = OpenApiRouter::new()
        .routes(routes!(people::health))
        .routes(routes!(auth::branding))
        .routes(routes!(files::school_logo))
        .routes(routes!(auth::login))
        .routes(routes!(auth::refresh))
        .routes(routes!(auth::logout))
        .routes(routes!(auth::forgot))
        .routes(routes!(auth::super_login))
        .routes(routes!(auth::super_refresh));
    // Guarded by `SuperAuth` in each handler
    let owner = OpenApiRouter::new()
        .routes(routes!(auth::super_logout))
        .routes(routes!(superadmin::list_schools, superadmin::create_school))
        .routes(routes!(superadmin::list_admins))
        .routes(routes!(superadmin::reset_admin))
        .routes(routes!(superadmin::list_audit));
    let v1 = first
        .merge(everyone)
        .merge(office)
        .merge(heads)
        .merge(admin)
        .merge(driver)
        .merge(open)
        .merge(owner);
    OpenApiRouter::new().nest("/api/v1", v1)
}

pub fn openapi() -> utoipa::openapi::OpenApi {
    let mut doc = api().into_openapi();
    doc.info.title = "Vidya API".into();
    doc.info.license = None;
    doc.components.get_or_insert_default().add_security_scheme(
        "login",
        SecurityScheme::Http(Http::new(HttpAuthScheme::Bearer)),
    );
    doc.security = Some(vec![SecurityRequirement::new(
        "login",
        Vec::<String>::new(),
    )]);
    doc
}

pub fn router(app: App) -> Router {
    let (mut router, _) = api().split_for_parts();
    if !app.production {
        router = router.merge(
            utoipa_swagger_ui::SwaggerUi::new("/api/docs").url("/api/openapi.json", openapi()),
        );
    }
    let set = |name: HeaderName, value: &'static str| {
        SetResponseHeaderLayer::overriding(name, HeaderValue::from_static(value))
    };
    // No CORS headers: the web panel is served from the same address, and apps do not need them
    router
        .layer(set(header::X_CONTENT_TYPE_OPTIONS, "nosniff"))
        .layer(set(header::X_FRAME_OPTIONS, "DENY"))
        .layer(set(header::REFERRER_POLICY, "no-referrer"))
        // Only the pictures say something else, in `files.rs`
        .layer(SetResponseHeaderLayer::if_not_present(
            header::CACHE_CONTROL,
            HeaderValue::from_static("no-store"),
        ))
        .with_state(app)
}
