//! The number that parents and staff log in with. It is there only once on the whole platform, so it
//! says which school somebody belongs to. At random, so that nobody can count on from their own.

use crate::{
    db::{Db, SchoolDb},
    error::Res,
    models::users::{Column as U, Entity as Users},
};
use rand::Rng;
use sea_orm::{sea_query::Expr, *};
use std::collections::HashSet;

/// 900,000 numbers. As these get full, new ones get longer by themselves, and the old ones stay.
const DIGITS: u32 = 6;
const DIGITS_MAX: u32 = 12;
/// So many in a row that are taken: then one digit more.
const TRIES: u32 = 12;

fn random(digits: u32) -> String {
    let first = 10u64.pow(digits - 1);
    rand::rng().random_range(first..first * 10).to_string()
}

/// Spaces and hyphens are fine. Nothing when this cannot be a number of ours.
pub fn typed(text: &str) -> Option<String> {
    let digits = text.chars().filter(|c| !c.is_whitespace() && *c != '-');
    let digits: String = digits.take(DIGITS_MAX as usize + 1).collect();
    let fine = (DIGITS..=DIGITS_MAX).contains(&(digits.len() as u32))
        && digits.bytes().all(|b| b.is_ascii_digit());
    fine.then_some(digits)
}

/// So many numbers that nobody has. Another school may take one at this very moment: then the insert
/// fails, see `is_taken`.
pub(crate) async fn free(db: &SchoolDb, how_many: usize) -> Res<Vec<String>> {
    free_from(db, how_many, random).await
}

async fn free_from(
    db: &SchoolDb,
    how_many: usize,
    mut make: impl FnMut(u32) -> String,
) -> Res<Vec<String>> {
    let (mut found, mut seen) = (Vec::with_capacity(how_many), HashSet::new());
    let mut round = 0;
    while found.len() < how_many {
        let digits = std::cmp::min(DIGITS + round / TRIES, DIGITS_MAX);
        round += 1;
        let new = (found.len()..how_many).map(|_| make(digits));
        let mut new: Vec<String> = new.filter(|n| seen.insert(n.clone())).collect();
        let taken = db.numbers_taken(&new).await?;
        new.retain(|n| !taken.contains(n));
        found.append(&mut new);
    }
    Ok(found)
}

/// Two were given the same number at once. Only the statement that failed is undone.
pub(crate) fn is_taken(e: &DbErr) -> bool {
    matches!(e.sql_err(), Some(SqlErr::UniqueConstraintViolation(what)) if what.contains("uq_users_number"))
}

/// A number for everybody of every school who has a password and no number. Can run again. How many
/// got one.
pub async fn fill(db: &Db) -> Res<usize> {
    let mut made = 0;
    for school in db.every_school().await? {
        loop {
            let db = db.school(school).await?;
            let q = Users::find()
                .filter(U::PasswordHash.is_not_null())
                .filter(U::LoginNumber.is_null())
                .order_by_asc(U::Id)
                .limit(500);
            let ids: Vec<u64> = db.all(q).await?.into_iter().map(|u| u.id).collect();
            if ids.is_empty() {
                break;
            }
            for (id, number) in ids.iter().zip(free(&db, ids.len()).await?) {
                let q = Users::update_many()
                    .col_expr(U::LoginNumber, Expr::value(number))
                    .filter(U::Id.eq(*id))
                    .filter(U::LoginNumber.is_null());
                made += db.update(q).await? as usize;
            }
            db.commit().await?;
        }
    }
    Ok(made)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_number_is_read_as_people_type_it() {
        for _ in 0..1000 {
            let number = random(DIGITS);
            assert_eq!(number.len(), 6);
            assert_eq!(typed(&number), Some(number));
        }
        assert_eq!(random(7).len(), 7);
        for text in ["482915", " 482 915 ", "482-915", "4 8 2 9 1 5\u{a0}"] {
            assert_eq!(typed(text).as_deref(), Some("482915"), "{text}");
        }
        assert!(typed("1234567").is_some(), "for later");
        for wrong in [
            "",
            "T1",
            "P1001",
            "48291",
            "4829151234567",
            "48291a",
            "४८२९१५",
        ] {
            assert_eq!(typed(wrong), None, "{wrong}");
        }
    }
}
