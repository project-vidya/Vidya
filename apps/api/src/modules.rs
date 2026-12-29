//! The parts of the app a school can have or not have. The platform owner's plans and switches say
//! what a school has bought, its admin can hide some of that. Students, staff, classes, years,
//! logins, rights, the log and receiving messages are the base: no module, always there.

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
pub enum Module {
    /// Messages sent by the office, and the school calendar. Receiving messages is part of the base
    Notices,
    Attendance,
    Learning,
    Exams,
    Buses,
    Fees,
    Study,
}

impl Module {
    /// Plans can name a module before it is there, but no school has it until then.
    pub fn built(self) -> bool {
        matches!(
            self,
            Module::Notices | Module::Attendance | Module::Learning | Module::Buses
        )
    }
}

/// The module of a route, given to it in `lib.rs`. A route without one belongs to the base.
#[derive(Clone, Copy)]
pub struct InModule {
    pub module: Module,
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

    pub fn by_plan(&self, module: Module) -> bool {
        let plan = self.bought.as_ref();
        plan.is_some_and(|b| b.includes_all || b.of_plan.contains(&module))
    }

    /// What the owner has set for this school, unless it has ended.
    pub fn switch(&self, module: Module) -> Option<&school_features::Model> {
        let mut all = self.bought.iter().flat_map(|b| &b.switches);
        all.find(|s| s.feature == module && s.ends_on.is_none_or(|day| day >= today_in_india()))
    }

    /// Without a subscription there is neither a switch nor a plan, so nothing is bought.
    fn paid(&self, module: Module) -> bool {
        let switch = self.switch(module).map(|s| s.is_enabled);
        switch.unwrap_or_else(|| self.by_plan(module))
    }

    /// The school can use it, or could if it had not hidden it.
    pub fn has(&self, module: Module) -> bool {
        module.built() && self.paid(module)
    }

    pub fn hidden(&self, module: Module) -> bool {
        self.hidden.contains(&module)
    }

    pub fn on(&self, module: Module) -> bool {
        self.has(module) && !self.hidden(module)
    }

    pub fn list(&self) -> Vec<Module> {
        Module::iter().filter(|m| self.on(*m)).collect()
    }

    /// Bought, but not built yet.
    pub fn soon(&self) -> Vec<Module> {
        let soon = |m: &Module| !m.built() && self.paid(*m) && !self.hidden(*m);
        Module::iter().filter(soon).collect()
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
        Module::Buses => {
            let trip = bus_trips::Entity::find().limit(1);
            db.one(trip).await?.is_some()
        }
        Module::Attendance => {
            let save = attendance_syncs::Entity::find().limit(1);
            db.one(save).await?.is_some()
        }
        Module::Learning => {
            let lesson = timetable_entries::Entity::find().limit(1);
            let homework = homework::Entity::find()
                .filter(homework::Column::DeletedAt.is_null())
                .limit(1);
            db.one(lesson).await?.is_some() || db.one(homework).await?.is_some()
        }
        // Not built
        Module::Exams | Module::Fees | Module::Study => false,
    })
}

/// Refuses a route whose module is off. True: it is off, and this route may only look back.
pub async fn check(db: &SchoolDb, route: InModule) -> Res<bool> {
    if Modules::load(db).await?.on(route.module) {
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
    pub on: bool,
    /// The school has it and does not want to see it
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
    /// What the school has, and what it had and can still look at
    pub modules: Vec<MyModule>,
}

/// The plan of the school and its modules
#[utoipa::path(get, path = "/plan", tag = "plan", responses((status = 200, body = MyPlan)))]
pub async fn get_plan(a: Auth) -> Res<Json<MyPlan>> {
    let all = Modules::load(&a.db).await?;
    let mut modules = vec![];
    for module in Module::iter().filter(|m| m.built()) {
        let (has, old_data) = (all.has(module), old_data(&a.db, module).await?);
        if !has && !old_data {
            continue;
        }
        // The end of a switch says nothing when the plan has the module too
        let given = all
            .switch(module)
            .filter(|s| s.is_enabled && !all.by_plan(module));
        modules.push(MyModule {
            module,
            on: all.on(module),
            hidden: has && all.hidden(module),
            ends_on: given.and_then(|s| s.ends_on),
            old_data,
        });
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

/// Hide a module the school does not want, or show it again. 404 for one it does not have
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
    if all.hidden(module) == b.hidden {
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
