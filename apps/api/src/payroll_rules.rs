//! The rates of the law that payroll works with. They stand in a table of the platform and never in
//! the code: when one changes, the platform owner adds a version with the month from which it holds.
//! Nothing that a payslip was made with is ever changed, so an old month stays as it was.

use crate::{
    attendance::days_of,
    auth::SuperAuth,
    db::Change,
    error::*,
    models::*,
    pay::{CutRules, EsiRules, GratuityRules, PfRules, Rules, TaxRules, WageRules},
    setup::Made,
    superadmin::today_in_india,
};
use axum::{Json, extract::Path, http::StatusCode};
use chrono::{Datelike, NaiveDate, Utc};
use payroll_rules::{Column as R, Model as Rule};
use rust_decimal::Decimal;
use sea_orm::*;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::collections::HashSet;
use utoipa::ToSchema;

// ── Months ──────────────────────────────────────────────────────────────────

/// The first day of a month written like 2026-12.
pub(crate) fn month_of(text: &str) -> Res<NaiveDate> {
    let first = days_of(text).map(|(first, _)| first);
    let known = first.filter(|m| (2000..2100).contains(&m.year()));
    known.ok_or(bad("not_understood"))
}

pub(crate) fn month_text(month: NaiveDate) -> String {
    month.format("%Y-%m").to_string()
}

/// The first day of the month in which this day lies.
pub(crate) fn first_of(day: NaiveDate) -> NaiveDate {
    day.with_day(1).unwrap_or(day)
}

// ── What a rule says ────────────────────────────────────────────────────────

/// Money in rupees, rates in percent. Each kind has its own fields
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(untagged)]
pub enum RuleValue {
    Wage(WageRules),
    Pf(PfRules),
    Esi(EsiRules),
    Tax(TaxRules),
    Gratuity(GratuityRules),
    Cuts(CutRules),
}

/// Rupees in a rule, far above every limit there is. Without an end a slip of the finger would be too
/// big to calculate with, and payroll would stand still for every school.
const RUPEES_MAX: u64 = 1_000_000_000;
/// Slabs of the tax, and steps of the surcharge
const STEPS_MAX: usize = 20;

impl RuleValue {
    fn read(kind: RuleKind, value: Value) -> Option<Self> {
        fn of<T: DeserializeOwned>(value: Value) -> Option<T> {
            serde_json::from_value(value).ok()
        }
        Some(match kind {
            RuleKind::Wage => Self::Wage(of(value)?),
            RuleKind::Pf => Self::Pf(of(value)?),
            RuleKind::Esi => Self::Esi(of(value)?),
            RuleKind::Tax => Self::Tax(of(value)?),
            RuleKind::Gratuity => Self::Gratuity(of(value)?),
            RuleKind::Cuts => Self::Cuts(of(value)?),
        })
    }

    /// Catches a slip of the finger. Whether the rate is the right one only the source can say.
    fn makes_sense(&self) -> bool {
        let share = |all: &[Decimal]| {
            let hundred = Decimal::ONE_HUNDRED;
            all.iter().all(|p| (Decimal::ZERO..=hundred).contains(p))
        };
        let sum = |all: &[Decimal]| {
            let max = Decimal::from(RUPEES_MAX);
            all.iter().all(|x| (Decimal::ZERO..=max).contains(x))
        };
        let rising = |all: Vec<Decimal>| all.windows(2).all(|two| two[0] < two[1]);
        match self {
            Self::Wage(r) => share(&[r.max_excluded]),
            Self::Pf(r) => {
                share(&[r.employee, r.employer, r.pension, r.insurance, r.admin])
                    && r.pension <= r.employer
                    && sum(&[r.ceiling, r.admin_min])
            }
            Self::Esi(r) => {
                share(&[r.employee, r.employer]) && sum(&[r.ceiling, r.free_up_to_daily])
            }
            Self::Tax(r) => {
                let ends: Vec<_> = r.slabs.iter().filter_map(|s| s.up_to).collect();
                let steps: Vec<_> = r.surcharge.iter().map(|s| s.above).collect();
                let percents = (r.slabs.iter().map(|s| s.percent))
                    .chain(r.surcharge.iter().map(|s| s.percent))
                    .chain([r.cess]);
                // Only the last one has no end
                r.slabs.last().is_some_and(|s| s.up_to.is_none())
                    && ends.len() + 1 == r.slabs.len()
                    && r.slabs.len().max(r.surcharge.len()) <= STEPS_MAX
                    && sum(&[&ends[..], &steps[..]].concat())
                    && rising(ends)
                    && rising(steps)
                    && share(&percents.collect::<Vec<_>>())
                    && sum(&[r.standard, r.rebate_max, r.rebate_up_to])
            }
            Self::Gratuity(r) => {
                // A small number of days in a month makes a big sum too
                r.days > Decimal::ZERO
                    && r.days <= Decimal::from(366)
                    && (Decimal::ONE..=Decimal::from(31)).contains(&r.month_days)
                    && r.years <= 60
                    && sum(&[r.max])
            }
            Self::Cuts(r) => share(&[r.max]),
        }
    }
}

// ── Which rules hold ────────────────────────────────────────────────────────

/// The rules of one month, and the rows they come from.
pub(crate) struct Rates {
    pub rules: Rules,
    pub rows: Vec<Rule>,
}

impl Rates {
    /// Nothing when a kind is missing: then the month cannot be worked out.
    fn from(rows: Vec<Rule>) -> Option<Self> {
        let (mut wage, mut pf, mut esi) = (None, None, None);
        let (mut tax, mut gratuity, mut cuts) = (None, None, None);
        for row in &rows {
            match RuleValue::read(row.kind, row.value.clone())? {
                RuleValue::Wage(r) => wage = Some(r),
                RuleValue::Pf(r) => pf = Some(r),
                RuleValue::Esi(r) => esi = Some(r),
                RuleValue::Tax(r) => tax = Some(r),
                RuleValue::Gratuity(r) => gratuity = Some(r),
                RuleValue::Cuts(r) => cuts = Some(r),
            }
        }
        let rules = Rules {
            wage: wage?,
            pf: pf?,
            esi: esi?,
            tax: tax?,
            gratuity: gratuity?,
            cuts: cuts?,
        };
        Some(Self { rules, rows })
    }

    /// The newest of each kind that has begun. `all` is in the order of time.
    pub fn of_month(all: &[Rule], month: NaiveDate) -> Option<Self> {
        let newest = |kind| {
            let begun = all
                .iter()
                .rfind(|r: &&Rule| r.kind == kind && r.from_month <= month);
            begun.cloned()
        };
        Self::from(RuleKind::iter().map(newest).collect::<Option<_>>()?)
    }

    /// Those with which a stored run was worked out.
    pub fn stored(all: &[Rule], ids: &Value) -> Option<Self> {
        let ids: Vec<u64> = serde_json::from_value(ids.clone()).ok()?;
        let used = all.iter().filter(|r| ids.contains(&r.id));
        Self::from(used.cloned().collect())
    }

    pub fn ids(&self) -> Value {
        self.rows.iter().map(|r| r.id).collect()
    }

    pub fn begins(&self, kind: RuleKind) -> Option<NaiveDate> {
        let row = self.rows.iter().find(|r| r.kind == kind);
        row.map(|r| r.from_month)
    }
}

/// The first month for which there is a rule of every kind.
pub(crate) fn first_month(all: &[Rule]) -> Option<NaiveDate> {
    let firsts = RuleKind::iter().map(|kind| {
        let mut of_kind = all.iter().filter(|r| r.kind == kind);
        of_kind.next().map(|r| r.from_month)
    });
    firsts.collect::<Option<Vec<_>>>()?.into_iter().max()
}

// ── The platform owner ──────────────────────────────────────────────────────

#[derive(Serialize, ToSchema)]
pub struct PayrollRule {
    pub id: u64,
    pub kind: RuleKind,
    /// Such as 2026-12. It holds until the next one of its kind
    pub from_month: String,
    #[schema(value_type = RuleValue)]
    pub value: Value,
    /// Where it is written
    pub source: String,
    pub checked_on: NaiveDate,
    pub created_at: chrono::DateTime<Utc>,
    /// No school has checked a month with it, and it is not the first one of its kind
    pub can_delete: bool,
}

/// Nothing may be missing for a run that is stored, and the first one of a kind always stays: without
/// it no month could be worked out.
fn may_go(rule: &Rule, first: bool, used: &HashSet<u64>) -> bool {
    !first && !used.contains(&rule.id)
}

/// The rates of the law for payroll, of every time: by kind, the newest first
#[utoipa::path(get, path = "/super/payroll-rules", tag = "super admin",
    responses((status = 200, body = Vec<PayrollRule>)))]
pub async fn list_payroll_rules(a: SuperAuth) -> Res<Json<Vec<PayrollRule>>> {
    let q = payroll_rules::Entity::find()
        .order_by_asc(R::Kind)
        .order_by_desc(R::FromMonth);
    let all = a.db.all(q).await?;
    let used = a.db.used_payroll_rules().await?;
    // The oldest of a kind stands last
    let last = |at: usize| all.get(at + 1).is_none_or(|next| next.kind != all[at].kind);
    let can: Vec<bool> = (all.iter().enumerate())
        .map(|(at, r)| may_go(r, last(at), &used))
        .collect();
    let rows = all.into_iter().zip(can).map(|(r, can_delete)| PayrollRule {
        id: r.id,
        kind: r.kind,
        from_month: month_text(r.from_month),
        value: r.value,
        source: r.source,
        checked_on: r.checked_on,
        created_at: r.created_at,
        can_delete,
    });
    Ok(Json(rows.collect()))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NewRule {
    kind: RuleKind,
    /// Such as 2027-04. This month or later, and after the newest one of its kind
    from_month: String,
    #[schema(value_type = RuleValue)]
    value: Value,
    /// Where it is written, up to 300 letters
    source: String,
    /// When somebody last compared it with the source
    checked_on: NaiveDate,
}

fn logged(kind: RuleKind, from_month: NaiveDate, source: &str) -> Option<Value> {
    Some(json!({ "rule": kind, "from_month": month_text(from_month), "source": source }))
}

/// Add a new version of a rate. Payslips that are approved stay as they are
#[utoipa::path(post, path = "/super/payroll-rules", tag = "super admin",
    responses((status = 200, body = Made), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn add_payroll_rule(a: SuperAuth, Json(b): Json<NewRule>) -> Res<Json<Made>> {
    let from_month = month_of(&b.from_month)?;
    let value = RuleValue::read(b.kind, b.value).filter(RuleValue::makes_sense);
    let value = value.ok_or(bad("rule_value_wrong"))?;
    let source = b.source.trim();
    if !(1..=300).contains(&source.chars().count()) {
        return Err(bad("rule_source_needed"));
    }
    let today = today_in_india();
    if b.checked_on > today {
        return Err(bad("day_ahead"));
    }
    let q = payroll_rules::Entity::find()
        .filter(R::Kind.eq(b.kind))
        .order_by_desc(R::FromMonth)
        .limit(1);
    let newest = a.db.one(q.lock_exclusive()).await?;
    if from_month < first_of(today) || newest.is_some_and(|r| r.from_month > from_month) {
        return Err(bad("rule_too_early"));
    }
    let id =
        a.db.insert(payroll_rules::ActiveModel {
            kind: Set(b.kind),
            from_month: Set(from_month),
            value: Set(serde_json::to_value(&value).map_err(internal)?),
            source: Set(source.into()),
            checked_on: Set(b.checked_on),
            created_by: Set(Some(a.admin.id)),
            ..Default::default()
        })
        .await?;
    let change = Change {
        before: None,
        after: logged(b.kind, from_month, source),
    };
    let (action, entity) = ("payroll_rule_added", "payroll_rule");
    a.db.audit(&a.actor, action, entity, Some(id), None, change)
        .await?;
    a.db.commit().await?;
    Ok(Json(Made { id }))
}

/// Remove a wrong rate, as long as no school has checked a month with it
#[utoipa::path(delete, path = "/super/payroll-rules/{id}", tag = "super admin", params(("id" = u64, Path)),
    responses((status = 204), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn delete_payroll_rule(a: SuperAuth, Path(id): Path<u64>) -> Res<StatusCode> {
    let q = payroll_rules::Entity::find_by_id(id).lock_exclusive();
    let old = a.db.one(q).await?.ok_or(NOT_FOUND)?;
    let before = payroll_rules::Entity::find()
        .filter(R::Kind.eq(old.kind))
        .filter(R::FromMonth.lt(old.from_month));
    let first = a.db.one(before.limit(1)).await?.is_none();
    // Read only now: a school that was checking a month held the rate until its run was stored
    if !may_go(&old, first, &a.db.used_payroll_rules().await?) {
        return Err(bad("rule_in_use"));
    }
    let q = payroll_rules::Entity::delete_many().filter(R::Id.eq(id));
    a.db.delete(q).await?;
    let change = Change {
        before: logged(old.kind, old.from_month, &old.source),
        after: None,
    };
    let (action, entity) = ("payroll_rule_deleted", "payroll_rule");
    a.db.audit(&a.actor, action, entity, Some(id), None, change)
        .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(id: u64, kind: RuleKind, from: &str, value: Value) -> Rule {
        Rule {
            id,
            kind,
            from_month: month_of(from).unwrap(),
            value,
            source: "x".into(),
            checked_on: NaiveDate::MIN,
            created_by: None,
            created_at: Utc::now(),
        }
    }

    fn all() -> Vec<Rule> {
        let value = |kind| match kind {
            RuleKind::Wage => json!({ "max_excluded": 50 }),
            RuleKind::Pf => {
                json!({ "ceiling": 25000, "employee": 12, "employer": 12, "pension": 8.33,
                "insurance": 0.5, "admin": 0.5, "admin_min": 500 })
            }
            RuleKind::Esi => json!({ "ceiling": 21000, "employee": 0.75, "employer": 3.25,
                "free_up_to_daily": 176 }),
            RuleKind::Tax => json!({ "standard": 75000,
                "slabs": [{ "up_to": 400000, "percent": 0 }, { "up_to": null, "percent": 5 }],
                "rebate_max": 60000, "rebate_up_to": 1200000,
                "surcharge": [{ "above": 5000000, "percent": 10 }], "cess": 4 }),
            RuleKind::Gratuity => {
                json!({ "days": 15, "month_days": 26, "years": 5, "max": 2000000 })
            }
            RuleKind::Cuts => json!({ "max": 50 }),
        };
        let from = |kind| {
            if kind == RuleKind::Pf {
                "2026-10"
            } else {
                "2026-04"
            }
        };
        let rows = (1..).zip(RuleKind::iter());
        rows.map(|(id, kind)| row(id, kind, from(kind), value(kind)))
            .collect()
    }

    #[test]
    fn the_newest_rule_that_has_begun_holds() {
        let mut all = all();
        let month = |text: &str| month_of(text).unwrap();
        assert_eq!(first_month(&all), Some(month("2026-10")));
        assert!(Rates::of_month(&all, month("2026-09")).is_none());
        all.push(row(9, RuleKind::Cuts, "2027-01", json!({ "max": 40 })));
        for (on, max, id) in [("2026-12", 50, 6), ("2027-01", 40, 9), ("2028-05", 40, 9)] {
            let rates = Rates::of_month(&all, month(on)).unwrap();
            assert_eq!(rates.rules.cuts.max, Decimal::from(max), "{on}");
            assert_eq!(rates.ids(), json!([1, 2, 3, 4, 5, id]));
            // And the same ones are found again later
            let again = Rates::stored(&all, &rates.ids()).unwrap();
            assert_eq!(again.rows, rates.rows);
        }
        assert_eq!(first_month(&all[1..]), None);
    }

    #[test]
    fn a_wrong_value_is_refused() {
        let fits =
            |kind, value: Value| RuleValue::read(kind, value).is_some_and(|v| v.makes_sense());
        for r in all() {
            assert!(fits(r.kind, r.value.clone()), "{:?}", r.kind);
            let mut more = r.value.clone();
            more["more"] = json!(1);
            assert!(!fits(r.kind, more), "{:?} with a field too many", r.kind);
            let other = if r.kind == RuleKind::Cuts {
                RuleKind::Pf
            } else {
                RuleKind::Cuts
            };
            assert!(!fits(other, r.value), "{:?} as {other:?}", r.kind);
        }
        let with = |kind: RuleKind, key: &str, value: Value| {
            let mut v = all().into_iter().find(|r| r.kind == kind).unwrap().value;
            v[key] = value;
            fits(kind, v)
        };
        assert!(!with(RuleKind::Cuts, "max", json!(101)));
        assert!(!with(RuleKind::Pf, "employee", json!(-1)));
        assert!(
            !with(RuleKind::Pf, "pension", json!(12.5)),
            "more than all of it"
        );
        assert!(!with(RuleKind::Esi, "ceiling", json!("many")));
        // Too big to calculate with
        for (kind, key) in [
            (RuleKind::Pf, "ceiling"),
            (RuleKind::Pf, "admin_min"),
            (RuleKind::Esi, "ceiling"),
            (RuleKind::Esi, "free_up_to_daily"),
            (RuleKind::Tax, "standard"),
            (RuleKind::Tax, "rebate_max"),
            (RuleKind::Tax, "rebate_up_to"),
            (RuleKind::Tax, "cess"),
            (RuleKind::Gratuity, "max"),
            (RuleKind::Gratuity, "days"),
            (RuleKind::Gratuity, "month_days"),
        ] {
            for wrong in [json!(1e28), json!(-1)] {
                assert!(!with(kind, key, wrong.clone()), "{key}: {wrong}");
            }
        }
        for few in [json!(0), json!(1e-20), json!(0.5)] {
            assert!(!with(RuleKind::Gratuity, "month_days", few));
        }
        let slab = |up_to: Value| json!({ "up_to": up_to, "percent": 5 });
        let slabs = |ends: &[Value]| {
            with(
                RuleKind::Tax,
                "slabs",
                ends.iter().cloned().map(slab).collect(),
            )
        };
        assert!(slabs(&[json!(4), json!(8), Value::Null]));
        assert!(slabs(&[Value::Null]));
        for wrong in [
            vec![],
            vec![json!(4), json!(8)],
            vec![json!(8), json!(4), Value::Null],
            vec![json!(4), json!(4), Value::Null],
            vec![Value::Null, json!(4), Value::Null],
            vec![json!(1e28), Value::Null],
            (1..=20).map(Value::from).chain([Value::Null]).collect(),
        ] {
            assert!(!slabs(&wrong), "{wrong:?}");
        }
        let steps = json!([{ "above": 9, "percent": 1 }, { "above": 8, "percent": 1 }]);
        assert!(!with(RuleKind::Tax, "surcharge", steps));
        let step = |above: f64| json!([{ "above": above, "percent": 1 }]);
        assert!(with(RuleKind::Tax, "surcharge", step(9.0)));
        assert!(!with(RuleKind::Tax, "surcharge", step(1e28)));
        let many: Value = (0..21)
            .map(|above| json!({ "above": above, "percent": 1 }))
            .collect();
        assert!(!with(RuleKind::Tax, "surcharge", many));
    }

    /// The biggest rates that are taken still leave room for the biggest salary.
    #[test]
    fn no_rate_stops_the_calculation() {
        use crate::pay::{self, *};
        let max = json!(RUPEES_MAX);
        let mut all = all();
        for r in &mut all {
            let big = |v: &mut Value| {
                for key in [
                    "ceiling",
                    "admin_min",
                    "free_up_to_daily",
                    "standard",
                    "max",
                ] {
                    if v.get(key).is_some() && r.kind != RuleKind::Cuts {
                        v[key] = max.clone();
                    }
                }
            };
            big(&mut r.value);
            if r.kind == RuleKind::Gratuity {
                r.value["days"] = json!(366);
                r.value["month_days"] = json!(1);
            }
            assert!(RuleValue::read(r.kind, r.value.clone()).is_some_and(|v| v.makes_sense()));
        }
        let rules = Rates::of_month(&all, month_of("2026-12").unwrap()).unwrap();
        let ten_million = Decimal::from(10_000_000);
        let part = Part {
            name: "x".into(),
            kind: PartKind::Basic,
            monthly: ten_million,
        };
        let person = Person {
            parts: vec![part; 15],
            pf: PersonPf {
                member: true,
                full_wage: true,
                pension: true,
            },
            esi: Esi::Auto,
            esi_before: true,
            tax: Tax::Auto,
        };
        let school = School {
            pf: true,
            esi: true,
            pt: vec![],
            welfare: None,
        };
        let month = Month {
            days_in_month: 31,
            days_employed: 31,
            unpaid_days: Decimal::ZERO,
            is_february: false,
            last: true,
            extras: vec![],
            advances: vec![],
            used: Used::default(),
        };
        let year = TaxYear {
            months_left: 12,
            taxable_before: ten_million,
            tax_before: Decimal::ZERO,
            expected_regular_months: 11,
        };
        let slip = pay::slip(&rules.rules, &school, &person, &month, &year);
        assert_eq!(slip.gross, ten_million * Decimal::from(15));
        let day = |text: &str| text.parse().unwrap();
        let wages = pay::full_wages(&rules.rules, &person.parts);
        let paid = pay::gratuity(
            &rules.rules.gratuity,
            wages,
            day("1930-01-01"),
            day("2099-12-31"),
        );
        assert_eq!(paid, Decimal::from(RUPEES_MAX));
    }
}
