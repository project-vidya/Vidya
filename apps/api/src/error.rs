use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use sea_orm::{DbErr, SqlErr};

/// The app and the web panel turn `code` into Hindi or English text.
#[derive(Debug, serde::Serialize, utoipa::ToSchema)]
pub struct ApiError {
    #[serde(skip)]
    pub status: StatusCode,
    pub code: &'static str,
}

pub type Res<T> = Result<T, ApiError>;

pub const fn err(status: StatusCode, code: &'static str) -> ApiError {
    ApiError { status, code }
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
        (self.status, Json(self)).into_response()
    }
}

impl From<DbErr> for ApiError {
    fn from(e: DbErr) -> Self {
        if let Some(SqlErr::UniqueConstraintViolation(_)) = e.sql_err() {
            return err(StatusCode::CONFLICT, "already_exists");
        }
        internal(e)
    }
}

pub fn internal(e: impl std::fmt::Display) -> ApiError {
    tracing::error!("{e}");
    err(StatusCode::INTERNAL_SERVER_ERROR, "server_error")
}
