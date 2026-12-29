//! The arithmetic of one payslip: from the salary, the days and the rates of a month to what is
//! earned, cut and paid. No database, no clock, no routes. The rates are never written here, they
//! come in as `Rules`. Whoever calls this has checked the input: no amount is negative, and nobody
//! is employed on more days than the month has.

use chrono::{Months, NaiveDate};
use rust_decimal::{Decimal, RoundingStrategy::MidpointAwayFromZero};
use sea_orm::{DeriveActiveEnum, EnumIter, prelude::StringLen};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

// ── The rates ───────────────────────────────────────────────────────────────

/// The law of a time. Money in rupees, rates in percent.
#[derive(Clone, Debug)]
pub struct Rules {
    pub wage: WageRules,
    pub pf: PfRules,
    pub esi: EsiRules,
    pub tax: TaxRules,
    pub gratuity: GratuityRules,
    pub cuts: CutRules,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct WageRules {
    /// So much of the salary may be house rent and conveyance. What is above counts as wages.
    #[schema(value_type = f64)]
    pub max_excluded: Decimal,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PfRules {
    #[schema(value_type = f64)]
    pub ceiling: Decimal,
    #[schema(value_type = f64)]
    pub employee: Decimal,
    /// With the pension part in it
    #[schema(value_type = f64)]
    pub employer: Decimal,
    #[schema(value_type = f64)]
    pub pension: Decimal,
    #[schema(value_type = f64)]
    pub insurance: Decimal,
    #[schema(value_type = f64)]
    pub admin: Decimal,
    /// For the whole school in a month, see `pf_admin`
    #[schema(value_type = f64)]
    pub admin_min: Decimal,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct EsiRules {
    #[schema(value_type = f64)]
    pub ceiling: Decimal,
    #[schema(value_type = f64)]
    pub employee: Decimal,
    #[schema(value_type = f64)]
    pub employer: Decimal,
    /// Who earns no more than this in a day pays no own share.
    #[schema(value_type = f64)]
    pub free_up_to_daily: Decimal,
}

/// The new regime
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct TaxRules {
    #[schema(value_type = f64)]
    pub standard: Decimal,
    /// From low to high
    pub slabs: Vec<Slab>,
    #[schema(value_type = f64)]
    pub rebate_max: Decimal,
    #[schema(value_type = f64)]
    pub rebate_up_to: Decimal,
    /// From low to high
    pub surcharge: Vec<Surcharge>,
    #[schema(value_type = f64)]
    pub cess: Decimal,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Slab {
    /// The last one has no end.
    #[schema(value_type = Option<f64>)]
    pub up_to: Option<Decimal>,
    #[schema(value_type = f64)]
    pub percent: Decimal,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Surcharge {
    /// For an income above this
    #[schema(value_type = f64)]
    pub above: Decimal,
    /// Of the tax
    #[schema(value_type = f64)]
    pub percent: Decimal,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct GratuityRules {
    /// Wages of so many days for each year ...
    #[schema(value_type = f64)]
    pub days: Decimal,
    /// ... where a month has so many days
    #[schema(value_type = f64)]
    pub month_days: Decimal,
    /// Below so many years there is none.
    pub years: u32,
    #[schema(value_type = f64)]
    pub max: Decimal,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CutRules {
    /// Of the wages, for all cuts together
    #[schema(value_type = f64)]
    pub max: Decimal,
}

/// What a school has to do with
#[derive(Clone, Debug)]
pub struct School {
    pub pf: bool,
    pub esi: bool,
    /// Professional tax of the state. Empty when it has none.
    pub pt: Vec<PtRow>,
    pub welfare: Option<Welfare>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PtRow {
    /// For a gross from this amount on, up to the next row
    #[schema(value_type = f64)]
    pub from: Decimal,
    #[schema(value_type = f64)]
    pub monthly: Decimal,
    /// When February is different
    #[schema(value_type = Option<f64>)]
    pub february: Option<Decimal>,
}

/// Labour welfare fund of the state
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Welfare {
    #[schema(value_type = f64)]
    pub percent: Decimal,
    #[schema(value_type = f64)]
    pub max: Decimal,
    /// The employer pays the amount of the employee so many times.
    #[schema(value_type = f64)]
    pub employer_times: Decimal,
}

// ── The person and the month ────────────────────────────────────────────────

#[derive(Clone, Debug)]
pub struct Person {
    pub parts: Vec<Part>,
    pub pf: PersonPf,
    pub esi: Esi,
    /// Had ESI earlier in this contribution period, and so keeps it until its end.
    pub esi_before: bool,
    pub tax: Tax,
}

/// One part of the monthly salary
#[derive(Clone, Debug)]
pub struct Part {
    pub name: String,
    pub kind: PartKind,
    pub monthly: Decimal,
}

#[derive(
    Clone, Copy, Debug, PartialEq, Eq, EnumIter, DeriveActiveEnum, Serialize, Deserialize, ToSchema,
)]
#[sea_orm(
    rs_type = "String",
    db_type = "String(StringLen::N(20))",
    rename_all = "SCREAMING_SNAKE_CASE"
)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum PartKind {
    Basic,
    Da,
    Hra,
    Conveyance,
    Other,
}

#[derive(Clone, Copy, Debug)]
pub struct PersonPf {
    pub member: bool,
    /// Contributes on all wages, also above the ceiling.
    pub full_wage: bool,
    pub pension: bool,
}

#[derive(
    Clone, Copy, Debug, PartialEq, Eq, EnumIter, DeriveActiveEnum, Serialize, Deserialize, ToSchema,
)]
#[sea_orm(
    rs_type = "String",
    db_type = "String(StringLen::N(20))",
    rename_all = "SCREAMING_SNAKE_CASE"
)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Esi {
    Auto,
    Never,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tax {
    Auto,
    /// This amount every month
    Fixed(Decimal),
}

#[derive(Clone, Debug)]
pub struct Month {
    pub days_in_month: u32,
    pub days_employed: u32,
    /// In steps of 0.5
    pub unpaid_days: Decimal,
    pub is_february: bool,
    /// The final settlement: what is left of the advances is taken now.
    pub last: bool,
    pub extras: Vec<Extra>,
    /// The first one is served first.
    pub advances: Vec<Advance>,
    pub used: Used,
}

/// What an earlier payslip of the same month has used up. The ceiling of PF, the daily limit of ESI
/// and the limit of the cuts are there once in a month, and not once in a payslip.
#[derive(Clone, Copy, Debug, Default)]
pub struct Used {
    /// For the limit of the cuts: all wages, and all that was cut
    wages: Decimal,
    cuts: Decimal,
    /// Wages that have paid PF
    pf_wages: Decimal,
    /// Wages that have paid ESI, the days they were for, and both shares
    esi_wages: Decimal,
    esi_days: Decimal,
    esi_own: Decimal,
    esi_school: Decimal,
}

impl Used {
    pub fn of(slip: &Slip) -> Self {
        let cut = |kind| -> Decimal {
            let cuts = slip.cuts.iter().filter(|c| c.kind == kind);
            cuts.map(|c| c.amount).sum()
        };
        let e = &slip.employer;
        let mut used = Self {
            wages: slip.wages,
            cuts: slip.cuts_total,
            ..Self::default()
        };
        if !(cut(CutKind::Pf) + e.pf + e.pension).is_zero() {
            used.pf_wages = slip.wages;
        }
        if !e.esi.is_zero() {
            let overtime = (slip.earned.iter())
                .filter(|l| l.kind == EarnedKind::Extra(ExtraKind::Overtime))
                .map(|l| l.amount);
            used.esi_wages = slip.wages + overtime.sum::<Decimal>();
            used.esi_days = slip.days.paid;
            used.esi_own = cut(CutKind::Esi);
            used.esi_school = e.esi;
        }
        used
    }
}

/// Something typed in for this month only
#[derive(Clone, Debug)]
pub struct Extra {
    pub name: String,
    pub kind: ExtraKind,
    pub amount: Decimal,
    /// Leave paid out because the person goes. That one is free of tax.
    pub at_leaving: bool,
}

#[derive(
    Clone, Copy, Debug, PartialEq, Eq, EnumIter, DeriveActiveEnum, Serialize, Deserialize, ToSchema,
)]
#[sea_orm(
    rs_type = "String",
    db_type = "String(StringLen::N(20))",
    rename_all = "SCREAMING_SNAKE_CASE"
)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ExtraKind {
    Bonus,
    Overtime,
    /// Leave paid out
    Encashment,
    OtherAdd,
    Arrears,
    Gratuity,
    NoticeAdd,
    OtherCut,
    NoticeCut,
}

impl ExtraKind {
    fn is_cut(self) -> bool {
        matches!(self, Self::OtherCut | Self::NoticeCut)
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Advance {
    pub id: u64,
    /// To be paid back this month
    pub wanted: Decimal,
    /// All that is still open
    pub left: Decimal,
}

/// The tax year so far, and what is still expected
#[derive(Clone, Copy, Debug)]
pub struct TaxYear {
    /// With this one: 12 in April, 1 in March. When the last day is known, up to that month.
    pub months_left: u32,
    /// In this tax year, here and at an earlier employer
    pub taxable_before: Decimal,
    pub tax_before: Decimal,
    /// Months with the full salary after this one
    pub expected_regular_months: u32,
}

// ── The payslip ─────────────────────────────────────────────────────────────

/// One payslip, stored as it is. The net is the gross without the cuts.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct Slip {
    pub days: SlipDays,
    pub earned: Vec<EarnedLine>,
    pub cuts: Vec<CutLine>,
    #[schema(value_type = f64)]
    pub gross: Decimal,
    /// For PF, ESI and the limit of the cuts
    #[schema(value_type = f64)]
    pub wages: Decimal,
    /// What of the gross counts for the income tax
    #[schema(value_type = f64)]
    pub taxable: Decimal,
    #[schema(value_type = f64)]
    pub cuts_total: Decimal,
    #[schema(value_type = f64)]
    pub net: Decimal,
    pub employer: EmployerShare,
    pub warnings: Vec<PayWarning>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct SlipDays {
    pub in_month: u32,
    pub employed: u32,
    #[schema(value_type = f64)]
    pub unpaid: Decimal,
    #[schema(value_type = f64)]
    pub paid: Decimal,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct EarnedLine {
    pub name: String,
    pub kind: EarnedKind,
    /// For a whole month
    #[schema(value_type = f64)]
    pub full: Decimal,
    /// For the paid days
    #[schema(value_type = f64)]
    pub amount: Decimal,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(untagged)]
pub enum EarnedKind {
    Part(PartKind),
    Extra(ExtraKind),
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct CutLine {
    pub kind: CutKind,
    /// Only a typed cut has one.
    pub name: Option<String>,
    /// What was really cut
    #[schema(value_type = f64)]
    pub amount: Decimal,
    /// Which advance was paid back
    pub advance_id: Option<u64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum CutKind {
    Pf,
    Esi,
    ProfessionalTax,
    Welfare,
    IncomeTax,
    OtherCut,
    NoticeCut,
    Advance,
}

/// What the school pays on top
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct EmployerShare {
    /// Without the pension part
    #[schema(value_type = f64)]
    pub pf: Decimal,
    #[schema(value_type = f64)]
    pub pension: Decimal,
    #[schema(value_type = f64)]
    pub insurance: Decimal,
    /// Before the minimum of the school, see `pf_admin`
    #[schema(value_type = f64)]
    pub admin: Decimal,
    #[schema(value_type = f64)]
    pub esi: Decimal,
    #[schema(value_type = f64)]
    pub welfare: Decimal,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(tag = "kind", rename_all = "SCREAMING_SNAKE_CASE")]
pub enum PayWarning {
    /// All cuts together are above the part of the wages that the law allows.
    CutsAboveLimit,
    /// Nothing is paid out.
    NetZero,
    /// So much of the typed cuts did not fit into the gross.
    CutLeft {
        #[schema(value_type = f64)]
        amount: Decimal,
    },
    /// In the final settlement so much of the advances stays open.
    AdvanceLeft {
        #[schema(value_type = f64)]
        amount: Decimal,
    },
}

// ── The calculation ─────────────────────────────────────────────────────────

pub fn slip(rules: &Rules, school: &School, person: &Person, month: &Month, tax: &TaxYear) -> Slip {
    let paid = (Decimal::from(month.days_employed) - month.unpaid_days).max(Decimal::ZERO);
    let days_in_month = Decimal::from(month.days_in_month);
    let parts: Vec<_> = (person.parts.iter())
        .map(|p| EarnedLine {
            name: p.name.clone(),
            kind: EarnedKind::Part(p.kind),
            full: p.monthly,
            amount: rupees(p.monthly * paid / days_in_month),
        })
        .collect();
    let regular = wages(
        rules,
        parts
            .iter()
            .zip(&person.parts)
            .map(|(l, p)| (p.kind, l.amount)),
    );
    let adds = || month.extras.iter().filter(|x| !x.kind.is_cut());
    let sum_of = |kind| -> Decimal { adds().filter(|x| x.kind == kind).map(|x| x.amount).sum() };

    let mut earned = parts;
    earned.extend(adds().map(|x| EarnedLine {
        name: x.name.clone(),
        kind: EarnedKind::Extra(x.kind),
        full: x.amount,
        amount: x.amount,
    }));
    let gross: Decimal = earned.iter().map(|l| l.amount).sum();
    let wages = regular + sum_of(ExtraKind::Arrears);
    let tax_free: Decimal = adds()
        .filter(|x| match x.kind {
            ExtraKind::Gratuity => true,
            ExtraKind::Encashment => x.at_leaving,
            _ => false,
        })
        .map(|x| x.amount)
        .sum();
    let taxable = gross - tax_free;

    let mut employer = EmployerShare::default();
    let mut own_pf = Decimal::ZERO;
    if school.pf && person.pf.member {
        own_pf = pf(
            &rules.pf,
            person.pf,
            wages,
            month.used.pf_wages,
            &mut employer,
        );
    }
    let mut own_esi = Decimal::ZERO;
    if school.esi && has_esi(rules, person) {
        let wages = wages + sum_of(ExtraKind::Overtime);
        own_esi = esi(&rules.esi, wages, paid, &month.used, &mut employer);
    }
    let pt = professional_tax(&school.pt, gross, month.is_february);
    let mut own_welfare = Decimal::ZERO;
    if let Some(w) = &school.welfare {
        own_welfare = rupees(percent(gross, w.percent).min(w.max));
        employer.welfare = own_welfare * w.employer_times;
    }
    let income_tax = match person.tax {
        Tax::Fixed(amount) => amount,
        Tax::Auto => tax_of_month(&rules.tax, taxable, full_salary(person), tax),
    };

    let mut purse = Purse {
        net: gross,
        lines: Vec::new(),
    };
    for (kind, amount) in [
        (CutKind::Pf, own_pf),
        (CutKind::Esi, own_esi),
        (CutKind::ProfessionalTax, pt),
        (CutKind::Welfare, own_welfare),
        (CutKind::IncomeTax, income_tax),
    ] {
        purse.take(kind, None, None, amount);
    }
    let mut cut_left = Decimal::ZERO;
    for x in &month.extras {
        let kind = match x.kind {
            ExtraKind::OtherCut => CutKind::OtherCut,
            ExtraKind::NoticeCut => CutKind::NoticeCut,
            _ => continue,
        };
        cut_left += x.amount - purse.take(kind, Some(&x.name), None, x.amount);
    }
    // The law looks at the whole month, so what an earlier payslip of it has paid and cut counts too
    let limit = percent(month.used.wages + wages, rules.cuts.max) - month.used.cuts;
    let mut advance_left = Decimal::ZERO;
    // Whole rupees, always below the limit
    let mut room = (limit - (gross - purse.net)).floor().max(Decimal::ZERO);
    for a in &month.advances {
        if month.last {
            advance_left += a.left - purse.take(CutKind::Advance, None, Some(a.id), a.left);
        } else {
            let amount = a.wanted.min(a.left).min(room);
            room -= purse.take(CutKind::Advance, None, Some(a.id), amount);
        }
    }

    let Purse { net, lines: cuts } = purse;
    let cuts_total = gross - net;
    let mut warnings = Vec::new();
    if cuts_total > limit && !cuts_total.is_zero() {
        warnings.push(PayWarning::CutsAboveLimit);
    }
    if net.is_zero() {
        warnings.push(PayWarning::NetZero);
    }
    if !cut_left.is_zero() {
        warnings.push(PayWarning::CutLeft { amount: cut_left });
    }
    if !advance_left.is_zero() {
        warnings.push(PayWarning::AdvanceLeft {
            amount: advance_left,
        });
    }
    Slip {
        days: SlipDays {
            in_month: month.days_in_month,
            employed: month.days_employed,
            unpaid: month.unpaid_days,
            paid,
        },
        earned,
        cuts,
        gross,
        wages,
        taxable,
        cuts_total,
        net,
        employer,
        warnings,
    }
}

/// What is still there to cut from
struct Purse {
    net: Decimal,
    lines: Vec<CutLine>,
}

impl Purse {
    /// Cuts the amount, or what is left, and says how much that was.
    fn take(
        &mut self,
        kind: CutKind,
        name: Option<&str>,
        advance_id: Option<u64>,
        amount: Decimal,
    ) -> Decimal {
        let amount = amount.min(self.net);
        if !amount.is_zero() {
            self.net -= amount;
            self.lines.push(CutLine {
                kind,
                name: name.map(Into::into),
                amount,
                advance_id,
            });
        }
        amount
    }
}

fn percent(of: Decimal, rate: Decimal) -> Decimal {
    of * rate / Decimal::ONE_HUNDRED
}

/// Whole rupees, half a rupee goes up
fn rupees(amount: Decimal) -> Decimal {
    amount.round_dp_with_strategy(0, MidpointAwayFromZero)
}

fn paise(amount: Decimal) -> Decimal {
    amount.round_dp_with_strategy(2, MidpointAwayFromZero)
}

/// Wages after the labour codes: house rent and conveyance count only above their limit.
fn wages(rules: &Rules, parts: impl Iterator<Item = (PartKind, Decimal)>) -> Decimal {
    let (mut counted, mut excluded) = (Decimal::ZERO, Decimal::ZERO);
    for (kind, amount) in parts {
        match kind {
            PartKind::Basic | PartKind::Da | PartKind::Other => counted += amount,
            PartKind::Hra | PartKind::Conveyance => excluded += amount,
        }
    }
    let free = percent(counted + excluded, rules.wage.max_excluded);
    counted + (excluded - free).max(Decimal::ZERO)
}

/// The wages of a whole month without extras, as ESI, gratuity and `leave_pay` ask for them.
pub fn full_wages(rules: &Rules, parts: &[Part]) -> Decimal {
    wages(rules, parts.iter().map(|p| (p.kind, p.monthly)))
}

fn full_salary(person: &Person) -> Decimal {
    person.parts.iter().map(|p| p.monthly).sum()
}

/// The share of the employee. `used`: wages of the same month that have paid already
fn pf(
    r: &PfRules,
    person: PersonPf,
    wages: Decimal,
    used: Decimal,
    employer: &mut EmployerShare,
) -> Decimal {
    let capped = wages.min((r.ceiling - used).max(Decimal::ZERO));
    let base = if person.full_wage { wages } else { capped };
    if person.pension {
        employer.pension = rupees(percent(capped, r.pension));
    }
    employer.pf = rupees(percent(base, r.employer)) - employer.pension;
    employer.insurance = paise(percent(capped, r.insurance));
    employer.admin = paise(percent(base, r.admin));
    rupees(percent(base, r.employee))
}

/// The admin charge of the PF office for the whole school in a month, from the `admin` of each
/// payslip. The minimum holds only when somebody paid PF.
pub fn pf_admin(rules: &PfRules, each: impl IntoIterator<Item = Decimal>) -> Decimal {
    let sum: Decimal = each.into_iter().sum();
    if sum.is_zero() {
        return sum;
    }
    sum.max(rules.admin_min)
}

/// By the whole salary, so that unpaid days or a bonus let nobody in or out.
pub fn has_esi(rules: &Rules, person: &Person) -> bool {
    person.esi == Esi::Auto
        && (person.esi_before || full_wages(rules, &person.parts) <= rules.esi.ceiling)
}

/// The share of the employee. Both are worked out for the whole month, without what an earlier
/// payslip of it has taken: a day that was free may not be free any more.
fn esi(
    r: &EsiRules,
    wages: Decimal,
    paid: Decimal,
    used: &Used,
    employer: &mut EmployerShare,
) -> Decimal {
    let (wages, paid) = (used.esi_wages + wages, used.esi_days + paid);
    let still = |rate, taken: Decimal| (percent(wages, rate).ceil() - taken).max(Decimal::ZERO);
    employer.esi = still(r.employer, used.esi_school);
    // Without a paid day there is no daily wage that could be low
    if !paid.is_zero() && wages <= r.free_up_to_daily * paid {
        return Decimal::ZERO;
    }
    still(r.employee, used.esi_own)
}

fn professional_tax(table: &[PtRow], gross: Decimal, is_february: bool) -> Decimal {
    if gross.is_zero() {
        return gross;
    }
    let rows = table.iter().filter(|r| r.from <= gross);
    rows.max_by_key(|r| r.from).map_or(Decimal::ZERO, |r| {
        r.february.filter(|_| is_february).unwrap_or(r.monthly)
    })
}

/// The tax still missing for this year, spread over the months that are left. So a bonus or an
/// unpaid month is set right by the months after it.
fn tax_of_month(r: &TaxRules, taxable: Decimal, salary: Decimal, year: &TaxYear) -> Decimal {
    let expected = salary * Decimal::from(year.expected_regular_months);
    let income = year.taxable_before + taxable + expected - r.standard;
    let missing = tax_of_year(r, income) - year.tax_before;
    // Pay after the last month belongs to the last month
    rupees(missing / Decimal::from(year.months_left.max(1))).max(Decimal::ZERO)
}

/// With cess, for an income after the standard deduction
fn tax_of_year(r: &TaxRules, income: Decimal) -> Decimal {
    let tax = tax_before_cess(r, income);
    rupees(tax + percent(tax, r.cess))
}

/// With rebate and surcharge
fn tax_before_cess(r: &TaxRules, income: Decimal) -> Decimal {
    let tax = tax_after_rebate(r, income);
    let Some(step) = r.surcharge.iter().rfind(|s| s.above < income) else {
        return tax;
    };
    // A little more income must not cost more than it brings
    let relief = tax_before_cess(r, step.above) + income - step.above;
    (tax + percent(tax, step.percent)).min(relief)
}

fn tax_after_rebate(r: &TaxRules, income: Decimal) -> Decimal {
    let mut tax = Decimal::ZERO;
    let mut from = Decimal::ZERO;
    for slab in &r.slabs {
        let up_to = slab.up_to.map_or(income, |end| end.min(income));
        tax += percent((up_to - from).max(Decimal::ZERO), slab.percent);
        from = up_to;
    }
    if income <= r.rebate_up_to {
        tax - tax.min(r.rebate_max)
    } else {
        tax.min(income - r.rebate_up_to)
    }
}

// ── Leaving ─────────────────────────────────────────────────────────────────

/// `last_wages` are those of a whole month, `left` is the last day of work.
pub fn gratuity(
    rules: &GratuityRules,
    last_wages: Decimal,
    joined: NaiveDate,
    left: NaiveDate,
) -> Decimal {
    // The last day counts: from 1 April to 31 March is a year
    let end = left.succ_opt().unwrap_or(left);
    let whole = end.years_since(joined).unwrap_or(0);
    if whole < rules.years {
        return Decimal::ZERO;
    }
    let half = joined.checked_add_months(Months::new(whole * 12 + 6));
    let years = whole + u32::from(half.is_some_and(|h| h < end));
    let amount = last_wages * rules.days * Decimal::from(years) / rules.month_days;
    rupees(amount).min(rules.max)
}

/// Leave paid out: a day is a thirtieth of the monthly wages.
pub fn leave_pay(wages: Decimal, days: Decimal) -> Decimal {
    rupees(wages * days / Decimal::from(30))
}

#[cfg(test)]
mod tests {
    use super::*;
    use CutKind::{IncomeTax, ProfessionalTax};
    use ExtraKind::*;
    use PartKind::*;
    use rand::{Rng, SeedableRng, rngs::StdRng};

    fn d(s: &str) -> Decimal {
        s.replace(',', "").parse().unwrap()
    }

    fn n(amount: u64) -> Decimal {
        amount.into()
    }

    /// The rates as they were checked on 29/12/2026
    fn rules() -> Rules {
        let slab = |up_to: Option<u64>, percent| Slab {
            up_to: up_to.map(n),
            percent: n(percent),
        };
        let surcharge = |above, percent| Surcharge {
            above: n(above),
            percent: n(percent),
        };
        Rules {
            wage: WageRules {
                max_excluded: n(50),
            },
            pf: PfRules {
                ceiling: n(25_000),
                employee: n(12),
                employer: n(12),
                pension: d("8.33"),
                insurance: d("0.5"),
                admin: d("0.5"),
                admin_min: n(500),
            },
            esi: EsiRules {
                ceiling: n(21_000),
                employee: d("0.75"),
                employer: d("3.25"),
                free_up_to_daily: n(176),
            },
            tax: TaxRules {
                standard: n(75_000),
                slabs: vec![
                    slab(Some(400_000), 0),
                    slab(Some(800_000), 5),
                    slab(Some(1_200_000), 10),
                    slab(Some(1_600_000), 15),
                    slab(Some(2_000_000), 20),
                    slab(Some(2_400_000), 25),
                    slab(None, 30),
                ],
                rebate_max: n(60_000),
                rebate_up_to: n(1_200_000),
                surcharge: vec![
                    surcharge(5_000_000, 10),
                    surcharge(10_000_000, 15),
                    surcharge(20_000_000, 25),
                ],
                cess: n(4),
            },
            gratuity: GratuityRules {
                days: n(15),
                month_days: n(26),
                years: 5,
                max: n(2_000_000),
            },
            cuts: CutRules { max: n(50) },
        }
    }

    /// PF only
    fn school() -> School {
        School {
            pf: true,
            esi: false,
            pt: Vec::new(),
            welfare: None,
        }
    }

    fn with_esi() -> School {
        School {
            pf: false,
            esi: true,
            ..school()
        }
    }

    /// Nothing is cut by law, only the income tax.
    fn bare() -> School {
        School {
            pf: false,
            ..school()
        }
    }

    fn person(parts: &[(PartKind, u64)]) -> Person {
        Person {
            parts: (parts.iter())
                .map(|(kind, monthly)| Part {
                    name: format!("{kind:?}"),
                    kind: *kind,
                    monthly: n(*monthly),
                })
                .collect(),
            pf: PersonPf {
                member: true,
                full_wage: false,
                pension: true,
            },
            esi: Esi::Auto,
            esi_before: false,
            tax: Tax::Auto,
        }
    }

    fn month(days: u32) -> Month {
        Month {
            days_in_month: days,
            days_employed: days,
            unpaid_days: Decimal::ZERO,
            is_february: days < 30,
            last: false,
            extras: Vec::new(),
            advances: Vec::new(),
            used: Used::default(),
        }
    }

    fn extra(kind: ExtraKind, amount: u64) -> Extra {
        Extra {
            name: format!("{kind:?}"),
            kind,
            amount: n(amount),
            at_leaving: false,
        }
    }

    fn advance(id: u64, wanted: u64, left: u64) -> Advance {
        Advance {
            id,
            wanted: n(wanted),
            left: n(left),
        }
    }

    const APRIL: TaxYear = TaxYear {
        months_left: 12,
        taxable_before: Decimal::ZERO,
        tax_before: Decimal::ZERO,
        expected_regular_months: 11,
    };

    fn pay(school: &School, person: &Person, month: &Month) -> Slip {
        slip(&rules(), school, person, month, &APRIL)
    }

    impl Slip {
        fn cut(&self, kind: CutKind) -> Decimal {
            let lines = self.cuts.iter().filter(|c| c.kind == kind);
            lines.map(|c| c.amount).sum()
        }

        fn advances(&self) -> Vec<(u64, Decimal)> {
            let lines = self.cuts.iter();
            lines
                .filter_map(|c| Some((c.advance_id?, c.amount)))
                .collect()
        }
    }

    #[test]
    fn pf_up_to_the_ceiling() {
        let of = |basic| {
            let s = pay(&school(), &person(&[(Basic, basic)]), &month(30));
            (s.cut(CutKind::Pf), s.employer.pension, s.employer.pf)
        };
        assert_eq!(of(20_000), (n(2_400), n(1_666), n(734)));
        assert_eq!(of(25_000), (n(3_000), n(2_083), n(917)));
        assert_eq!(of(36_000), (n(3_000), n(2_083), n(917)));
    }

    #[test]
    fn pf_on_all_wages_and_without_pension() {
        let mut p = person(&[(Basic, 36_000)]);
        p.pf.full_wage = true;
        let s = pay(&school(), &p, &month(30));
        assert_eq!(s.cut(CutKind::Pf), n(4_320));
        assert_eq!((s.employer.pension, s.employer.pf), (n(2_083), n(2_237)));
        // The insurance stays under the ceiling, the admin charge does not
        assert_eq!((s.employer.insurance, s.employer.admin), (n(125), n(180)));

        p.pf.pension = false;
        let s = pay(&school(), &p, &month(30));
        assert_eq!((s.employer.pension, s.employer.pf), (n(0), n(4_320)));

        p.pf.member = false;
        let s = pay(&school(), &p, &month(30));
        assert_eq!(s.employer, EmployerShare::default());
        assert!(s.cuts.is_empty());
        p.pf.member = true;
        assert_eq!(pay(&bare(), &p, &month(30)), s);
    }

    #[test]
    fn the_admin_charge_has_a_minimum_for_the_whole_school() {
        let of = |each: &[&str]| pf_admin(&rules().pf, each.iter().map(|x| d(x)));
        assert_eq!(of(&["100.25", "62.13"]), n(500));
        assert_eq!(of(&["400.25", "125", "0"]), d("525.25"));
        assert_eq!(of(&[]), n(0));
        assert_eq!(of(&["0", "0"]), n(0));
    }

    #[test]
    fn unpaid_days_make_wages_and_pf_smaller() {
        let p = person(&[(Basic, 18_000)]);
        let mut m = month(30);
        m.unpaid_days = n(3);
        let s = pay(&school(), &p, &m);
        assert_eq!(s.wages, n(16_200));
        assert_eq!(s.employer.pension, n(1_349));
        assert_eq!(s.cut(CutKind::Pf), n(1_944));
        assert_eq!(s.earned[0].full, n(18_000));
        assert_eq!((s.gross, s.net), (n(16_200), n(14_256)));

        // The ceiling does not shrink with the days: 27,000 are left, 25,000 count
        let s = pay(&school(), &person(&[(Basic, 30_000)]), &m);
        assert_eq!((s.wages, s.cut(CutKind::Pf)), (n(27_000), n(3_000)));

        m.unpaid_days = d("0.5");
        let s = pay(&school(), &p, &m);
        assert_eq!((s.days.paid, s.gross), (d("29.5"), n(17_700)));
    }

    #[test]
    fn rent_and_conveyance_count_above_half_of_the_salary() {
        let of = |parts: &[(PartKind, u64)]| pay(&bare(), &person(parts), &month(30)).wages;
        let split = [(Basic, 20_000), (Hra, 25_000), (Conveyance, 15_000)];
        assert_eq!(of(&split), n(30_000));
        assert_eq!(of(&[(Basic, 30_000), (Hra, 30_000)]), n(30_000));
        let all = [(Basic, 20_000), (Da, 5_000), (Other, 4_000), (Hra, 8_000)];
        assert_eq!(of(&all), n(29_000));
        assert_eq!(full_wages(&rules(), &person(&split).parts), n(30_000));
    }

    #[test]
    fn of_the_extras_only_arrears_are_wages() {
        let p = person(&[(Basic, 10_000)]);
        for kind in [Bonus, Overtime, Encashment, OtherAdd, Gratuity, NoticeAdd] {
            let mut m = month(30);
            m.extras = vec![extra(kind, 2_000)];
            let s = pay(&school(), &p, &m);
            assert_eq!((s.wages, s.gross), (n(10_000), n(12_000)), "{kind:?}");
        }
        let mut m = month(30);
        m.extras = vec![extra(Arrears, 2_000)];
        let s = pay(&school(), &p, &m);
        assert_eq!((s.wages, s.cut(CutKind::Pf)), (n(12_000), n(1_440)));
    }

    #[test]
    fn income_tax_of_a_year() {
        let of = |income| {
            let (r, income) = (rules().tax, d(income));
            (tax_before_cess(&r, income), tax_of_year(&r, income))
        };
        assert_eq!(of("16,59,000"), (d("1,31,800"), d("1,37,072")));
        assert_eq!(of("12,00,000"), (n(0), n(0)));
        // Never more than what is above 12 lakh
        assert_eq!(of("12,10,000"), (d("10,000"), d("10,400")));
        assert_eq!(of("12,00,001").0, n(1));
        // 60,000 + 15 % of 1,00,000
        assert_eq!(of("13,00,000").0, d("75,000"));
        assert_eq!(of("24,00,000").0, d("3,00,000"));
        assert_eq!(of("0"), (n(0), n(0)));
        assert_eq!(of("-75,000"), (n(0), n(0)));
    }

    #[test]
    fn surcharge_never_costs_more_than_the_income_above_its_step() {
        let of = |income| tax_before_cess(&rules().tax, d(income));
        assert_eq!(of("50,00,000"), d("10,80,000"));
        // 10 % would be 12,21,000
        assert_eq!(of("51,00,000"), d("11,80,000"));
        // 13,80,000 and 10 %
        assert_eq!(of("60,00,000"), d("15,18,000"));
        // 25,80,000 and 10 %
        assert_eq!(of("1,00,00,000"), d("28,38,000"));
        assert_eq!(of("1,01,00,000"), d("29,38,000"));
        // 55,80,000 and 15 %
        assert_eq!(of("2,00,00,000"), d("64,17,000"));
        assert_eq!(of("2,00,00,100"), d("64,17,100"));
        // 85,80,000 and 25 %
        assert_eq!(of("3,00,00,000"), d("1,07,25,000"));
    }

    #[test]
    fn a_salary_of_12_75_000_is_free_of_tax() {
        let first_month = |monthly| {
            let p = person(&[(Basic, monthly)]);
            pay(&bare(), &p, &month(30)).cut(IncomeTax)
        };
        assert_eq!(first_month(106_250), n(0));
        // 1,200 above it, with cess 1,248
        assert_eq!(first_month(106_350), n(104));
    }

    /// Pays a whole tax year from April on. What each month taxes and cuts goes into the next.
    fn year_of(p: &Person, extras: &[(u32, Extra)]) -> (Vec<Decimal>, Decimal) {
        let mut year = APRIL;
        let mut taxes = Vec::new();
        for nr in 0..12 {
            let mut m = month(30);
            let of_month = extras.iter().filter(|x| x.0 == nr);
            m.extras = of_month.map(|x| x.1.clone()).collect();
            year.months_left = 12 - nr;
            year.expected_regular_months = 11 - nr;
            let s = slip(&rules(), &bare(), p, &m, &year);
            year.taxable_before += s.taxable;
            year.tax_before += s.cut(IncomeTax);
            taxes.push(s.cut(IncomeTax));
        }
        (taxes, year.tax_before)
    }

    #[test]
    fn twelve_months_add_up_to_the_tax_of_the_year() {
        let p = person(&[(Basic, 90_000), (Hra, 60_000)]);
        // 17,25,000: 1,45,000 and cess
        let (taxes, sum) = year_of(&p, &[]);
        assert_eq!(sum, d("1,50,800"));
        assert!(taxes.iter().all(|t| *t == n(12_566) || *t == n(12_567)));

        // 17,75,000: 1,55,000 and cess. Until September nothing is different.
        let (with_bonus, sum) = year_of(&p, &[(6, extra(Bonus, 50_000))]);
        assert_eq!(sum, d("1,61,200"));
        assert_eq!(with_bonus[..6], taxes[..6]);
        assert_eq!(with_bonus[6], n(14_300));

        // Gratuity and leave paid at leaving are free, leave paid in between is not
        let mut leave = extra(Encashment, 50_000);
        let sum_with = |x: Extra| year_of(&p, &[(11, x)]).1;
        assert_eq!(sum_with(leave.clone()), d("1,61,200"));
        leave.at_leaving = true;
        assert_eq!(sum_with(leave), d("1,50,800"));
        assert_eq!(sum_with(extra(Gratuity, 50_000)), d("1,50,800"));
    }

    #[test]
    fn income_tax_in_the_middle_of_a_year() {
        let mut p = person(&[(Basic, 150_000)]);
        // Joined in January, with 12 lakh and 60,000 of tax from the school before.
        // 16,50,000 - 75,000 = 15,75,000: 1,16,250, with cess 1,20,900
        let mut year = TaxYear {
            months_left: 3,
            taxable_before: d("12,00,000"),
            tax_before: d("60,000"),
            expected_regular_months: 2,
        };
        let of = |p: &Person, year: &TaxYear| {
            let s = slip(&rules(), &bare(), p, &month(31), year);
            s.cut(IncomeTax)
        };
        assert_eq!(of(&p, &year), n(20_300));
        // Nothing is given back
        year.tax_before = d("1,30,000");
        assert_eq!(of(&p, &year), n(0));
        p.tax = Tax::Fixed(n(7_000));
        assert_eq!(of(&p, &year), n(7_000));
    }

    #[test]
    fn esi_up_to_its_ceiling() {
        let of = |basic, before| {
            let mut p = person(&[(Basic, basic)]);
            p.esi_before = before;
            let s = pay(&with_esi(), &p, &month(30));
            (s.cut(CutKind::Esi), s.employer.esi)
        };
        assert_eq!(of(20_000, false), (n(150), n(650)));
        assert_eq!(of(15_010, false), (n(113), n(488)));
        // 157.50 and 682.50
        assert_eq!(of(21_000, false), (n(158), n(683)));
        assert_eq!(of(21_001, false), (n(0), n(0)));
        assert_eq!(of(21_001, true), (n(158), n(683)));

        let mut p = person(&[(Basic, 20_000)]);
        p.esi = Esi::Never;
        p.esi_before = true;
        assert_eq!(pay(&with_esi(), &p, &month(30)).employer.esi, n(0));
    }

    #[test]
    fn extras_and_unpaid_days_do_not_change_who_has_esi() {
        // Overtime counts for the amount, a bonus does not
        let mut m = month(30);
        m.extras = vec![extra(Overtime, 4_000), extra(Bonus, 9_000)];
        let s = pay(&with_esi(), &person(&[(Basic, 20_000)]), &m);
        assert_eq!((s.cut(CutKind::Esi), s.employer.esi), (n(180), n(780)));

        // 20,000 earned, but the salary is 24,000
        let mut m = month(30);
        m.unpaid_days = n(5);
        let s = pay(&with_esi(), &person(&[(Basic, 24_000)]), &m);
        assert_eq!((s.wages, s.employer.esi), (n(20_000), n(0)));
    }

    #[test]
    fn who_earns_very_little_pays_no_own_esi() {
        let of = |basic, unpaid| {
            let mut m = month(30);
            m.unpaid_days = n(unpaid);
            let s = pay(&with_esi(), &person(&[(Basic, basic)]), &m);
            (s.cut(CutKind::Esi), s.employer.esi)
        };
        // 176 a day
        assert_eq!(of(5_280, 0), (n(0), n(172)));
        assert_eq!(of(5_281, 0), (n(40), n(172)));
        // By the paid days, so unpaid ones change nothing
        assert_eq!(of(5_280, 15), (n(0), n(86)));
        assert_eq!(of(6_000, 15), (n(23), n(98)));
    }

    /// A settlement after the month was paid: without days, only with what was typed in.
    fn after(first: &Slip, school: &School, p: &Person, extras: Vec<Extra>) -> Slip {
        let mut m = month(30);
        m.days_employed = 0;
        m.last = true;
        m.extras = extras;
        m.used = Used::of(first);
        pay(school, p, &m)
    }

    #[test]
    fn the_pf_ceiling_is_there_once_in_a_month() {
        let of = |basic, arrears, full_wage| {
            let mut p = person(&[(Basic, basic)]);
            p.pf.full_wage = full_wage;
            let first = pay(&school(), &p, &month(30));
            let s = after(&first, &school(), &p, vec![extra(Arrears, arrears)]);
            let e = &s.employer;
            [s.cut(CutKind::Pf), e.pension, e.pf, e.insurance, e.admin]
        };
        // 5,000 are still free, then nothing
        assert_eq!(
            of(20_000, 8_000, false),
            [n(600), n(417), n(183), n(25), n(25)]
        );
        assert_eq!(
            of(20_000, 2_000, false),
            [n(240), n(167), n(73), n(10), n(10)]
        );
        assert_eq!(of(36_000, 8_000, false), [n(0); 5]);
        // On all wages it goes on, but not the pension and the insurance
        assert_eq!(of(36_000, 8_000, true), [n(960), n(0), n(960), n(0), n(40)]);
        // What paid no PF has used nothing
        let p = person(&[(Basic, 20_000)]);
        let first = pay(&bare(), &p, &month(30));
        let s = after(&first, &school(), &p, vec![extra(Arrears, 30_000)]);
        assert_eq!(s.cut(CutKind::Pf), n(3_000));
    }

    #[test]
    fn the_limit_of_the_cuts_looks_at_the_whole_month() {
        let p = person(&[(Basic, 20_000)]);
        // 10,000 may be cut, and 2,400 of them went to PF
        let first = pay(&school(), &p, &month(30));
        let of = |cut| {
            let extras = vec![extra(Bonus, 9_000), extra(OtherCut, cut)];
            after(&first, &school(), &p, extras).warnings
        };
        assert_eq!(of(7_600), []);
        assert_eq!(of(7_601), [PayWarning::CutsAboveLimit]);

        // Too much was cut before, and nothing now
        let mut m = month(30);
        m.extras = vec![extra(OtherCut, 9_000)];
        let first = pay(&school(), &p, &m);
        assert_eq!(first.warnings, [PayWarning::CutsAboveLimit]);
        let s = after(&first, &school(), &p, vec![extra(Bonus, 500)]);
        assert_eq!(s.warnings, []);
    }

    #[test]
    fn esi_looks_at_the_whole_month() {
        let of = |basic, kind, more| {
            let p = person(&[(Basic, basic)]);
            let first = pay(&with_esi(), &p, &month(30));
            let s = after(&first, &with_esi(), &p, vec![extra(kind, more)]);
            (s.cut(CutKind::Esi), s.employer.esi)
        };
        // 5,280 are 176 a day. Up to there also what comes later is free
        assert_eq!(of(5_000, Arrears, 280), (n(0), n(9)));
        // 6,000 are 200 a day: 45 of all of them, because nothing was cut before
        assert_eq!(of(5_000, Arrears, 1_000), (n(45), n(32)));
        // 150 and 650 before, 225 and 975 for all
        assert_eq!(of(20_000, Overtime, 10_000), (n(75), n(325)));
        assert_eq!(of(20_000, Bonus, 10_000), (n(0), n(0)));
    }

    #[test]
    fn professional_tax_and_welfare() {
        let row = |from, monthly, february: Option<u64>| PtRow {
            from: n(from),
            monthly: n(monthly),
            february: february.map(n),
        };
        let school = School {
            // The order does not matter
            pt: vec![
                row(15_000, 200, Some(300)),
                row(0, 0, None),
                row(7_500, 150, None),
            ],
            welfare: Some(Welfare {
                percent: d("0.2"),
                max: n(31),
                employer_times: n(2),
            }),
            ..bare()
        };
        let of = |basic, days| {
            let s = pay(&school, &person(&[(Basic, basic)]), &month(days));
            let own = s.cut(CutKind::Welfare);
            (s.cut(ProfessionalTax), own, s.employer.welfare)
        };
        assert_eq!(of(7_499, 31), (n(0), n(15), n(30)));
        assert_eq!(of(7_500, 31), (n(150), n(15), n(30)));
        assert_eq!(of(14_999, 28), (n(150), n(30), n(60)));
        assert_eq!(of(15_000, 31), (n(200), n(30), n(60)));
        assert_eq!(of(90_000, 28), (n(300), n(31), n(62)));

        // A table that starts at 0 takes nothing from nothing
        let mut m = month(31);
        m.unpaid_days = n(31);
        let always = School {
            pt: vec![row(0, 200, None)],
            ..bare()
        };
        let s = pay(&always, &person(&[(Basic, 9_000)]), &m);
        assert!(s.cuts.is_empty());
    }

    #[test]
    fn joined_on_the_16th_of_a_month_with_31_days() {
        let mut m = month(31);
        m.days_employed = 16;
        let s = pay(&school(), &person(&[(Basic, 20_000), (Hra, 6_200)]), &m);
        // 10,322.58 and 3,200
        let amounts: Vec<_> = s.earned.iter().map(|l| l.amount).collect();
        assert_eq!(amounts, [n(10_323), n(3_200)]);
        assert_eq!(s.gross, n(13_523));
        // 1,238.76, and 859.91 of it for the pension
        assert_eq!(s.cut(CutKind::Pf), n(1_239));
        assert_eq!((s.employer.pension, s.employer.pf), (n(860), n(379)));
        // 51.615 each
        let (insurance, admin) = (s.employer.insurance, s.employer.admin);
        assert_eq!((insurance, admin), (d("51.62"), d("51.62")));
    }

    #[test]
    fn february_has_a_whole_salary() {
        let p = person(&[(Basic, 14_000)]);
        assert_eq!(pay(&school(), &p, &month(28)).gross, n(14_000));
        let mut m = month(28);
        m.unpaid_days = n(2);
        assert_eq!(pay(&school(), &p, &m).gross, n(13_000));
    }

    #[test]
    fn half_a_rupee_goes_up() {
        let mut m = month(30);
        m.unpaid_days = n(15);
        let s = pay(&bare(), &person(&[(Basic, 10_001)]), &m);
        assert_eq!(s.gross, n(5_001));
    }

    #[test]
    fn a_month_without_a_paid_day() {
        let all = School {
            esi: true,
            ..school()
        };
        let p = person(&[(Basic, 20_000), (Hra, 5_000)]);
        for unpaid in [30, 31] {
            let mut m = month(30);
            m.unpaid_days = n(unpaid);
            m.advances = vec![advance(1, 500, 5_000)];
            let s = pay(&all, &p, &m);
            assert_eq!((s.days.paid, s.gross, s.net), (n(0), n(0), n(0)));
            assert!(s.cuts.is_empty());
            assert_eq!(s.employer, EmployerShare::default());
            assert_eq!(s.warnings, [PayWarning::NetZero]);
        }
    }

    #[test]
    fn advances_stay_under_the_limit_of_the_cuts() {
        let p = person(&[(Basic, 20_000)]);
        let of = |advances: Vec<Advance>| {
            let mut m = month(30);
            m.advances = advances;
            pay(&school(), &p, &m)
        };
        let s = of(vec![advance(1, 5_000, 30_000)]);
        assert_eq!((s.advances(), s.net), (vec![(1, n(5_000))], n(12_600)));
        // Half of 20,000, and 2,400 of it is PF
        let s = of(vec![advance(1, 9_000, 30_000)]);
        assert_eq!(s.advances(), [(1, n(7_600))]);
        assert_eq!((s.cuts_total, s.net), (n(10_000), n(10_000)));
        assert!(s.warnings.is_empty());
        // Never more than what is open, and the first one goes first
        let s = of(vec![advance(1, 2_000, 1_500), advance(2, 9_000, 9_000)]);
        assert_eq!(s.advances(), [(1, n(1_500)), (2, n(6_100))]);
        let s = of(vec![advance(1, 9_000, 9_000), advance(2, 100, 100)]);
        assert_eq!(s.advances(), [(1, n(7_600))]);
    }

    #[test]
    fn typed_cuts_go_before_advances_and_above_the_limit_with_a_warning() {
        let p = person(&[(Basic, 20_000)]);
        let of = |cut| {
            let mut m = month(30);
            m.extras = vec![extra(OtherCut, cut), extra(NoticeCut, 100)];
            m.advances = vec![advance(1, 1_000, 1_000)];
            pay(&school(), &p, &m)
        };
        // PF 2,400 and these: 9,500
        let s = of(7_000);
        assert_eq!(s.advances(), [(1, n(500))]);
        assert!(s.warnings.is_empty());
        let s = of(7_501);
        assert!(s.advances().is_empty());
        assert_eq!(s.net, n(9_999));
        assert_eq!(s.warnings, [PayWarning::CutsAboveLimit]);
        assert_eq!(s.cuts[1].name.as_deref(), Some("OtherCut"));

        // The net is never below 0, and what did not fit is said
        let s = of(20_000);
        assert_eq!((s.cut(CutKind::OtherCut), s.net), (n(17_600), n(0)));
        let left = PayWarning::CutLeft { amount: n(2_500) };
        let expected = [PayWarning::CutsAboveLimit, PayWarning::NetZero, left];
        assert_eq!(s.warnings, expected);
    }

    #[test]
    fn a_final_settlement_takes_all_that_is_open() {
        let p = person(&[(Basic, 20_000)]);
        let mut m = month(30);
        m.last = true;
        m.extras = vec![extra(Gratuity, 5_000)];
        m.advances = vec![advance(1, 1_000, 8_000), advance(2, 0, 30_000)];
        let s = pay(&school(), &p, &m);
        assert_eq!(s.advances(), [(1, n(8_000)), (2, n(14_600))]);
        let left = PayWarning::AdvanceLeft { amount: n(15_400) };
        let expected = [PayWarning::CutsAboveLimit, PayWarning::NetZero, left];
        assert_eq!(s.warnings, expected);

        m.advances = vec![advance(1, 1_000, 3_000)];
        let s = pay(&school(), &p, &m);
        assert_eq!((s.net, s.warnings.len()), (n(19_600), 0));
    }

    #[test]
    fn gratuity_counts_whole_years() {
        let of = |wages, joined: &str, left: &str| {
            let day = |s: &str| s.parse::<NaiveDate>().unwrap();
            gratuity(&rules().gratuity, n(wages), day(joined), day(left))
        };
        // 26,000 * 15 / 26 = 15,000 a year
        assert_eq!(of(26_000, "2020-04-01", "2026-03-31"), n(90_000));
        assert_eq!(of(26_000, "2020-04-01", "2026-03-30"), n(90_000));
        // Six months are not more than six months
        assert_eq!(of(26_000, "2020-04-01", "2026-09-30"), n(90_000));
        assert_eq!(of(26_000, "2020-04-01", "2026-10-01"), n(105_000));
        assert_eq!(of(26_000, "2021-04-01", "2026-03-31"), n(75_000));
        assert_eq!(of(26_000, "2021-04-01", "2026-03-30"), n(0));
        assert_eq!(of(26_000, "2026-04-01", "2025-03-31"), n(0));
        // 57,692.31
        assert_eq!(of(20_000, "2021-04-01", "2026-03-31"), n(57_692));
        assert_eq!(of(500_000, "2000-04-01", "2026-03-31"), n(2_000_000));
    }

    #[test]
    fn leave_is_paid_by_the_thirtieth() {
        assert_eq!(leave_pay(n(30_000), d("12.5")), n(12_500));
        // 6,666.67
        assert_eq!(leave_pay(n(20_000), n(10)), n(6_667));
        assert_eq!(leave_pay(n(20_000), n(0)), n(0));
    }

    #[test]
    fn a_payslip_is_stored_with_numbers_and_read_back() {
        let mut m = month(31);
        m.days_employed = 16;
        m.unpaid_days = d("0.5");
        m.last = true;
        m.extras = vec![extra(Bonus, 700), extra(OtherCut, 99)];
        m.advances = vec![advance(7, 0, 90_000)];
        let s = pay(&school(), &person(&[(Basic, 20_000)]), &m);
        let json = serde_json::to_value(&s).unwrap();
        assert_eq!(json["days"]["paid"], 15.5);
        assert_eq!(json["employer"]["insurance"], 50.0);
        assert_eq!(json["earned"][0]["kind"], "BASIC");
        assert_eq!(json["earned"][1]["kind"], "BONUS");
        assert_eq!(json["cuts"][0]["kind"], "PF");
        assert_eq!(json["cuts"][2]["advance_id"], 7);
        assert_eq!(json["warnings"][2]["kind"], "ADVANCE_LEFT");
        assert!(json["warnings"][2]["amount"].is_f64());
        assert_eq!(serde_json::from_value::<Slip>(json).unwrap(), s);
    }

    #[test]
    fn many_payslips_keep_the_rules() {
        let mut rng = StdRng::seed_from_u64(2026);
        let kinds = [Basic, Da, Hra, Conveyance, Other];
        let extra_kinds = [
            Bonus, Overtime, Encashment, OtherAdd, Arrears, Gratuity, NoticeAdd, OtherCut,
            NoticeCut,
        ];
        // How often each rare thing was seen, so that the test cannot pass on nothing
        let (mut warned, mut zero, mut shortened, mut free) = (0, 0, 0, 0);
        for nr in 0..20_000 {
            let any = |rng: &mut StdRng, max: u64| -> Decimal {
                // Mostly whole rupees, sometimes paise
                let paise = if rng.random_ratio(1, 5) { 1 } else { 100 };
                Decimal::new((rng.random_range(0..=max * 100 / paise) * paise) as i64, 2)
            };
            let top = [3_000, 12_000, 60_000, 900_000][rng.random_range(0..4)];
            let mut p = person(&[]);
            for kind in kinds {
                if rng.random_bool(0.6) {
                    p.parts.push(Part {
                        name: String::new(),
                        kind,
                        monthly: any(&mut rng, top),
                    });
                }
            }
            p.pf = PersonPf {
                member: rng.random_bool(0.8),
                full_wage: rng.random(),
                pension: rng.random_bool(0.8),
            };
            p.esi_before = rng.random_bool(0.2);
            if rng.random_bool(0.2) {
                p.tax = Tax::Fixed(any(&mut rng, 20_000));
            }
            let school = School {
                pf: rng.random_bool(0.8),
                esi: rng.random_bool(0.8),
                pt: vec![PtRow {
                    from: n(0),
                    monthly: n(200),
                    february: Some(n(300)),
                }],
                welfare: rng.random_bool(0.5).then(|| Welfare {
                    percent: d("0.2"),
                    max: n(31),
                    employer_times: n(2),
                }),
            };
            let mut m = month(rng.random_range(28..=31));
            m.days_employed = rng.random_range(0..=m.days_in_month);
            m.unpaid_days = Decimal::new(rng.random_range(0..=20) * 5, 1);
            m.last = rng.random_bool(0.2);
            for _ in 0..rng.random_range(0..4) {
                let kind = extra_kinds[rng.random_range(0..extra_kinds.len())];
                m.extras.push(Extra {
                    amount: any(&mut rng, 30_000),
                    at_leaving: rng.random(),
                    ..extra(kind, 0)
                });
            }
            for id in 0..rng.random_range(0..3) {
                m.advances.push(Advance {
                    id,
                    wanted: any(&mut rng, 20_000),
                    left: any(&mut rng, 90_000),
                });
            }
            let months_left = rng.random_range(1..=12);
            let year = TaxYear {
                months_left,
                taxable_before: any(&mut rng, 2_000_000),
                tax_before: any(&mut rng, 100_000),
                expected_regular_months: months_left - 1,
            };
            let s = slip(&rules(), &school, &p, &m, &year);
            let case = format!("{nr}: {school:?} {p:?} {m:?} {year:?} {s:?}");

            let sum = |lines: &[Decimal]| -> Decimal { lines.iter().sum() };
            let earned: Vec<_> = s.earned.iter().map(|l| l.amount).collect();
            let cuts: Vec<_> = s.cuts.iter().map(|l| l.amount).collect();
            assert_eq!(sum(&earned), s.gross, "{case}");
            assert_eq!(sum(&cuts), s.cuts_total, "{case}");
            assert_eq!(s.net + s.cuts_total, s.gross, "{case}");
            assert!(s.net >= n(0) && s.taxable >= n(0), "{case}");
            assert!(earned.iter().all(|x| *x >= n(0)), "{case}");
            assert!(cuts.iter().all(|x| *x > n(0)), "{case}");
            assert!(n(0) <= s.wages && s.wages <= s.gross, "{case}");

            let e = &s.employer;
            let shares = [e.pf, e.pension, e.insurance, e.admin, e.esi, e.welfare];
            assert!(shares.iter().all(|x| *x >= n(0)), "{case}");
            // Employee and employer have the same rate
            assert_eq!(e.pension + e.pf, s.cut(CutKind::Pf), "{case}");
            assert!(e.esi >= s.cut(CutKind::Esi), "{case}");

            let above = s.warnings.contains(&PayWarning::CutsAboveLimit);
            assert_eq!(above, s.cuts_total * n(2) > s.wages, "{case}");
            assert_eq!(s.warnings.contains(&PayWarning::NetZero), s.net == n(0));

            // Every advance: no more than wanted, or than open, and none beside a warning
            let back = s.advances();
            for (id, amount) in &back {
                let a = m.advances.iter().find(|a| a.id == *id).unwrap();
                assert!(*amount <= a.left, "{case}");
                assert!(m.last || *amount <= a.wanted, "{case}");
            }
            assert!(m.last || !above || back.is_empty(), "{case}");
            let sum_back: Decimal = back.iter().map(|b| b.1).sum();
            let open: Decimal = m.advances.iter().map(|a| a.left).sum();
            if m.last && sum_back < open {
                let amount = open - sum_back;
                let left = PayWarning::AdvanceLeft { amount };
                assert!(s.net == n(0) && s.warnings.contains(&left), "{case}");
                shortened += 1;
            }
            warned += u32::from(above);
            zero += u32::from(s.net == n(0));
            free += u32::from(s.warnings.is_empty());

            let json = serde_json::to_string(&s).unwrap();
            assert_eq!(serde_json::from_str::<Slip>(&json).unwrap(), s, "{case}");
        }
        let seen = [warned, zero, shortened, free];
        assert!(seen.iter().all(|x| *x > 500), "{seen:?}");
    }
}
