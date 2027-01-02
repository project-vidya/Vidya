//! Events and photos (docs/EVENTS.md, module Events of the group Everyday). An event is an EVENT entry of
//! the calendar, added there as any other; its album is the photos in `event_photos`, in their order. Who
//! sees an album follows who the entry is for, as on the calendar: everybody who works here sees all, a
//! family only what is for the whole school or for a class of its children in that year, and only from
//! the current year on. A student login sees what is for its own class.
//!
//! Photos are pictures of children: never public, shown only after the same check as the album, and only
//! to a login of the school. The office (`ChangeEvents`) uploads them one at a time on the panel, orders and
//! removes them. A removed photo is gone for everybody at once, and its pictures leave storage after the
//! commit. Removal works in every year, so that a parent's request can always be met; adding and ordering
//! only from the current year on.
//!
//! What is held, in this order: the year (shared), then the entry of the calendar. Whoever changes the
//! calendar holds more between the two (the admins and the staff), and never the other way round. The log
//! names the photo, never what it shows.

use crate::{
    App,
    auth::{Auth, my_students},
    calendar::{CalendarYear, EntryClass},
    db::{PAGE_MAX, SchoolDb},
    error::*,
    files::{PhotoSize, event_photo, served, small_key},
    models::*,
    people::{current_year, year_on},
    rights::Permission,
    setup::shared_year,
    staff::is_staff,
    superadmin::today_in_india,
};
use axum::{
    Json,
    body::Bytes,
    extract::{Multipart, Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::Response,
};
use calendar_entries::Column as C;
use calendar_entry_classes::Column as L;
use chrono::NaiveDate;
use event_photos::Column as P;
use sea_orm::*;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{BTreeSet, HashMap};
use student_enrollments::Column as En;
use utoipa::{IntoParams, ToSchema};

/// Photos of one event: the album is one list without pages
pub const PHOTOS_MAX: u64 = 100;
const PURPOSE: &str = "EVENT_PHOTO";

// ── Who sees what ───────────────────────────────────────────────────────────

/// The classes whose events somebody sees in a year. `None`: every event.
async fn seen_classes(a: &Auth, year: u64, student: Option<u64>) -> Res<Option<BTreeSet<u64>>> {
    let db = &a.db;
    let children: Vec<u64> = match student {
        Some(id) => {
            let mine = students::Entity::find_by_id(id).filter(my_students(a).await?);
            vec![db.one(mine).await?.ok_or(NOT_FOUND)?.id]
        }
        None if is_staff(&a.roles) => return Ok(None),
        None => {
            let mine = students::Entity::find().filter(my_students(a).await?);
            db.all(mine).await?.into_iter().map(|s| s.id).collect()
        }
    };
    let q = student_enrollments::Entity::find()
        .filter(En::AcademicYearId.eq(year))
        .filter(En::StudentId.is_in(children));
    Ok(Some(
        db.all(q).await?.into_iter().map(|e| e.class_id).collect(),
    ))
}

/// The years somebody may open, oldest first: earlier ones only with `SeeSchool`, and in a preview of a
/// section only its year.
async fn open_years(a: &Auth) -> Res<(academic_years::Model, Vec<academic_years::Model>)> {
    let db = &a.db;
    let current = current_year(db).await?;
    let all = academic_years::Entity::find().order_by_asc(academic_years::Column::StartsOn);
    let mut years = db.all(all).await?;
    let earlier = a.rights.has(Permission::SeeSchool);
    years.retain(|y| earlier || y.starts_on >= current.starts_on);
    if let Some((year, _)) = a.preview.as_ref().and_then(|scope| scope.section) {
        years.retain(|y| y.id == year);
    }
    Ok((current, years))
}

/// The classes each entry is for. An entry without any is for the whole school.
async fn classes_of(db: &SchoolDb, entries: &[u64]) -> Res<HashMap<u64, BTreeSet<u64>>> {
    let mut of = HashMap::<_, BTreeSet<_>>::new();
    if !entries.is_empty() {
        let q = calendar_entry_classes::Entity::find().filter(L::EntryId.is_in(entries.to_vec()));
        for link in db.all(q).await? {
            of.entry(link.entry_id).or_default().insert(link.class_id);
        }
    }
    Ok(of)
}

/// A family without a child in a class that year sees nothing, also not what is for the whole school:
/// those are pictures of other people's children.
fn is_for(seen: &Option<BTreeSet<u64>>, classes: &BTreeSet<u64>) -> bool {
    match seen {
        None => true,
        Some(own) => !own.is_empty() && (classes.is_empty() || !classes.is_disjoint(own)),
    }
}

/// Events that another part added to the calendar, such as a PTM, and removes again with its own: they
/// have no album.
async fn owned_elsewhere(db: &SchoolDb) -> Res<BTreeSet<u64>> {
    let q = ptm_events::Entity::find().filter(ptm_events::Column::CalendarEntryId.is_not_null());
    Ok(db
        .all(q)
        .await?
        .into_iter()
        .filter_map(|p| p.calendar_entry_id)
        .collect())
}

/// With the part off, only whoever removes photos looks, to remove what is left.
fn may_look(a: &Auth) -> Res<()> {
    match a.looking_back && !a.rights.has(Permission::ChangeEvents) {
        true => Err(err(StatusCode::FORBIDDEN, "module_off")),
        false => Ok(()),
    }
}

/// An event that the asker sees, with its classes. 404 for everything else: another kind of entry,
/// another school, a year the asker may not open, or classes that are not the asker's.
async fn seen_event(
    a: &Auth,
    id: u64,
    student: Option<u64>,
) -> Res<(calendar_entries::Model, BTreeSet<u64>)> {
    may_look(a)?;
    let db = &a.db;
    let q = calendar_entries::Entity::find_by_id(id).filter(C::Kind.eq(EntryKind::Event));
    let entry = db.one(q).await?.ok_or(NOT_FOUND)?;
    if owned_elsewhere(db).await?.contains(&id) {
        return Err(NOT_FOUND);
    }
    let year = year_on(db, entry.from_date).await?.ok_or(NOT_FOUND)?;
    let (_, years) = open_years(a).await?;
    if !years.iter().any(|y| y.id == year.id) {
        return Err(NOT_FOUND);
    }
    let classes = classes_of(db, &[id]).await?.remove(&id).unwrap_or_default();
    if !is_for(&seen_classes(a, year.id, student).await?, &classes) {
        return Err(NOT_FOUND);
    }
    Ok((entry, classes))
}

// ── Looking ─────────────────────────────────────────────────────────────────

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct EventsQuery {
    /// The school year. Empty: the current one
    year: Option<u64>,
    /// A child of mine, or myself as a student, by `id`: only what is for that class
    student: Option<u64>,
    page: Option<u64>,
    /// Up to 100
    size: Option<u64>,
}

#[derive(Serialize, ToSchema)]
pub struct EventRow {
    /// The entry of the calendar
    pub id: u64,
    pub title: String,
    pub title_hi: Option<String>,
    pub from_date: NaiveDate,
    pub to_date: NaiveDate,
    /// In their order. Empty: the whole school
    pub classes: Vec<EntryClass>,
    pub photos: u64,
    /// The first photo of the album
    pub cover: Option<u64>,
}

#[derive(Serialize, ToSchema)]
pub struct Events {
    /// In India
    pub today: NaiveDate,
    pub year: CalendarYear,
    /// Those that can be asked for, oldest first
    pub years: Vec<CalendarYear>,
    /// First what is on or comes, the nearest first, then what is over, the latest first
    pub rows: Vec<EventRow>,
    pub total: u64,
}

fn year_row(y: &academic_years::Model) -> CalendarYear {
    CalendarYear {
        id: y.id,
        name: y.name.clone(),
        starts_on: y.starts_on,
        ends_on: y.ends_on,
        is_current: y.is_current,
    }
}

/// How many photos each event has, and the first.
async fn albums(db: &SchoolDb, entries: &[u64]) -> Res<HashMap<u64, (u64, u64)>> {
    let mut of = HashMap::new();
    if !entries.is_empty() {
        let q = event_photos::Entity::find()
            .filter(P::EntryId.is_in(entries.to_vec()))
            .order_by_asc(P::EntryId)
            .order_by_asc(P::Position)
            .order_by_asc(P::Id);
        for photo in db.all(q).await? {
            let (n, _) = of.entry(photo.entry_id).or_insert((0, photo.id));
            *n += 1;
        }
    }
    Ok(of)
}

async fn named(db: &SchoolDb, classes: &BTreeSet<u64>) -> Res<Vec<EntryClass>> {
    if classes.is_empty() {
        return Ok(vec![]);
    }
    let q = classes::Entity::find()
        .filter(classes::Column::Id.is_in(classes.iter().copied()))
        .order_by_asc(classes::Column::SortOrder)
        .order_by_asc(classes::Column::Id);
    let rows = db.all(q).await?;
    Ok(rows
        .into_iter()
        .map(|c| EntryClass {
            id: c.id,
            name: c.name,
        })
        .collect())
}

fn row_of(
    e: &calendar_entries::Model,
    classes: Vec<EntryClass>,
    album: Option<&(u64, u64)>,
) -> EventRow {
    EventRow {
        id: e.id,
        title: e.title.clone(),
        title_hi: e.title_hi.clone(),
        from_date: e.from_date,
        to_date: e.to_date,
        classes,
        photos: album.map_or(0, |a| a.0),
        cover: album.map(|a| a.1),
    }
}

/// Photos can be added and ordered: an event that is not over before the current year.
fn changeable(a: &Auth, entry: &calendar_entries::Model, current: &academic_years::Model) -> bool {
    !a.looking_back
        && a.preview.is_none()
        && a.rights.has(Permission::ChangeEvents)
        && entry.to_date >= current.starts_on
}

/// The events of a school year with their albums. A family sees what is for the whole school or for the
/// own classes; with `student`, only for that child's class
#[utoipa::path(get, path = "/events", tag = "events", params(EventsQuery),
    responses((status = 200, body = Events), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn list_events(a: Auth, Query(q): Query<EventsQuery>) -> Res<Json<Events>> {
    may_look(&a)?;
    let db = &a.db;
    let (current, years) = open_years(&a).await?;
    let id = q.year.unwrap_or(current.id);
    let year = years.iter().find(|y| y.id == id).ok_or(NOT_FOUND)?;
    let size = q.size.unwrap_or(PAGE_MAX).clamp(1, PAGE_MAX);
    let page = Ord::max(q.page.unwrap_or(1), 1);
    let seen = seen_classes(&a, year.id, q.student).await?;
    let all = calendar_entries::Entity::find()
        .filter(C::Kind.eq(EntryKind::Event))
        .filter(C::FromDate.between(year.starts_on, year.ends_on));
    let mut entries = db.all(all).await?;
    let elsewhere = owned_elsewhere(db).await?;
    entries.retain(|e| !elsewhere.contains(&e.id));
    let ids: Vec<u64> = entries.iter().map(|e| e.id).collect();
    let mut classes = classes_of(db, &ids).await?;
    entries.retain(|e| is_for(&seen, classes.get(&e.id).unwrap_or(&BTreeSet::new())));
    let today = today_in_india();
    // On or coming, the nearest first; then over, the latest first
    entries.sort_by(|x, y| {
        let (xo, yo) = (x.to_date < today, y.to_date < today);
        xo.cmp(&yo).then(match xo {
            false => (x.from_date, x.id).cmp(&(y.from_date, y.id)),
            true => (y.from_date, y.id).cmp(&(x.from_date, x.id)),
        })
    });
    let total = entries.len() as u64;
    let skip = Ord::min((page - 1) * size, total) as usize;
    let shown: Vec<_> = entries.into_iter().skip(skip).take(size as usize).collect();
    let ids: Vec<u64> = shown.iter().map(|e| e.id).collect();
    let counts = albums(db, &ids).await?;
    let all: BTreeSet<u64> = shown
        .iter()
        .flat_map(|e| classes.get(&e.id))
        .flatten()
        .copied()
        .collect();
    let names = named(db, &all).await?;
    let rows = shown.iter().map(|e| {
        let of = classes.remove(&e.id).unwrap_or_default();
        let these = names.iter().filter(|c| of.contains(&c.id));
        let these = these.map(|c| EntryClass {
            id: c.id,
            name: c.name.clone(),
        });
        row_of(e, these.collect(), counts.get(&e.id))
    });
    let rows = rows.collect();
    Ok(Json(Events {
        today,
        year: year_row(year),
        years: years.iter().map(year_row).collect(),
        rows,
        total,
    }))
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct AlbumQuery {
    /// A child of mine, or myself as a student: only what is for that class
    student: Option<u64>,
}

#[derive(Serialize, ToSchema)]
pub struct EventPhoto {
    pub id: u64,
    pub position: u32,
}

#[derive(Serialize, ToSchema)]
pub struct Album {
    pub event: EventRow,
    /// In their order
    pub photos: Vec<EventPhoto>,
    /// Send it back when ordering the photos
    pub version: String,
    /// Photos can be added and ordered. Removing works also in an earlier year
    pub may_change: bool,
    pub may_remove: bool,
    pub photos_max: u64,
}

async fn photos_of(db: &SchoolDb, entry: u64) -> Res<Vec<event_photos::Model>> {
    let q = event_photos::Entity::find()
        .filter(P::EntryId.eq(entry))
        .order_by_asc(P::Position)
        .order_by_asc(P::Id);
    Ok(db.all(q).await?)
}

/// Changes with every photo added, removed or moved.
fn version(photos: &[event_photos::Model]) -> String {
    let ids: Vec<String> = photos.iter().map(|p| p.id.to_string()).collect();
    format!("v{}", ids.join("-"))
}

/// One event with its photos, in their order
#[utoipa::path(get, path = "/events/{id}", tag = "events", params(("id" = u64, Path), AlbumQuery),
    responses((status = 200, body = Album), (status = 404, body = ApiError)))]
pub async fn event_album(
    a: Auth,
    Path(id): Path<u64>,
    Query(q): Query<AlbumQuery>,
) -> Res<Json<Album>> {
    let (entry, classes) = seen_event(&a, id, q.student).await?;
    let db = &a.db;
    let photos = photos_of(db, id).await?;
    let current = current_year(db).await?;
    let cover = photos.first().map(|p| (photos.len() as u64, p.id));
    let event = row_of(&entry, named(db, &classes).await?, cover.as_ref());
    Ok(Json(Album {
        event,
        version: version(&photos),
        photos: photos
            .iter()
            .map(|p| EventPhoto {
                id: p.id,
                position: p.position,
            })
            .collect(),
        may_change: changeable(&a, &entry, &current),
        // Also with the part off: what is left can always go
        may_remove: a.preview.is_none() && a.rights.has(Permission::ChangeEvents),
        photos_max: PHOTOS_MAX,
    }))
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct EventPhotoQuery {
    /// A child of mine, or myself as a student
    student: Option<u64>,
    /// small: the middle square at 320 pixels, for the grid. Without it the whole photo, at most 1600
    #[param(inline)]
    size: Option<PhotoSize>,
}

/// One photo of an event
///
/// After the same check as the album: 404 for whoever does not see the event, also for a photo of
/// another event typed into the address.
#[utoipa::path(get, path = "/events/{id}/photos/{photo_id}", tag = "events",
    params(("id" = u64, Path), ("photo_id" = u64, Path), EventPhotoQuery),
    responses((status = 200, body = Vec<u8>, content_type = "image/webp"), (status = 304),
        (status = 404, body = ApiError), (status = 503, body = ApiError)))]
pub async fn photo_of_event(
    State(app): State<App>,
    a: Auth,
    Path((id, photo)): Path<(u64, u64)>,
    Query(q): Query<EventPhotoQuery>,
    headers: HeaderMap,
) -> Res<Response> {
    seen_event(&a, id, q.student).await?;
    let db = &a.db;
    let q_photo = event_photos::Entity::find_by_id(photo).filter(P::EntryId.eq(id));
    let row = db.one(q_photo).await?.ok_or(NOT_FOUND)?;
    let file = files::Entity::find_by_id(row.file_id).filter(files::Column::Purpose.eq(PURPOSE));
    let mut key = db.one(file).await?.ok_or(NOT_FOUND)?.storage_key;
    // The connection goes back before storage is asked, which may be slow
    a.db.commit().await?;
    if q.size.is_some() {
        key = small_key(&key);
    }
    served(&app.files, &headers, &key).await
}

// ── Changing ────────────────────────────────────────────────────────────────

/// The year (shared), then the entry, which must still be an event. Two who change one album take turns.
async fn held(db: &SchoolDb, id: u64) -> Res<(academic_years::Model, calendar_entries::Model)> {
    let current = shared_year(db).await?;
    let q = calendar_entries::Entity::find_by_id(id)
        .filter(C::Kind.eq(EntryKind::Event))
        .lock_exclusive();
    let entry = db.one(q).await?.ok_or(NOT_FOUND)?;
    Ok((current, entry))
}

async fn addable(
    db: &SchoolDb,
    entry: &calendar_entries::Model,
    current: &academic_years::Model,
    photos: u64,
) -> Res<()> {
    if owned_elsewhere(db).await?.contains(&entry.id) {
        return Err(NOT_FOUND);
    }
    if entry.to_date < current.starts_on {
        return Err(bad("old_year"));
    }
    if photos >= PHOTOS_MAX {
        return Err(bad("event_photo_limit"));
    }
    Ok(())
}

async fn count(db: &SchoolDb, id: u64) -> Res<u64> {
    let q = event_photos::Entity::find().filter(P::EntryId.eq(id));
    Ok(db.count(q).await?)
}

/// The file of a form. The body is already all here: `limits::files` took it in.
async fn file_of(mut form: Multipart) -> Res<Bytes> {
    let mut file = None;
    while let Some(f) = form.next_field().await.map_err(|_| bad("file_too_big"))? {
        match f.name() {
            Some("file") if file.is_none() => {
                file = Some(f.bytes().await.map_err(|_| bad("file_too_big"))?);
            }
            _ => return Err(bad("not_understood")),
        }
    }
    file.ok_or(bad("no_file"))
}

#[derive(ToSchema)]
#[allow(dead_code)] // describes the form for Swagger
pub struct EventPhotoForm {
    /// One JPEG, PNG or WebP, up to 5 MiB
    file: String,
}

#[derive(Serialize, ToSchema)]
pub struct AddedPhoto {
    pub id: u64,
    pub position: u32,
    /// Photos of the event now
    pub photos: u64,
}

/// Add one photo to an event
///
/// At the end of the album. One photo in each call, so the panel sends many one after the other. 422
/// `event_photo_limit` at 100 photos, `old_year` for an event that was over before the current year.
#[utoipa::path(post, path = "/events/{id}/photos", tag = "events", params(("id" = u64, Path)),
    request_body(content = EventPhotoForm, content_type = "multipart/form-data"),
    responses((status = 200, body = AddedPhoto), (status = 404, body = ApiError),
        (status = 422, body = ApiError), (status = 503, body = ApiError)))]
pub async fn add_event_photo(
    State(app): State<App>,
    a: Auth,
    Path(id): Path<u64>,
    form: Multipart,
) -> Res<Json<AddedPhoto>> {
    // Before any work is done for an event that is not there or full
    {
        let db = &a.db;
        let q = calendar_entries::Entity::find_by_id(id).filter(C::Kind.eq(EntryKind::Event));
        let entry = db.one(q).await?.ok_or(NOT_FOUND)?;
        addable(db, &entry, &current_year(db).await?, count(db, id).await?).await?;
    }
    let upload = file_of(form).await?;
    let school = a.db.school_id();
    let store = app.files.clone();
    // The database connection goes back while the picture is made and stored
    let (a, key) = a
        .away(&app, async move {
            let (big, small) = event_photo(upload).await?;
            let key = format!(
                "schools/{school}/events/{}.webp",
                uuid::Uuid::new_v4().simple()
            );
            let size = (big.len() + small.len()) as u32;
            store.put(&key, big).await?;
            if let Err(e) = store.put(&small_key(&key), small).await {
                store.remove(&key).await;
                return Err(e);
            }
            Ok((key, size))
        })
        .await?;
    let (key, size) = key;
    let saved = save_photo(&a, id, &key, size).await;
    let discard = async || {
        app.files.remove(&key).await;
        app.files.remove(&small_key(&key)).await;
    };
    let added = match saved {
        Ok(added) => added,
        Err(e) => {
            drop(a);
            discard().await;
            return Err(e);
        }
    };
    // A lost acknowledgement of COMMIT may mean the rows are live. Never discard on that error
    a.db.commit().await?;
    Ok(Json(added))
}

async fn save_photo(a: &Auth, id: u64, key: &str, size: u32) -> Res<AddedPhoto> {
    let db = &a.db;
    let (current, entry) = held(db, id).await?;
    let photos = photos_of(db, id).await?;
    addable(db, &entry, &current, photos.len() as u64).await?;
    let position = photos.iter().map(|p| p.position).max().unwrap_or(0) + 1;
    let file = db
        .insert(files::ActiveModel {
            storage_key: Set(key.to_string()),
            original_name: Set("event.webp".into()),
            mime: Set("image/webp".into()),
            size_bytes: Set(size),
            purpose: Set(PURPOSE.into()),
            uploaded_by: Set(Some(a.user.id)),
            ..Default::default()
        })
        .await?;
    let photo = db
        .insert(event_photos::ActiveModel {
            entry_id: Set(id),
            file_id: Set(file),
            position: Set(position),
            uploaded_by: Set(a.user.id),
            ..Default::default()
        })
        .await?;
    db.audit(
        &a.actor,
        "event_photo_added",
        "calendar_entry",
        Some(id),
        None,
        Some(json!({ "photo_id": photo })),
    )
    .await?;
    Ok(AddedPhoto {
        id: photo,
        position,
        photos: photos.len() as u64 + 1,
    })
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct OrderPhotos {
    /// `version` of the album as it was loaded
    version: String,
    /// Every photo of the album, by `id`, in the new order
    photos: Vec<u64>,
}

/// Put the photos of an event in a new order
///
/// 409 `album_changed`: somebody else added, removed or moved a photo since the album was loaded.
#[utoipa::path(put, path = "/events/{id}/photos", tag = "events", params(("id" = u64, Path)),
    request_body = OrderPhotos,
    responses((status = 204), (status = 404, body = ApiError), (status = 409, body = ApiError),
        (status = 422, body = ApiError)))]
pub async fn order_event_photos(
    a: Auth,
    Path(id): Path<u64>,
    Json(b): Json<OrderPhotos>,
) -> Res<StatusCode> {
    let db = &a.db;
    let (current, entry) = held(db, id).await?;
    if entry.to_date < current.starts_on {
        return Err(bad("old_year"));
    }
    let photos = photos_of(db, id).await?;
    if b.version != version(&photos) {
        return Err(err(StatusCode::CONFLICT, "album_changed"));
    }
    let now: BTreeSet<u64> = photos.iter().map(|p| p.id).collect();
    let wanted: BTreeSet<u64> = b.photos.iter().copied().collect();
    if wanted.len() != b.photos.len() || wanted != now {
        return Err(bad("not_understood"));
    }
    let place: HashMap<u64, u32> = photos.iter().map(|p| (p.id, p.position)).collect();
    for (i, photo) in b.photos.iter().enumerate() {
        let position = i as u32 + 1;
        if place.get(photo) != Some(&position) {
            let q = event_photos::Entity::update_many()
                .col_expr(P::Position, position.into())
                .filter(P::Id.eq(*photo));
            db.update(q).await?;
        }
    }
    db.audit(
        &a.actor,
        "event_photos_ordered",
        "calendar_entry",
        Some(id),
        None,
        Some(json!({ "photos": b.photos })),
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Remove one photo of an event
///
/// For everybody at once, also in an earlier year, as when a parent asks for it.
#[utoipa::path(delete, path = "/events/{id}/photos/{photo_id}", tag = "events",
    params(("id" = u64, Path), ("photo_id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError)))]
pub async fn remove_event_photo(
    State(app): State<App>,
    a: Auth,
    Path((id, photo)): Path<(u64, u64)>,
) -> Res<StatusCode> {
    let db = &a.db;
    held(db, id).await?;
    let q = event_photos::Entity::find_by_id(photo).filter(P::EntryId.eq(id));
    let row = db.one(q).await?.ok_or(NOT_FOUND)?;
    let file = files::Entity::find_by_id(row.file_id).filter(files::Column::Purpose.eq(PURPOSE));
    let key = db.one(file).await?.ok_or(NOT_FOUND)?.storage_key;
    db.delete(event_photos::Entity::delete_many().filter(P::Id.eq(photo)))
        .await?;
    db.delete(files::Entity::delete_many().filter(files::Column::Id.eq(row.file_id)))
        .await?;
    db.audit(
        &a.actor,
        "event_photo_removed",
        "calendar_entry",
        Some(id),
        Some(json!({ "photo_id": photo })),
        None,
    )
    .await?;
    a.db.commit().await?;
    // Only now: a picture that is gone from storage before the commit would break the album
    app.files.remove(&key).await;
    app.files.remove(&small_key(&key)).await;
    Ok(StatusCode::NO_CONTENT)
}

// ── For the calendar ────────────────────────────────────────────────────────

/// Whoever deletes an entry of the calendar, or makes an event something else, calls this first, holding
/// what the calendar holds: an event with photos stays until its photos are removed (`event_has_photos`).
/// It holds the entry, so that no photo is added in between.
pub(crate) async fn no_photos(db: &SchoolDb, id: u64) -> Res<()> {
    let q = calendar_entries::Entity::find_by_id(id).lock_exclusive();
    db.one(q).await?;
    if count(db, id).await? > 0 {
        return Err(bad("event_has_photos"));
    }
    Ok(())
}
