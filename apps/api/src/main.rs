use std::{future::IntoFuture, net::SocketAddr, sync::Arc, time::Duration};
use vidya_api::{
    Settings, codes, crypto, db::Db, models::super_admins, numbers, openapi, push, router, seed,
};

/// Commands: serve (default), migrate, seed, openapi, super-admin EMAIL NAME, push-demo
#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt().with_target(false).init();
    let args: Vec<String> = std::env::args().skip(1).collect();
    let command = args.first().map_or("serve", String::as_str);
    if command == "openapi" {
        println!("{}", openapi().to_pretty_json()?);
        return Ok(());
    }
    let s = Settings::from_env().await?;
    match command {
        "migrate" => {
            s.db.migrate().await?;
            codes::check_key(&s.db, &s.data_key).await?;
            let made = numbers::fill(&s.db).await.map_err(|e| e.code)?;
            if made > 0 {
                tracing::info!("parents and staff who got a number to log in with: {made}");
            }
            // SQL cannot make these: they need the key
            let made = codes::fill(&s.db, &s.data_key).await.map_err(|e| e.code)?;
            if made > 0 {
                tracing::info!("students who got a code: {made}");
            }
        }
        "seed" if s.production => return Err("demo data is not allowed in production".into()),
        "seed" => seed::run(&s.db, &s.data_key).await.map_err(|e| e.code)?,
        "super-admin" => super_admin(&s.db, &args[1..]).await?,
        "push-demo" if s.production => return Err("push demo requires APP_ENV=development".into()),
        "push-demo" => {
            let app = Arc::new(s);
            let stop = stop();
            tokio::pin!(stop);
            loop {
                let result = push::run_demo_once(&app).await.map_err(|e| e.code)?;
                if result != push::DemoResult::Empty || args.get(1).is_some_and(|v| v == "--once") {
                    tracing::info!(?result, "push demo");
                }
                if args.get(1).is_some_and(|v| v == "--once") {
                    break;
                }
                if result == push::DemoResult::Empty {
                    tokio::select! {
                        _ = &mut stop => break,
                        _ = tokio::time::sleep(Duration::from_secs(2)) => {}
                    }
                }
            }
        }
        "serve" => {
            if let Some(why) = s.files.missing() {
                return Err(why.into());
            }
            let bind: SocketAddr = std::env::var("BIND")
                .unwrap_or("127.0.0.1:8900".into())
                .parse()?;
            let listener = tokio::net::TcpListener::bind(bind).await?;
            tracing::info!("listening on http://{bind}");
            let app = router(Arc::new(s)).into_make_service_with_connect_info::<SocketAddr>();
            let serve = axum::serve(listener, app).with_graceful_shutdown(stop());
            // systemd kills after 90 s, so stop by ourselves before that
            let too_long = async {
                stop().await;
                tokio::time::sleep(Duration::from_secs(75)).await;
            };
            tokio::select! {
                done = serve.into_future() => done?,
                () = too_long => tracing::warn!("requests still running after 75 s, stopping"),
            }
        }
        other => return Err(format!("unknown command {other}").into()),
    }
    Ok(())
}

/// Ctrl+C by hand, SIGTERM from systemd or Docker.
async fn stop() {
    use tokio::signal::unix::{SignalKind, signal};
    let term = async {
        match signal(SignalKind::terminate()) {
            Ok(mut s) => {
                s.recv().await;
            }
            Err(_) => std::future::pending().await,
        }
    };
    tokio::select! {
        _ = tokio::signal::ctrl_c() => {}
        () = term => {}
    }
}

/// Creates the platform owner, or lets a locked-out one start again. Only from the server itself.
async fn super_admin(db: &Db, args: &[String]) -> Result<(), Box<dyn std::error::Error>> {
    use sea_orm::*;
    let [email, name] = args else {
        return Err("use: super-admin EMAIL NAME".into());
    };
    let password = crypto::FirstPassword::random().text + &crypto::FirstPassword::random().text;
    let hash = crypto::hash(password.clone()).await.map_err(|e| e.code)?;
    let db = db.platform().await?;
    db.delete(super_admins_logins(&db, email).await?).await?;
    let changed = db
        .update(
            super_admins::Entity::update_many()
                .col_expr(
                    super_admins::Column::PasswordHash,
                    sea_query::Expr::value(hash.clone()),
                )
                .col_expr(
                    super_admins::Column::TotpEnabled,
                    sea_query::Expr::value(false),
                )
                .filter(super_admins::Column::Email.eq(email)),
        )
        .await?;
    if changed == 0 {
        db.insert(super_admins::ActiveModel {
            email: Set(email.clone()),
            name: Set(name.clone()),
            password_hash: Set(hash),
            is_active: Set(true),
            ..Default::default()
        })
        .await?;
    }
    db.commit().await?;
    println!("Password for {email}, shown only now: {password}");
    Ok(())
}

async fn super_admins_logins(
    db: &vidya_api::db::PlatformDb,
    email: &str,
) -> Result<sea_orm::DeleteMany<vidya_api::models::super_refresh_tokens::Entity>, sea_orm::DbErr> {
    use sea_orm::*;
    use vidya_api::models::super_refresh_tokens as t;
    let who = super_admins::Entity::find().filter(super_admins::Column::Email.eq(email));
    let id = db.one(who).await?.map_or(0, |a| a.id);
    Ok(t::Entity::delete_many().filter(t::Column::SuperAdminId.eq(id)))
}
