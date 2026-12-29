//! Which parent's login shows which child. A link is a row in `student_guardians`, and a mistake in
//! one shows a family another family's child, so the office gives a reason for every change.
//!
//! One login has one row in `guardians`. Whatever touches links takes the year first, so that in a
//! school it all goes one after the other, then the rows of `students`, then the logins.

use crate::{
    auth::{Auth, MyStudent, find_login, lock_users, sign_out_everywhere},
    byhand::{FieldError, by_field, check_parent, lonely_parents, set_logins},
    codes::lock_students,
    crypto::FirstPassword,
    db::{Change, SchoolDb},
    error::*,
    import::{NewLogin, STUDENT_COLUMNS, add_logins},
    models::*,
    people::{NewPassword, also, contains, new_passwords, search_text, with_class},
    setup::locked_year,
};
use axum::{
    Json,
    extract::{Path, Query},
    http::StatusCode,
};
use chrono::Utc;
use guardians::Column as G;
use sea_orm::{
    sea_query::{Condition, Expr},
    *,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashMap, HashSet};
use student_guardians::Column as L;
use utoipa::{IntoParams, ToSchema};

const FOUND_MAX: u64 = 20;
const REASON_MAX: usize = 300;

// ── People ──────────────────────────────────────────────────────────────────

/// A child of a parent, or one who has left
#[derive(Clone, Serialize, ToSchema)]
pub struct LinkedChild {
    #[serde(flatten)]
    pub student: MyStudent,
    /// False: has left or passed out. A login that shows no child but such is blocked, unless the
    /// person works here
    pub at_school: bool,
}

impl FromQueryResult for LinkedChild {
    fn from_query_result(row: &QueryResult, pre: &str) -> Result<Self, DbErr> {
        let status: String = row.try_get(pre, "status")?;
        Ok(Self {
            student: MyStudent::from_query_result(row, pre)?,
            at_school: status == "ACTIVE",
        })
    }
}

async fn children(db: &SchoolDb, q: Select<students::Entity>) -> Res<Vec<LinkedChild>> {
    let q = with_class(db, q).await?.column(students::Column::Status);
    Ok(db.rows(q).await?)
}

/// A parent, or somebody who works here and can be one
#[derive(Clone, Serialize, ToSchema)]
pub struct Person {
    pub user_id: u64,
    pub login_id: String,
    pub name: String,
    pub phone: Option<String>,
    /// False: this login is blocked
    pub is_active: bool,
    /// By the office, so that no child who comes opens it. Otherwise it opens with one who is at the
    /// school
    pub blocked_by_hand: bool,
    /// Also of somebody who has left: the login stays one of the staff, and is neither closed nor
    /// renamed for a child, so that they can come back
    pub works_here: bool,
    /// You cannot link this person: it is you, or somebody with more rights than you
    pub not_by_you: bool,
    /// Every child linked to this login
    pub children: Vec<LinkedChild>,
}

/// These logins, by user ID. Without those that are neither a parent's nor of the staff: a student's,
/// and one that was closed when two were joined.
pub(crate) async fn people(a: &Auth, ids: &[u64]) -> Res<HashMap<u64, Person>> {
    let db = &a.db;
    let mut found = HashMap::new();
    let more_rights = a.with_more_rights(ids).await?;
    for part in ids.chunks(1000) {
        let q = users::Entity::find().filter(users::Column::Id.is_in(part.to_vec()));
        let logins = db.all(q).await?;
        let q = user_roles::Entity::find()
            .filter(user_roles::Column::UserId.is_in(part.to_vec()))
            .filter(user_roles::Column::Role.is_in(STAFF.iter().copied()));
        let staff: HashSet<u64> = db.all(q).await?.into_iter().map(|r| r.user_id).collect();
        let q = guardians::Entity::find().filter(G::UserId.is_in(part.to_vec()));
        let parents = db.all(q).await?;
        let of_guardian: HashMap<u64, u64> = parents
            .iter()
            .filter_map(|g| Some((g.id, g.user_id?)))
            .collect();
        let q = student_guardians::Entity::find()
            .filter(L::GuardianId.is_in(of_guardian.keys().copied()));
        let mut of_child: HashMap<u64, Vec<u64>> = HashMap::new();
        for l in db.all(q).await? {
            let users = of_child.entry(l.student_id).or_default();
            users.push(of_guardian[&l.guardian_id]);
        }
        let q =
            students::Entity::find().filter(students::Column::Id.is_in(of_child.keys().copied()));
        let mut children_of: HashMap<u64, Vec<LinkedChild>> = HashMap::new();
        for child in children(db, q).await? {
            for user in &of_child[&child.student.id] {
                children_of.entry(*user).or_default().push(child.clone());
            }
        }
        let mut parents: HashMap<u64, guardians::Model> = parents
            .into_iter()
            .filter_map(|g| Some((g.user_id?, g)))
            .collect();
        for u in logins {
            let parent = parents.remove(&u.id);
            let works_here = staff.contains(&u.id);
            if parent.is_none() && !works_here {
                continue;
            }
            let (name, phone) = parent.map_or((u.name, u.phone), |g| (g.name, g.phone));
            let person = Person {
                user_id: u.id,
                login_id: u.login_id,
                name,
                phone,
                is_active: u.is_active,
                blocked_by_hand: u.blocked_by_hand,
                works_here,
                not_by_you: a.is_only_me(&[u.id]) || more_rights.contains(&u.id),
                children: children_of.remove(&u.id).unwrap_or_default(),
            };
            found.insert(u.id, person);
        }
    }
    Ok(found)
}

/// Name and phone, as they are compared.
pub(crate) type ParentKey = (String, String);

/// Everybody who is here already under one of these names and phones, as a parent or as staff. There
/// can be more than one: two parents who were separated have the same.
pub(crate) async fn same_people(
    a: &Auth,
    keys: &HashSet<ParentKey>,
) -> Res<HashMap<ParentKey, Vec<Person>>> {
    let db = &a.db;
    let phones: BTreeSet<&String> = keys.iter().map(|(_, phone)| phone).collect();
    let phones: Vec<String> = phones.into_iter().cloned().collect();
    let mut users_of: HashMap<ParentKey, BTreeSet<u64>> = HashMap::new();
    for part in phones.chunks(1000) {
        let q = guardians::Entity::find()
            .filter(G::Phone.is_in(part.to_vec()))
            .filter(G::UserId.is_not_null());
        let parents = db.all(q).await?.into_iter();
        let parents = parents.filter_map(|g| Some((g.user_id?, g.name, g.phone)));
        let q = users::Entity::find().filter(users::Column::Phone.is_in(part.to_vec()));
        let logins = db.all(q).await?.into_iter();
        let logins = logins.map(|u| (u.id, u.name, u.phone));
        for (user, name, phone) in parents.chain(logins) {
            let key = crate::import::parent_key(&name, &phone);
            if let Some(key) = key.filter(|k| keys.contains(k)) {
                users_of.entry(key).or_default().insert(user);
            }
        }
    }
    let ids: BTreeSet<u64> = users_of.values().flatten().copied().collect();
    let people = people(a, &ids.into_iter().collect::<Vec<_>>()).await?;
    let known = users_of.into_iter().map(|(key, users)| {
        let known: Vec<_> = users
            .iter()
            .filter_map(|u| people.get(u).cloned())
            .collect();
        (key, known)
    });
    Ok(known.filter(|(_, known)| !known.is_empty()).collect())
}

impl Auth {
    /// One of these logins is the own one, and no school admin's, who sees every child anyway.
    fn is_only_me(&self, user_ids: &[u64]) -> bool {
        user_ids.contains(&self.user.id) && !self.roles.contains(&Role::SchoolAdmin)
    }

    /// Nobody links a child to their own login, except a school admin.
    pub(crate) fn not_to_myself(&self, user_ids: &[u64]) -> Res<()> {
        match self.is_only_me(user_ids) {
            true => Err(bad("not_yourself")),
            false => Ok(()),
        }
    }
}

/// The children of a login as they stood on the screen when the office said yes
#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SeenChildren {
    user_id: u64,
    /// By their `id`, not the student ID
    student_ids: Vec<u64>,
}

/// Holds these logins, and only then looks at them. 404 unless each is of a parent or of the staff,
/// 409 when one has other children now than the office has `seen`.
async fn hold(a: &Auth, ids: &[u64], seen: &[SeenChildren]) -> Res<HashMap<u64, Person>> {
    lock_users(&a.db, ids.to_vec()).await?;
    let people = people(a, ids).await?;
    if ids.iter().any(|id| !people.contains_key(id)) {
        return Err(NOT_FOUND);
    }
    a.must_cover(ids).await?;
    for person in people.values() {
        let mut seen = seen.iter().filter(|s| s.user_id == person.user_id);
        let seen = seen.next().ok_or(bad("not_understood"))?;
        let seen: HashSet<u64> = seen.student_ids.iter().copied().collect();
        if seen != person.children.iter().map(|c| c.student.id).collect() {
            return Err(err(StatusCode::CONFLICT, "changed_meanwhile"));
        }
    }
    Ok(people)
}

/// The rows in `guardians` of these logins, by user ID.
async fn guardians_of(db: &SchoolDb, user_ids: &[u64]) -> Res<HashMap<u64, u64>> {
    let mut found = HashMap::new();
    for part in user_ids.chunks(1000) {
        let q = guardians::Entity::find().filter(G::UserId.is_in(part.to_vec()));
        let rows = db.all(q).await?.into_iter();
        found.extend(rows.filter_map(|g| Some((g.user_id?, g.id))));
    }
    Ok(found)
}

/// Makes these logins parents where they are not: somebody who works here has one login for work and
/// child. Their rows in `guardians`, by user ID.
pub(crate) async fn make_parents(db: &SchoolDb, user_ids: &[u64]) -> Res<HashMap<u64, u64>> {
    for part in user_ids.chunks(1000) {
        let q = user_roles::Entity::find()
            .filter(user_roles::Column::UserId.is_in(part.to_vec()))
            .filter(user_roles::Column::Role.eq(Role::Parent));
        let have: HashSet<u64> = db.all(q).await?.into_iter().map(|r| r.user_id).collect();
        let rows = part.iter().filter(|id| !have.contains(id));
        let rows = rows.map(|id| user_roles::ActiveModel {
            user_id: Set(*id),
            role: Set(Role::Parent),
            ..Default::default()
        });
        db.insert_many(rows.collect()).await?;
        let have = guardians_of(db, part).await?;
        let without = part.iter().copied().filter(|id| !have.contains_key(id));
        let q = users::Entity::find().filter(users::Column::Id.is_in(without));
        let rows = db
            .all(q)
            .await?
            .into_iter()
            .map(|u| guardians::ActiveModel {
                user_id: Set(Some(u.id)),
                name: Set(u.name),
                phone: Set(u.phone),
                ..Default::default()
            });
        db.insert_many(rows.collect()).await?;
    }
    guardians_of(db, user_ids).await
}

// ── Login IDs ───────────────────────────────────────────────────────────────
//
// P + a student ID opens the login with exactly this ID, and otherwise the first contact of that
// student. So a login may be called P + a student ID only when it is linked to that student.

/// Finds free login IDs for parents. The caller holds the year.
pub(crate) struct ParentIds {
    logins: HashSet<String>,
    students: HashSet<String>,
}

impl ParentIds {
    pub(crate) async fn load(db: &SchoolDb) -> Res<Self> {
        #[derive(FromQueryResult)]
        struct Id {
            id: String,
        }
        let q = users::Entity::find()
            .select_only()
            .column_as(users::Column::LoginId, "id");
        let logins = db.rows::<_, Id>(q).await?.into_iter();
        let q = students::Entity::find()
            .select_only()
            .column_as(students::Column::AdmissionNo, "id");
        let students = db.rows::<_, Id>(q).await?.into_iter();
        Ok(Self {
            logins: logins.map(|l| l.id.to_uppercase()).collect(),
            students: students.map(|s| s.id.to_uppercase()).collect(),
        })
    }

    /// Students who are being added: their ID is a login too.
    pub(crate) fn add_students<'a>(&mut self, ids: impl Iterator<Item = &'a String>) {
        for id in ids {
            self.logins.insert(id.clone());
            self.students.insert(id.clone());
        }
    }

    /// A free login ID for a parent of these students, at least one. With each, whether this is its
    /// first contact: only that one is called P + the student ID, because until now those signs have
    /// opened the login of the first contact, whatever that is called.
    pub(crate) fn give(&mut self, children: &[(&str, bool)]) -> String {
        let mut own = children.iter().filter(|(_, first)| *first);
        let own = own.find_map(|(id, _)| {
            let id = format!("P{id}");
            self.logins.insert(id.clone()).then_some(id)
        });
        own.unwrap_or_else(|| {
            // Not when a student is called 1001-2: then P1001-2 is for that child's parent
            let free = |n: &u32| {
                let of = format!("{}-{n}", children[0].0);
                !self.students.contains(&of) && !self.logins.contains(&format!("P{of}"))
            };
            let n = (2..).find(free).unwrap_or_default();
            let id = format!("P{}-{n}", children[0].0);
            self.logins.insert(id.clone());
            id
        })
    }
}

/// Those of these login IDs that are P + the ID of a student who is here. Nobody but a parent of that
/// student may be called so, no other student and nobody of the staff.
pub(crate) async fn only_for_parents(db: &SchoolDb, ids: &[String]) -> Res<HashSet<String>> {
    let mut found = HashSet::new();
    let students: Vec<&str> = ids.iter().filter_map(|id| id.strip_prefix('P')).collect();
    for part in students.chunks(1000) {
        let q = students::Entity::find()
            .filter(students::Column::AdmissionNo.is_in(part.iter().copied()));
        let taken = db.all(q).await?.into_iter();
        found.extend(taken.map(|s| format!("P{}", s.admission_no.to_uppercase())));
    }
    Ok(found)
}

/// A login that has another ID now. The person has to be told
#[derive(Serialize, ToSchema)]
pub struct Renamed {
    pub user_id: u64,
    pub name: String,
    pub from: String,
    pub to: String,
}

/// Somebody who could log in with P + this student ID too, as the result sheet has said, and now
/// cannot. Tell this person
#[derive(Serialize, ToSchema)]
pub struct Instead {
    pub user_id: u64,
    pub name: String,
    /// What opens another login from now on, or none
    pub old: String,
    /// What this person logs in with
    pub login_id: String,
}

/// P + the ID of each of these students, with the login that this opens now.
async fn opened(db: &SchoolDb, students: &[students::Model]) -> Res<Vec<(String, u64)>> {
    let mut opened = vec![];
    for s in students {
        let id = format!("P{}", s.admission_no);
        if let Some(user) = find_login(db, &id).await? {
            opened.push((id, user.id));
        }
    }
    Ok(opened)
}

/// Whom to tell after links have changed: those who can log in, but no more with an ID that `before`
/// has opened their login. `renamed` tells of its own.
async fn instead(
    a: &Auth,
    before: Vec<(String, u64)>,
    renamed: Option<&Renamed>,
) -> Res<Vec<Instead>> {
    let mut lost = vec![];
    for (id, user) in before {
        let told = renamed.is_some_and(|r| r.user_id == user && r.from.eq_ignore_ascii_case(&id));
        let now = find_login(&a.db, &id).await?;
        if !told && now.is_none_or(|u| u.id != user) {
            lost.push((id, user));
        }
    }
    let users: Vec<u64> = lost.iter().map(|(_, user)| *user).collect();
    let people = people(a, &users).await?;
    let lost = lost.into_iter().filter_map(|(old, user)| {
        let person = people.get(&user).filter(|p| p.is_active)?;
        Some(Instead {
            user_id: user,
            name: person.name.clone(),
            old,
            login_id: person.login_id.clone(),
        })
    });
    Ok(lost.collect())
}

async fn rename(db: &SchoolDb, user_id: u64, to: &str) -> Res<()> {
    let q = users::Entity::update_many()
        .col_expr(users::Column::LoginId, Expr::value(to))
        .filter(users::Column::Id.eq(user_id));
    db.update(q).await?;
    Ok(())
}

/// Call when links of this login have ended, with the children it had until then: the messages about
/// them go, and when the login was called after one of them, it gets another ID.
async fn links_ended(db: &SchoolDb, person: &Person, gone: &[u64]) -> Res<Option<Renamed>> {
    use {notification_deliveries::Column as D, notifications::Column as N};
    let q = notifications::Entity::find().filter(N::AboutStudentId.is_in(gone.to_vec()));
    let about: Vec<u64> = db.all(q).await?.into_iter().map(|n| n.id).collect();
    for part in about.chunks(1000) {
        let q = notification_deliveries::Entity::delete_many()
            .filter(D::UserId.eq(person.user_id))
            .filter(D::NotificationId.is_in(part.to_vec()));
        db.delete(q).await?;
    }

    // The ID of somebody who works here is not made from a child
    let Some(named) = person.login_id.strip_prefix(['P', 'p']) else {
        return Ok(None);
    };
    let q = students::Entity::find().filter(students::Column::AdmissionNo.eq(named));
    let Some(named) = db.one(q).await?.filter(|_| !person.works_here) else {
        return Ok(None);
    };
    let q = student_guardians::Entity::find()
        .filter(L::GuardianId.is_in(guardians_of(db, &[person.user_id]).await?.into_values()));
    let links = db.all(q).await?;
    if links.iter().any(|l| l.student_id == named.id) {
        return Ok(None);
    }
    let first: HashMap<u64, bool> = links.iter().map(|l| (l.student_id, l.is_primary)).collect();
    let q = students::Entity::find().filter(students::Column::Id.is_in(first.keys().copied()));
    let mut children = db.all(q).await?;
    // Those who are still at the school go first
    children.sort_by_key(|s| (s.status != "ACTIVE", s.id));
    let mut children: Vec<_> = children
        .iter()
        .map(|s| (s.admission_no.as_str(), first[&s.id]))
        .collect();
    if children.is_empty() {
        children.push((&named.admission_no, false));
    }
    let to = ParentIds::load(db).await?.give(&children);
    rename(db, person.user_id, &to).await?;
    Ok(Some(Renamed {
        user_id: person.user_id,
        name: person.name.clone(),
        from: person.login_id.clone(),
        to,
    }))
}

/// After its links have changed: a login without a child at the school and without work is blocked.
/// One that was `lonely` before gets back in, one blocked by hand stays blocked.
async fn block_or_open(db: &SchoolDb, user_id: u64, lonely: &HashSet<u64>) -> Res<()> {
    if !lonely_parents(db, &[user_id]).await?.is_empty() {
        set_logins(db, &[user_id], false).await?;
    } else if lonely.contains(&user_id) {
        set_logins(db, &[user_id], true).await?;
    }
    Ok(())
}

// ── Links ───────────────────────────────────────────────────────────────────

async fn links_of(db: &SchoolDb, student: u64) -> Res<Vec<student_guardians::Model>> {
    let q = student_guardians::Entity::find()
        .filter(L::StudentId.eq(student))
        .order_by_desc(L::IsPrimary)
        .order_by_asc(L::GuardianId);
    Ok(db.all(q).await?)
}

/// A child has one first contact.
async fn set_first(db: &SchoolDb, student: u64, guardian: u64) -> Res<()> {
    let q = student_guardians::Entity::update_many()
        .col_expr(L::IsPrimary, Expr::value(false))
        .filter(L::StudentId.eq(student))
        .filter(L::IsPrimary.eq(true));
    db.update(q).await?;
    let q = student_guardians::Entity::update_many()
        .col_expr(L::IsPrimary, Expr::value(true))
        .filter(L::StudentId.eq(student))
        .filter(L::GuardianId.eq(guardian));
    db.update(q).await?;
    Ok(())
}

/// Ends the links of a parent to these children, or to all. Those that were there.
async fn take_links(
    db: &SchoolDb,
    guardian: u64,
    children: Option<&[u64]>,
) -> Res<Vec<student_guardians::Model>> {
    let mut these = Condition::all().add(L::GuardianId.eq(guardian));
    if let Some(ids) = children {
        these = these.add(L::StudentId.is_in(ids.iter().copied()));
    }
    let q = student_guardians::Entity::find()
        .filter(these.clone())
        .order_by_asc(L::StudentId);
    let links = db.all(q).await?;
    db.delete(student_guardians::Entity::delete_many().filter(these))
        .await?;
    Ok(links)
}

/// Gives these links to another parent, with relation and first contact as they were. Where that one
/// is linked already, the own relation stays.
async fn put_links(db: &SchoolDb, links: Vec<student_guardians::Model>, guardian: u64) -> Res<()> {
    let q = student_guardians::Entity::find()
        .filter(L::GuardianId.eq(guardian))
        .filter(L::StudentId.is_in(links.iter().map(|l| l.student_id)));
    let have: HashSet<u64> = db.all(q).await?.into_iter().map(|l| l.student_id).collect();
    let (both, new): (Vec<_>, Vec<_>) = links
        .into_iter()
        .partition(|l| have.contains(&l.student_id));
    for l in both.iter().filter(|l| l.is_primary) {
        set_first(db, l.student_id, guardian).await?;
    }
    let rows = new.into_iter().map(|l| student_guardians::ActiveModel {
        student_id: Set(l.student_id),
        guardian_id: Set(guardian),
        relation: Set(l.relation),
        is_primary: Set(l.is_primary),
        ..Default::default()
    });
    Ok(db.insert_many(rows.collect()).await?)
}

// ── For the log ─────────────────────────────────────────────────────────────

/// A child and the logins linked to it, without phones.
async fn family(db: &SchoolDb, child: &students::Model) -> Res<Value> {
    let links = links_of(db, child.id).await?;
    let q = guardians::Entity::find().filter(G::Id.is_in(links.iter().map(|l| l.guardian_id)));
    let parents: HashMap<u64, _> = db.all(q).await?.into_iter().map(|g| (g.id, g)).collect();
    let logins = parents.values().filter_map(|g| g.user_id);
    let q = users::Entity::find().filter(users::Column::Id.is_in(logins));
    let logins: HashMap<u64, String> = db
        .all(q)
        .await?
        .into_iter()
        .map(|u| (u.id, u.login_id))
        .collect();
    let parents = links.iter().filter_map(|l| {
        let g = parents.get(&l.guardian_id)?;
        let login = g.user_id.and_then(|id| logins.get(&id));
        Some(
            json!({ "login_id": login, "name": g.name, "relation": l.relation,
            "first_contact": l.is_primary }),
        )
    });
    Ok(
        json!({ "student_id": child.admission_no, "name": child.name,
        "parents": parents.collect::<Vec<_>>() }),
    )
}

/// A login and its children, without the phone.
fn account(person: &Person) -> Value {
    let children = person.children.iter();
    let children =
        children.map(|c| json!({ "student_id": c.student.student_id, "name": c.student.name }));
    json!({ "login_id": person.login_id, "name": person.name,
        "children": children.collect::<Vec<_>>() })
}

async fn account_now(a: &Auth, user_id: u64) -> Res<Value> {
    Ok(people(a, &[user_id])
        .await?
        .get(&user_id)
        .map_or(Value::Null, account))
}

// ── Looking ─────────────────────────────────────────────────────────────────

#[derive(Serialize, ToSchema)]
pub struct LinkedParent {
    pub guardian_id: u64,
    /// Empty when this parent has no login
    pub user_id: Option<u64>,
    pub login_id: Option<String>,
    pub name: String,
    pub phone: Option<String>,
    /// MOTHER, FATHER or GUARDIAN
    pub relation: String,
    /// P + student ID opens this one's login, unless another login has just that ID
    pub first_contact: bool,
    pub is_active: bool,
    /// As in `Person`, as is `not_by_you`
    pub blocked_by_hand: bool,
    pub has_logged_in: bool,
    pub works_here: bool,
    pub not_by_you: bool,
    /// Every child linked to this login, this one too
    pub children: Vec<LinkedChild>,
}

#[derive(Serialize, ToSchema)]
pub struct StudentParents {
    pub student: LinkedChild,
    /// First contact first
    pub parents: Vec<LinkedParent>,
}

/// The parents of a student, and which other children each of them sees
#[utoipa::path(get, path = "/students/{id}/parents", tag = "parents", params(("id" = u64, Path)),
    responses((status = 200, body = StudentParents), (status = 404, body = ApiError)))]
pub async fn list_parents(a: Auth, Path(id): Path<u64>) -> Res<Json<StudentParents>> {
    let db = &a.db;
    let student = children(db, students::Entity::find_by_id(id)).await?;
    let student = student.into_iter().next().ok_or(NOT_FOUND)?;
    let links = links_of(db, id).await?;
    let q = guardians::Entity::find().filter(G::Id.is_in(links.iter().map(|l| l.guardian_id)));
    let rows: HashMap<u64, _> = db.all(q).await?.into_iter().map(|g| (g.id, g)).collect();
    let ids: Vec<u64> = rows.values().filter_map(|g| g.user_id).collect();
    let mut people = people(&a, &ids).await?;
    let q = users::Entity::find()
        .filter(users::Column::Id.is_in(ids))
        .filter(users::Column::MustChangePassword.eq(false));
    let logged_in: HashSet<u64> = db.all(q).await?.into_iter().map(|u| u.id).collect();
    let parents = links.into_iter().filter_map(|l| {
        let g = rows.get(&l.guardian_id)?;
        let login = g.user_id.and_then(|id| people.remove(&id));
        Some(LinkedParent {
            guardian_id: g.id,
            user_id: g.user_id,
            login_id: login.as_ref().map(|p| p.login_id.clone()),
            name: g.name.clone(),
            phone: g.phone.clone(),
            relation: l.relation,
            first_contact: l.is_primary,
            is_active: login.as_ref().is_some_and(|p| p.is_active),
            blocked_by_hand: login.as_ref().is_some_and(|p| p.blocked_by_hand),
            has_logged_in: g.user_id.is_some_and(|id| logged_in.contains(&id)),
            works_here: login.as_ref().is_some_and(|p| p.works_here),
            not_by_you: login.as_ref().is_some_and(|p| p.not_by_you),
            children: login.map_or(vec![student.clone()], |p| p.children),
        })
    });
    Ok(Json(StudentParents {
        parents: parents.collect(),
        student,
    }))
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct ParentQuery {
    /// Part of a name, of a login ID, of a phone number, or of the student ID of a child. At least 2
    /// letters or digits.
    search: String,
}

/// Find a parent or somebody who works here, to link a child. The first 20
#[utoipa::path(get, path = "/parents", tag = "parents", params(ParentQuery),
    responses((status = 200, body = Vec<Person>), (status = 422, body = ApiError)))]
pub async fn find_parents(a: Auth, Query(q): Query<ParentQuery>) -> Res<Json<Vec<Person>>> {
    use users::Column as U;
    let db = &a.db;
    let school = db.school_id();
    let text = search_text(Some(q.search)).unwrap_or_default();
    if text.chars().count() < 2 {
        return Err(bad("search_short"));
    }
    let mut parent = Condition::any()
        .add(G::Name.like(contains(&text)))
        .add_option(also(G::Phone, &text));
    if let Some(by_id) = also(students::Column::AdmissionNo, &text) {
        let children = students::Entity::find()
            .filter(students::Column::SchoolId.eq(school))
            .filter(by_id)
            .select_only()
            .column(students::Column::Id);
        let links = student_guardians::Entity::find()
            .filter(L::SchoolId.eq(school))
            .filter(L::StudentId.in_subquery(children.into_query()))
            .select_only()
            .column(L::GuardianId);
        parent = parent.add(G::Id.in_subquery(links.into_query()));
    }
    let parents = guardians::Entity::find()
        .filter(G::SchoolId.eq(school))
        .filter(G::UserId.is_not_null())
        .select_only()
        .column(G::UserId);
    let staff = user_roles::Entity::find()
        .filter(user_roles::Column::SchoolId.eq(school))
        .filter(user_roles::Column::Role.is_in(STAFF.iter().copied()))
        .select_only()
        .column(user_roles::Column::UserId);
    let matches = Condition::any()
        .add(U::Name.like(contains(&text)))
        .add_option(also(U::LoginId, &text))
        .add_option(also(U::Phone, &text))
        .add(U::Id.in_subquery(parents.clone().filter(parent).into_query()));
    // Neither a student's login nor one that was closed
    let can_be_one = Condition::any()
        .add(U::Id.in_subquery(parents.into_query()))
        .add(U::Id.in_subquery(staff.into_query()));
    let q = users::Entity::find()
        .filter(matches)
        .filter(can_be_one)
        .order_by_asc(U::Name)
        .order_by_asc(U::Id)
        .limit(FOUND_MAX);
    let ids: Vec<u64> = db.all(q).await?.into_iter().map(|u| u.id).collect();
    let mut people = people(&a, &ids).await?;
    Ok(Json(
        ids.iter().filter_map(|id| people.remove(id)).collect(),
    ))
}

// ── Changing ────────────────────────────────────────────────────────────────

/// Who the parent is
#[derive(Deserialize, ToSchema)]
#[serde(tag = "is", rename_all = "SCREAMING_SNAKE_CASE", deny_unknown_fields)]
pub enum Who {
    /// Gets a login of their own
    New {
        name: Option<String>,
        phone: Option<String>,
    },
    /// Somebody the search has found
    Known { user_id: u64 },
}

impl Who {
    fn known(&self) -> Option<u64> {
        match self {
            Who::New { .. } => None,
            Who::Known { user_id } => Some(*user_id),
        }
    }
}

/// A first password, with the children the login shows: two parents who were separated often have the
/// same name
#[derive(Serialize, ToSchema)]
pub struct ParentLogin {
    #[serde(flatten)]
    pub login: NewPassword,
    pub children: Vec<LinkedChild>,
}

async fn with_children(a: &Auth, logins: Vec<NewPassword>) -> Res<Vec<ParentLogin>> {
    let ids: Vec<u64> = logins.iter().map(|l| l.user_id).collect();
    let mut people = people(a, &ids).await?;
    let logins = logins.into_iter().map(|login| ParentLogin {
        children: people.remove(&login.user_id).map_or(vec![], |p| p.children),
        login,
    });
    Ok(logins.collect())
}

/// Nothing is saved while `errors` or `same` has something
#[derive(Default, Serialize, ToSchema)]
pub struct ParentsChanged {
    /// The fields are `parent` for the name, `phone` and `relation`
    pub errors: Vec<FieldError>,
    /// Here already with this name and phone: choose one of them, or send it again with `sure`
    pub same: Vec<Person>,
    /// First passwords, shown this once
    pub logins: Vec<ParentLogin>,
    /// Logins with another ID now. Tell these people
    pub renamed: Vec<Renamed>,
    /// Those whose login has its ID, but does not open any more with that of a child
    pub instead: Vec<Instead>,
}

/// What somebody typed as the reason for a change.
pub(crate) fn reason_of(typed: &str) -> Res<String> {
    let reason = typed.trim();
    match (1..=REASON_MAX).contains(&reason.chars().count()) {
        true => Ok(reason.into()),
        false => Err(bad("reason_needed")),
    }
}

/// Holds the student to the end of the transaction.
async fn held_child(db: &SchoolDb, id: u64) -> Res<students::Model> {
    lock_students(db, &[id]).await?.pop().ok_or(NOT_FOUND)
}

/// A parent who passed the checks.
struct Checked {
    name: String,
    phone: Option<String>,
    relation: &'static str,
}

/// The rules of the Excel file, and that a new one is not here already.
async fn check_who(
    a: &Auth,
    who: &Who,
    known: &HashMap<u64, Person>,
    relation: &Option<String>,
    sure: bool,
) -> Res<Result<Checked, ParentsChanged>> {
    let (name, phone) = match who {
        Who::New { name, phone } => (name.clone(), phone.clone()),
        Who::Known { user_id } => (Some(known[user_id].name.clone()), None),
    };
    let mut wrong = vec![];
    let (name, phone, relation) = check_parent(&name, &phone, relation, &mut wrong)?;
    let mut out = ParentsChanged {
        errors: by_field(STUDENT_COLUMNS, &wrong),
        ..Default::default()
    };
    if who.known().is_none() && !sure {
        let key = crate::import::parent_key(&name, &phone);
        let same = same_people(a, &key.into_iter().collect()).await?;
        out.same = same.into_values().flatten().collect();
    }
    Ok(match out.errors.is_empty() && out.same.is_empty() {
        true => Ok(Checked {
            name,
            phone,
            relation,
        }),
        false => Err(out),
    })
}

/// User ID and row in `guardians` of the parent. A new one gets a login, called after the first
/// fitting one of these children, see `ParentIds::give`.
async fn login_for(
    db: &SchoolDb,
    who: &Who,
    checked: &Checked,
    children: &[(&str, bool)],
) -> Res<(u64, u64, Option<NewPassword>)> {
    let (user_id, password) = match who {
        Who::Known { user_id } => (*user_id, None),
        Who::New { .. } => {
            let password = FirstPassword::random();
            let login = NewLogin {
                login_id: ParentIds::load(db).await?.give(children),
                name: checked.name.clone(),
                phone: checked.phone.clone(),
                email: None,
                password: Some(password.clone()),
                roles: vec![Role::Parent],
            };
            let user_id = add_logins(db, std::slice::from_ref(&login)).await?[&login.login_id];
            let handed_out = NewPassword {
                user_id,
                name: login.name,
                login_id: login.login_id,
                password: password.text,
            };
            (user_id, Some(handed_out))
        }
    };
    let guardian = make_parents(db, &[user_id]).await?[&user_id];
    Ok((user_id, guardian, password))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AddParent {
    who: Who,
    /// As in the Excel file: Mother, Father or Guardian
    relation: Option<String>,
    /// In place of the one who is it now
    first_contact: bool,
    /// Up to 300 letters
    reason: String,
    /// A new parent, although somebody with this name and phone is here
    #[serde(default)]
    sure: bool,
    /// Of the one who is here. Empty for a new one
    seen: Vec<SeenChildren>,
}

/// Link one more parent to a student: a new one, or somebody who is here
#[utoipa::path(post, path = "/students/{id}/parents", tag = "parents", params(("id" = u64, Path)),
    responses((status = 200, body = ParentsChanged), (status = 403, body = ApiError), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn add_parent(
    a: Auth,
    Path(id): Path<u64>,
    Json(b): Json<AddParent>,
) -> Res<Json<ParentsChanged>> {
    let db = &a.db;
    let reason = reason_of(&b.reason)?;
    locked_year(db).await?;
    let child = held_child(db, id).await?;
    let known: Vec<u64> = b.who.known().into_iter().collect();
    a.not_to_myself(&known)?;
    let people = hold(&a, &known, &b.seen).await?;
    if people
        .values()
        .any(|p| p.children.iter().any(|c| c.student.id == id))
    {
        return Err(bad("already_linked"));
    }
    let checked = match check_who(&a, &b.who, &people, &b.relation, b.sure).await? {
        Ok(checked) => checked,
        Err(out) => return Ok(Json(out)),
    };
    let before = family(db, &child).await?;
    let ids = opened(db, std::slice::from_ref(&child)).await?;
    let first = b.first_contact || links_of(db, id).await?.is_empty();
    let lonely = lonely_parents(db, &known).await?;
    let named_after = [(child.admission_no.as_str(), first)];
    let (user_id, guardian, password) = login_for(db, &b.who, &checked, &named_after).await?;
    db.insert(student_guardians::ActiveModel {
        student_id: Set(id),
        guardian_id: Set(guardian),
        relation: Set(checked.relation.into()),
        is_primary: Set(false),
        ..Default::default()
    })
    .await?;
    if first {
        set_first(db, id, guardian).await?;
    }
    block_or_open(db, user_id, &lonely).await?;
    let change = Change {
        before: Some(before),
        after: Some(family(db, &child).await?),
    };
    db.audit_because(&a.actor, "parent_linked", ("student", id), change, reason)
        .await?;
    let out = ParentsChanged {
        logins: with_children(&a, password.into_iter().collect()).await?,
        instead: instead(&a, ids, None).await?,
        ..Default::default()
    };
    a.db.commit().await?;
    Ok(Json(out))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Because {
    /// Up to 300 letters
    reason: String,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RemoveParent {
    /// Up to 300 letters
    reason: String,
    /// Of this parent. Empty for one without a login
    seen: Vec<SeenChildren>,
}

/// End the link between a parent and a student. The parent is logged out everywhere
#[utoipa::path(post, path = "/students/{id}/parents/{guardian_id}/remove", tag = "parents",
    params(("id" = u64, Path), ("guardian_id" = u64, Path)),
    responses((status = 200, body = ParentsChanged), (status = 403, body = ApiError), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn remove_parent(
    a: Auth,
    Path((id, guardian_id)): Path<(u64, u64)>,
    Json(b): Json<RemoveParent>,
) -> Res<Json<ParentsChanged>> {
    let db = &a.db;
    let reason = reason_of(&b.reason)?;
    locked_year(db).await?;
    let child = held_child(db, id).await?;
    let mut others = links_of(db, id).await?;
    let at = others.iter().position(|l| l.guardian_id == guardian_id);
    let link = others.remove(at.ok_or(NOT_FOUND)?);
    let next = others.iter().map(|l| l.guardian_id).min();
    let next = next.ok_or(bad("last_parent"))?;
    let q = guardians::Entity::find_by_id(guardian_id);
    let login = db.one(q).await?.and_then(|g| g.user_id);
    let people = hold(&a, &login.into_iter().collect::<Vec<_>>(), &b.seen).await?;

    let before = family(db, &child).await?;
    let ids = opened(db, std::slice::from_ref(&child)).await?;
    take_links(db, guardian_id, Some(&[id])).await?;
    if link.is_primary {
        set_first(db, id, next).await?;
    }
    let mut renamed = None;
    if let Some(person) = login.and_then(|id| people.get(&id)) {
        renamed = links_ended(db, person, &[id]).await?;
        if person.works_here && person.children.len() == 1 {
            let q = user_roles::Entity::delete_many()
                .filter(user_roles::Column::UserId.eq(person.user_id))
                .filter(user_roles::Column::Role.eq(Role::Parent));
            db.delete(q).await?;
        }
        // So that the phone forgets what it has shown
        sign_out_everywhere(db, &[person.user_id]).await?;
        block_or_open(db, person.user_id, &HashSet::new()).await?;
    }
    let mut after = family(db, &child).await?;
    if let Some(r) = &renamed {
        after["renamed"] = json!({ "from": r.from, "to": r.to });
    }
    let change = Change {
        before: Some(before),
        after: Some(after),
    };
    db.audit_because(&a.actor, "parent_removed", ("student", id), change, reason)
        .await?;
    let out = ParentsChanged {
        instead: instead(&a, ids, renamed.as_ref()).await?,
        renamed: renamed.into_iter().collect(),
        ..Default::default()
    };
    a.db.commit().await?;
    Ok(Json(out))
}

/// Make this parent the first contact of the student. Nobody sees another child, but P + the student
/// ID can open another login
#[utoipa::path(post, path = "/students/{id}/parents/{guardian_id}/first", tag = "parents",
    params(("id" = u64, Path), ("guardian_id" = u64, Path)),
    responses((status = 200, body = ParentsChanged), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn first_contact(
    a: Auth,
    Path((id, guardian_id)): Path<(u64, u64)>,
    Json(b): Json<Because>,
) -> Res<Json<ParentsChanged>> {
    let db = &a.db;
    let reason = reason_of(&b.reason)?;
    locked_year(db).await?;
    let child = held_child(db, id).await?;
    let links = links_of(db, id).await?;
    let link = links.iter().find(|l| l.guardian_id == guardian_id);
    // Twice is no mistake
    if link.ok_or(NOT_FOUND)?.is_primary {
        return Ok(Json(ParentsChanged::default()));
    }
    let before = family(db, &child).await?;
    let ids = opened(db, std::slice::from_ref(&child)).await?;
    set_first(db, id, guardian_id).await?;
    let change = Change {
        before: Some(before),
        after: Some(family(db, &child).await?),
    };
    let action = "first_contact_changed";
    db.audit_because(&a.actor, action, ("student", id), change, reason)
        .await?;
    let out = ParentsChanged {
        instead: instead(&a, ids, None).await?,
        ..Default::default()
    };
    a.db.commit().await?;
    Ok(Json(out))
}

/// Moves the messages of a login that is being closed. Where both have the same one, one stays.
async fn move_messages(db: &SchoolDb, from: u64, to: u64) -> Res<()> {
    use notification_deliveries::{Column as D, Entity as E};
    let theirs = db.all(E::find().filter(D::UserId.eq(from))).await?;
    for part in theirs.chunks(1000) {
        let q = E::find()
            .filter(D::UserId.eq(to))
            .filter(D::NotificationId.is_in(part.iter().map(|d| d.notification_id)));
        let have = db.all(q).await?.into_iter();
        let have: HashSet<_> = have.map(|d| (d.notification_id, d.channel)).collect();
        let (twice, move_): (Vec<_>, Vec<_>) = part
            .iter()
            .partition(|d| have.contains(&(d.notification_id, d.channel.clone())));
        db.delete(E::delete_many().filter(D::Id.is_in(twice.iter().map(|d| d.id))))
            .await?;
        let q = E::update_many()
            .col_expr(D::UserId, Expr::value(to))
            .filter(D::Id.is_in(move_.iter().map(|d| d.id)));
        db.update(q).await?;
    }
    Ok(())
}

/// Nobody has to answer these any more.
async fn requests_done(a: &Auth, user_id: u64) -> Res<()> {
    use password_requests::Column as P;
    let q = password_requests::Entity::update_many()
        .col_expr(P::DoneAt, Expr::value(Utc::now()))
        .col_expr(P::DoneBy, Expr::value(a.user.id))
        .filter(P::UserId.eq(user_id))
        .filter(P::DoneAt.is_null());
    a.db.update(q).await?;
    Ok(())
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct JoinParents {
    /// The user ID of the login that stays and gets all children
    keep: u64,
    /// The user ID of the login that is closed for good
    close: u64,
    /// Up to 300 letters
    reason: String,
    /// Of both
    seen: Vec<SeenChildren>,
}

/// One person has two logins: all children go to one of them, the other is closed
#[utoipa::path(post, path = "/parents/join", tag = "parents",
    responses((status = 200, body = ParentsChanged), (status = 403, body = ApiError), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn join_parents(a: Auth, Json(b): Json<JoinParents>) -> Res<Json<ParentsChanged>> {
    let db = &a.db;
    let reason = reason_of(&b.reason)?;
    if b.keep == b.close {
        return Err(bad("same_login"));
    }
    a.not_to_myself(&[b.keep])?;
    locked_year(db).await?;
    let mut parent = guardians_of(db, &[b.keep, b.close]).await?;
    let q = student_guardians::Entity::find().filter(L::GuardianId.is_in(parent.values().copied()));
    let children: Vec<u64> = db.all(q).await?.into_iter().map(|l| l.student_id).collect();
    let children = lock_students(db, &children).await?;
    let people = hold(&a, &[b.keep, b.close], &b.seen).await?;
    let (keep, close) = (&people[&b.keep], &people[&b.close]);
    if close.works_here {
        return Err(bad("staff_login_stays"));
    }
    if !keep.is_active {
        return Err(bad("login_blocked"));
    }

    let before = json!({ "keep": account(keep), "close": account(close) });
    let ids = opened(db, &children).await?;
    parent.extend(make_parents(db, &[b.keep]).await?);
    let links = take_links(db, parent[&b.close], None).await?;
    put_links(db, links, parent[&b.keep]).await?;
    move_messages(db, b.close, b.keep).await?;
    requests_done(&a, b.close).await?;
    set_logins(db, &[b.close], false).await?;
    // Neither a parent nor anybody else, so no list and no search finds it again
    let q = user_roles::Entity::delete_many().filter(user_roles::Column::UserId.eq(b.close));
    db.delete(q).await?;
    db.delete(guardians::Entity::delete_many().filter(G::UserId.eq(b.close)))
        .await?;
    // Its ID opens the one that stays from now on. No ID has a ~
    let end = format!("~{}", b.close);
    let old: String = close.login_id.chars().take(40 - end.len()).collect();
    let closed = old + &end;
    rename(db, b.close, &closed).await?;

    let after = json!({ "keep": account_now(&a, b.keep).await?,
        "close": { "login_id": closed, "name": close.name, "children": [] } });
    let change = Change {
        before: Some(before),
        after: Some(after),
    };
    db.audit_because(&a.actor, "parents_joined", ("user", b.keep), change, reason)
        .await?;
    let out = ParentsChanged {
        instead: instead(&a, ids, None).await?,
        ..Default::default()
    };
    a.db.commit().await?;
    Ok(Json(out))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SeparateParents {
    /// The login that shows children of two families
    user_id: u64,
    /// By their `id`, not the student ID: those who are not this parent's. At least one stays
    student_ids: Vec<u64>,
    /// Whose they are
    who: Who,
    /// Up to 300 letters
    reason: String,
    /// A new parent, although somebody with this name and phone is here
    #[serde(default)]
    sure: bool,
    /// Of the login, and of the other parent when that one is here
    seen: Vec<SeenChildren>,
}

/// Two families were joined by mistake: some children go to a login of their own parent
///
/// Both families know the password of the old login, so that one gets a new one too, unless it
/// belongs to somebody who works here.
#[utoipa::path(post, path = "/parents/separate", tag = "parents",
    responses((status = 200, body = ParentsChanged), (status = 403, body = ApiError), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn separate_parents(
    a: Auth,
    Json(b): Json<SeparateParents>,
) -> Res<Json<ParentsChanged>> {
    let db = &a.db;
    let reason = reason_of(&b.reason)?;
    let known: Vec<u64> = b.who.known().into_iter().collect();
    if known.contains(&b.user_id) {
        return Err(bad("same_login"));
    }
    a.not_to_myself(&known)?;
    let go: BTreeSet<u64> = b.student_ids.iter().copied().collect();
    let go: Vec<u64> = go.into_iter().collect();
    if go.is_empty() {
        return Err(bad("not_understood"));
    }
    locked_year(db).await?;
    let children = lock_students(db, &go).await?;
    let mut both = known.clone();
    both.push(b.user_id);
    let people = hold(&a, &both, &b.seen).await?;
    let old = &people[&b.user_id];
    let has: HashSet<u64> = old.children.iter().map(|c| c.student.id).collect();
    if go.iter().any(|id| !has.contains(id)) {
        return Err(NOT_FOUND);
    }
    if go.len() == has.len() {
        return Err(bad("one_child_stays"));
    }
    let checked = match check_who(&a, &b.who, &people, &None, b.sure).await? {
        Ok(checked) => checked,
        Err(out) => return Ok(Json(out)),
    };

    let of_known = known.first().map(|id| account(&people[id]));
    let before = json!({ "login": account(old), "other": of_known });
    let ids = opened(db, &children).await?;
    let lonely = lonely_parents(db, &known).await?;
    let parent = guardians_of(db, &[b.user_id]).await?[&b.user_id];
    let links = take_links(db, parent, Some(&go)).await?;
    // First, because it may free the ID for the other parent
    let renamed = links_ended(db, old, &go).await?;
    let first: HashMap<u64, bool> = links.iter().map(|l| (l.student_id, l.is_primary)).collect();
    let named_after = old.children.iter();
    let named_after: Vec<_> = named_after
        .filter_map(|c| Some((c.student.student_id.as_str(), *first.get(&c.student.id)?)))
        .collect();
    let (user_id, guardian, password) = login_for(db, &b.who, &checked, &named_after).await?;
    put_links(db, links, guardian).await?;
    let mut logins: Vec<NewPassword> = password.into_iter().collect();
    if old.works_here {
        sign_out_everywhere(db, &[b.user_id]).await?;
    } else {
        requests_done(&a, b.user_id).await?;
        logins.extend(new_passwords(db, &[b.user_id]).await?);
    }
    block_or_open(db, b.user_id, &HashSet::new()).await?;
    block_or_open(db, user_id, &lonely).await?;

    let after = json!({ "login": account_now(&a, b.user_id).await?,
        "other": account_now(&a, user_id).await? });
    let change = Change {
        before: Some(before),
        after: Some(after),
    };
    let action = "parents_separated";
    db.audit_because(&a.actor, action, ("user", b.user_id), change, reason)
        .await?;
    let out = ParentsChanged {
        logins: with_children(&a, logins).await?,
        instead: instead(&a, ids, renamed.as_ref()).await?,
        renamed: renamed.into_iter().collect(),
        ..Default::default()
    };
    a.db.commit().await?;
    Ok(Json(out))
}
