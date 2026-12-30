//! Who works here today, and somebody leaving or coming back.
//!
//! Whoever leaves keeps the login, the roles and all lessons they are named for. From the day after
//! the last working day the staff roles only stop counting, so nothing has to run at night and
//! coming back is easy. So whoever asks who works here asks here, and not `user_roles`.

use crate::{
    auth::{Auth, roles_of, sign_out_everywhere},
    byhand::{lonely_parents, set_logins},
    db::{Change, SchoolDb},
    error::*,
    models::*,
    parents::reason_of,
    payroll::last_day_changes,
    people::current_year,
    rights::{locked_admins, not_the_last_admin},
    setup::shared_year,
    staff_leave::all_held_staff,
    substitutes,
    superadmin::today_in_india,
};
use axum::{Json, extract::Path, http::StatusCode};
use chrono::{Months, NaiveDate};
use sea_orm::{
    sea_query::{Condition, Expr},
    *,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use staff_members::Column as M;
use std::collections::{HashMap, HashSet};
use utoipa::ToSchema;

/// One of these is a role of somebody who works here.
pub(crate) fn is_staff(roles: &[Role]) -> bool {
    roles.iter().any(|r| STAFF.contains(r))
}

/// Between the joining date and the last working day, as far as the school has entered them.
pub(crate) fn works_on(work: &staff_members::Model, day: NaiveDate) -> bool {
    work.joined_on.is_none_or(|first| first <= day) && work.left_on.is_none_or(|last| last >= day)
}

/// Those whose last working day is over.
fn gone() -> Select<staff_members::Entity> {
    staff_members::Entity::find().filter(M::LeftOn.lt(today_in_india()))
}

/// Their user IDs.
pub(crate) async fn who_left(db: &SchoolDb) -> Res<HashSet<u64>> {
    let rows = db.all(gone()).await?.into_iter();
    Ok(rows.map(|m| m.user_id).collect())
}

/// The roles of this school that count today: all but the staff roles of those who have left.
pub(crate) fn roles_now(db: &SchoolDb) -> Select<user_roles::Entity> {
    use user_roles::Column as R;
    let gone = gone()
        .filter(M::SchoolId.eq(db.school_id()))
        .select_only()
        .column(M::UserId);
    let counts = Condition::any()
        .add(R::Role.is_not_in(STAFF.iter().copied()))
        .add(R::UserId.not_in_subquery(gone.into_query()));
    user_roles::Entity::find()
        .filter(R::SchoolId.eq(db.school_id()))
        .filter(counts)
}

/// The same for one person. Nothing for somebody who has left and is nothing else here, also no parent
/// of a child who is still at the school: this login is closed.
pub(crate) async fn roles_today(db: &SchoolDb, user_id: u64) -> Res<Option<Vec<Role>>> {
    let mut roles = roles_of(db, user_id).await?;
    // Of a family nothing more is read: at eight in the morning all of them come at once
    if is_staff(&roles)
        && db
            .one(gone().filter(M::UserId.eq(user_id)))
            .await?
            .is_some()
    {
        roles.retain(|r| !STAFF.contains(r));
        // A parent whose last child had left before stayed open only for the work
        let open = !roles.is_empty() && lonely_parents(db, &[user_id]).await?.is_empty();
        return Ok(open.then_some(roles));
    }
    Ok(Some(roles))
}

/// Holds the year, and then everybody who works here, to the end of the transaction. So whatever is
/// worked out from the staff together takes turns, and nobody joins, leaves or gets another joining
/// date in between. The logins come after them.
pub(crate) async fn locked_staff(db: &SchoolDb) -> Res<()> {
    shared_year(db).await?;
    all_held_staff(db).await
}

/// Where somebody is still named this year. The office changes that when it has found somebody else
#[derive(Serialize, ToSchema)]
pub struct StillNamed {
    /// In a week
    pub lessons: u64,
    /// A subject in two sections counts twice
    pub subjects: u64,
    /// Sections with this class teacher
    pub classes: u64,
}

pub(crate) async fn still_named(db: &SchoolDb, user_id: u64) -> Res<StillNamed> {
    use {teacher_assignments::Column as Ta, timetable_entries::Column as T};
    let q = teachers::Entity::find().filter(teachers::Column::UserId.eq(user_id));
    let Some(teacher) = db.one(q).await? else {
        return Ok(StillNamed {
            lessons: 0,
            subjects: 0,
            classes: 0,
        });
    };
    let year = current_year(db).await?.id;
    let lessons = timetable_entries::Entity::find()
        .filter(T::AcademicYearId.eq(year))
        .filter(T::TeacherId.eq(teacher.id));
    let named = teacher_assignments::Entity::find()
        .filter(Ta::AcademicYearId.eq(year))
        .filter(Ta::TeacherId.eq(teacher.id));
    let named = db.all(named).await?;
    let classes = named.iter().filter(|n| n.subject_id.is_none()).count() as u64;
    Ok(StillNamed {
        lessons: db.count(lessons).await?,
        subjects: named.len() as u64 - classes,
        classes,
    })
}

// ── The days somebody works here ────────────────────────────────────────────

/// From when to when somebody works here, without the time between leaving and coming back.
#[derive(Clone, Debug, Default)]
pub(crate) struct Employment {
    pub joined_on: Option<NaiveDate>,
    /// The last working day
    pub left_on: Option<NaiveDate>,
    /// First and last day away
    pub breaks: Vec<(NaiveDate, NaiveDate)>,
}

impl Employment {
    pub fn works_on(&self, day: NaiveDate) -> bool {
        self.joined_on.is_none_or(|first| first <= day)
            && self.left_on.is_none_or(|last| last >= day)
            && !self.breaks.iter().any(|(a, b)| (*a..=*b).contains(&day))
    }
}

/// Times away that touch these days, by person.
pub(crate) async fn breaks(
    db: &SchoolDb,
    from: NaiveDate,
    to: NaiveDate,
) -> Res<HashMap<u64, Vec<(NaiveDate, NaiveDate)>>> {
    use staff_breaks::Column as B;
    let q = staff_breaks::Entity::find()
        .filter(B::FromDate.lte(to))
        .filter(B::ToDate.gte(from));
    let mut all: HashMap<u64, Vec<_>> = HashMap::new();
    for b in db.all(q).await? {
        all.entry(b.user_id)
            .or_default()
            .push((b.from_date, b.to_date));
    }
    Ok(all)
}

// ── Leaving ─────────────────────────────────────────────────────────────────

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Leaving {
    /// The last working day, over already or at most a year ahead. Empty: does not leave, or came
    /// back
    last_day: Option<NaiveDate>,
    /// Needed when `last_day` is empty and the old one is over: the first working day after it, not
    /// ahead. The day right after it: the person was never away
    back_on: Option<NaiveDate>,
    /// Up to 300 letters
    reason: String,
}

/// A staff member leaves, or comes back
///
/// The login works on the last day, and from the next one on only for the own children, if there are
/// any. Lessons and subjects stay until the office changes them: `still_named` says how many.
#[utoipa::path(put, path = "/staff/{user_id}/leaving", tag = "people", params(("user_id" = u64, Path)),
    responses((status = 204), (status = 403, body = ApiError), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn set_leaving(
    a: Auth,
    Path(user_id): Path<u64>,
    Json(b): Json<Leaving>,
) -> Res<StatusCode> {
    let db = &a.db;
    if user_id == a.user.id {
        return Err(bad("not_yourself"));
    }
    let reason = reason_of(&b.reason)?;
    let admins = locked_admins(db).await?;
    let q = staff_members::Entity::find()
        .filter(M::UserId.eq(user_id))
        .lock_exclusive();
    let old = db.one(q).await?.ok_or(NOT_FOUND)?;
    a.must_cover(&[user_id]).await?;
    let today = today_in_india();
    if let Some(day) = b.last_day {
        if today
            .checked_add_months(Months::new(12))
            .is_none_or(|end| day > end)
        {
            return Err(bad("last_day_too_far"));
        }
        // The first one is the earliest joining date there can be
        let first = NaiveDate::from_ymd_opt(1930, 1, 1);
        if old.joined_on.or(first).is_some_and(|first| day < first) {
            return Err(bad("left_before_joining"));
        }
        not_the_last_admin(db, &admins, user_id).await?;
    }
    // Twice is no mistake
    if old.left_on == b.last_day {
        return Ok(StatusCode::NO_CONTENT);
    }
    last_day_changes(db, user_id, old.left_on, b.last_day).await?;
    let away = match (old.left_on.filter(|day| *day < today), b.last_day) {
        (Some(left), None) => {
            let back = b.back_on.ok_or(bad("back_on_needed"))?;
            if back <= left || back > today {
                return Err(bad("back_on_wrong"));
            }
            left.succ_opt().zip(back.pred_opt()).filter(|(a, b)| a <= b)
        }
        // Nobody comes back here
        _ if b.back_on.is_some() => return Err(bad("not_understood")),
        _ => None,
    };
    if let Some((from, to)) = away {
        db.insert(staff_breaks::ActiveModel {
            user_id: Set(user_id),
            from_date: Set(from),
            to_date: Set(to),
            ..Default::default()
        })
        .await?;
    }
    substitutes::hold_covering(&a, user_id).await?;
    let q = staff_members::Entity::update_many()
        .col_expr(M::LeftOn, Expr::value(b.last_day))
        .filter(M::UserId.eq(user_id));
    db.update(q).await?;
    substitutes::tidy(&a, substitutes::from_today(), Some(user_id)).await?;
    let over = |day: Option<NaiveDate>| day.is_some_and(|day| day < today);
    match (over(old.left_on), over(b.last_day)) {
        // So that the phone forgets what it has shown
        (false, true) => sign_out_everywhere(db, &[user_id]).await?,
        // It may have been blocked in the meantime, because the last child left too
        (true, false) => set_logins(db, &[user_id], true).await?,
        _ => {}
    }
    let user = db.one(users::Entity::find_by_id(user_id)).await?;
    let user = user.ok_or(NOT_FOUND)?;
    let data = |day: Option<NaiveDate>| {
        Some(json!({ "staff_id": user.login_id, "name": user.name, "left_on": day }))
    };
    let mut after = data(b.last_day);
    if let (Some(after), Some(back)) = (&mut after, b.back_on) {
        after["back_on"] = json!(back);
    }
    let change = Change {
        before: data(old.left_on),
        after,
    };
    db.audit_because(&a.actor, "staff_leaves", ("user", user_id), change, reason)
        .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
