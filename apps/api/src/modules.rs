//! The parts of the app a school can have or not have, in groups such as LMS or Transport. The
//! platform owner's plans and switches say what a school has bought, a whole group or single parts,
//! and its admin can hide some of that. Students, staff, classes, years, logins, rights, the log and
//! receiving messages are the base: no module, always there.

use crate::{
    auth::Auth,
    db::{Bought, SchoolDb},
    error::*,
    models::*,
    rights::locked_admins,
    superadmin::today_in_india,
};
use axum::{Json, extract::Path, http::StatusCode};
use chrono::NaiveDate;
use sea_orm::{prelude::StringLen, *};
use serde::{Deserialize, Serialize};
use serde_json::json;
use utoipa::ToSchema;

#[derive(
    Clone,
    Copy,
    Debug,
    PartialEq,
    Eq,
    PartialOrd,
    Ord,
    Hash,
    EnumIter,
    DeriveActiveEnum,
    Serialize,
    Deserialize,
    ToSchema,
)]
#[sea_orm(
    rs_type = "String",
    db_type = "String(StringLen::N(40))",
    rename_all = "SCREAMING_SNAKE_CASE"
)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
/// Groups, and behind each its parts, in the order of the pages. Only a part has routes. Plans, the
/// switches of a school and what it hides can name both.
pub enum Module {
    /// In every plan
    Everyday,
    Attendance,
    /// Messages sent by the office. Receiving messages is part of the base
    Notices,
    /// The school calendar with holidays
    Calendar,
    /// Photos of the events of the calendar
    Events,
    Lms,
    Timetable,
    Assignments,
    /// Gradebook and report cards, always together
    Exams,
    Library,
    /// The platform's own content
    /// The syllabus of each class: chapters for each subject and exam
    Study,
    Transport,
    /// Trips and the live bus
    Buses,
    /// Stops, and the message that the bus is near
    BusStops,
    /// Where families and the school meet outside the class
    Support,
    /// Parents write to the school and read its answer
    Requests,
    /// Bonafide, character and transfer certificates
    Certificates,
    /// Parent-teacher meetings
    Ptm,
    Fees,
    FeeRecords,
    FeeReceipts,
    OnlinePayment,
    Admissions,
    /// Families who ask about a place, and where each stands
    Enquiries,
    /// The admission form of a family who wants the place
    AdmissionForms,
    /// An applicant becomes a student
    Enrolment,
    Staff,
    StaffAttendance,
    StaffLeave,
    Payroll,
}

impl Module {
    /// The group of a part. A group itself has none.
    pub fn group(self) -> Option<Module> {
        use Module::*;
        match self {
            Everyday | Lms | Transport | Support | Fees | Admissions | Staff => None,
            Attendance | Notices | Calendar | Events => Some(Everyday),
            Timetable | Assignments | Exams | Library | Study => Some(Lms),
            Buses | BusStops => Some(Transport),
            Requests | Certificates | Ptm => Some(Support),
            FeeRecords | FeeReceipts | OnlinePayment => Some(Fees),
            Enquiries | AdmissionForms | Enrolment => Some(Admissions),
            StaffAttendance | StaffLeave | Payroll => Some(Staff),
        }
    }

    pub fn is_group(self) -> bool {
        self.group().is_none()
    }

    pub fn groups() -> impl Iterator<Item = Module> {
        Module::iter().filter(|m| m.is_group())
    }

    /// Every part, of all groups.
    pub fn parts() -> impl Iterator<Item = Module> {
        Module::iter().filter(|m| !m.is_group())
    }

    /// The parts of this group. Of a part: none.
    pub fn members(self) -> impl Iterator<Item = Module> {
        Module::iter().filter(move |m| m.group() == Some(self))
    }

    /// Itself, then its group: what is said about the part goes before what is said about the group.
    fn levels(self) -> impl Iterator<Item = Module> {
        std::iter::once(self).chain(self.group())
    }

    /// In every plan, so no plan names it.
    pub fn in_every_plan(self) -> bool {
        self.levels().any(|m| m == Module::Everyday)
    }

    /// Plans can name a module before it is there, but no school has it until then. A group is there
    /// with its first part.
    pub fn built(self) -> bool {
        use Module::*;
        match self.is_group() {
            true => self.members().any(Module::built),
            false => matches!(
                self,
                Attendance
                    | Notices
                    | Calendar
                    | Events
                    | Timetable
                    | Assignments
                    | Exams
                    | Library
                    | Buses
                    | BusStops
                    | Requests
                    | Certificates
                    | Ptm
                    | Study
                    | StaffAttendance
                    | StaffLeave
                    | Payroll
                    | FeeRecords
                    | FeeReceipts
                    | Enquiries
                    | AdmissionForms
                    | Enrolment
            ),
        }
    }
}

/// The module of a route, given to it in `lib.rs`. A route without one belongs to the base.
#[derive(Clone, Copy)]
pub struct InModule {
    pub module: Module,
    /// It uses another part too, and does nothing without it
    pub also: Option<Module>,
    /// The route only shows, so it also answers when the module went off and left something behind.
    pub look_back: bool,
}

// ── What a school has now ───────────────────────────────────────────────────

/// The one calculation of what a school has: for routes, uploads, and every page that shows it.
pub struct Modules {
    bought: Option<Bought>,
    hidden: Vec<Module>,
}

impl Modules {
    pub async fn load(db: &SchoolDb) -> Res<Self> {
        use school_hidden_features::{Column as H, Entity as E};
        // Only names this version knows: another one would fail, and lock everybody out
        let hidden = E::find().filter(H::Feature.is_in(Module::iter()));
        Ok(Self {
            bought: db.bought().await?,
            hidden: db.all(hidden).await?.iter().map(|h| h.feature).collect(),
        })
    }

    /// The plan and its student limit. Nothing when the school has no subscription.
    pub fn plan(&self) -> Option<&Bought> {
        self.bought.as_ref()
    }

    /// The plan names it or its group. Of a group: the plan has all of it, also parts added later.
    pub fn by_plan(&self, module: Module) -> bool {
        self.bought.as_ref().is_some_and(|b| {
            let named = module.levels().any(|m| b.of_plan.contains(&m));
            b.includes_all || module.in_every_plan() || named
        })
    }

    /// What the owner has set for this school under exactly this name, unless it has ended.
    pub fn switch(&self, module: Module) -> Option<&school_features::Model> {
        self.switch_on(module, today_in_india())
    }

    fn switch_on(&self, module: Module, day: NaiveDate) -> Option<&school_features::Model> {
        let mut all = self.bought.iter().flat_map(|b| &b.switches);
        all.find(|s| s.feature == module && s.ends_on.is_none_or(|end| end >= day))
    }

    /// The switch that decides about a part: its own, or else that of its group.
    fn deciding(&self, part: Module, day: NaiveDate) -> Option<&school_features::Model> {
        part.levels().find_map(|m| self.switch_on(m, day))
    }

    /// Without a subscription there is neither a switch nor a plan, so nothing is bought.
    fn paid_on(&self, part: Module, day: NaiveDate) -> bool {
        let switch = self.deciding(part, day).map(|s| s.is_enabled);
        switch.unwrap_or_else(|| self.by_plan(part))
    }

    fn paid(&self, part: Module) -> bool {
        self.paid_on(part, today_in_india())
    }

    /// The last day of a part the school has now. Nothing when no end is known: another switch or
    /// the plan may go on after a switch has ended.
    fn last_day(&self, part: Module) -> Option<NaiveDate> {
        let mut day = today_in_india();
        // Each round leaves one switch behind, and there are two at most
        loop {
            let end = self.deciding(part, day)?.ends_on?;
            day = end.succ_opt()?;
            if !self.paid_on(part, day) {
                return Some(end);
            }
        }
    }

    /// The school can use it, or could if it had not hidden it. Of a group: at least one part.
    pub fn has(&self, module: Module) -> bool {
        match module.is_group() {
            true => module.members().any(|part| self.has(part)),
            false => module.built() && self.paid(module),
        }
    }

    /// Hidden under exactly this name.
    fn hides(&self, module: Module) -> bool {
        self.hidden.contains(&module)
    }

    /// Hidden itself, or with its group.
    pub fn hidden(&self, module: Module) -> bool {
        module.levels().any(|m| self.hides(m))
    }

    /// Of a group: at least one part is on.
    pub fn on(&self, module: Module) -> bool {
        match module.is_group() {
            true => module.members().any(|part| self.on(part)),
            false => self.has(module) && !self.hidden(module),
        }
    }

    /// The parts that are on. Groups are not named: nothing is opened by them.
    pub fn list(&self) -> Vec<Module> {
        Module::parts().filter(|m| self.on(*m)).collect()
    }

    /// The parts that are bought, but not built yet.
    pub fn soon(&self) -> Vec<Module> {
        let soon = |m: &Module| !m.built() && self.paid(*m) && !self.hidden(*m);
        Module::parts().filter(soon).collect()
    }
}

impl Modules {
    /// A line on the page of the school admin.
    fn mine(&self, module: Module, old_data: bool) -> MyModule {
        let has = self.has(module);
        let ends = has && !module.is_group();
        MyModule {
            module,
            group: module.group(),
            has,
            on: self.on(module),
            hidden: has && self.hides(module),
            ends_on: ends.then(|| self.last_day(module)).flatten(),
            old_data,
        }
    }
}

/// Is there something to look at from the time a module was on.
async fn old_data(db: &SchoolDb, module: Module) -> Res<bool> {
    Ok(match module {
        Module::Notices => {
            let sent = notifications::Entity::find()
                .filter(notifications::Column::Kind.eq("manual"))
                .limit(1);
            db.one(sent).await?.is_some()
        }
        Module::Events => {
            let photo = event_photos::Entity::find().limit(1);
            db.one(photo).await?.is_some()
        }
        Module::Buses => {
            let trip = bus_trips::Entity::find().limit(1);
            db.one(trip).await?.is_some()
        }
        Module::Attendance => {
            let save = attendance_syncs::Entity::find().limit(1);
            let leave = leave_requests::Entity::find().limit(1);
            db.one(save).await?.is_some() || db.one(leave).await?.is_some()
        }
        Module::Timetable => {
            let lesson = timetable_entries::Entity::find().limit(1);
            db.one(lesson).await?.is_some()
        }
        Module::Assignments => {
            let homework = homework::Entity::find()
                .filter(homework::Column::DeletedAt.is_null())
                .limit(1);
            db.one(homework).await?.is_some()
        }
        Module::StaffAttendance => {
            let save = staff_attendance_saves::Entity::find().limit(1);
            db.one(save).await?.is_some()
        }
        Module::StaffLeave => {
            let leave = staff_leaves::Entity::find().limit(1);
            db.one(leave).await?.is_some()
        }
        Module::Payroll => {
            let run = payroll_runs::Entity::find().limit(1);
            db.one(run).await?.is_some()
        }
        Module::Requests => {
            let written = complaints::Entity::find().limit(1);
            db.one(written).await?.is_some()
        }
        Module::Certificates => {
            let asked = certificate_requests::Entity::find().limit(1);
            db.one(asked).await?.is_some()
        }
        Module::Ptm => {
            let set = ptm_events::Entity::find().limit(1);
            db.one(set).await?.is_some()
        }
        Module::Study => {
            let chapter = syllabus_chapters::Entity::find().limit(1);
            db.one(chapter).await?.is_some()
        }
        Module::FeeRecords => {
            let due = student_fees::Entity::find().limit(1);
            db.one(due).await?.is_some()
        }
        Module::Enquiries => {
            let asked = admission_enquiries::Entity::find().limit(1);
            db.one(asked).await?.is_some()
        }
        // Groups, parts that are not built, and those with nothing to look back at
        _ => false,
    })
}

/// Refuses a route whose module is off. True: it is off, and this route may only look back.
pub async fn check(db: &SchoolDb, route: InModule) -> Res<bool> {
    let modules = Modules::load(db).await?;
    if modules.on(route.module) && route.also.is_none_or(|also| modules.on(also)) {
        return Ok(false);
    }
    match route.look_back && old_data(db, route.module).await? {
        true => Ok(true),
        false => Err(err(StatusCode::FORBIDDEN, "module_off")),
    }
}

pub async fn active_students(db: &SchoolDb) -> Res<u64> {
    let active = students::Entity::find().filter(students::Column::Status.eq("ACTIVE"));
    Ok(db.count(active).await?)
}

// ── The page of the school admin ────────────────────────────────────────────

#[derive(Serialize, ToSchema)]
pub struct MyModule {
    pub module: Module,
    /// The group of a part. Empty for a group, which stands before its parts
    pub group: Option<Module>,
    /// The school has it now, hidden or not. Of a group: at least one part
    pub has: bool,
    pub on: bool,
    /// The school has it and does not want to see it. A part can be off because its group is hidden
    pub hidden: bool,
    /// The last day the school has it, when it was given for some time
    pub ends_on: Option<NaiveDate>,
    /// There is something to look at, also while it is off
    pub old_data: bool,
}

#[derive(Serialize, ToSchema)]
pub struct MyPlan {
    /// Empty when the school is on no plan
    pub plan: Option<String>,
    /// Empty: no limit. Nobody is refused above it
    pub student_limit: Option<u32>,
    /// Without those who have left
    pub students: u64,
    /// What the school has, and what it had and can still look at. Each group with its parts
    pub modules: Vec<MyModule>,
}

/// The plan of the school and its modules
#[utoipa::path(get, path = "/plan", tag = "plan", responses((status = 200, body = MyPlan)))]
pub async fn get_plan(a: Auth) -> Res<Json<MyPlan>> {
    let all = Modules::load(&a.db).await?;
    let mut modules = vec![];
    for group in Module::groups() {
        let mut parts = vec![];
        for module in group.members().filter(|m| m.built()) {
            let (has, old_data) = (all.has(module), old_data(&a.db, module).await?);
            if has || old_data {
                parts.push(all.mine(module, old_data));
            }
        }
        if !parts.is_empty() {
            modules.push(all.mine(group, false));
            modules.append(&mut parts);
        }
    }
    let plan = all.plan();
    Ok(Json(MyPlan {
        plan: plan.map(|p| p.plan.clone()),
        student_limit: plan.and_then(|p| p.student_limit),
        students: active_students(&a.db).await?,
        modules,
    }))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct HideModule {
    hidden: bool,
}

/// Hide a part or a whole group the school does not want, or show it again. 404 for one it does not have
#[utoipa::path(put, path = "/plan/modules/{module}", tag = "plan", params(("module" = Module, Path)),
    responses((status = 204), (status = 404, body = ApiError)))]
pub async fn hide_module(
    a: Auth,
    Path(module): Path<Module>,
    Json(b): Json<HideModule>,
) -> Res<StatusCode> {
    use school_hidden_features::{ActiveModel, Column as H, Entity as E};
    // Two admins at the same time take turns
    locked_admins(&a.db).await?;
    let all = Modules::load(&a.db).await?;
    if !all.has(module) {
        return Err(NOT_FOUND);
    }
    // Twice is no mistake
    if all.hides(module) == b.hidden {
        return Ok(StatusCode::NO_CONTENT);
    }
    if b.hidden {
        let row = ActiveModel {
            feature: Set(module),
            hidden_by: Set(a.user.id),
            ..Default::default()
        };
        a.db.insert(row).await?;
    } else {
        let q = E::delete_many().filter(H::Feature.eq(module));
        a.db.delete(q).await?;
    }
    let data = |hidden: bool| Some(json!({ "module": module, "hidden": hidden }));
    a.db.audit(
        &a.actor,
        "module_hidden_or_shown",
        "module",
        None,
        data(!b.hidden),
        data(b.hidden),
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
