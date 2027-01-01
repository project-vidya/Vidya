//! Stops of a bus trip, who got on, and the message that the bus is near (module BusStops, with
//! Buses). The office sets the stops and each child's stop. The driver taps who got on. A parent who
//! turned it on hears once per run when the bus is about 1 km from the child's stop, and when the child
//! got on. Where the bus was is not kept: the check runs on each new place and stores only that a
//! message went (`bus_alerts_sent`).

use crate::{
    auth::{Auth, lock_users, my_children, share_users},
    bus::{my_open_trip, my_running_today, now_in_india},
    codes::parents_of_each,
    db::{SchoolDb, held_in_order},
    error::*,
    models::*,
    notify::{About, cut, tell},
};
use axum::{Json, extract::Path, http::StatusCode};
use chrono::{NaiveTime, Utc};
use sea_orm::{sea_query::Expr, *};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{BTreeSet, HashMap, HashSet};
use utoipa::ToSchema;

/// Nearer than this, the bus is near a stop. The same in `packages/shared/src/bus.ts`.
pub const NEAR_METRES: f64 = 1000.0;
const STOPS_MAX: usize = 60;

/// How far apart two places are, in metres, on a round earth. Good enough within a town.
pub fn metres_apart((lat1, lng1): (f64, f64), (lat2, lng2): (f64, f64)) -> f64 {
    let (p1, p2) = (lat1.to_radians(), lat2.to_radians());
    let (dp, dl) = ((lat2 - lat1).to_radians(), (lng2 - lng1).to_radians());
    let h = (dp / 2.0).sin().powi(2) + p1.cos() * p2.cos() * (dl / 2.0).sin().powi(2);
    2.0 * 6_371_000.0 * h.sqrt().min(1.0).asin()
}

pub fn is_near(bus: (f64, f64), stop: (f64, f64)) -> bool {
    metres_apart(bus, stop) <= NEAR_METRES
}

/// A stop of a trip
#[derive(Serialize, ToSchema, Clone)]
pub struct BusStop {
    pub id: u64,
    pub name: String,
    pub lat: f64,
    pub lng: f64,
    /// Such as 07:05, India time
    pub due_at: String,
}

/// The stops of these trips, in the order of their times.
pub(crate) async fn stops_of(db: &SchoolDb, trips: &[u64]) -> Res<HashMap<u64, Vec<BusStop>>> {
    use bus_stops::Column as P;
    let q = bus_stops::Entity::find()
        .filter(P::TripId.is_in(trips.to_vec()))
        .order_by_asc(P::DueAt)
        .order_by_asc(P::Id);
    let mut of: HashMap<u64, Vec<BusStop>> = HashMap::new();
    for s in db.all(q).await? {
        of.entry(s.trip_id).or_default().push(BusStop {
            id: s.id,
            name: s.name,
            lat: s.lat,
            lng: s.lng,
            due_at: s.due_at.format("%H:%M").to_string(),
        });
    }
    Ok(of)
}

/// The children on a trip who are at school now: admission no. in capitals, then their own id.
async fn riders(db: &SchoolDb, trip: u64) -> Res<HashMap<String, u64>> {
    use bus_students::Column as B;
    let q = bus_students::Entity::find().filter(B::TripId.eq(trip));
    let on: Vec<u64> = db.all(q).await?.into_iter().map(|r| r.student_id).collect();
    let q = students::Entity::find()
        .filter(students::Column::Id.is_in(on))
        .filter(students::Column::Status.eq("ACTIVE"));
    Ok(db
        .all(q)
        .await?
        .into_iter()
        .map(|s| (s.admission_no.to_uppercase(), s.id))
        .collect())
}

// ── The office ──────────────────────────────────────────────────────────────

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct StopIn {
    /// Empty for a new stop
    id: Option<u64>,
    /// Such as Civil Lines
    name: String,
    lat: f64,
    lng: f64,
    /// Such as 07:05, India time, within the hours of the trip
    due_at: String,
    /// Admission nos. of the children who get on or off here
    student_ids: Vec<String>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SaveStops {
    /// All stops of the trip, up to 60. A stop that is not here any more is deleted.
    stops: Vec<StopIn>,
}

#[derive(Serialize, ToSchema)]
pub struct StopsSaved {
    /// Admission nos. that are not on this trip. Then nothing was saved.
    pub unknown: Vec<String>,
}

/// Set the stops of a bus trip and the stop of each child
///
/// Replaces all stops of the trip. A child who stands at no stop has none. 422 `stop_twice` when a child
/// stands at two stops.
#[utoipa::path(put, path = "/bus-trips/{id}/stops", tag = "bus", params(("id" = u64, Path)),
    responses((status = 200, body = StopsSaved), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn set_stops(
    a: Auth,
    Path(id): Path<u64>,
    Json(b): Json<SaveStops>,
) -> Res<Json<StopsSaved>> {
    use bus_stops::Column as P;
    use bus_students::Column as B;
    let db = &a.db;
    if b.stops.len() > STOPS_MAX {
        return Err(bad("too_many_rows"));
    }
    // Two who change the same trip take turns
    let q = bus_trips::Entity::find_by_id(id).lock_exclusive();
    let trip = db.one(q).await?.ok_or(NOT_FOUND)?;
    let on_trip = riders(db, id).await?;
    let q = bus_stops::Entity::find().filter(P::TripId.eq(id));
    let old: HashSet<u64> = db.all(q).await?.into_iter().map(|s| s.id).collect();

    let mut unknown = BTreeSet::new();
    let mut placed = HashSet::new();
    let mut stops = vec![];
    for s in &b.stops {
        let name = s.name.trim();
        if name.is_empty() || name.chars().count() > 100 {
            return Err(bad("stop_name_wrong"));
        }
        let place_ok = (-90.0..=90.0).contains(&s.lat) && (-180.0..=180.0).contains(&s.lng);
        if !place_ok || (s.lat == 0.0 && s.lng == 0.0) {
            return Err(bad("stop_place_wrong"));
        }
        let due =
            NaiveTime::parse_from_str(s.due_at.trim(), "%H:%M").map_err(|_| bad("hours_wrong"))?;
        // Outside the hours the bus is not seen, so nobody could hear that it is near. The same
        // window as `in_hours`, without its end
        if !(trip.track_from..trip.track_to).contains(&due) {
            return Err(bad("stop_outside_hours"));
        }
        if s.id.is_some_and(|i| !old.contains(&i)) {
            return Err(NOT_FOUND);
        }
        let mut children = vec![];
        let mut keys: Vec<String> = s
            .student_ids
            .iter()
            .map(|r| r.trim().to_uppercase())
            .collect();
        keys.sort();
        keys.dedup();
        for key in keys {
            if key.is_empty() {
                continue;
            }
            match on_trip.get(&key) {
                Some(child) if !placed.insert(*child) => return Err(bad("stop_twice")),
                Some(child) => children.push(*child),
                None => {
                    unknown.insert(key);
                }
            }
        }
        stops.push((s, name, due, children));
    }
    if !unknown.is_empty() {
        return Ok(Json(StopsSaved {
            unknown: unknown.into_iter().collect(),
        }));
    }
    let kept: HashSet<u64> = stops.iter().filter_map(|(s, ..)| s.id).collect();
    if kept.len() < stops.iter().filter(|(s, ..)| s.id.is_some()).count() {
        return Err(bad("stop_twice"));
    }

    // Nobody at a stop first, so that a stop that goes is named by nobody
    let q = bus_students::Entity::update_many()
        .col_expr(B::StopId, Expr::value(None::<u64>))
        .filter(B::TripId.eq(id));
    db.update(q).await?;
    let gone: Vec<u64> = old.difference(&kept).copied().collect();
    if !gone.is_empty() {
        let q = bus_stops::Entity::delete_many().filter(P::Id.is_in(gone));
        db.delete(q.filter(P::TripId.eq(id))).await?;
    }
    for (s, name, due, children) in &stops {
        let stop = match s.id {
            Some(stop) => {
                let q = bus_stops::Entity::update_many()
                    .col_expr(P::Name, Expr::value(*name))
                    .col_expr(P::Lat, Expr::value(s.lat))
                    .col_expr(P::Lng, Expr::value(s.lng))
                    .col_expr(P::DueAt, Expr::value(*due))
                    .filter(P::Id.eq(stop))
                    .filter(P::TripId.eq(id));
                db.update(q).await?;
                stop
            }
            None => {
                db.insert(bus_stops::ActiveModel {
                    trip_id: Set(id),
                    name: Set(String::from(*name)),
                    lat: Set(s.lat),
                    lng: Set(s.lng),
                    due_at: Set(*due),
                    ..Default::default()
                })
                .await?
            }
        };
        if !children.is_empty() {
            let q = bus_students::Entity::update_many()
                .col_expr(B::StopId, Expr::value(stop))
                .filter(B::TripId.eq(id))
                .filter(B::StudentId.is_in(children.clone()));
            db.update(q).await?;
        }
    }
    // Where a stop is, is no matter for the log
    let after = json!({ "stops": stops.len(), "children": placed.len() });
    db.audit(
        &a.actor,
        "bus_stops_saved",
        "bus_trip",
        Some(id),
        None,
        Some(after),
    )
    .await?;
    a.db.commit().await?;
    Ok(Json(StopsSaved { unknown: vec![] }))
}

// ── The driver ──────────────────────────────────────────────────────────────

#[derive(Deserialize, ToSchema, Clone, Copy, PartialEq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Boarded {
    /// On the bus
    On,
    /// The family or the child said so, or nobody came
    NotComing,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Boarding {
    /// Admission no. of a child on this trip
    student_id: String,
    /// Empty: not on the bus yet
    state: Option<Boarded>,
}

/// As the driver, say that a child got on, is not coming, or is not on yet
///
/// Only on the own trip while it runs, in its hours. When the child got on, the parents who asked for it
/// hear so, once per run. 422 `bus_not_started` before Start and after Stop.
#[utoipa::path(post, path = "/me/bus-trips/{id}/boarding", tag = "bus", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn board(a: Auth, Path(id): Path<u64>, Json(b): Json<Boarding>) -> Res<StatusCode> {
    use bus_boardings::Column as G;
    let db = &a.db;
    let trip = my_open_trip(&a, id).await?;
    // The run first: two taps at once take turns, and the place of the bus waits for them
    let run = db
        .one(my_running_today(&a, trip.id).lock_exclusive())
        .await?
        .ok_or(bad("bus_not_started"))?;
    let key = b.student_id.trim().to_uppercase();
    let child = *riders(db, trip.id)
        .await?
        .get(&key)
        .filter(|_| key.is_ascii())
        .ok_or(NOT_FOUND)?;

    let of_child = || {
        bus_boardings::Entity::find()
            .filter(G::RunId.eq(run.id))
            .filter(G::StudentId.eq(child))
    };
    let state = b.state.map(|s| match s {
        Boarded::On => "ON",
        Boarded::NotComing => "NOT_COMING",
    });
    match (db.one(of_child()).await?, state) {
        (None, None) => {}
        (Some(row), None) => {
            let q = bus_boardings::Entity::delete_many().filter(G::Id.eq(row.id));
            db.delete(q).await?;
        }
        (Some(row), Some(state)) => {
            let q = bus_boardings::Entity::update_many()
                .col_expr(G::State, Expr::value(state))
                .col_expr(G::At, Expr::value(Utc::now()))
                .col_expr(G::ByUserId, Expr::value(a.user.id))
                .filter(G::Id.eq(row.id));
            db.update(q).await?;
        }
        (None, Some(state)) => {
            db.insert(bus_boardings::ActiveModel {
                run_id: Set(run.id),
                student_id: Set(child),
                state: Set(state.into()),
                at: Set(Utc::now()),
                by_user_id: Set(a.user.id),
                ..Default::default()
            })
            .await?;
        }
    }
    if b.state == Some(Boarded::On) {
        let bus = bus_name(db, &trip).await?;
        let time = now_in_india().format("%H:%M").to_string();
        send(&a, run.id, "ON", vec![(child, Text::On { bus, time })]).await?;
    }
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn bus_name(db: &SchoolDb, trip: &bus_trips::Model) -> Res<String> {
    let bus = db.one(buses::Entity::find_by_id(trip.bus_id)).await?;
    Ok(bus.map(|b| b.name).unwrap_or_else(|| trip.name.clone()))
}

enum Text {
    On { bus: String, time: String },
    Near { bus: String, stop: String },
}

fn text(t: &Text, name: &str, name_hi: &str) -> (String, String) {
    match t {
        Text::On { bus, time } => (
            cut(&format!("{name} got on {bus} / बस में बैठ गए"), 150),
            format!("{name_hi} {time} बजे {bus} में बैठ गए।\n\n{name} got on {bus} at {time}."),
        ),
        Text::Near { bus, stop } => (
            cut(&format!("{bus} is near {stop} / बस पास है"), 150),
            format!(
                "{bus} {stop} के पास है, लगभग 1 किलोमीटर दूर ({name_hi})।\n\n\
                 {bus} is near {stop}, about 1 km away ({name})."
            ),
        ),
    }
}

/// Tells the parents of these children who asked for it, and notes that this went on this run. A parent
/// who heard it already on this run is left out. The caller holds the run.
async fn send(a: &Auth, run: u64, kind: &'static str, about: Vec<(u64, Text)>) -> Res<()> {
    use bus_alerts_sent::Column as Sent;
    let db = &a.db;
    let ids: Vec<u64> = about.iter().map(|(c, _)| *c).collect();
    let q = bus_alerts_sent::Entity::find()
        .filter(Sent::RunId.eq(run))
        .filter(Sent::Kind.eq(kind))
        .filter(Sent::StudentId.is_in(ids.clone()));
    let done: HashSet<(u64, u64)> = db
        .all(q)
        .await?
        .into_iter()
        .map(|s| (s.student_id, s.user_id))
        .collect();
    let mut wanted = asked(db, &ids).await?;
    for (child, to) in wanted.iter_mut() {
        to.retain(|user| !done.contains(&(*child, *user)));
    }
    wanted.retain(|_, to| !to.is_empty());
    let about: Vec<_> = about
        .into_iter()
        .filter(|(c, _)| wanted.contains_key(c))
        .collect();
    if about.is_empty() {
        return Ok(());
    }
    // As attendance does: the students, then the logins, shared, before the first row that names them
    let mut children: Vec<u64> = about.iter().map(|(c, _)| *c).collect();
    children.sort_unstable();
    let q = students::Entity::find()
        .filter(students::Column::Id.is_in(children))
        .order_by_asc(students::Column::Id)
        .lock_shared();
    let names: HashMap<u64, students::Model> = db
        .all(held_in_order(q))
        .await?
        .into_iter()
        .map(|s| (s.id, s))
        .collect();
    let logins = wanted.values().flatten().copied().chain([a.user.id]);
    share_users(db, logins).await?;

    let mut messages = vec![];
    let mut sent = vec![];
    for (child, t) in &about {
        let (Some(s), Some(to)) = (names.get(child), wanted.get(child)) else {
            continue;
        };
        let (title, body) = text(t, &s.name, s.name_hi.as_deref().unwrap_or(&s.name));
        messages.push(About {
            kind: if kind == "ON" { "bus_on" } else { "bus_near" },
            title,
            body,
            student: Some(*child),
            by: None,
            to: to.iter().copied().collect(),
        });
        sent.extend(to.iter().map(|user| bus_alerts_sent::ActiveModel {
            run_id: Set(run),
            student_id: Set(*child),
            user_id: Set(*user),
            kind: Set(kind.into()),
            ..Default::default()
        }));
    }
    db.insert_many(sent).await?;
    tell(db, messages).await
}

/// Who asked for the messages about these children, and is still their parent.
async fn asked(db: &SchoolDb, children: &[u64]) -> Res<HashMap<u64, BTreeSet<u64>>> {
    use bus_alerts::Column as L;
    let q = bus_alerts::Entity::find().filter(L::StudentId.is_in(children.to_vec()));
    let rows = db.all(q).await?;
    if rows.is_empty() {
        return Ok(HashMap::new());
    }
    let parents = parents_of_each(db, children).await?;
    let mut of: HashMap<u64, BTreeSet<u64>> = HashMap::new();
    for r in rows {
        if parents
            .get(&r.student_id)
            .is_some_and(|p| p.contains(&r.user_id))
        {
            of.entry(r.student_id).or_default().insert(r.user_id);
        }
    }
    Ok(of)
}

/// The phone of the driver sent a new place, and the run is held. Tells the parents who asked for it of
/// each child whose stop the bus is near now, once per run. A child who is not coming hears nothing, nor,
/// on the way to school, one already on the bus.
pub(crate) async fn near(a: &Auth, trip: &bus_trips::Model, at: (f64, f64)) -> Res<()> {
    use bus_students::Column as B;
    let db = &a.db;
    let q = bus_students::Entity::find()
        .filter(B::TripId.eq(trip.id))
        .filter(B::StopId.is_not_null());
    let placed = db.all(q).await?;
    if placed.is_empty() {
        return Ok(());
    }
    let children: Vec<u64> = placed.iter().map(|r| r.student_id).collect();
    let q = bus_alerts::Entity::find().filter(bus_alerts::Column::StudentId.is_in(children));
    let wanted: HashSet<u64> = db.all(q).await?.into_iter().map(|r| r.student_id).collect();
    if wanted.is_empty() {
        return Ok(());
    }
    let Some(run) = db.one(my_running_today(a, trip.id)).await? else {
        return Ok(());
    };
    let stops = stops_of(db, &[trip.id])
        .await?
        .remove(&trip.id)
        .unwrap_or_default();
    let near: HashMap<u64, &BusStop> = stops
        .iter()
        .filter(|s| is_near(at, (s.lat, s.lng)))
        .map(|s| (s.id, s))
        .collect();
    if near.is_empty() {
        return Ok(());
    }
    let q = bus_boardings::Entity::find().filter(bus_boardings::Column::RunId.eq(run.id));
    let boarded: HashMap<u64, String> = db
        .all(q)
        .await?
        .into_iter()
        .map(|g| (g.student_id, g.state))
        .collect();
    let to_school = trip.direction == "PICKUP";
    let bus = bus_name(db, trip).await?;
    let about = placed.into_iter().filter_map(|r| {
        let stop = near.get(&r.stop_id?)?;
        let skip = match boarded.get(&r.student_id).map(String::as_str) {
            Some("NOT_COMING") => true,
            Some("ON") => to_school,
            _ => false,
        };
        let text = Text::Near {
            bus: bus.clone(),
            stop: stop.name.clone(),
        };
        (wanted.contains(&r.student_id) && !skip).then_some((r.student_id, text))
    });
    send(a, run.id, "NEAR", about.collect()).await
}

// ── The parents ─────────────────────────────────────────────────────────────

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct BusAlert {
    /// Admission no. of my child
    student_id: String,
    on: bool,
}

/// As a parent, turn on or off the messages about the bus of my child
///
/// When the bus is about 1 km from the child's stop, and when the child got on: each once per run.
/// Without push messages a closed app may show them late.
#[utoipa::path(put, path = "/me/bus-alerts", tag = "bus",
    responses((status = 204), (status = 404, body = ApiError)))]
pub async fn set_alert(a: Auth, Json(b): Json<BusAlert>) -> Res<StatusCode> {
    use bus_alerts::Column as L;
    let db = &a.db;
    let key = b.student_id.trim().to_uppercase();
    if !key.is_ascii() {
        return Err(NOT_FOUND);
    }
    let q = students::Entity::find()
        .filter(my_children(&a).await?)
        .filter(students::Column::Status.eq("ACTIVE"))
        .filter(students::Column::AdmissionNo.eq(key));
    let child = db.one(q).await?.ok_or(NOT_FOUND)?.id;
    // The own login, so that two taps at once take turns
    lock_users(db, vec![a.user.id]).await?;
    let mine = || {
        bus_alerts::Entity::find()
            .filter(L::UserId.eq(a.user.id))
            .filter(L::StudentId.eq(child))
    };
    match (db.one(mine()).await?, b.on) {
        (None, true) => {
            db.insert(bus_alerts::ActiveModel {
                user_id: Set(a.user.id),
                student_id: Set(child),
                ..Default::default()
            })
            .await?;
        }
        (Some(row), false) => {
            let q = bus_alerts::Entity::delete_many().filter(L::Id.eq(row.id));
            db.delete(q).await?;
        }
        _ => {}
    }
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Of these children of a parent, those whose messages about the bus are on.
pub(crate) async fn alerts_of(db: &SchoolDb, parent: u64, children: &[u64]) -> Res<HashSet<u64>> {
    use bus_alerts::Column as L;
    let q = bus_alerts::Entity::find()
        .filter(L::UserId.eq(parent))
        .filter(L::StudentId.is_in(children.to_vec()));
    Ok(db.all(q).await?.into_iter().map(|r| r.student_id).collect())
}

/// What the driver tapped on these runs: by run, then child.
pub(crate) async fn boardings_of(db: &SchoolDb, runs: &[u64]) -> Res<HashMap<(u64, u64), String>> {
    if runs.is_empty() {
        return Ok(HashMap::new());
    }
    let q = bus_boardings::Entity::find().filter(bus_boardings::Column::RunId.is_in(runs.to_vec()));
    Ok(db
        .all(q)
        .await?
        .into_iter()
        .map(|g| ((g.run_id, g.student_id), g.state))
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn near_is_within_about_one_km() {
        // Hisar: two places on the same street, then across town. The same cases as in bus.test.ts
        let stop = (29.1492, 75.7217);
        assert!(metres_apart(stop, stop) < 0.01);
        let d = metres_apart(stop, (29.1582, 75.7217));
        assert!((d - 1000.8).abs() < 2.0, "{d}");
        assert!(is_near(stop, (29.1570, 75.7217)));
        assert!(!is_near(stop, (29.1590, 75.7217)));
        assert!(!is_near(stop, (29.1700, 75.7500)));
        // East and west count as much as north and south, at this latitude a degree is shorter
        assert!(is_near(stop, (29.1492, 75.7300)));
        assert!(!is_near(stop, (29.1492, 75.7330)));
    }
}
