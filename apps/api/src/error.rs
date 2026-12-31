use axum::{
    Json,
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use chrono::NaiveDate;
use sea_orm::{DbErr, RuntimeErr, SqlErr, SqlxMySqlError, sqlx};

/// The app and the web panel turn `code` into Hindi or English text.
#[derive(Debug, serde::Serialize, utoipa::ToSchema)]
pub struct ApiError {
    #[serde(skip)]
    pub status: StatusCode,
    pub code: &'static str,
    /// The days it is about, where the code speaks of days
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[schema(required = false)]
    pub days: Vec<NaiveDate>,
}

pub type Res<T> = Result<T, ApiError>;

pub const fn err(status: StatusCode, code: &'static str) -> ApiError {
    ApiError {
        status,
        code,
        days: vec![],
    }
}
pub const BAD_LOGIN: ApiError = err(StatusCode::UNAUTHORIZED, "bad_login");
pub const SIGNED_OUT: ApiError = err(StatusCode::UNAUTHORIZED, "signed_out");
pub const FORBIDDEN: ApiError = err(StatusCode::FORBIDDEN, "forbidden");
pub const NOT_FOUND: ApiError = err(StatusCode::NOT_FOUND, "not_found");
pub const TOO_MANY: ApiError = err(StatusCode::TOO_MANY_REQUESTS, "too_many_tries");
pub const fn bad(code: &'static str) -> ApiError {
    err(StatusCode::UNPROCESSABLE_ENTITY, code)
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let wait = self.code == TOO_MANY.code;
        let mut r = (self.status, Json(self)).into_response();
        if wait {
            // The tries of the last 15 minutes are the ones counted
            r.headers_mut()
                .insert(header::RETRY_AFTER, HeaderValue::from(900));
        }
        r
    }
}

/// MySQL's own error number.
fn mysql_number(e: &DbErr) -> Option<u16> {
    let (DbErr::Exec(RuntimeErr::SqlxError(e)) | DbErr::Query(RuntimeErr::SqlxError(e))) = e else {
        return None;
    };
    let sqlx::Error::Database(e) = &**e else {
        return None;
    };
    Some(e.try_downcast_ref::<SqlxMySqlError>()?.number())
}

impl From<DbErr> for ApiError {
    fn from(e: DbErr) -> Self {
        // Nobody is there to read it, and it is no fault of ours
        if matches!(&e, DbErr::Custom(why) if why == crate::db::CALLER_GONE) {
            return err(StatusCode::REQUEST_TIMEOUT, "offline");
        }
        if let Some(SqlErr::UniqueConstraintViolation(_)) = e.sql_err() {
            return err(StatusCode::CONFLICT, "already_exists");
        }
        // 1451: other rows need the one to be removed. 1452, a link to nothing, is our own fault
        if mysql_number(&e) == Some(1451) {
            return err(StatusCode::CONFLICT, "in_use");
        }
        internal(e)
    }
}

pub fn internal(e: impl std::fmt::Display) -> ApiError {
    tracing::error!("{e}");
    err(StatusCode::INTERNAL_SERVER_ERROR, "server_error")
}
