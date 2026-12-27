//! The only door to the database.
//!
//! The connection is private to this file. A handler gets a `SchoolDb`, opened for one school, and
//! every read, change, insert and delete through it is limited to that school here, not in the
//! handler. Without a school there is no `SchoolDb`, so forgetting it does not compile.

use crate::{error::Res, models::*};
use sea_orm::{sea_query::Condition, *};
use serde::Serialize;
use serde_json::Value as Json;
use std::time::Duration;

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
        let db = self.0.clone();
        let level = Some(IsolationLevel::ReadCommitted);
        tokio::spawn(async move { db.begin_with_config(level, None).await })
            .await
            .map_err(|e| DbErr::Custom(e.to_string()))?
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

    /// The step before login: the app knows only its school code.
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

#[derive(Serialize, utoipa::ToSchema)]
pub struct Page<T> {
    pub rows: Vec<T>,
    pub total: u64,
}

pub const PAGE_MAX: u64 = 100;

impl<S> Scoped<S> {
    pub async fn commit(self) -> Result<(), DbErr> {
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

/// Who did it, for the audit log.
#[derive(Clone)]
pub struct Actor {
    pub id: u64,
    pub ip: String,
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
        self.insert(audit_logs::ActiveModel {
            user_id: Set(Some(by.id)),
            action: Set(action.into()),
            entity: Set(entity.into()),
            entity_id: Set(entity_id),
            before_data: Set(before),
            after_data: Set(after),
            ip: Set(Some(by.ip.clone())),
            ..Default::default()
        })
        .await?;
        Ok(())
    }
}

impl PlatformDb {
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
        after: Option<Json>,
    ) -> Res<()> {
        self.insert(super_audit_logs::ActiveModel {
            super_admin_id: Set(Some(by.id)),
            about_school_id: Set(about_school),
            action: Set(action.into()),
            entity: Set(entity.into()),
            entity_id: Set(entity_id),
            after_data: Set(after),
            ip: Set(Some(by.ip.clone())),
            ..Default::default()
        })
        .await?;
        Ok(())
    }
}
