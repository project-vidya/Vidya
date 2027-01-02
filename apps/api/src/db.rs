//! The only door to the database.
//!
//! The connection is private to this file. A handler gets a `SchoolDb`, opened for one school, and
//! every read, change, insert and delete through it is limited to that school here, not in the
//! handler. Without a school there is no `SchoolDb`, so forgetting it does not compile.

use crate::{error::Res, models::*, modules::Module};
use chrono::{DateTime, NaiveDate, TimeDelta, Utc};
use sea_orm::{
    sea_query::{
        Condition,
        extension::mysql::{IndexHintScope, MySqlSelectStatementExt},
    },
    *,
};
use serde::Serialize;
use serde_json::Value as Json;
use std::{
    collections::{HashMap, HashSet},
    time::Duration,
};

/// A school the server itself has established. It cannot be read from a request.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct SchoolId(u64);
impl SchoolId {
    /// Only for an ID out of a verified token, or picked by a signed-in super admin.
    /// `tests/api.rs` checks which files call this.
    pub fn trusted(id: u64) -> Self {
        Self(id)
    }
    pub fn get(self) -> u64 {
        self.0
    }
}
/// Tables of the platform owner, which belong to no school.
#[derive(Clone, Copy)]
pub struct Platform;

/// Says how a table is limited to a scope. `models.rs` declares it once per table.
pub trait Table<S>: EntityTrait {
    fn limit(scope: &S) -> Condition;
    fn stamp(row: &mut Self::ActiveModel, scope: &S);
}

#[derive(Clone)]
pub struct Db(DatabaseConnection);

/// The caller of a request has hung up: what it started is undone between two statements.
pub const CALLER_GONE: &str = "the caller has hung up";

/// One transaction. Dropping it without `commit` undoes everything.
pub struct Scoped<S> {
    tx: DatabaseTransaction,
    scope: S,
}
pub type SchoolDb = Scoped<SchoolId>;
pub type PlatformDb = Scoped<Platform>;

impl Db {
    pub async fn connect(url: &str, connections: u32) -> Result<Self, DbErr> {
        let mut o = ConnectOptions::new(url);
        o.max_connections(connections)
            .acquire_timeout(Duration::from_secs(5))
            .sqlx_logging(false);
        Ok(Self(Database::connect(o).await?))
    }

    pub async fn migrate(&self) -> Result<(), sqlx::migrate::MigrateError> {
        sqlx::migrate!()
            .run(self.0.get_mysql_connection_pool())
            .await
    }

    /// Read committed: MySQL's default also locks the gaps between rows, and then a hundred people
    /// logging in at eight in the morning block each other.
    ///
    /// On a task of its own, which goes on when the caller hangs up: stopped halfway, the open
    /// transaction would stay in the pool and break that connection for everybody after.
    async fn begin(&self) -> Result<DatabaseTransaction, DbErr> {
        if crate::limits::gone() {
            return Err(DbErr::Custom(CALLER_GONE.into()));
        }
        let db = self.0.clone();
        let level = Some(IsolationLevel::ReadCommitted);
        tokio::spawn(async move { db.begin_with_config(level, None).await })
            .await
            .map_err(|e| DbErr::Custom(e.to_string()))?
    }

    /// The demo worker claims only its own jobs, across schools. It opens the scoped database
    /// separately after the short claim transaction has committed.
    pub(crate) async fn claim_demo_push(&self) -> Result<Option<PushClaim>, DbErr> {
        use jobs::{Column as J, Entity as E};
        use sea_query::{LockBehavior, LockType};
        let tx = self.begin().await?;
        let now = Utc::now();
        let pending = Condition::all()
            .add(J::Status.eq("QUEUED"))
            .add(J::RunAt.lte(now));
        let abandoned = Condition::all()
            .add(J::Status.eq("RUNNING"))
            .add(J::LockedUntil.lte(now));
        let job = E::find()
            .filter(J::Kind.eq(PUSH_DEMO))
            .filter(J::SchoolId.is_not_null())
            .filter(Condition::any().add(pending).add(abandoned))
            .order_by_asc(J::RunAt)
            .order_by_asc(J::Id)
            .lock_with_behavior(LockType::Update, LockBehavior::SkipLocked)
            .one(&tx)
            .await?;
        let claim = if let Some(job) = job {
            let school = job
                .school_id
                .map(SchoolId)
                .ok_or_else(|| DbErr::Custom("push job without school".into()))?;
            let attempt = job.attempts.saturating_add(1);
            let mut row: jobs::ActiveModel = job.into();
            row.status = Set("RUNNING".into());
            row.attempts = Set(attempt);
            row.locked_until = Set(Some(now + TimeDelta::seconds(60)));
            let job = row.update(&tx).await?;
            Some(PushClaim {
                school,
                job,
                attempt,
            })
        } else {
            None
        };
        tx.commit().await?;
        Ok(claim)
    }

    /// A worker whose lease was replaced or expired cannot change the new result.
    pub(crate) async fn finish_demo_push(
        &self,
        claim: &PushClaim,
        status: &str,
        reason: Option<&str>,
        run_at: DateTime<Utc>,
    ) -> Result<bool, DbErr> {
        use jobs::{Column as J, Entity as E};
        use sea_query::Expr;
        let changed = E::update_many()
            .filter(J::Id.eq(claim.job.id))
            .filter(J::SchoolId.eq(claim.school.get()))
            .filter(J::Kind.eq(PUSH_DEMO))
            .filter(J::Status.eq("RUNNING"))
            .filter(J::Attempts.eq(claim.attempt))
            .filter(J::LockedUntil.gt(Utc::now()))
            .col_expr(J::Status, Expr::value(status))
            .col_expr(J::LastError, Expr::value(reason))
            .col_expr(J::RunAt, Expr::value(run_at))
            .col_expr(J::LockedUntil, Expr::value(Option::<DateTime<Utc>>::None))
            .exec(&self.0)
            .await?;
        Ok(changed.rows_affected == 1)
    }

    pub async fn healthy(&self) -> bool {
        self.0.ping().await.is_ok()
    }

    pub async fn school(&self, id: SchoolId) -> Result<SchoolDb, DbErr> {
        Ok(Scoped {
            tx: self.begin().await?,
            scope: id,
        })
    }

    pub async fn platform(&self) -> Result<PlatformDb, DbErr> {
        Ok(Scoped {
            tx: self.begin().await?,
            scope: Platform,
        })
    }

    /// For work the program does by itself in every school, never for a request.
    pub async fn every_school(&self) -> Result<Vec<SchoolId>, DbErr> {
        let all = schools::Entity::find().order_by_asc(schools::Column::Id);
        let all = all.all(&self.0).await?.into_iter();
        Ok(all.map(|s| SchoolId(s.id)).collect())
    }

    /// The step before login: whose number is this? Only of a school that is open.
    pub async fn school_of_number(&self, number: &str) -> Result<Option<schools::Model>, DbErr> {
        let user = users::Entity::find().filter(users::Column::LoginNumber.eq(number));
        match user.one(&self.0).await? {
            Some(u) => self.open_school(u.school_id).await,
            None => Ok(None),
        }
    }

    /// The parents with this mobile number who have a login, at every open school. Two parents may share
    /// a phone, and one may have children at two schools.
    pub async fn parents_with_phone(
        &self,
        phone: &str,
    ) -> Result<Vec<(schools::Model, u64)>, DbErr> {
        use guardians::Column as G;
        let q = guardians::Entity::find()
            .filter(G::Phone.eq(phone))
            .filter(G::UserId.is_not_null())
            .order_by_asc(G::Id)
            .limit(20);
        let found = q.all(&self.0).await?;
        let ids = found.iter().map(|g| g.school_id);
        let q = schools::Entity::find()
            .filter(schools::Column::Id.is_in(ids))
            .filter(schools::Column::Status.eq("ACTIVE"));
        let schools: HashMap<u64, schools::Model> =
            (q.all(&self.0).await?.into_iter().map(|s| (s.id, s))).collect();
        let at = |g: guardians::Model| Some((schools.get(&g.school_id)?.clone(), g.user_id?));
        Ok(found.into_iter().filter_map(at).collect())
    }

    /// The same for the code of a student, by its hash. `only`: when it is the code of somebody with
    /// this student ID. Part of the search, so that the time it takes does not tell whether somebody
    /// else has the code.
    pub async fn school_of_code(
        &self,
        hash: &str,
        only: Option<&str>,
    ) -> Result<Option<schools::Model>, DbErr> {
        use {student_codes::Column as C, students::Column as S};
        let mut q = student_codes::Entity::find()
            .filter(C::CodeHash.eq(hash))
            .filter(C::ReplacedAt.is_null());
        if let Some(id) = only {
            // MySQL fails when this column is compared with Hindi text
            if !id.is_ascii() {
                return Ok(None);
            }
            let student: RelationDef = student_codes::Entity::belongs_to(students::Entity)
                .from((C::SchoolId, C::StudentId))
                .to((S::SchoolId, S::Id))
                .into();
            q = q
                .join(JoinType::InnerJoin, student)
                .filter(S::AdmissionNo.eq(id));
        }
        match q.one(&self.0).await? {
            Some(c) => self.open_school(c.school_id).await,
            None => Ok(None),
        }
    }

    /// The data of the open school of a one-time link to a PDF, by the hash of its token (`files.rs`).
    /// The link is opened without the login: its token is the key.
    pub async fn school_of_pdf_link(&self, hash: &str) -> Result<Option<SchoolDb>, DbErr> {
        let q = pdf_links::Entity::find().filter(pdf_links::Column::TokenHash.eq(hash));
        let Some(link) = q.one(&self.0).await? else {
            return Ok(None);
        };
        match self.open_school(link.school_id).await? {
            Some(s) => Ok(Some(self.school(SchoolId(s.id)).await?)),
            None => Ok(None),
        }
    }

    async fn open_school(&self, id: u64) -> Result<Option<schools::Model>, DbErr> {
        schools::Entity::find_by_id(id)
            .filter(schools::Column::Status.eq("ACTIVE"))
            .one(&self.0)
            .await
    }

    /// For what everybody may see of a school.
    pub async fn school_by_code(&self, code: &str) -> Result<Option<schools::Model>, DbErr> {
        // The column has English letters only, and MySQL fails when it is compared with Hindi
        if !code.is_ascii() {
            return Ok(None);
        }
        schools::Entity::find()
            .filter(schools::Column::Code.eq(code))
            .filter(schools::Column::Status.eq("ACTIVE"))
            .one(&self.0)
            .await
    }
}

/// For a query that holds several rows by `id`: they are read, and so held, in this order, the same in
/// every transaction. ORDER BY alone does not say that. Where the IDs are a good part of a school, as in
/// a small one, MySQL reads them by another index, holds them in the order of that one and sorts them
/// only then, and two who hold the same rows wait for each other in a circle.
pub(crate) fn held_in_order<E: EntityTrait>(mut q: Select<E>) -> Select<E> {
    QueryTrait::query(&mut q).force_index("PRIMARY", IndexHintScope::All);
    q
}

#[derive(Serialize, utoipa::ToSchema)]
pub struct Page<T> {
    pub rows: Vec<T>,
    pub total: u64,
}

pub const PAGE_MAX: u64 = 100;

impl<S> Scoped<S> {
    /// Not for a caller who has hung up: then everything is undone, as the caller cannot know of it.
    pub async fn commit(self) -> Result<(), DbErr> {
        if crate::limits::gone() {
            return Err(DbErr::Custom(CALLER_GONE.into()));
        }
        self.tx.commit().await
    }

    pub async fn all<E: Table<S>>(&self, q: Select<E>) -> Result<Vec<E::Model>, DbErr> {
        q.filter(E::limit(&self.scope)).all(&self.tx).await
    }

    pub async fn one<E: Table<S>>(&self, q: Select<E>) -> Result<Option<E::Model>, DbErr> {
        q.filter(E::limit(&self.scope)).one(&self.tx).await
    }

    /// For chosen columns and joins, into any struct.
    pub async fn rows<E: Table<S>, T: FromQueryResult + Send + Sync>(
        &self,
        q: Select<E>,
    ) -> Result<Vec<T>, DbErr> {
        q.filter(E::limit(&self.scope))
            .into_model::<T>()
            .all(&self.tx)
            .await
    }

    pub async fn page<E: Table<S>, T: FromQueryResult + Send + Sync>(
        &self,
        q: Select<E>,
        page: u64,
        size: u64,
    ) -> Result<Page<T>, DbErr>
    where
        E::Model: Sync,
    {
        let size = size.clamp(1, PAGE_MAX);
        let q = q.filter(E::limit(&self.scope));
        let total = q.clone().count(&self.tx).await?;
        let rows = q
            .offset(page.clamp(1, 1_000_000).saturating_sub(1) * size)
            .limit(size)
            .into_model::<T>()
            .all(&self.tx)
            .await?;
        Ok(Page { rows, total })
    }

    pub async fn count<E: Table<S>>(&self, q: Select<E>) -> Result<u64, DbErr>
    where
        E::Model: Sync,
    {
        q.filter(E::limit(&self.scope)).count(&self.tx).await
    }

    pub async fn insert<A>(
        &self,
        mut row: A,
    ) -> Result<<<A::Entity as EntityTrait>::PrimaryKey as PrimaryKeyTrait>::ValueType, DbErr>
    where
        A: ActiveModelTrait,
        A::Entity: Table<S> + EntityTrait<ActiveModel = A>,
    {
        A::Entity::stamp(&mut row, &self.scope);
        Ok(Insert::one(row).exec(&self.tx).await?.last_insert_id)
    }

    pub async fn insert_many<A>(&self, rows: Vec<A>) -> Result<(), DbErr>
    where
        A: ActiveModelTrait,
        A::Entity: Table<S> + EntityTrait<ActiveModel = A>,
    {
        let mut rows = rows.into_iter().peekable();
        while rows.peek().is_some() {
            let part = rows.by_ref().take(500).map(|mut r| {
                A::Entity::stamp(&mut r, &self.scope);
                r
            });
            Insert::many(part).exec_without_returning(&self.tx).await?;
        }
        Ok(())
    }

    /// Adds the row unless one with its key is there, and holds it either way. For a row that two can
    /// add at once, such as a counter: a refused insert would hold it only for reading.
    pub async fn insert_or_keep<A, C>(&self, mut row: A, column: C) -> Result<(), DbErr>
    where
        A: ActiveModelTrait,
        A::Entity: Table<S> + EntityTrait<ActiveModel = A>,
        C: ColumnTrait,
    {
        A::Entity::stamp(&mut row, &self.scope);
        let keep = sea_orm::sea_query::OnConflict::new()
            .value(column, sea_orm::sea_query::Expr::col(column))
            .to_owned();
        Insert::one(row)
            .on_conflict(keep)
            .exec_without_returning(&self.tx)
            .await?;
        Ok(())
    }

    /// Returns how many rows matched the filter in this scope and changed.
    pub async fn update<E: Table<S>>(&self, q: UpdateMany<E>) -> Result<u64, DbErr> {
        Ok(q.filter(E::limit(&self.scope))
            .exec(&self.tx)
            .await?
            .rows_affected)
    }

    pub async fn delete<E: Table<S>>(&self, q: DeleteMany<E>) -> Result<u64, DbErr> {
        Ok(q.filter(E::limit(&self.scope))
            .exec(&self.tx)
            .await?
            .rows_affected)
    }
}

const PUSH_DEMO: &str = "push_demo";
const PUSH_FCM: &str = "push_fcm";

pub(crate) struct PushClaim {
    pub school: SchoolId,
    pub job: jobs::Model,
    pub attempt: u8,
}

pub(crate) struct PushBinding<'a> {
    pub installation: &'a str,
    pub user_id: u64,
    pub family: &'a str,
    pub session_order: u64,
    pub token: &'a str,
    pub demo: bool,
}

#[derive(FromQueryResult)]
struct PushCandidate {
    delivery_id: u64,
    user_id: u64,
    device_id: u64,
    generation: u64,
    demo: bool,
}

impl SchoolDb {
    /// This is the only cross-school device write. The proof is the hash of the installation
    /// secret, and ownership can only move to a more recent session. Other installations sharing
    /// a provider token cannot acquire or revoke this binding. No former owner is returned.
    pub(crate) async fn bind_push_device(&self, binding: PushBinding<'_>) -> Res<()> {
        use device_tokens::{Column as D, Entity as E};
        use sea_query::Expr;
        let installation = || E::find().filter(D::InstallationHash.eq(binding.installation));
        // Ensure there is a row to serialize with, including after revocation. On a concurrent
        // first registration the unique installation key selects the same row.
        self.insert_or_keep(
            device_tokens::ActiveModel {
                user_id: Set(binding.user_id),
                installation_hash: Set(Some(binding.installation.into())),
                platform: Set("ANDROID".into()),
                ..Default::default()
            },
            D::Id,
        )
        .await?;
        let row = installation()
            .lock_exclusive()
            .one(&self.tx)
            .await?
            .ok_or(crate::error::FORBIDDEN)?;
        if row.session_order > binding.session_order {
            return Err(crate::error::FORBIDDEN);
        }
        let same = row.session_order == binding.session_order
            && row.token.as_deref() == Some(binding.token)
            && row.demo == binding.demo;
        let generation = row.generation + u64::from(!same);
        let update = E::update_many()
            .filter(D::Id.eq(row.id))
            .filter(D::InstallationHash.eq(binding.installation))
            .col_expr(D::SchoolId, Expr::value(self.school_id()))
            .col_expr(D::UserId, Expr::value(binding.user_id))
            .col_expr(D::Token, Expr::value(binding.token))
            .col_expr(D::Demo, Expr::value(binding.demo))
            .col_expr(D::SessionFamily, Expr::value(binding.family))
            .col_expr(D::SessionOrder, Expr::value(binding.session_order))
            .col_expr(D::Generation, Expr::value(generation))
            .col_expr(D::LastSeenAt, Expr::value(Utc::now()));
        // Database errors can include key values. Keep the provider token out of the generic logger.
        update.exec(&self.tx).await.map_err(|e| {
            if matches!(e.sql_err(), Some(SqlErr::UniqueConstraintViolation(_))) {
                crate::error::err(axum::http::StatusCode::CONFLICT, "already_exists")
            } else {
                crate::error::internal("could not update push registration")
            }
        })?;
        Ok(())
    }

    fn revoke_push() -> UpdateMany<device_tokens::Entity> {
        use device_tokens::{Column as D, Entity as E};
        use sea_query::Expr;
        E::update_many()
            .filter(D::Token.is_not_null())
            .col_expr(D::Token, Expr::value(Option::<String>::None))
            .col_expr(D::Generation, Expr::col(D::Generation).add(1))
    }

    pub(crate) async fn revoke_push_device(
        &self,
        user_id: u64,
        family: &str,
        installation: &str,
    ) -> Result<(), DbErr> {
        use device_tokens::Column as D;
        self.update(
            Self::revoke_push()
                .filter(D::UserId.eq(user_id))
                .filter(D::SessionFamily.eq(family))
                .filter(D::InstallationHash.eq(installation)),
        )
        .await?;
        Ok(())
    }

    pub(crate) async fn revoke_push_devices(
        &self,
        users: impl IntoIterator<Item = u64>,
        family: Option<&str>,
    ) -> Result<(), DbErr> {
        use device_tokens::Column as D;
        let mut q = Self::revoke_push().filter(D::UserId.is_in(users));
        if let Some(family) = family {
            q = q.filter(D::SessionFamily.eq(family));
        }
        self.update(q).await?;
        Ok(())
    }

    /// Take a snapshot of the recipient and registration in the same transaction as the inbox rows.
    /// Only row references go in the queue. The worker checks them again before every attempt.
    pub(crate) async fn enqueue_push(&self, notifications: &[u64]) -> Result<(), DbErr> {
        use device_tokens::{Column as T, Entity as Tokens};
        use notification_deliveries::{Column as D, Entity as Deliveries};
        use sea_query::OnConflict;
        for ids in notifications.chunks(500) {
            let device: RelationDef = Deliveries::belongs_to(Tokens)
                .from((D::SchoolId, D::UserId))
                .to((T::SchoolId, T::UserId))
                .into();
            let q = Deliveries::find()
                .join(JoinType::InnerJoin, device)
                .filter(D::NotificationId.is_in(ids.iter().copied()))
                .filter(D::Channel.eq("IN_APP"))
                .filter(T::Token.is_not_null())
                .filter(T::SessionFamily.is_not_null())
                .select_only()
                .column_as(D::Id, "delivery_id")
                .column(D::UserId)
                .column_as(T::Id, "device_id")
                .columns([T::Generation, T::Demo]);
            let candidates: Vec<PushCandidate> = self.rows(q).await?;
            for batch in candidates.chunks(500) {
                let rows = batch.iter().map(|row| {
                    let key = format!(
                        "push:{}:{}:{}",
                        row.delivery_id, row.device_id, row.generation
                    );
                    jobs::ActiveModel {
                        school_id: Set(Some(self.school_id())),
                        kind: Set(if row.demo { PUSH_DEMO } else { PUSH_FCM }.into()),
                        payload: Set(serde_json::json!({
                            "delivery_id": row.delivery_id,
                            "user_id": row.user_id,
                            "device_id": row.device_id,
                            "generation": row.generation,
                        })),
                        dedupe_key: Set(Some(key)),
                        ..Default::default()
                    }
                });
                Insert::many(rows)
                    .on_conflict(
                        OnConflict::column(jobs::Column::DedupeKey)
                            .do_nothing_on([jobs::Column::Id])
                            .to_owned(),
                    )
                    .exec_without_returning(&self.tx)
                    .await?;
            }
        }
        Ok(())
    }
}

/// Who did it, for the audit log.
#[derive(Clone)]
pub struct Actor {
    pub id: u64,
    pub ip: String,
}

/// The plan of a school and what the platform owner set for that school alone. `Modules` in
/// `modules.rs` works out what the school has.
pub struct Bought {
    pub plan_id: u64,
    pub plan: String,
    pub student_limit: Option<u32>,
    pub includes_all: bool,
    pub of_plan: Vec<Module>,
    /// As stored, also those that have ended
    pub switches: Vec<school_features::Model>,
}

impl SchoolDb {
    pub fn school_id(&self) -> u64 {
        self.scope.0
    }

    /// The school's own row, through this transaction: a request never takes a second connection.
    pub async fn school(&self) -> Result<Option<schools::Model>, DbErr> {
        schools::Entity::find_by_id(self.scope.0)
            .one(&self.tx)
            .await
    }

    /// What this school has bought. The only way from a school to these tables, and it only reads.
    /// Two queries, because a bus asks every 10 seconds. Nothing without a subscription.
    pub async fn bought(&self) -> Result<Option<Bought>, DbErr> {
        use {plan_features::Column as F, plans::Column as P, subscriptions::Column as S};
        #[derive(FromQueryResult)]
        struct Row {
            id: u64,
            name: String,
            max_students: Option<u32>,
            includes_all: bool,
            feature: Option<String>,
        }
        let plan: RelationDef = subscriptions::Entity::belongs_to(plans::Entity)
            .from(S::PlanId)
            .to(P::Id)
            .into();
        let features: RelationDef = plans::Entity::belongs_to(plan_features::Entity)
            .from(P::Id)
            .to(F::PlanId)
            .into();
        let rows = subscriptions::Entity::find_by_id(self.scope.0)
            .join(JoinType::InnerJoin, plan)
            .join(JoinType::LeftJoin, features)
            .select_only()
            .columns([P::Id, P::Name, P::MaxStudents, P::IncludesAll])
            .column(F::Feature)
            .into_model::<Row>()
            .all(&self.tx)
            .await?;
        // A name this version does not know is left out
        let known = rows.iter().filter_map(|r| r.feature.as_ref());
        let of_plan = known.filter_map(|f| Module::try_from_value(f).ok());
        let of_plan = of_plan.collect();
        let Some(plan) = rows.into_iter().next() else {
            return Ok(None);
        };
        let switches = school_features::Entity::find()
            .filter(school_features::Column::SchoolId.eq(self.scope.0))
            .filter(school_features::Column::Feature.is_in(Module::iter()))
            .all(&self.tx)
            .await?;
        Ok(Some(Bought {
            plan_id: plan.id,
            plan: plan.name,
            student_limit: plan.max_students,
            includes_all: plan.includes_all,
            of_plan,
            switches,
        }))
    }

    /// Vidya's own bills to this school, newest first. The only way from a school to them, and it
    /// only reads.
    pub async fn vidya_bills(&self) -> Result<Vec<subscription_invoices::Model>, DbErr> {
        use subscription_invoices::Column as I;
        subscription_invoices::Entity::find()
            .filter(I::SchoolId.eq(self.scope.0))
            .filter(I::Status.ne("VOID"))
            .order_by_desc(I::PeriodStart)
            .order_by_desc(I::Id)
            .limit(100)
            .all(&self.tx)
            .await
    }

    /// The rates of the law for payroll, of every time, oldest first. The only way from a school to
    /// this table, and it only reads.
    pub async fn payroll_rules(&self) -> Result<Vec<payroll_rules::Model>, DbErr> {
        payroll_rules::Entity::find()
            .order_by_asc(payroll_rules::Column::FromMonth)
            .order_by_asc(payroll_rules::Column::Id)
            .all(&self.tx)
            .await
    }

    /// Holds these rates to the end of the transaction, so that a run can name them: the platform
    /// owner removes only what no run has used. False when one of them is gone.
    pub async fn hold_payroll_rules(&self, used: &[payroll_rules::Model]) -> Result<bool, DbErr> {
        let q = payroll_rules::Entity::find()
            .filter(payroll_rules::Column::Id.is_in(used.iter().map(|r| r.id)))
            .order_by_asc(payroll_rules::Column::Id)
            .lock_shared();
        Ok(held_in_order(q).all(&self.tx).await?.len() == used.len())
    }

    /// Which of these numbers somebody has, at whichever school. Says nothing about who.
    pub async fn numbers_taken(&self, numbers: &[String]) -> Result<HashSet<String>, DbErr> {
        use users::Column as U;
        let mut taken = HashSet::new();
        for part in numbers.chunks(1000) {
            let q = users::Entity::find()
                .filter(U::LoginNumber.is_in(part.iter()))
                .select_only()
                .column(U::LoginNumber)
                .into_tuple::<String>();
            taken.extend(q.all(&self.tx).await?);
        }
        Ok(taken)
    }

    /// The same for the hashes of student codes, also of replaced ones.
    pub async fn codes_taken(&self, hashes: &[String]) -> Result<HashSet<String>, DbErr> {
        use student_codes::Column as C;
        let q = student_codes::Entity::find()
            .filter(C::CodeHash.is_in(hashes.iter()))
            .select_only()
            .column(C::CodeHash)
            .into_tuple::<String>();
        Ok(q.all(&self.tx).await?.into_iter().collect())
    }

    /// How many wrong logins without a school were noted under this name. Only reads: the tries belong
    /// to the platform, and a request never takes a second connection for them.
    pub async fn wrong_tries(&self, name: &str, since: DateTime<Utc>) -> Result<u64, DbErr> {
        use login_attempts::Column as T;
        login_attempts::Entity::find()
            .filter(T::SchoolId.is_null())
            .filter(T::LoginId.eq(name))
            .filter(T::CreatedAt.gt(since))
            .count(&self.tx)
            .await
    }

    /// Something the platform owner did to this school. The school sees neither who nor from where.
    pub async fn audit_of_owner(&self, action: &str, entity: &str, change: Change) -> Res<()> {
        self.insert(audit_logs::ActiveModel {
            action: Set(action.into()),
            entity: Set(entity.into()),
            before_data: Set(change.before),
            after_data: Set(change.after),
            ..Default::default()
        })
        .await?;
        Ok(())
    }

    /// Never pass a password, a token or a full ID number in `before` or `after`.
    pub async fn audit(
        &self,
        by: &Actor,
        action: &str,
        entity: &str,
        entity_id: Option<u64>,
        before: Option<Json>,
        after: Option<Json>,
    ) -> Res<()> {
        let change = Change { before, after };
        self.log(by, action, entity, entity_id, change, None).await
    }

    /// The same with the reason that the person typed.
    pub async fn audit_because(
        &self,
        by: &Actor,
        action: &str,
        (entity, entity_id): (&str, u64),
        change: Change,
        reason: String,
    ) -> Res<()> {
        let id = Some(entity_id);
        self.log(by, action, entity, id, change, Some(reason)).await
    }

    async fn log(
        &self,
        by: &Actor,
        action: &str,
        entity: &str,
        entity_id: Option<u64>,
        change: Change,
        reason: Option<String>,
    ) -> Res<()> {
        self.insert(audit_logs::ActiveModel {
            user_id: Set(Some(by.id)),
            action: Set(action.into()),
            entity: Set(entity.into()),
            entity_id: Set(entity_id),
            before_data: Set(change.before),
            after_data: Set(change.after),
            reason: Set(reason),
            ip: Set(Some(by.ip.clone())),
            ..Default::default()
        })
        .await?;
        Ok(())
    }
}

/// For the log: what stood there and what stands there now.
#[derive(Clone, Default)]
pub struct Change {
    pub before: Option<Json>,
    pub after: Option<Json>,
}

impl PlatformDb {
    /// How many active students each of these schools has. Numbers only: the platform owner sees
    /// no student.
    pub async fn students_by_school(&self, schools: Vec<u64>) -> Result<HashMap<u64, u64>, DbErr> {
        use students::Column as S;
        #[derive(FromQueryResult)]
        struct Count {
            school_id: u64,
            students: i64,
        }
        let counts = students::Entity::find()
            .filter(S::SchoolId.is_in(schools))
            .filter(S::Status.eq("ACTIVE"))
            .select_only()
            .column(S::SchoolId)
            .column_as(S::Id.count(), "students")
            .group_by(S::SchoolId)
            .into_model::<Count>()
            .all(&self.tx)
            .await?;
        let counts = counts.into_iter();
        Ok(counts.map(|c| (c.school_id, c.students as u64)).collect())
    }

    /// How many students each school had on this day in India: added by its end and not left before it.
    /// A child admitted only for a school year that begins later is not there yet. Numbers only, for
    /// Vidya's bill (`billing.rs`).
    pub async fn students_on(&self, day: NaiveDate) -> Result<HashMap<u64, u64>, DbErr> {
        use sea_orm::sea_query::{Alias, Expr};
        use students::Column as S;
        #[derive(FromQueryResult)]
        struct Count {
            school_id: u64,
            students: i64,
        }
        // The next midnight in India, in UTC
        let end = day.succ_opt().and_then(|d| d.and_hms_opt(0, 0, 0));
        let end = end.ok_or_else(|| DbErr::Custom("no next day".into()))?;
        let end = end.and_utc() - chrono::TimeDelta::minutes(330);
        let added = Expr::col((students::Entity, Alias::new("created_at"))).lt(end);
        // Not enrolled in a year that begins after this day while in none that has begun by then
        let enrolled = |later: bool| {
            use sea_orm::sea_query::Query;
            use {academic_years::Column as Y, student_enrollments::Column as En};
            let (e, y) = (student_enrollments::Entity, academic_years::Entity);
            let starts = Expr::col((y, Y::StartsOn));
            let mut q = Query::select();
            q.expr(Expr::val(1))
                .from(e)
                .inner_join(
                    y,
                    Condition::all()
                        .add(Expr::col((y, Y::SchoolId)).equals((e, En::SchoolId)))
                        .add(Expr::col((y, Y::Id)).equals((e, En::AcademicYearId))),
                )
                .and_where(Expr::col((e, En::SchoolId)).equals((students::Entity, S::SchoolId)))
                .and_where(Expr::col((e, En::StudentId)).equals((students::Entity, S::Id)))
                .and_where(if later {
                    starts.gt(day)
                } else {
                    starts.lte(day)
                });
            Expr::exists(q)
        };
        let later = enrolled(true).and(enrolled(false).not()).not();
        let counts = students::Entity::find()
            .filter(added)
            .filter(later)
            .filter(
                Condition::any()
                    .add(S::Status.eq("ACTIVE"))
                    .add(S::LeftOn.gte(day)),
            )
            .select_only()
            .column(S::SchoolId)
            .column_as(S::Id.count(), "students")
            .group_by(S::SchoolId)
            .into_model::<Count>()
            .all(&self.tx)
            .await?;
        let counts = counts.into_iter();
        Ok(counts.map(|c| (c.school_id, c.students as u64)).collect())
    }

    /// The rates of the law with which a stored pay run of any school was worked out. Only their IDs.
    pub async fn used_payroll_rules(&self) -> Result<HashSet<u64>, DbErr> {
        let q = payroll_runs::Entity::find()
            .select_only()
            .column(payroll_runs::Column::Rules)
            .distinct();
        let used: Vec<Json> = q.into_tuple().all(&self.tx).await?;
        let ids = used.iter().filter_map(Json::as_array).flatten();
        Ok(ids.filter_map(Json::as_u64).collect())
    }

    /// Goes on in the same transaction, inside a school just created.
    pub fn into_school(self, id: SchoolId) -> SchoolDb {
        Scoped {
            tx: self.tx,
            scope: id,
        }
    }

    pub async fn audit(
        &self,
        by: &Actor,
        action: &str,
        entity: &str,
        entity_id: Option<u64>,
        about_school: Option<u64>,
        change: Change,
    ) -> Res<()> {
        self.insert(super_audit_logs::ActiveModel {
            super_admin_id: Set(Some(by.id)),
            about_school_id: Set(about_school),
            action: Set(action.into()),
            entity: Set(entity.into()),
            entity_id: Set(entity_id),
            before_data: Set(change.before),
            after_data: Set(change.after),
            ip: Set(Some(by.ip.clone())),
            ..Default::default()
        })
        .await?;
        Ok(())
    }
}
