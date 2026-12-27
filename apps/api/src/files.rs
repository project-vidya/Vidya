//! Photos of students and staff and the school's logo: made small, kept in a private S3 bucket,
//! or in development in a folder. Only this server reads them, after checking who asks.

use crate::{
    App,
    auth::{Auth, my_students, open_school, roles_of},
    db::SchoolDb,
    error::*,
    import::{ImportForm, file_of},
    models::*,
};
use axum::{
    body::Bytes,
    extract::{Multipart, Path, Query, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use image::{
    DynamicImage, GenericImageView, ImageDecoder, ImageFormat, ImageReader, Limits,
    imageops::{self, FilterType},
    metadata::Orientation,
};
use object_store::{
    ClientOptions, ObjectStore, ObjectStoreExt, RetryConfig, aws::AmazonS3Builder,
    local::LocalFileSystem,
};
use sea_orm::{ColumnTrait, EntityTrait, QueryFilter, QuerySelect, Set, sea_query::Expr};
use serde::Deserialize;
use std::{io::Cursor, path::PathBuf, sync::Arc, time::Duration};
use tokio::sync::Semaphore;
use utoipa::{IntoParams, ToSchema};

const STORAGE_DOWN: ApiError = err(StatusCode::SERVICE_UNAVAILABLE, "storage_down");

// ── Storage ─────────────────────────────────────────────────────────────────

/// Where pictures are kept. No `Debug`: it holds the keys.
pub enum Storage {
    S3 {
        bucket: String,
        region: String,
        key_id: String,
        secret: String,
        endpoint: Option<String>,
    },
    Folder(PathBuf),
}

impl Storage {
    /// Reads the settings through `get`. An empty one counts as not set.
    pub fn read(production: bool, get: impl Fn(&str) -> Option<String>) -> Result<Self, String> {
        let get = |k: &str| {
            get(k)
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty())
        };
        const NEEDED: [&str; 4] = [
            "S3_BUCKET",
            "S3_REGION",
            "S3_ACCESS_KEY_ID",
            "S3_SECRET_ACCESS_KEY",
        ];
        let endpoint = get("S3_ENDPOINT");
        match NEEDED.map(&get) {
            [Some(bucket), Some(region), Some(key_id), Some(secret)] => {
                if production
                    && endpoint
                        .as_ref()
                        .is_some_and(|e| !e.starts_with("https://"))
                {
                    return Err("S3_ENDPOINT must start with https:// in production".into());
                }
                Ok(Self::S3 {
                    bucket,
                    region,
                    key_id,
                    secret,
                    endpoint,
                })
            }
            values if endpoint.is_none() && values.iter().all(Option::is_none) => {
                if production {
                    return Err("S3_BUCKET is not set: production keeps pictures only in S3, see .env.example".into());
                }
                Ok(Self::Folder(
                    get("FILES_DIR").unwrap_or(".data/files".into()).into(),
                ))
            }
            values => {
                let missing = NEEDED.iter().zip(values).find(|(_, v)| v.is_none());
                let name = missing.map_or("", |(name, _)| name);
                Err(format!("{name} is not set, but other S3 settings are"))
            }
        }
    }
}

#[derive(Clone)]
pub struct Files(Arc<dyn ObjectStore>);

impl Files {
    pub fn open(storage: Storage) -> Result<Self, String> {
        match storage {
            Storage::Folder(dir) => {
                let fail = |e: String| format!("FILES_DIR {}: {e}", dir.display());
                std::fs::create_dir_all(&dir).map_err(|e| fail(e.to_string()))?;
                let store =
                    LocalFileSystem::new_with_prefix(&dir).map_err(|e| fail(e.to_string()))?;
                Ok(Self(Arc::new(store.with_automatic_cleanup(true))))
            }
            Storage::S3 {
                bucket,
                region,
                key_id,
                secret,
                endpoint,
            } => {
                let plain = endpoint.as_ref().is_some_and(|e| e.starts_with("http://"));
                let client = ClientOptions::new()
                    .with_timeout(Duration::from_secs(10))
                    .with_connect_timeout(Duration::from_secs(5))
                    .with_allow_http(plain);
                let retry = RetryConfig {
                    max_retries: 2,
                    retry_timeout: Duration::from_secs(15),
                    ..Default::default()
                };
                let mut s3 = AmazonS3Builder::new()
                    .with_bucket_name(bucket)
                    .with_region(region)
                    .with_access_key_id(key_id)
                    .with_secret_access_key(secret)
                    .with_client_options(client)
                    .with_retry(retry);
                if let Some(e) = endpoint {
                    s3 = s3.with_endpoint(e);
                }
                Ok(Self(Arc::new(s3.build().map_err(|e| format!("S3: {e}"))?)))
            }
        }
    }

    async fn put(&self, key: &str, bytes: Vec<u8>) -> Res<()> {
        let done = self.0.put(&key.into(), bytes.into()).await;
        done.map(drop).map_err(|e| down(key, e))
    }

    async fn get(&self, key: &str) -> Res<Bytes> {
        let read = async { self.0.get(&key.into()).await?.bytes().await };
        read.await.map_err(|e| match e {
            // Replaced a moment ago
            object_store::Error::NotFound { .. } => {
                tracing::warn!("storage, {key}: not there");
                NOT_FOUND
            }
            e => down(key, e),
        })
    }

    /// The database no longer names it, so a failure is only written to the log.
    async fn remove(&self, key: &str) {
        if let Err(e) = self.0.delete(&key.into()).await
            && !matches!(e, object_store::Error::NotFound { .. })
        {
            down(key, e);
        }
    }
}

/// The log gets what failed, never S3's answer: that can repeat the access key.
fn down(key: &str, e: object_store::Error) -> ApiError {
    let text = e.to_string();
    tracing::error!("storage, {key}: {}", text.split('<').next().unwrap_or(""));
    STORAGE_DOWN
}

/// A person's photo is kept twice: `key` for dialogs, this one for lists.
fn small_key(key: &str) -> String {
    format!("{}-s.webp", key.trim_end_matches(".webp"))
}

/// Changes when the logo does.
fn logo_version(key: &str) -> &str {
    let name = key.rsplit('/').next().unwrap_or(key);
    name.get(..8).unwrap_or(name)
}

pub fn logo_path(code: &str, key: &str) -> String {
    format!("/api/v1/schools/{code}/logo?v={}", logo_version(key))
}

// ── Pictures ────────────────────────────────────────────────────────────────

const SIDE_MAX: u32 = 8000;
const MEMORY_MAX: u64 = 200 * 1024 * 1024;
const BIG: u32 = 512;
const SMALL: u32 = 128;
const LOGO_MIN: u32 = 64;

const WRONG: ApiError = bad("picture_wrong");

/// Pictures take much memory, so only two are made at a time.
static WORKERS: Semaphore = Semaphore::const_new(2);

async fn work<T: Send + 'static>(job: impl FnOnce() -> Res<T> + Send + 'static) -> Res<T> {
    let turn = WORKERS.acquire().await.map_err(internal)?;
    let done = tokio::task::spawn_blocking(move || {
        // Held until the work ends, also when the request is given up
        let _turn = turn;
        job()
    });
    done.await.map_err(|e| {
        tracing::error!("picture: {e}");
        WRONG
    })?
}

/// The picture in an upload, judged by its content, and how the camera was held.
fn open(upload: &[u8]) -> Res<(DynamicImage, Orientation)> {
    let mut reader = ImageReader::new(Cursor::new(upload))
        .with_guessed_format()
        .map_err(|_| WRONG)?;
    if !matches!(
        reader.format(),
        Some(ImageFormat::Jpeg | ImageFormat::Png | ImageFormat::WebP)
    ) {
        return Err(WRONG);
    }
    let mut limits = Limits::default();
    limits.max_image_width = Some(SIDE_MAX);
    limits.max_image_height = Some(SIDE_MAX);
    limits.max_alloc = Some(MEMORY_MAX);
    reader.limits(limits);
    let mut decoder = reader.into_decoder().map_err(|_| WRONG)?;
    if decoder.total_bytes() > MEMORY_MAX {
        return Err(WRONG);
    }
    let turn = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let picture = DynamicImage::from_decoder(decoder).map_err(|_| WRONG)?;
    Ok((picture, turn))
}

/// The new size, as RGB, or RGBA where the picture can be seen through.
fn resized(picture: DynamicImage, width: u32, height: u32) -> DynamicImage {
    if !picture.color().has_alpha() {
        let rgb = DynamicImage::ImageRgb8(picture.into_rgb8());
        return rgb.resize_exact(width, height, FilterType::Lanczos3);
    }
    let mut rgba = picture.into_rgba8();
    // Colours weighted by how solid they are, or the unseen colour of clear pixels leaves an edge
    for p in rgba.pixels_mut() {
        let a = u16::from(p[3]);
        for c in &mut p.0[..3] {
            *c = ((u16::from(*c) * a + 127) / 255) as u8;
        }
    }
    let mut rgba = imageops::resize(&rgba, width, height, FilterType::Lanczos3);
    for p in rgba.pixels_mut() {
        let a = u16::from(p[3]);
        for c in &mut p.0[..3] {
            if let Some(v) = (u16::from(*c) * 255 + a / 2).checked_div(a) {
                *c = v.min(255) as u8;
            }
        }
    }
    DynamicImage::ImageRgba8(rgba)
}

/// `None`: without loss. Takes only what `resized` gives. Nothing else of the upload, such as the
/// place a photo was taken, comes along.
fn webp_of(picture: &DynamicImage, quality: Option<f32>) -> Res<Vec<u8>> {
    let (pixels, w, h) = (picture.as_bytes(), picture.width(), picture.height());
    let encoder = match picture.color().has_alpha() {
        true => webp::Encoder::from_rgba(pixels, w, h),
        false => webp::Encoder::from_rgb(pixels, w, h),
    };
    encoder
        .encode_simple(quality.is_none(), quality.unwrap_or(75.0))
        .map(|bytes| bytes.to_vec())
        .map_err(|e| internal(format!("webp: {e:?}")))
}

/// The middle square of a photo, big and small.
fn person(upload: &[u8]) -> Res<(Vec<u8>, Vec<u8>)> {
    let (picture, turn) = open(upload)?;
    let (w, h) = picture.dimensions();
    let side = w.min(h);
    // Cut first: a very long picture scaled first would need gigabytes
    let square = picture.crop_imm((w - side) / 2, (h - side) / 2, side, side);
    drop(picture);
    let mut big = resized(square, BIG, BIG);
    // Turned last, when it is small. The middle stays the middle
    big.apply_orientation(turn);
    let small = resized(big.clone(), SMALL, SMALL);
    Ok((webp_of(&big, Some(78.0))?, webp_of(&small, Some(72.0))?))
}

/// The whole logo, inside 512 by 512.
fn logo(upload: &[u8]) -> Res<Vec<u8>> {
    let (picture, turn) = open(upload)?;
    let (w, h) = picture.dimensions();
    if w < LOGO_MIN || h < LOGO_MIN {
        return Err(bad("picture_small"));
    }
    let long = w.max(h).max(BIG);
    let fit = |v: u32| ((v * BIG + long / 2) / long).max(1);
    let mut small = resized(picture, fit(w), fit(h));
    small.apply_orientation(turn);
    // Which is smaller depends on the drawing
    let lossy = webp_of(&small, Some(90.0))?;
    let lossless = webp_of(&small, None)?;
    Ok(if lossless.len() < lossy.len() {
        lossless
    } else {
        lossy
    })
}

// ── Changing ────────────────────────────────────────────────────────────────

#[derive(Clone, Copy)]
enum Person {
    Student,
    Staff,
}

/// The photo a person has now. 404 for anybody who is not one. `lock`: until the commit, so two
/// uploads at once cannot both leave a photo behind.
async fn photo_of(db: &SchoolDb, who: Person, id: u64, lock: bool) -> Res<Option<u64>> {
    Ok(match who {
        Person::Student => {
            let mut q = students::Entity::find_by_id(id);
            if lock {
                q = q.lock_exclusive();
            }
            db.one(q).await?.ok_or(NOT_FOUND)?.photo_file_id
        }
        Person::Staff => {
            if !roles_of(db, id).await?.iter().any(|r| STAFF.contains(r)) {
                return Err(NOT_FOUND);
            }
            let mut q = users::Entity::find_by_id(id);
            if lock {
                q = q.lock_exclusive();
            }
            db.one(q).await?.ok_or(NOT_FOUND)?.photo_file_id
        }
    })
}

/// New objects first, then the database, then the old objects. `None`: remove the photo.
async fn change_photo(
    app: App,
    a: Auth,
    who: Person,
    id: u64,
    upload: Option<Multipart>,
) -> Res<StatusCode> {
    let db = &a.db;
    // Before any work is done for somebody who is not there
    photo_of(db, who, id, false).await?;
    // shortcut: one of the 20 database connections waits while a picture is received, made and
    // stored; give it back in between if many admins ever upload at once
    let new = match upload {
        Some(form) => {
            let bytes = file_of(form).await?;
            let (big, small) = work(move || person(&bytes)).await?;
            let school = db.school_id();
            let key = format!(
                "schools/{school}/photos/{}.webp",
                uuid::Uuid::new_v4().simple()
            );
            let size = (big.len() + small.len()) as u32;
            // shortcut: if saving fails from here on, or a delete below does, objects stay in
            // storage that no row names; sweep them once that takes real space
            app.files.put(&key, big).await?;
            app.files.put(&small_key(&key), small).await?;
            Some((key, size))
        }
        None => None,
    };
    let old = match photo_of(db, who, id, true).await? {
        Some(file) => db.one(files::Entity::find_by_id(file)).await?,
        None => None,
    };
    if new.is_none() && old.is_none() {
        return Ok(StatusCode::NO_CONTENT);
    }
    let action = if new.is_some() {
        "photo_changed"
    } else {
        "photo_removed"
    };
    let file = match new {
        Some((key, size)) => {
            let purpose = match who {
                Person::Student => "STUDENT_PHOTO",
                Person::Staff => "STAFF_PHOTO",
            };
            let row = files::ActiveModel {
                storage_key: Set(key),
                // Never the name of the uploaded file: it can say who or where
                original_name: Set("photo.webp".into()),
                mime: Set("image/webp".into()),
                size_bytes: Set(size),
                purpose: Set(purpose.into()),
                uploaded_by: Set(Some(a.user.id)),
                ..Default::default()
            };
            Some(db.insert(row).await?)
        }
        None => None,
    };
    let entity = match who {
        Person::Student => {
            let q = students::Entity::update_many()
                .col_expr(students::Column::PhotoFileId, Expr::value(file))
                .filter(students::Column::Id.eq(id));
            db.update(q).await?;
            "student"
        }
        Person::Staff => {
            let q = users::Entity::update_many()
                .col_expr(users::Column::PhotoFileId, Expr::value(file))
                .filter(users::Column::Id.eq(id));
            db.update(q).await?;
            "user"
        }
    };
    if let Some(old) = &old {
        let q = files::Entity::delete_many().filter(files::Column::Id.eq(old.id));
        db.delete(q).await?;
    }
    db.audit(&a.actor, action, entity, Some(id), None, None)
        .await?;
    a.db.commit().await?;
    if let Some(old) = old {
        app.files.remove(&old.storage_key).await;
        app.files.remove(&small_key(&old.storage_key)).await;
    }
    Ok(StatusCode::NO_CONTENT)
}

/// Add or replace a student's photo
#[utoipa::path(put, path = "/students/{id}/photo", tag = "pictures", params(("id" = u64, Path)),
    request_body(content = ImportForm, content_type = "multipart/form-data"),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError), (status = 503, body = ApiError)))]
pub async fn set_student_photo(
    State(app): State<App>,
    a: Auth,
    Path(id): Path<u64>,
    form: Multipart,
) -> Res<StatusCode> {
    change_photo(app, a, Person::Student, id, Some(form)).await
}

/// Remove a student's photo
#[utoipa::path(delete, path = "/students/{id}/photo", tag = "pictures", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError)))]
pub async fn remove_student_photo(
    State(app): State<App>,
    a: Auth,
    Path(id): Path<u64>,
) -> Res<StatusCode> {
    change_photo(app, a, Person::Student, id, None).await
}

/// Add or replace a staff member's photo
#[utoipa::path(put, path = "/staff/{user_id}/photo", tag = "pictures", params(("user_id" = u64, Path)),
    request_body(content = ImportForm, content_type = "multipart/form-data"),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError), (status = 503, body = ApiError)))]
pub async fn set_staff_photo(
    State(app): State<App>,
    a: Auth,
    Path(user_id): Path<u64>,
    form: Multipart,
) -> Res<StatusCode> {
    change_photo(app, a, Person::Staff, user_id, Some(form)).await
}

/// Remove a staff member's photo
#[utoipa::path(delete, path = "/staff/{user_id}/photo", tag = "pictures", params(("user_id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError)))]
pub async fn remove_staff_photo(
    State(app): State<App>,
    a: Auth,
    Path(user_id): Path<u64>,
) -> Res<StatusCode> {
    change_photo(app, a, Person::Staff, user_id, None).await
}

async fn change_logo(app: App, a: Auth, upload: Option<Multipart>) -> Res<StatusCode> {
    use school_branding::Column as B;
    let db = &a.db;
    let new = match upload {
        Some(form) => {
            let bytes = file_of(form).await?;
            let picture = work(move || logo(&bytes)).await?;
            let school = db.school_id();
            let key = format!(
                "schools/{school}/logo/{}.webp",
                uuid::Uuid::new_v4().simple()
            );
            app.files.put(&key, picture).await?;
            Some(key)
        }
        None => None,
    };
    let q = school_branding::Entity::find().lock_exclusive();
    let old = db.one(q).await?.ok_or(NOT_FOUND)?.logo_key;
    if new.is_none() && old.is_none() {
        return Ok(StatusCode::NO_CONTENT);
    }
    let action = if new.is_some() {
        "logo_changed"
    } else {
        "logo_removed"
    };
    let q = school_branding::Entity::update_many().col_expr(B::LogoKey, Expr::value(new));
    db.update(q).await?;
    let school = Some(db.school_id());
    db.audit(&a.actor, action, "school", school, None, None)
        .await?;
    a.db.commit().await?;
    if let Some(old) = old {
        app.files.remove(&old).await;
    }
    Ok(StatusCode::NO_CONTENT)
}

/// Add or replace the school's logo
#[utoipa::path(put, path = "/school/logo", tag = "pictures",
    request_body(content = ImportForm, content_type = "multipart/form-data"),
    responses((status = 204), (status = 422, body = ApiError), (status = 503, body = ApiError)))]
pub async fn set_logo(State(app): State<App>, a: Auth, form: Multipart) -> Res<StatusCode> {
    change_logo(app, a, Some(form)).await
}

/// Remove the school's logo
#[utoipa::path(delete, path = "/school/logo", tag = "pictures", responses((status = 204)))]
pub async fn remove_logo(State(app): State<App>, a: Auth) -> Res<StatusCode> {
    change_logo(app, a, None).await
}

// ── Showing ─────────────────────────────────────────────────────────────────

/// A browser that names what it has gets a 304, and storage is not asked.
async fn served(files: &Files, h: &HeaderMap, key: &str, cache: &'static str) -> Res<Response> {
    let etag = format!("\"{}\"", key.rsplit('/').next().unwrap_or(key));
    let has = h
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| {
            v.split(',')
                .any(|t| t.trim().trim_start_matches("W/") == etag)
        });
    let headers = [
        (header::ETAG, etag),
        (header::CACHE_CONTROL, cache.to_string()),
    ];
    if has {
        return Ok((StatusCode::NOT_MODIFIED, headers).into_response());
    }
    let bytes = files.get(key).await?;
    let kind = [(header::CONTENT_TYPE, "image/webp")];
    Ok((headers, kind, bytes).into_response())
}

#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum PhotoSize {
    Small,
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct PhotoQuery {
    /// small: 128 pixels, for lists. Without it 512.
    #[param(inline)]
    size: Option<PhotoSize>,
}

/// Call only when the asker may see this photo. The browser may keep it, but asks every time, so
/// that the next person on a shared computer never gets it out of the cache.
async fn send_photo(
    app: App,
    db: SchoolDb,
    file: Option<u64>,
    q: PhotoQuery,
    h: HeaderMap,
) -> Res<Response> {
    let file = files::Entity::find_by_id(file.ok_or(NOT_FOUND)?);
    let mut key = db.one(file).await?.ok_or(NOT_FOUND)?.storage_key;
    // The database connection goes back before storage is asked, which may be slow
    db.commit().await?;
    if q.size.is_some() {
        key = small_key(&key);
    }
    let mut r = served(&app.files, &h, &key, "private, no-cache").await?;
    let vary = HeaderValue::from_static("Authorization");
    r.headers_mut().insert(header::VARY, vary);
    Ok(r)
}

/// A student's photo. The office and teachers see every one, parents their own children, a student
/// only their own.
#[utoipa::path(get, path = "/students/{id}/photo", tag = "pictures", params(("id" = u64, Path), PhotoQuery),
    responses((status = 200, body = Vec<u8>, content_type = "image/webp"), (status = 304),
        (status = 404, body = ApiError), (status = 503, body = ApiError)))]
pub async fn student_photo(
    State(app): State<App>,
    a: Auth,
    Path(id): Path<u64>,
    Query(q): Query<PhotoQuery>,
    h: HeaderMap,
) -> Res<Response> {
    let mut s = students::Entity::find_by_id(id);
    let all = |r: &Role| crate::OFFICE.contains(r) || *r == Role::Teacher;
    if !a.roles.iter().any(all) {
        s = s.filter(my_students(&a).await?);
    }
    let file = a.db.one(s).await?.and_then(|s| s.photo_file_id);
    send_photo(app, a.db, file, q, h).await
}

/// A staff member's photo, for the office and the person themself
#[utoipa::path(get, path = "/staff/{user_id}/photo", tag = "pictures", params(("user_id" = u64, Path), PhotoQuery),
    responses((status = 200, body = Vec<u8>, content_type = "image/webp"), (status = 304),
        (status = 404, body = ApiError), (status = 503, body = ApiError)))]
pub async fn staff_photo(
    State(app): State<App>,
    a: Auth,
    Path(user_id): Path<u64>,
    Query(q): Query<PhotoQuery>,
    h: HeaderMap,
) -> Res<Response> {
    if a.user.id != user_id && !a.roles.iter().any(|r| crate::OFFICE.contains(r)) {
        return Err(NOT_FOUND);
    }
    let user = a.db.one(users::Entity::find_by_id(user_id)).await?;
    let file = user.and_then(|u| u.photo_file_id);
    send_photo(app, a.db, file, q, h).await
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct LogoQuery {
    /// The version in `Brand.logo`
    v: Option<String>,
}

/// The school's logo, before login
#[utoipa::path(get, path = "/schools/{code}/logo", tag = "pictures", security(()),
    params(("code" = String, Path), LogoQuery),
    responses((status = 200, body = Vec<u8>, content_type = "image/webp"), (status = 304),
        (status = 404, body = ApiError), (status = 503, body = ApiError)))]
pub async fn school_logo(
    State(app): State<App>,
    Path(code): Path<String>,
    Query(q): Query<LogoQuery>,
    h: HeaderMap,
) -> Res<Response> {
    let db = open_school(&app, &code).await?;
    let look = db.one(school_branding::Entity::find()).await?;
    let key = look.and_then(|l| l.logo_key).ok_or(NOT_FOUND)?;
    db.commit().await?;
    // An address that names this very logo never gets another one
    let cache = if q.v.as_deref() == Some(logo_version(&key)) {
        "public, max-age=31536000, immutable"
    } else {
        "public, max-age=300"
    };
    served(&app.files, &h, &key, cache).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(production: bool, set: &[(&str, &str)]) -> Result<Storage, String> {
        Storage::read(production, |k| {
            set.iter()
                .find(|(n, _)| *n == k)
                .map(|(_, v)| v.to_string())
        })
    }

    #[test]
    fn storage_settings_are_all_or_nothing() {
        let all = [
            ("S3_BUCKET", "b"),
            ("S3_REGION", "r"),
            ("S3_ACCESS_KEY_ID", "i"),
            ("S3_SECRET_ACCESS_KEY", "s"),
        ];
        assert!(matches!(read(true, &all), Ok(Storage::S3 { .. })));
        for (i, (missing, _)) in all.iter().enumerate() {
            for empty in [false, true] {
                let mut set = all.to_vec();
                if empty {
                    set[i].1 = "";
                } else {
                    set.remove(i);
                }
                for production in [false, true] {
                    let said = read(production, &set).err().unwrap();
                    assert!(said.starts_with(missing), "{said}");
                }
            }
        }
        // Nothing set: a folder, but never in production
        let empty = [("S3_BUCKET", ""), ("S3_ENDPOINT", " ")];
        let dir = |set: &[(&str, &str)]| match read(false, set) {
            Ok(Storage::Folder(dir)) => dir,
            _ => panic!("not a folder"),
        };
        assert_eq!(dir(&empty), PathBuf::from(".data/files"));
        assert_eq!(dir(&[("FILES_DIR", "/x")]), PathBuf::from("/x"));
        assert!(read(true, &empty).err().unwrap().starts_with("S3_BUCKET"));
        // An endpoint alone is half a setting too, and plain http is for development only
        assert!(read(false, &[("S3_ENDPOINT", "http://localhost:9000")]).is_err());
        let mut plain = all.to_vec();
        plain.push(("S3_ENDPOINT", "http://localhost:9000"));
        assert!(read(false, &plain).is_ok());
        assert!(read(true, &plain).is_err());
    }
}
