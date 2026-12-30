//! A request is taken in whole before its handler starts, and every handler has a deadline: a slow
//! or silent caller never holds a database connection.

use crate::{App, auth::Auth, error::*, import::MAX_FILE};
use axum::{
    Extension,
    body::{Bytes, to_bytes},
    extract::{FromRequestParts, Request},
    http::StatusCode,
    middleware::Next,
    response::Response,
};
use std::time::Duration;
use tokio::{sync::Semaphore, time::timeout};

const BODY_TIME: Duration = Duration::from_secs(120);

/// The whole body, within two minutes. `place` is waited for within the same two minutes.
async fn receive<P>(
    place: impl Future<Output = P>,
    body: impl Future<Output = Result<Bytes, axum::Error>>,
) -> Res<(P, Bytes)> {
    let work = async {
        let place = place.await;
        match body.await {
            Ok(bytes) => Ok((place, bytes)),
            // Too big, or cut off on the way
            Err(_) => Err(bad("file_too_big")),
        }
    };
    let slow = err(StatusCode::REQUEST_TIMEOUT, "offline");
    timeout(BODY_TIME, work).await.map_err(|_| slow)?
}

async fn answer(next: Next, request: Request, time: Duration) -> Res<Response> {
    let late = err(StatusCode::SERVICE_UNAVAILABLE, "server_error");
    timeout(time, next.run(request)).await.map_err(|_| late)
}

/// Every route that takes no file.
pub async fn small(request: Request, next: Next) -> Res<Response> {
    let (head, body) = request.into_parts();
    let ((), body) = receive(async {}, to_bytes(body, 64 * 1024)).await?;
    let request = Request::from_parts(head, body.into());
    answer(next, request, Duration::from_secs(30)).await
}

/// The routes that take a file. Only a few at once, and only for those who may use the route: the
/// login is checked before the file is taken in, so nobody else can fill the places.
pub async fn files(Extension(app): Extension<App>, request: Request, next: Next) -> Res<Response> {
    static PLACES: Semaphore = Semaphore::const_new(8);
    let (mut head, body) = request.into_parts();
    // Dropped at once: no database connection waits for the upload
    drop(Auth::from_request_parts(&mut head, &app).await?);
    let (place, body) = receive(PLACES.acquire(), to_bytes(body, MAX_FILE)).await?;
    let _place = place.map_err(internal)?;
    let request = Request::from_parts(head, body.into());
    answer(next, request, Duration::from_secs(600)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn a_body_must_arrive_in_time_and_stay_small() {
        let slow = receive(async {}, std::future::pending()).await;
        let slow = slow.err().unwrap();
        assert_eq!((slow.status.as_u16(), slow.code), (408, "offline"));
        let big = receive(async {}, to_bytes("12345678901".into(), 10)).await;
        assert_eq!(big.err().unwrap().code, "file_too_big");
        let fine = receive(async {}, to_bytes("1234567890".into(), 10)).await;
        assert_eq!(fine.ok().unwrap().1.len(), 10);
    }
}
