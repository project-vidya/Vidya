//! How a school looks in the shared app and the panels: its logo and its colour. Both are public,
//! because the app shows them as soon as somebody has typed the school code.

use crate::{
    App,
    auth::{Auth, open_school},
    crypto,
    db::SchoolDb,
    error::*,
    import::ImportForm,
    models::*,
};
use axum::{
    Json,
    extract::{Multipart, Path, Query, State},
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use sea_orm::{EntityTrait, Set, sea_query::Expr};
use serde::Deserialize;
use serde_json::json;
use utoipa::{IntoParams, ToSchema};

/// The panel makes a picture small before it sends it, so only something else is bigger.
const LOGO_MAX: usize = 400 * 1024;
const SIDE: std::ops::RangeInclusive<u32> = 64..=1024;

pub fn logo_path(code: &str, key: &str) -> String {
    format!("/api/v1/schools/{code}/logo?v={key}")
}

fn key_of(png: &[u8]) -> String {
    crypto::sha256(png)[..16].to_string()
}

/// Only what a PNG says about itself. The server never opens the picture, it only passes it on.
fn check_png(file: &[u8]) -> Res<()> {
    if file.len() > LOGO_MAX {
        return Err(bad("file_too_big"));
    }
    let side = |at: usize| {
        let bytes = file.get(at..at + 4).and_then(|b| b.try_into().ok());
        bytes.map(u32::from_be_bytes)
    };
    let fits = |side: Option<u32>| side.is_some_and(|s| SIDE.contains(&s));
    let starts = file.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR");
    match starts && fits(side(16)) && fits(side(20)) && file.ends_with(b"IEND\xaeB`\x82") {
        true => Ok(()),
        false => Err(bad("not_a_logo")),
    }
}

/// White stands on the colour of the school, so it needs the contrast of easy reading (WCAG, 4.5).
/// The same rule as in `apps/mobile/app.config.ts`.
fn check_color(color: &str) -> Res<()> {
    let digits = color.strip_prefix('#').filter(|d| d.len() == 6);
    let rgb = digits
        .filter(|d| d.bytes().all(|b| b.is_ascii_hexdigit()))
        .and_then(|d| u32::from_str_radix(d, 16).ok())
        .ok_or(bad("not_understood"))?;
    let light = |shift: u32| {
        let v = f64::from(rgb >> shift & 0xff) / 255.0;
        match v <= 0.04045 {
            true => v / 12.92,
            false => ((v + 0.055) / 1.055).powf(2.4),
        }
    };
    let light = 0.2126 * light(16) + 0.7152 * light(8) + 0.0722 * light(0);
    match 1.05 / (light + 0.05) >= 4.5 {
        true => Ok(()),
        false => Err(bad("color_too_light")),
    }
}

/// `None` takes the logo away. The caller commits.
pub async fn save_logo(db: &SchoolDb, png: Option<Vec<u8>>) -> Res<()> {
    use school_branding::{Column as B, Entity as Branding};
    let key = png.as_deref().map(key_of);
    // This row first: two who change the logo at once take turns
    let q = Branding::update_many().col_expr(B::LogoKey, Expr::value(key));
    db.update(q).await?;
    db.delete(school_logos::Entity::delete_many()).await?;
    if let Some(png) = png {
        db.insert(school_logos::ActiveModel {
            png: Set(png),
            ..Default::default()
        })
        .await?;
    }
    Ok(())
}

async fn file_of(mut form: Multipart) -> Res<Vec<u8>> {
    while let Some(f) = form.next_field().await.map_err(|_| bad("file_too_big"))? {
        if f.name() == Some("file") {
            return Ok(f.bytes().await.map_err(|_| bad("file_too_big"))?.into());
        }
    }
    Err(bad("no_file"))
}

/// Set the school's logo
///
/// A PNG of 64 to 1024 pixels, at most 400 KB.
#[utoipa::path(put, path = "/school/logo", tag = "school set-up",
    request_body(content = ImportForm, content_type = "multipart/form-data"),
    responses((status = 204), (status = 422, body = ApiError)))]
pub async fn set_logo(a: Auth, form: Multipart) -> Res<StatusCode> {
    let png = file_of(form).await?;
    check_png(&png)?;
    save_logo(&a.db, Some(png)).await?;
    a.db.audit(&a.actor, "logo_changed", "school", None, None, None)
        .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Take the school's logo away
#[utoipa::path(delete, path = "/school/logo", tag = "school set-up", responses((status = 204)))]
pub async fn remove_logo(a: Auth) -> Res<StatusCode> {
    save_logo(&a.db, None).await?;
    a.db.audit(&a.actor, "logo_removed", "school", None, None, None)
        .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SetColor {
    /// Such as #7A1F2B, dark enough for white letters
    color: String,
}

/// Set the school's colour
#[utoipa::path(put, path = "/school/color", tag = "school set-up",
    responses((status = 204), (status = 422, body = ApiError)))]
pub async fn set_color(a: Auth, Json(b): Json<SetColor>) -> Res<StatusCode> {
    use school_branding::{Column as B, Entity as Branding};
    check_color(&b.color)?;
    let color = b.color.to_uppercase();
    let old = a.db.one(Branding::find()).await?.ok_or(NOT_FOUND)?;
    let before = json!({ "color": old.primary_color });
    let after = json!({ "color": color });
    let q = Branding::update_many().col_expr(B::PrimaryColor, Expr::value(color));
    a.db.update(q).await?;
    let (before, after) = (Some(before), Some(after));
    a.db.audit(&a.actor, "color_changed", "school", None, before, after)
        .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct LogoQuery {
    /// As it stands in `Brand.logo`
    v: Option<String>,
}

/// The school's logo, before login
#[utoipa::path(get, path = "/schools/{code}/logo", tag = "login", security(()),
    params(("code" = String, Path), LogoQuery),
    responses((status = 200, body = Vec<u8>, content_type = "image/png"), (status = 404, body = ApiError)))]
pub async fn logo(
    State(app): State<App>,
    Path(code): Path<String>,
    Query(q): Query<LogoQuery>,
) -> Res<Response> {
    let db = open_school(&app, &code).await?;
    let logo = db.one(school_logos::Entity::find()).await?;
    let png = logo.ok_or(NOT_FOUND)?.png;
    let kind = [(header::CONTENT_TYPE, "image/png")];
    let Some(v) = q.v else {
        return Ok((kind, png).into_response());
    };
    // An address is for one picture and never gets another, so whoever has it can keep it
    if v != key_of(&png) {
        return Err(NOT_FOUND);
    }
    let keep = [(header::CACHE_CONTROL, "public, max-age=31536000, immutable")];
    Ok((keep, kind, png).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn white_can_be_read_on_every_color() {
        for color in ["#0A0C11", "#CC4A00", "#7a1f2b", "#08704E"] {
            assert!(check_color(color).is_ok(), "{color}");
        }
        let code = |color| check_color(color).err().unwrap().code;
        for color in ["#FFFFFF", "#FF9933", "#777777"] {
            assert_eq!(code(color), "color_too_light", "{color}");
        }
        for color in ["", "#", "#12345", "1234567", "#+12345", "#12345G", "#1234é"] {
            assert_eq!(code(color), "not_understood", "{color}");
        }
    }
}
