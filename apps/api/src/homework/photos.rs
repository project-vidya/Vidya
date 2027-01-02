//! Private pages of a homework. Only a new upload creates a link, never a file ID from a client.
//! When a teacher sets the same work for several sections, each gets a link to the same picture.

use super::*;
use crate::{
    App,
    files::{homework_photo, served},
};
use axum::{
    body::Bytes,
    extract::{Multipart, State},
    http::HeaderMap,
    response::Response,
};
use files::Column as File;
use homework_files::Column as Link;

const MAX: usize = 3;
const PURPOSE: &str = "HOMEWORK_PHOTO";

/// One query for a whole page, after deciding which homework the caller may see.
pub(super) async fn of(db: &SchoolDb, ids: &[u64]) -> Res<HashMap<u64, Vec<u64>>> {
    let mut photos = HashMap::<_, Vec<_>>::new();
    if !ids.is_empty() {
        let links = homework_files::Entity::find()
            .filter(Link::HomeworkId.is_in(ids.iter().copied()))
            .order_by_asc(Link::HomeworkId)
            .order_by_asc(Link::FileId);
        for link in db.all(links).await? {
            photos
                .entry(link.homework_id)
                .or_default()
                .push(link.file_id);
        }
    }
    Ok(photos)
}

pub(super) async fn check(
    db: &SchoolDb,
    old: &homework::Model,
    seen: &str,
    remove: &[u64],
    add: usize,
) -> Res<()> {
    let now = of(db, &[old.id]).await?.remove(&old.id).unwrap_or_default();
    if seen != version(&old.title, old.body.as_deref(), old.due_on, &now) {
        return Err(err(StatusCode::CONFLICT, "homework_changed"));
    }
    if remove.len() > MAX || remove.iter().collect::<HashSet<_>>().len() != remove.len() {
        return Err(bad("not_understood"));
    }
    if !remove.iter().all(|id| now.contains(id)) {
        return Err(NOT_FOUND);
    }
    if now.len() - remove.len() + add > MAX {
        return Err(bad("homework_photo_limit"));
    }
    Ok(())
}

/// Until the transaction succeeds, only the object store knows about this picture.
pub(super) struct New {
    key: String,
    size: u32,
}

pub(super) async fn attach(a: &Auth, homework: &[u64], photos: &[New]) -> Res<()> {
    let mut links = Vec::new();
    for photo in photos {
        let row = files::ActiveModel {
            storage_key: Set(photo.key.clone()),
            original_name: Set("homework.webp".into()),
            mime: Set("image/webp".into()),
            size_bytes: Set(photo.size),
            purpose: Set(PURPOSE.into()),
            uploaded_by: Set(Some(a.user.id)),
            ..Default::default()
        };
        let file = a.db.insert(row).await?;
        for &id in homework {
            links.push(homework_files::ActiveModel {
                homework_id: Set(id),
                file_id: Set(file),
                ..Default::default()
            });
        }
    }
    a.db.insert_many(links).await?;
    Ok(())
}

/// The homework is held already. Hold the pictures in order too, so that two sections removing
/// the same photo agree on who saw its last link. Return keys for removal only after the commit.
pub(super) async fn detach(db: &SchoolDb, id: u64, remove: &[u64]) -> Res<Vec<String>> {
    if remove.is_empty() {
        return Ok(vec![]);
    }
    let q = files::Entity::find()
        .filter(File::Id.is_in(remove.iter().copied()))
        .filter(File::Purpose.eq(PURPOSE))
        .order_by_asc(File::Id)
        .lock_exclusive();
    let rows = db.all(held_in_order(q)).await?;
    if rows.len() != remove.len() {
        return Err(NOT_FOUND);
    }
    db.delete(
        homework_files::Entity::delete_many()
            .filter(Link::HomeworkId.eq(id))
            .filter(Link::FileId.is_in(remove.iter().copied())),
    )
    .await?;
    let mut gone = Vec::new();
    for row in rows {
        let other = homework_files::Entity::find().filter(Link::FileId.eq(row.id));
        if db.one(other).await?.is_none() {
            db.delete(files::Entity::delete_many().filter(File::Id.eq(row.id)))
                .await?;
            gone.push(row.storage_key);
        }
    }
    Ok(gone)
}

pub(super) async fn finish(app: App, a: Auth, gone: Vec<String>) -> Res<StatusCode> {
    a.db.commit().await?;
    for key in gone {
        app.files.remove(&key).await;
    }
    Ok(StatusCode::NO_CONTENT)
}

#[derive(ToSchema)]
#[allow(dead_code)] // describes the form for Swagger
pub struct HomeworkPhotoForm {
    /// JSON: SetHomework when giving homework, ChangeHomework when editing it.
    homework: String,
    /// Repeat this field for each JPEG, PNG or WebP. Up to 5 MiB for the whole form.
    #[schema(min_items = 1, max_items = 3)]
    file: Vec<String>,
}

async fn read<T: serde::de::DeserializeOwned>(mut form: Multipart) -> Res<(T, Vec<Bytes>)> {
    let mut homework = None;
    let mut files = Vec::new();
    while let Some(field) = form.next_field().await.map_err(|_| bad("not_understood"))? {
        match field.name() {
            Some("homework") if homework.is_none() => {
                let json = field.bytes().await.map_err(|_| bad("not_understood"))?;
                if json.len() > 64 * 1024 {
                    return Err(bad("file_too_big"));
                }
                homework = Some(serde_json::from_slice(&json).map_err(|_| bad("not_understood"))?);
            }
            Some("file") => {
                if files.len() == MAX {
                    return Err(bad("homework_photo_limit"));
                }
                files.push(field.bytes().await.map_err(|_| bad("file_too_big"))?);
            }
            _ => return Err(bad("not_understood")),
        }
    }
    if files.is_empty() {
        return Err(bad("no_file"));
    }
    Ok((homework.ok_or_else(|| bad("not_understood"))?, files))
}

async fn discard(app: &App, new: &[New]) {
    for photo in new {
        app.files.remove(&photo.key).await;
    }
}

/// No connection is held for image processing or storage. Auth::away checks the login and module
/// again; the normal save then rechecks the year, sections, subject and version.
async fn store(app: &App, a: Auth, uploads: Vec<Bytes>) -> Res<(Auth, Vec<New>)> {
    let school = a.db.school_id();
    let mut new = Vec::new();
    let result = a
        .away(app, async {
            for upload in uploads {
                let bytes = homework_photo(upload).await?;
                let key = format!(
                    "schools/{school}/homework/{}.webp",
                    uuid::Uuid::new_v4().simple()
                );
                let size = bytes.len() as u32;
                app.files.put(&key, bytes).await?;
                new.push(New { key, size });
            }
            Ok(())
        })
        .await;
    match result {
        Ok((a, ())) => Ok((a, new)),
        Err(e) => {
            discard(app, &new).await;
            Err(e)
        }
    }
}

/// Give homework with up to three photos, in one save for all selected sections.
#[utoipa::path(post, path = "/homework/photos", tag = "homework",
    request_body(content = HomeworkPhotoForm, content_type = "multipart/form-data"),
    responses((status = 200, body = HomeworkSet), (status = 404, body = ApiError),
        (status = 409, body = ApiError), (status = 422, body = ApiError), (status = 503, body = ApiError)))]
pub async fn set_with_photos(
    State(app): State<App>,
    a: Auth,
    form: Multipart,
) -> Res<Json<HomeworkSet>> {
    let (b, uploads) = read::<SetHomework>(form).await?;
    let year = current_year(&a.db).await?;
    let places = Places::of(&a, year.id).await?;
    if b.sections.is_empty() || b.sections.len() > SECTIONS_MAX {
        return Err(bad("not_understood"));
    }
    if !b.sections.iter().all(|s| places.set(*s, b.subject_id)) {
        return Err(NOT_FOUND);
    }
    let (a, new) = store(&app, a, uploads).await?;
    let made = match Box::pin(save_set(&a, b, &new)).await {
        Ok(made) => made,
        Err(e) => {
            drop(a);
            discard(&app, &new).await;
            return Err(e);
        }
    };
    // A lost acknowledgement of COMMIT may mean the rows are live. Never discard on that error.
    a.db.commit().await?;
    Ok(made)
}

/// Change one homework, attaching new photos. To remove photos without adding any, use the JSON edit.
#[utoipa::path(put, path = "/homework/{id}/photos", tag = "homework", params(("id" = u64, Path)),
    request_body(content = HomeworkPhotoForm, content_type = "multipart/form-data"),
    responses((status = 204), (status = 404, body = ApiError), (status = 409, body = ApiError),
        (status = 422, body = ApiError), (status = 503, body = ApiError)))]
pub async fn change_with_photos(
    State(app): State<App>,
    a: Auth,
    Path(id): Path<u64>,
    form: Multipart,
) -> Res<StatusCode> {
    let (b, uploads) = read::<ChangeHomework>(form).await?;
    let held = Held::take(&a, id).await?;
    check(
        &a.db,
        &held.row,
        &b.version,
        &b.remove_photos,
        uploads.len(),
    )
    .await?;
    let (a, new) = store(&app, a, uploads).await?;
    let gone = match Box::pin(save_change(&a, id, b, &new)).await {
        Ok(gone) => gone,
        Err(e) => {
            drop(a);
            discard(&app, &new).await;
            return Err(e);
        }
    };
    finish(app, a, gone).await
}

/// Only after checking access to this homework. Even a conditional GET needs the exact link.
async fn send(app: App, a: Auth, id: u64, file: u64, headers: HeaderMap) -> Res<Response> {
    let link = homework_files::Entity::find()
        .filter(Link::HomeworkId.eq(id))
        .filter(Link::FileId.eq(file));
    a.db.one(link).await?.ok_or(NOT_FOUND)?;
    let row = files::Entity::find_by_id(file).filter(File::Purpose.eq(PURPOSE));
    let key = a.db.one(row).await?.ok_or(NOT_FOUND)?.storage_key;
    a.db.commit().await?;
    served(&app.files, &headers, &key).await
}

/// A picture in a section's homework. The same rights as for the homework itself.
#[utoipa::path(get, path = "/homework/{id}/photos/{file_id}", tag = "homework",
    params(("id" = u64, Path), ("file_id" = u64, Path)),
    responses((status = 200, body = Vec<u8>, content_type = "image/webp"), (status = 304),
        (status = 404, body = ApiError), (status = 503, body = ApiError)))]
pub async fn photo(
    State(app): State<App>,
    a: Auth,
    Path((id, file)): Path<(u64, u64)>,
    headers: HeaderMap,
) -> Res<Response> {
    let year = current_year(&a.db).await?.id;
    let row =
        a.db.one(of_year(year).filter(H::Id.eq(id)))
            .await?
            .ok_or(NOT_FOUND)?;
    if !Places::of(&a, year).await?.see(row.section_id) {
        return Err(NOT_FOUND);
    }
    send(app, a, id, file, headers).await
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct Child {
    student: u64,
}

/// A picture in the chosen child's diary. Check today's enrolment and optional subjects each time.
#[utoipa::path(get, path = "/me/homework/{id}/photos/{file_id}", tag = "homework",
    params(("id" = u64, Path), ("file_id" = u64, Path), Child),
    responses((status = 200, body = Vec<u8>, content_type = "image/webp"), (status = 304),
        (status = 404, body = ApiError), (status = 503, body = ApiError)))]
pub async fn my_photo(
    State(app): State<App>,
    a: Auth,
    Path((id, file)): Path<(u64, u64)>,
    Query(q): Query<Child>,
    headers: HeaderMap,
) -> Res<Response> {
    let db = &a.db;
    let mine = students::Entity::find_by_id(q.student).filter(my_students(&a).await?);
    let student = db.one(mine).await?.ok_or(NOT_FOUND)?.id;
    let year = current_year(db).await?.id;
    let (_, all) = of_child(db, year, student).await?.ok_or(NOT_FOUND)?;
    db.one(all.filter(H::Id.eq(id))).await?.ok_or(NOT_FOUND)?;
    send(app, a, id, file, headers).await
}
