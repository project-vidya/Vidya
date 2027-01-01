//! School buses: the office plans the trips, the driver's phone says where the bus is, and parents see it.
//! A place is taken and shown only between the driver's Start and Stop, and only in the hours the school set.

use crate::{
    auth::{Auth, find_login, my_children},
    bus_stops::{BusStop, alerts_of, boardings_of, stops_of},
    db::SchoolDb,
    error::*,
    models::*,
    modules::{Module, Modules},
    staff::roles_today,
};
use axum::{Json, extract::Path, http::StatusCode};
use bus_runs::Column as R;
use bus_trips::Column as T;
use chrono::{DateTime, Datelike, NaiveDateTime, NaiveTime, TimeDelta, Utc};
use sea_orm::{
    sea_query::{Condition, Expr},
    *,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{HashMap, HashSet};
use utoipa::ToSchema;

const STUDENTS_MAX: usize = 200;
const INDIA_OFFSET: TimeDelta = TimeDelta::minutes(330);
const REMINDER_DAYS: i64 = 7;
const REMINDER_MAX: usize = 32;

pub(crate) fn now_in_india() -> NaiveDateTime {
    (Utc::now() + INDIA_OFFSET).naive_utc()
}

fn runs_on(day: impl Datelike, weekdays: u8) -> bool {
    weekdays >> day.weekday().num_days_from_monday() & 1 == 1
}

/// `weekdays` has a bit for every day, Monday is 1 and Sunday is 64.
fn in_hours(now: NaiveDateTime, weekdays: u8, from: NaiveTime, to: NaiveTime) -> bool {
    runs_on(now, weekdays) && (from..to).contains(&now.time())
}

#[derive(Serialize, ToSchema)]
pub struct BusReminder {
    pub trip_id: u64,
    pub bus_name: String,
    pub direction: String,
    /// The scheduled start, in UTC
    pub at: DateTime<Utc>,
}

fn reminder_times(
    now: NaiveDateTime,
    weekdays: u8,
    from: NaiveTime,
    to: NaiveTime,
    started_today: bool,
) -> impl Iterator<Item = DateTime<Utc>> {
    (0..=REMINDER_DAYS).filter_map(move |days| {
        let day = now.date() + TimeDelta::days(days);
        let at = day.and_time(from);
        (runs_on(day, weekdays)
            && (at > now || (days == 0 && now.time() < to))
            && at <= now + TimeDelta::days(REMINDER_DAYS)
            && (days != 0 || !started_today))
            .then(|| (at - INDIA_OFFSET).and_utc())
    })
}

/// Starts of the driver's active trips. Today's unstarted trip remains until its tracking window ends.
#[utoipa::path(get, path = "/me/bus-reminders", tag = "bus", responses((status = 200, body = [BusReminder])))]
pub async fn my_reminders(a: Auth) -> Res<Json<Vec<BusReminder>>> {
    let now = now_in_india();
    let trips =
        a.db.all(
            bus_trips::Entity::find()
                .filter(T::DriverUserId.eq(a.user.id))
                .filter(T::IsActive.eq(true)),
        )
        .await?;
    if trips.is_empty() {
        return Ok(Json(vec![]));
    }
    let buses: HashMap<_, _> = a
        .db
        .all(buses::Entity::find().filter(buses::Column::Id.is_in(trips.iter().map(|t| t.bus_id))))
        .await?
        .into_iter()
        .map(|b| (b.id, b.name))
        .collect();
    // A finished run still counts. This also covers a start on another phone.
    let started: HashSet<u64> =
        a.db.all(
            bus_runs::Entity::find()
                .filter(R::TripId.is_in(trips.iter().map(|t| t.id)))
                .filter(R::DriverUserId.eq(a.user.id))
                .filter(R::OnDate.eq(now.date())),
        )
        .await?
        .into_iter()
        .map(|r| r.trip_id)
        .collect();
    let mut rows = Vec::new();
    for t in trips {
        let Some(name) = buses.get(&t.bus_id) else {
            continue;
        };
        for at in reminder_times(
            now,
            t.weekdays,
            t.track_from,
            t.track_to,
            started.contains(&t.id),
        ) {
            rows.push(BusReminder {
                trip_id: t.id,
                bus_name: name.clone(),
                direction: t.direction.clone(),
                at,
            });
        }
    }
    rows.sort_unstable_by_key(|r| (r.at, r.trip_id));
    rows.truncate(REMINDER_MAX);
    Ok(Json(rows))
}

#[derive(FromQueryResult)]
struct RiderRow {
    trip_id: u64,
    id: u64,
    student_id: String,
    name: String,
    name_hi: Option<String>,
    stop_id: Option<u64>,
}

#[derive(Serialize, ToSchema, Clone, PartialEq)]
pub struct Rider {
    pub student_id: String,
    pub name: String,
    pub name_hi: Option<String>,
    /// Where the child gets on or off, one of `stops`. Empty while it has none
    pub stop_id: Option<u64>,
    /// While the bus is on its way: ON or NOT_COMING, as the driver tapped. Empty: not on yet
    pub boarding: Option<String>,
    /// Only for a parent and the own child: the messages about the bus are on
    pub alert: Option<bool>,
}

/// Where a bus is now
#[derive(Serialize, ToSchema)]
pub struct Live {
    pub started_at: DateTime<Utc>,
    /// Empty until the phone knows its place
    pub lat: Option<f64>,
    pub lng: Option<f64>,
    pub at: Option<DateTime<Utc>>,
}

#[derive(Serialize, ToSchema)]
pub struct BusTrip {
    pub id: u64,
    pub bus_name: String,
    pub registration_no: String,
    /// PICKUP (to school) or DROP (home)
    pub direction: String,
    pub driver_name: String,
    /// For the families of the children on this bus and for the office
    pub driver_phone: Option<String>,
    pub driver_login_id: String,
    /// Bits, Monday is 1 and Sunday is 64
    pub weekdays: u8,
    /// Such as 06:00, India time
    pub track_from: String,
    pub track_to: String,
    pub is_active: bool,
    /// The driver may start now
    pub open_now: bool,
    pub students: Vec<Rider>,
    /// In the order of their times. A parent gets only the stops of the own children. Empty while the
    /// school does not have bus stops
    pub stops: Vec<BusStop>,
    /// Empty when the bus is not on this trip now
    pub live: Option<Live>,
}

/// A parent and the own children: sees no other children on the bus, and no other stops.
struct Family<'a> {
    parent: u64,
    children: &'a [u64],
}

async fn load(db: &SchoolDb, which: Condition, only: Option<Family<'_>>) -> Res<Vec<BusTrip>> {
    // shortcut: at most 200 trips, add pages when a school has more
    let trips = bus_trips::Entity::find()
        .filter(which)
        .order_by_asc(T::TrackFrom)
        .order_by_asc(T::Id)
        .limit(200);
    let trips = db.all(trips).await?;
    let ids: Vec<u64> = trips.iter().map(|t| t.id).collect();

    let q = buses::Entity::find().filter(buses::Column::Id.is_in(trips.iter().map(|t| t.bus_id)));
    let buses: HashMap<u64, _> = db.all(q).await?.into_iter().map(|b| (b.id, b)).collect();
    let q = users::Entity::find()
        .filter(users::Column::Id.is_in(trips.iter().map(|t| t.driver_user_id)));
    let drivers: HashMap<u64, _> = db.all(q).await?.into_iter().map(|u| (u.id, u)).collect();
    let now = now_in_india();
    let q = bus_runs::Entity::find()
        .filter(R::TripId.is_in(ids.clone()))
        .filter(R::OnDate.eq(now.date()))
        .filter(R::EndedAt.is_null());
    let mut runs: HashMap<u64, _> = db
        .all(q)
        .await?
        .into_iter()
        .map(|r| (r.trip_id, r))
        .collect();

    use bus_students::Column as B;
    use students::Column as S;
    let student: RelationDef = bus_students::Entity::belongs_to(students::Entity)
        .from((B::SchoolId, B::StudentId))
        .to((S::SchoolId, S::Id))
        .into();
    let mut q = bus_students::Entity::find()
        .filter(B::TripId.is_in(ids.clone()))
        .join(JoinType::InnerJoin, student)
        .filter(S::Status.eq("ACTIVE"))
        .select_only()
        .column(B::TripId)
        .column(S::Id)
        .column_as(S::AdmissionNo, "student_id")
        .columns([S::Name, S::NameHi])
        .column(B::StopId)
        .order_by_asc(S::Name);
    if let Some(f) = &only {
        q = q.filter(B::StudentId.is_in(f.children.to_vec()));
    }
    let rows = db.rows::<_, RiderRow>(q).await?;

    // Stops, who got on and the messages only while the school has stops
    let with_stops = Modules::load(db).await?.on(Module::BusStops);
    let (mut stops, boarded, alerts) = match with_stops {
        false => Default::default(),
        true => {
            let live: Vec<u64> = trips
                .iter()
                .filter(|t| t.is_active && in_hours(now, t.weekdays, t.track_from, t.track_to))
                .filter_map(|t| runs.get(&t.id).map(|r| r.id))
                .collect();
            let alerts = match &only {
                Some(f) => alerts_of(db, f.parent, f.children).await?,
                None => HashSet::new(),
            };
            (
                stops_of(db, &ids).await?,
                boardings_of(db, &live).await?,
                alerts,
            )
        }
    };
    let mut riders: HashMap<u64, Vec<Rider>> = HashMap::new();
    for r in rows {
        let run = runs.get(&r.trip_id).map(|run| run.id);
        riders.entry(r.trip_id).or_default().push(Rider {
            boarding: run.and_then(|run| boarded.get(&(run, r.id)).cloned()),
            alert: (with_stops && only.is_some()).then(|| alerts.contains(&r.id)),
            stop_id: r.stop_id.filter(|_| with_stops),
            student_id: r.student_id,
            name: r.name,
            name_hi: r.name_hi,
        });
    }
    if only.is_some() {
        for (trip, list) in stops.iter_mut() {
            let theirs: HashSet<u64> = riders
                .get(trip)
                .into_iter()
                .flatten()
                .filter_map(|r| r.stop_id)
                .collect();
            list.retain(|s| theirs.contains(&s.id));
        }
    }

    let rows = trips.into_iter().filter_map(|t| {
        let (bus, driver) = (buses.get(&t.bus_id)?, drivers.get(&t.driver_user_id)?);
        let open_now = t.is_active && in_hours(now, t.weekdays, t.track_from, t.track_to);
        Some(BusTrip {
            bus_name: bus.name.clone(),
            registration_no: bus.registration_no.clone(),
            driver_name: driver.name.clone(),
            driver_phone: driver.phone.clone(),
            driver_login_id: driver.login_id.clone(),
            weekdays: t.weekdays,
            track_from: t.track_from.format("%H:%M").to_string(),
            track_to: t.track_to.format("%H:%M").to_string(),
            is_active: t.is_active,
            open_now,
            students: riders.remove(&t.id).unwrap_or_default(),
            stops: stops.remove(&t.id).unwrap_or_default(),
            live: runs.remove(&t.id).filter(|_| open_now).map(|r| Live {
                started_at: r.started_at,
                lat: r.last_lat,
                lng: r.last_lng,
                at: r.last_at,
            }),
            id: t.id,
            direction: t.direction,
        })
    });
    Ok(rows.collect())
}

/// All bus trips of the school, and where the buses are now
#[utoipa::path(get, path = "/bus-trips", tag = "bus", responses((status = 200, body = [BusTrip])))]
pub async fn list_trips(a: Auth) -> Res<Json<Vec<BusTrip>>> {
    let mut trips = load(&a.db, Condition::all(), None).await?;
    if a.looking_back {
        for trip in &mut trips {
            (trip.open_now, trip.live) = (false, None);
            for r in &mut trip.students {
                r.boarding = None;
            }
        }
    }
    Ok(Json(trips))
}

/// A driver's own trips, or the buses of my children
#[utoipa::path(get, path = "/me/bus-trips", tag = "bus", responses((status = 200, body = [BusTrip])))]
pub async fn my_trips(a: Auth) -> Res<Json<Vec<BusTrip>>> {
    let active = |c: Condition| Condition::all().add(T::IsActive.eq(true)).add(c);
    let mut mine = vec![];
    // Trips stay named after somebody who is no driver any more, or has left
    if a.roles.contains(&Role::Driver) {
        let own = Condition::all().add(T::DriverUserId.eq(a.user.id));
        mine = load(&a.db, active(own), None).await?;
    }
    // A child who has left is on no bus
    let children = students::Entity::find()
        .filter(my_children(&a).await?)
        .filter(students::Column::Status.eq("ACTIVE"));
    let children: Vec<u64> =
        a.db.all(children)
            .await?
            .into_iter()
            .map(|s| s.id)
            .collect();
    if !children.is_empty() {
        let rides = bus_students::Entity::find()
            .filter(bus_students::Column::StudentId.is_in(children.clone()));
        let rides = a.db.all(rides).await?.into_iter().map(|r| r.trip_id);
        let theirs = Condition::all()
            .add(T::Id.is_in(rides))
            .add(T::DriverUserId.ne(a.user.id));
        let family = Family {
            parent: a.user.id,
            children: &children,
        };
        mine.extend(load(&a.db, active(theirs), Some(family)).await?);
    }
    Ok(Json(mine))
}

#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "UPPERCASE")]
pub enum Direction {
    Pickup,
    Drop,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SaveTrip {
    /// Such as Bus 4
    bus_name: String,
    /// The number plate. The same one again is the same bus.
    registration_no: String,
    direction: Direction,
    driver_login_id: String,
    /// Bits, Monday is 1 and Sunday is 64
    weekdays: u8,
    /// Such as 06:00, India time
    track_from: String,
    track_to: String,
    is_active: bool,
    /// Student IDs of all children on this trip. Up to 200.
    student_ids: Vec<String>,
}

#[derive(Serialize, ToSchema)]
pub struct TripSaved {
    /// Empty when `unknown` is not
    pub id: Option<u64>,
    /// Student IDs that this school does not have. Then nothing was saved.
    pub unknown: Vec<String>,
}

async fn save(a: Auth, id: Option<u64>, b: SaveTrip) -> Res<Json<TripSaved>> {
    let name = b.bus_name.trim();
    if name.is_empty() || name.chars().count() > 40 {
        return Err(bad("bus_name_wrong"));
    }
    let plate: String = b
        .registration_no
        .to_uppercase()
        .replace([' ', '-', '.'], "");
    if !(4..=20).contains(&plate.len()) || !plate.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(bad("bus_number_wrong"));
    }
    let time =
        |s: &str| NaiveTime::parse_from_str(s.trim(), "%H:%M").map_err(|_| bad("hours_wrong"));
    let (from, to) = (time(&b.track_from)?, time(&b.track_to)?);
    if to <= from || !(1..=127).contains(&b.weekdays) {
        return Err(bad("hours_wrong"));
    }
    if b.student_ids.len() > STUDENTS_MAX {
        return Err(bad("too_many_rows"));
    }
    let driver = find_login(&a.db, b.driver_login_id.trim())
        .await?
        .filter(|u| u.is_active)
        .ok_or(bad("not_a_driver"))?;
    let roles = roles_today(&a.db, driver.id).await?;
    if !roles.is_some_and(|r| r.contains(&Role::Driver)) {
        return Err(bad("not_a_driver"));
    }

    let mut asked: Vec<String> = b
        .student_ids
        .iter()
        .map(|s| s.trim().to_uppercase())
        .filter(|s| !s.is_empty())
        .collect();
    asked.sort();
    asked.dedup();
    let q = students::Entity::find().filter(
        // MySQL fails when this column is compared with Hindi text
        students::Column::AdmissionNo.is_in(asked.iter().filter(|s| s.is_ascii()).cloned()),
    );
    let found: HashMap<String, u64> =
        a.db.all(q)
            .await?
            .into_iter()
            .map(|s| (s.admission_no.to_uppercase(), s.id))
            .collect();
    let unknown: Vec<String> = asked
        .iter()
        .filter(|s| !found.contains_key(*s))
        .cloned()
        .collect();
    if !unknown.is_empty() {
        return Ok(Json(TripSaved { id: None, unknown }));
    }

    let q = buses::Entity::find().filter(buses::Column::RegistrationNo.eq(plate.clone()));
    let bus_id = match a.db.one(q).await? {
        Some(bus) => {
            let q = buses::Entity::update_many()
                .col_expr(buses::Column::Name, Expr::value(name))
                .filter(buses::Column::Id.eq(bus.id));
            a.db.update(q).await?;
            bus.id
        }
        None => {
            a.db.insert(buses::ActiveModel {
                name: Set(name.into()),
                registration_no: Set(plate.clone()),
                ..Default::default()
            })
            .await?
        }
    };
    let direction = match b.direction {
        Direction::Pickup => "PICKUP",
        Direction::Drop => "DROP",
    };
    let id = match id {
        Some(id) => {
            let q = bus_trips::Entity::update_many()
                .col_expr(T::BusId, Expr::value(bus_id))
                .col_expr(T::DriverUserId, Expr::value(driver.id))
                .col_expr(T::Name, Expr::value(name))
                .col_expr(T::Direction, Expr::value(direction))
                .col_expr(T::Weekdays, Expr::value(b.weekdays))
                .col_expr(T::TrackFrom, Expr::value(from))
                .col_expr(T::TrackTo, Expr::value(to))
                .col_expr(T::IsActive, Expr::value(b.is_active))
                .filter(T::Id.eq(id));
            if a.db.update(q).await? == 0 {
                return Err(NOT_FOUND);
            }
            id
        }
        None => {
            a.db.insert(bus_trips::ActiveModel {
                bus_id: Set(bus_id),
                driver_user_id: Set(driver.id),
                name: Set(name.into()),
                direction: Set(direction.into()),
                weekdays: Set(b.weekdays),
                track_from: Set(from),
                track_to: Set(to),
                is_active: Set(b.is_active),
                ..Default::default()
            })
            .await?
        }
    };
    // Who stays keeps the stop
    use bus_students::Column as B;
    let on: Vec<u64> = found.values().copied().collect();
    let q = bus_students::Entity::delete_many()
        .filter(B::TripId.eq(id))
        .filter(B::StudentId.is_not_in(on.clone()));
    a.db.delete(q).await?;
    let q = bus_students::Entity::find().filter(B::TripId.eq(id));
    let there: HashSet<u64> =
        a.db.all(q)
            .await?
            .into_iter()
            .map(|r| r.student_id)
            .collect();
    let rows = on
        .into_iter()
        .filter(|s| !there.contains(s))
        .map(|student| bus_students::ActiveModel {
            student_id: Set(student),
            trip_id: Set(id),
            ..Default::default()
        });
    a.db.insert_many(rows.collect()).await?;
    let after = json!({ "bus": plate, "direction": direction, "driver": driver.login_id,
        "from": b.track_from, "to": b.track_to, "students": found.len(), "active": b.is_active });
    a.db.audit(
        &a.actor,
        "bus_trip_saved",
        "bus_trip",
        Some(id),
        None,
        Some(after),
    )
    .await?;
    a.db.commit().await?;
    Ok(Json(TripSaved {
        id: Some(id),
        unknown: vec![],
    }))
}

/// Add a bus trip
#[utoipa::path(post, path = "/bus-trips", tag = "bus",
    responses((status = 200, body = TripSaved), (status = 422, body = ApiError)))]
pub async fn add_trip(a: Auth, Json(b): Json<SaveTrip>) -> Res<Json<TripSaved>> {
    save(a, None, b).await
}

/// Change a bus trip
#[utoipa::path(put, path = "/bus-trips/{id}", tag = "bus", params(("id" = u64, Path)),
    responses((status = 200, body = TripSaved), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn change_trip(
    a: Auth,
    Path(id): Path<u64>,
    Json(b): Json<SaveTrip>,
) -> Res<Json<TripSaved>> {
    save(a, Some(id), b).await
}

/// Refuses another driver's trip, and everything outside the hours of the school.
pub(crate) async fn my_open_trip(a: &Auth, id: u64) -> Res<bus_trips::Model> {
    let q = bus_trips::Entity::find_by_id(id)
        .filter(T::DriverUserId.eq(a.user.id))
        .filter(T::IsActive.eq(true));
    let t = a.db.one(q).await?.ok_or(NOT_FOUND)?;
    if !in_hours(now_in_india(), t.weekdays, t.track_from, t.track_to) {
        return Err(bad("bus_outside_hours"));
    }
    Ok(t)
}

fn my_running(a: &Auth) -> UpdateMany<bus_runs::Entity> {
    bus_runs::Entity::update_many()
        .filter(R::DriverUserId.eq(a.user.id))
        .filter(R::OnDate.eq(now_in_india().date()))
        .filter(R::EndedAt.is_null())
}

/// The run of this trip that I started today and have not stopped.
pub(crate) fn my_running_today(a: &Auth, trip: u64) -> Select<bus_runs::Entity> {
    bus_runs::Entity::find()
        .filter(R::TripId.eq(trip))
        .filter(R::DriverUserId.eq(a.user.id))
        .filter(R::OnDate.eq(now_in_india().date()))
        .filter(R::EndedAt.is_null())
}

/// The driver starts a trip. From now on the school and the parents see the bus.
#[utoipa::path(post, path = "/me/bus-trips/{id}/start", tag = "bus", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn start(a: Auth, Path(id): Path<u64>) -> Res<StatusCode> {
    let trip = my_open_trip(&a, id).await?;
    let now = Utc::now();
    // One phone is in one bus
    a.db.update(my_running(&a).col_expr(R::EndedAt, Expr::value(now)))
        .await?;
    let today = now_in_india().date();
    let again = bus_runs::Entity::update_many()
        .col_expr(R::DriverUserId, Expr::value(a.user.id))
        .col_expr(R::StartedAt, Expr::value(now))
        .col_expr(R::EndedAt, Expr::value(None::<DateTime<Utc>>))
        .col_expr(R::LastLat, Expr::value(None::<f64>))
        .col_expr(R::LastLng, Expr::value(None::<f64>))
        .col_expr(R::LastAt, Expr::value(None::<DateTime<Utc>>))
        .filter(R::TripId.eq(trip.id))
        .filter(R::OnDate.eq(today));
    if a.db.update(again).await? == 0 {
        a.db.insert(bus_runs::ActiveModel {
            trip_id: Set(trip.id),
            on_date: Set(today),
            driver_user_id: Set(a.user.id),
            started_at: Set(now),
            ..Default::default()
        })
        .await?;
    }
    a.db.audit(
        &a.actor,
        "bus_started",
        "bus_trip",
        Some(trip.id),
        None,
        None,
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// The driver ends the trip. Nobody sees the place any more.
#[utoipa::path(post, path = "/me/bus-trips/{id}/stop", tag = "bus", params(("id" = u64, Path)),
    responses((status = 204)))]
pub async fn stop(a: Auth, Path(id): Path<u64>) -> Res<StatusCode> {
    // The last place is forgotten at once. Stopping twice is no mistake.
    let q = my_running(&a)
        .col_expr(R::EndedAt, Expr::value(Utc::now()))
        .col_expr(R::LastLat, Expr::value(None::<f64>))
        .col_expr(R::LastLng, Expr::value(None::<f64>))
        .filter(R::TripId.eq(id));
    if a.db.update(q).await? > 0 {
        a.db.audit(&a.actor, "bus_stopped", "bus_trip", Some(id), None, None)
            .await?;
    }
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Place {
    lat: f64,
    lng: f64,
}

/// The driver's phone says where the bus is
#[utoipa::path(post, path = "/me/bus-trips/{id}/place", tag = "bus", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn place(a: Auth, Path(id): Path<u64>, Json(b): Json<Place>) -> Res<StatusCode> {
    if !(-90.0..=90.0).contains(&b.lat) || !(-180.0..=180.0).contains(&b.lng) {
        return Err(bad("not_understood"));
    }
    let trip = my_open_trip(&a, id).await?;
    let q = my_running(&a)
        .col_expr(R::LastLat, Expr::value(b.lat))
        .col_expr(R::LastLng, Expr::value(b.lng))
        .col_expr(R::LastAt, Expr::value(Utc::now()))
        .filter(R::TripId.eq(trip.id));
    if a.db.update(q).await? == 0 {
        return Err(bad("bus_not_started"));
    }
    // The run is held now. Only this new place counts, nothing of it is kept
    if Modules::load(&a.db).await?.on(Module::BusStops) {
        crate::bus_stops::near(&a, &trip, (b.lat, b.lng)).await?;
    }
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_trip_is_open_only_on_its_days_and_hours() {
        let at = |s: &str| NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M").unwrap();
        let time = |h| NaiveTime::from_hms_opt(h, 0, 0).unwrap();
        // 25/12/2026 is a Friday. 63 is Monday to Saturday
        let open = |s: &str, days| in_hours(at(s), days, time(6), time(10));
        assert!(open("2026-12-25 06:00", 63) && open("2026-12-25 09:59", 63));
        assert!(!open("2026-12-25 05:59", 63) && !open("2026-12-25 10:00", 63));
        assert!(!open("2026-12-27 07:00", 63), "Sunday");
        assert!(open("2026-12-27 07:00", 64) && !open("2026-12-25 07:00", 64));
    }

    #[test]
    fn reminders_use_india_days_and_skip_past_or_started_trips() {
        let at = |s: &str| NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M").unwrap();
        let times = |now, days, started| {
            reminder_times(
                at(now),
                days,
                NaiveTime::from_hms_opt(5, 0, 0).unwrap(),
                NaiveTime::from_hms_opt(6, 0, 0).unwrap(),
                started,
            )
            .map(|d| d.format("%Y-%m-%d %H:%M").to_string())
            .collect::<Vec<_>>()
        };
        // A Sunday start at 05:00 in India falls on Saturday in UTC.
        assert_eq!(times("2026-12-27 04:59", 64, false), ["2026-12-26 23:30"]);
        assert!(times("2026-12-27 04:59", 64, true).is_empty());
        assert_eq!(
            times("2026-12-27 05:00", 64, false),
            ["2026-12-26 23:30", "2027-01-02 23:30"]
        );
        assert_eq!(times("2026-12-27 04:59", 65, true), ["2026-12-27 23:30"]);
        assert_eq!(times("2026-12-27 06:00", 64, false), ["2027-01-02 23:30"]);
    }
}
