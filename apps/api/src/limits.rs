//! A request is taken in whole before its handler starts, and every handler has a deadline: a slow
//! or silent caller never holds a database connection.
//!
//!
//! What touches the database runs on a task of its own, so that no statement is ever stopped halfway:
//! that can leave its connection out of step with MySQL (sqlx keeps no track of a statement that is
//! being prepared), and the next request on that connection waits for an answer that never comes. When
//! the caller hangs up, or the deadline passes, the task is told so (`gone`): it starts no transaction
//! and commits none, so what it has not committed is undone, between two statements. What is left is
//! stopped after a short grace.

use crate::{App, auth::Auth, error::*, import::MAX_FILE};
use axum::{
    Extension,
    body::{Bytes, to_bytes},
    extract::{FromRequestParts, Request},
    http::StatusCode,
    middleware::Next,
    response::Response,
};
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tokio::{
    sync::Semaphore,
    task::AbortHandle,
    time::{sleep, timeout},
};

tokio::task_local! {
    static GONE: Arc<AtomicBool>;
}

/// The caller of this request has hung up, or its deadline has passed. Outside a request: never, also in
/// a task that a handler spawns itself, which does not see the flag: check it before spawning.
pub fn gone() -> bool {
    GONE.try_with(|g| g.load(Ordering::Relaxed))
        .unwrap_or(false)
}

/// What is left of a request after it is gone may finish the statement it is in, but not much more.
/// Past this it is stopped all the same, and the rare cut statement is the price.
const GRACE: Duration = Duration::from_secs(10);

/// Says `gone` when the request ends, also when it is dropped because the caller hung up, and stops
/// what is left of it after `GRACE`.
struct Leaving(Arc<AtomicBool>, AbortHandle);
impl Drop for Leaving {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
        if !self.1.is_finished() {
            let task = self.1.clone();
            tokio::spawn(async move {
                sleep(GRACE).await;
                task.abort();
            });
        }
    }
}

/// Runs `work` on a task of its own, which is told when the caller is gone.
pub(crate) async fn on_its_own<T: Send + 'static>(
    work: impl Future<Output = T> + Send + 'static,
    time: Duration,
) -> Res<T> {
    let flag = Arc::new(AtomicBool::new(false));
    let task = tokio::spawn(GONE.scope(flag.clone(), work));
    let _leaving = Leaving(flag, task.abort_handle());
    match timeout(time, task).await {
        Ok(done) => done.map_err(internal),
        // The task goes on to its next transaction, which it neither starts nor commits
        Err(_) => Err(err(StatusCode::SERVICE_UNAVAILABLE, "server_error")),
    }
}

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
    on_its_own(next.run(request), time).await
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
    let (head, body) = request.into_parts();
    // Dropped at once: no database connection waits for the upload
    let check = async move {
        let mut head = head;
        let auth = Auth::from_request_parts(&mut head, &app).await.map(drop);
        (head, auth)
    };
    let (head, auth) = on_its_own(check, BODY_TIME).await?;
    auth?;
    let (place, body) = receive(PLACES.acquire(), to_bytes(body, MAX_FILE)).await?;
    let place = place.map_err(internal)?;
    let request = Request::from_parts(head, body.into());
    // The place is free only when the work is over, also after the caller has gone
    let work = async move {
        let _place = place;
        next.run(request).await
    };
    on_its_own(work, Duration::from_secs(600)).await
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

    #[tokio::test(start_paused = true)]
    async fn work_is_told_when_its_caller_is_gone_and_stopped_later() {
        // In time: not gone
        let fine = on_its_own(async { gone() }, Duration::from_secs(30)).await;
        assert!(!fine.unwrap());
        // Past the deadline it answers at once, the work goes on and sees that it is gone
        let (tx, rx) = tokio::sync::oneshot::channel();
        let late = on_its_own(
            async move {
                sleep(Duration::from_secs(31)).await;
                tx.send(gone()).ok();
            },
            Duration::from_secs(30),
        );
        assert_eq!(late.await.err().unwrap().status.as_u16(), 503);
        assert!(rx.await.unwrap());
        // A caller who hangs up: the work sees it, and is stopped after the grace
        let (seen_tx, seen) = tokio::sync::oneshot::channel();
        let (end_tx, end) = tokio::sync::oneshot::channel::<()>();
        let call = on_its_own(
            async move {
                sleep(Duration::from_secs(1)).await;
                seen_tx.send(gone()).ok();
                sleep(GRACE * 2).await;
                end_tx.send(()).ok();
            },
            Duration::from_secs(30),
        );
        assert!(timeout(Duration::from_millis(10), call).await.is_err());
        assert!(seen.await.unwrap());
        // Stopped before its end
        assert!(end.await.is_err());
    }
}
