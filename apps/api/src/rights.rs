//! What a person may do. A route names a permission, a role is a set of permissions, and the school
//! admin can change that set, or give one person more or less.

use crate::{
    auth::Auth,
    db::{Page, SchoolDb},
    error::*,
    models::*,
    modules::Module,
    people::PageQuery,
    staff::roles_now,
    superadmin::today_in_india,
};
use axum::{
    Json,
    extract::{Path, Query},
    http::StatusCode,
};
use chrono::NaiveDate;
use sea_orm::{prelude::StringLen, *};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{BTreeMap, HashMap, HashSet};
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
pub enum Permission {
    SeeStudents,
    SeeParentPhones,
    /// Address, blood group and government numbers of students
    SeePrivateDetails,
    ChangeStudents,
    SeeStaff,
    ChangeStaff,
    ManageLogins,
    /// Which parent's login shows which child
    LinkParents,
    /// The codes students log in with
    StudentCodes,
    /// Who was present, on which day
    SeeAttendance,
    MarkAttendance,
    /// Also days that are over, or marked by somebody else, with a reason
    CorrectAttendance,
    /// Which students ask for leave, and why. Parents and students see their own without it
    SeeStudentLeave,
    /// Approve and refuse it. The office, with the whole school, also enters and cancels it
    DecideStudentLeave,
    /// Of everybody who works here. Everybody sees the own days without it
    SeeStaffAttendance,
    MarkStaffAttendance,
    /// Who of the staff asks for leave, why, and how many days are left. Everybody sees the own
    /// without it
    SeeStaffLeave,
    /// Also enter leave for somebody, and set the kinds of leave
    DecideStaffLeave,
    /// What everybody earns. Everybody sees the own payslips without it
    SeeSalaries,
    /// Enter salaries, bonuses and advances, check a month, and note who was paid
    PreparePayroll,
    /// Approve a month that was checked, and take that back
    ApprovePayroll,
    /// Assignments of a section in every subject, and who has done them
    SeeHomework,
    /// Set, change, take back and check. A teacher only for the own subjects
    SetHomework,
    /// Term exam marks of a section in every subject, and which sheets are missing
    SeeMarks,
    /// Of the own subjects in a section: a class teacher in every subject. Also hand a sheet in
    EnterMarks,
    /// Lock a sheet that was handed in, or give it back to its teacher
    LockMarks,
    /// A mark in a locked sheet or an earlier year, with a reason that the log keeps
    CorrectMarks,
    /// Gradebooks of the classes: exams, subjects, highest marks, grade scales and the date sheet
    ManageExams,
    /// The class teacher's remark on the report cards of a section
    WriteRemarks,
    /// Look at the report cards of a class before they go out, publish them, and publish a corrected one
    PublishReportCards,
    /// What each student has to pay, what was paid, and the receipts
    SeeFees,
    /// Take payments at the fee desk with a receipt, and remind parents
    CollectFees,
    /// Fees of each class, making the dues, concessions, and reversing a payment
    ManageFees,
    /// The copy catalog and circulation history
    SeeLibrary,
    /// Add or edit copies, and issue or return them
    ManageLibrary,
    /// What parents wrote to the school, the answers and the notes of the office
    SeeRequests,
    /// Answer parents, write a note that stays in the office, and close a request
    AnswerRequests,
    /// Bonafide and character certificates, and the transfer certificate, with which a student leaves
    IssueCertificates,
    /// The chapters of each subject for each exam of a class. Staff of the class and families read it without
    ChangeSyllabus,
    /// PTMs of the classes and the times parents booked. Families see their own without it
    SeePtm,
    /// Set up a PTM and cancel it: with the whole school the day for everybody and how PTM works, a class
    /// teacher one for the own section while each class teacher sets their own
    SetupPtm,
    /// Admission enquiries, from the first call to the form. Admitting a child needs `ChangeStudents` too,
    /// which `admissions.rs` asks for
    ManageAdmissions,
    /// Holidays, events, and the weekly days off
    ChangeCalendar,
    /// Add, order and remove the photos of events. Who sees them follows the calendar
    ChangeEvents,
    /// Of every section and every teacher. A teacher sees the own week without it
    SeeTimetable,
    /// Also the times of the periods
    ChangeTimetable,
    SeeSchool,
    ChangeClasses,
    ManageYear,
    SendNotifications,
    SeeBuses,
    ChangeBuses,
    SeeLog,
    /// Only given by name. It never changes what somebody can read.
    OpenAs,
    ChangePermissions,
}
use Permission::*;

/// How far a right goes. Ordered: a later one includes the earlier ones.
#[derive(
    Clone,
    Copy,
    Debug,
    PartialEq,
    Eq,
    PartialOrd,
    Ord,
    EnumIter,
    DeriveActiveEnum,
    Serialize,
    Deserialize,
    ToSchema,
)]
#[sea_orm(
    rs_type = "String",
    db_type = "String(StringLen::N(20))",
    rename_all = "SCREAMING_SNAKE_CASE"
)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Reach {
    None,
    /// The sections where this person is class teacher
    Class,
    /// Every section they teach
    Taught,
    School,
}

impl Permission {
    /// Can be given for some sections only. All others are for the whole school or not at all.
    fn by_section(self) -> bool {
        matches!(
            self,
            SeeStudents
                | SeeParentPhones
                | SeePrivateDetails
                | StudentCodes
                | SeeAttendance
                | MarkAttendance
                | SeeStudentLeave
                | DecideStudentLeave
                | SeeHomework
                | SetHomework
                | SeeMarks
                | EnterMarks
                | LockMarks
                | WriteRemarks
                | SeePtm
                | SetupPtm
        )
    }

    /// Rights without which this one does nothing, each for the whole school. Deciding about student
    /// leave needs seeing it too, but for the same sections and not the whole school, so
    /// `student_leave.rs` asks for both.
    fn needs(self) -> &'static [Permission] {
        match self {
            // The form writes every field back, so one that was not seen would be wiped. Adding a
            // student shows the code, and so does putting one into the own section, which also shows
            // its attendance and how it does its homework
            ChangeStudents => &[
                SeeStudents,
                SeeParentPhones,
                SeePrivateDetails,
                StudentCodes,
                SeeAttendance,
                SeeStudentLeave,
                SeeHomework,
                SeeMarks,
            ],
            ChangeStaff => &[SeeStaff],
            // Whoever can give a new password can also read what that login shows: a class teacher's
            // shows the codes too, marks attendance and sets homework, and everybody's the own days,
            // leave and payslips
            ManageLogins => &[
                SeeStudents,
                SeeParentPhones,
                SeePrivateDetails,
                SeeStaff,
                StudentCodes,
                SeeAttendance,
                MarkAttendance,
                SeeStudentLeave,
                DecideStudentLeave,
                SeeHomework,
                SetHomework,
                SeeMarks,
                EnterMarks,
                LockMarks,
                WriteRemarks,
                SeeStaffAttendance,
                SeeStaffLeave,
                SeeSalaries,
                SeeFees,
                SeeRequests,
                SeePtm,
                SeeLibrary,
            ],
            // Whoever adds a parent gets the first password, and so sees what a parent sees, also the
            // attendance, homework, fees, library loans and what the parent wrote to the school. The
            // search also finds people who work here
            LinkParents => &[
                SeeStudents,
                SeeParentPhones,
                SeePrivateDetails,
                SeeStaff,
                SeeAttendance,
                SeeStudentLeave,
                SeeHomework,
                SeeFees,
                SeeRequests,
                SeePtm,
                SeeLibrary,
            ],
            // Naming a teacher gives that teacher rights for the section
            ChangeClasses => &[
                SeeSchool,
                SeeStudents,
                SeeParentPhones,
                SeePrivateDetails,
                SeeStaff,
                StudentCodes,
                SeeAttendance,
                MarkAttendance,
                SeeStudentLeave,
                DecideStudentLeave,
                SeeHomework,
                SetHomework,
                SeeMarks,
                EnterMarks,
                LockMarks,
                WriteRemarks,
                SeePtm,
                SetupPtm,
            ],
            // Moving a student into the own section would show the rest
            ManageYear => &[
                SeeSchool,
                SeeStudents,
                SeeParentPhones,
                SeePrivateDetails,
                StudentCodes,
                SeeAttendance,
                SeeStudentLeave,
                SeeHomework,
                SeeMarks,
            ],
            // A correction is a register that is seen and saved
            CorrectAttendance => &[SeeStudents, SeeAttendance, MarkAttendance],
            MarkStaffAttendance => &[SeeStaffAttendance, SeeStaff],
            DecideStaffLeave => &[SeeStaffLeave, SeeStaff],
            PreparePayroll | ApprovePayroll => &[SeeSalaries, SeeStaff],
            // Subjects and teachers are chosen from a list
            ChangeTimetable => &[SeeTimetable, SeeSchool, SeeStaff],
            ChangeBuses => &[SeeBuses, SeeStaff],
            // A correction is a sheet that is seen. Exams are set up for classes and subjects from a list
            CorrectMarks => &[SeeMarks, SeeStudents],
            ManageExams => &[SeeSchool, SeeMarks],
            // A preview shows every mark of the class
            PublishReportCards => &[SeeSchool, SeeMarks],
            // An answer is written to what was read
            AnswerRequests => &[SeeRequests],
            // A certificate prints the details of the student. The TC, which ends the student's place,
            // needs `ChangeStudents` too, which `certificates.rs` asks for
            IssueCertificates => &[SeeStudents, SeePrivateDetails, SeeSchool],
            ManageLibrary => &[SeeLibrary],
            // Classes, subjects and exams are chosen from a list
            ChangeSyllabus => &[SeeSchool],
            // An enquiry is for a class chosen from a list
            ManageAdmissions => &[SeeSchool],
            // A payment is taken for a student found in a list
            CollectFees => &[SeeFees, SeeStudents],
            // Fees are set for the classes of a year, concessions for a student
            ManageFees => &[SeeFees, SeeSchool, SeeStudents],
            _ => &[],
        }
    }

    /// Without this module the right opens nothing new.
    fn module(self) -> Option<Module> {
        match self {
            SendNotifications => Some(Module::Notices),
            ChangeCalendar => Some(Module::Calendar),
            ChangeEvents => Some(Module::Events),
            SeeBuses | ChangeBuses => Some(Module::Buses),
            SeeAttendance | MarkAttendance | CorrectAttendance => Some(Module::Attendance),
            SeeStudentLeave | DecideStudentLeave => Some(Module::Attendance),
            SeeStaffAttendance | MarkStaffAttendance => Some(Module::StaffAttendance),
            SeeStaffLeave | DecideStaffLeave => Some(Module::StaffLeave),
            SeeSalaries | PreparePayroll | ApprovePayroll => Some(Module::Payroll),
            SeeTimetable | ChangeTimetable => Some(Module::Timetable),
            SeeHomework | SetHomework => Some(Module::Assignments),
            SeeMarks | EnterMarks | LockMarks | CorrectMarks | ManageExams => Some(Module::Exams),
            WriteRemarks | PublishReportCards => Some(Module::Exams),
            SeeRequests | AnswerRequests => Some(Module::Requests),
            IssueCertificates => Some(Module::Certificates),
            ChangeSyllabus => Some(Module::Study),
            SeePtm | SetupPtm => Some(Module::Ptm),
            ManageAdmissions => Some(Module::Enquiries),
            SeeFees | CollectFees | ManageFees => Some(Module::FeeRecords),
            SeeLibrary | ManageLibrary => Some(Module::Library),
            _ => None,
        }
    }

    /// Belongs to the school admin only, whatever is stored.
    fn admin_only(self) -> bool {
        self == ChangePermissions
    }

    fn takes(self, reach: Reach) -> bool {
        self.by_section() || matches!(reach, Reach::None | Reach::School)
    }
}

/// What a role may do until the school changes it.
fn start(role: Role, permission: Permission) -> Reach {
    match (role, permission) {
        (Role::SchoolAdmin, _) => Reach::School,
        (
            Role::Principal,
            SeeLog | SeeAttendance | SeeStudentLeave | SeeHomework | SeeTimetable | SeeStaffLeave
            | SeeMarks | LockMarks | PublishReportCards | SeeFees | SeeRequests | AnswerRequests
            | SeeLibrary | ManageLibrary | ChangeSyllabus | SeePtm | SetupPtm | ManageAdmissions
            | ChangeEvents,
        ) => Reach::School,
        (
            Role::Principal | Role::Accountant,
            SeeStudents | SeeParentPhones | SeePrivateDetails | SeeStaff | SeeSchool | SeeBuses
            | SeeStaffAttendance,
        ) => Reach::School,
        (Role::Accountant, SeeSalaries | PreparePayroll) => Reach::School,
        (Role::Accountant, SeeFees | CollectFees | ManageFees) => Reach::School,
        (Role::Teacher, SeeStudents | SeeHomework | SetHomework | SeeMarks | EnterMarks) => {
            Reach::Taught
        }
        (
            Role::Teacher,
            SeeParentPhones | StudentCodes | SeeAttendance | MarkAttendance | SeeStudentLeave
            | DecideStudentLeave | LockMarks | WriteRemarks | SeePtm | SetupPtm,
        ) => Reach::Class,
        _ => Reach::None,
    }
}

// ── What somebody has now ───────────────────────────────────────────────────

/// The rights of one person as they are now. Rights they do not have are left out.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Rights(BTreeMap<Permission, Reach>);

impl Rights {
    pub fn reach(&self, permission: Permission) -> Reach {
        self.0.get(&permission).copied().unwrap_or(Reach::None)
    }

    pub fn has(&self, permission: Permission) -> bool {
        self.reach(permission) > Reach::None
    }

    /// Everything the other one has, at least as far.
    pub fn covers(&self, other: &Rights) -> bool {
        other.0.iter().all(|(p, reach)| self.reach(*p) >= *reach)
    }

    pub fn list(&self) -> Vec<Right> {
        let all = self.0.iter();
        all.map(|(&permission, &reach)| Right { permission, reach })
            .collect()
    }
}

/// What a school has changed: for its roles, and for the people asked about.
#[derive(Default)]
pub struct Changes {
    roles: HashMap<(Role, Permission), Reach>,
    own: HashMap<(u64, Permission), OwnRight>,
}

impl Changes {
    pub async fn load(db: &SchoolDb, user_ids: &[u64]) -> Res<Self> {
        use access_role_permissions::Column as P;
        #[derive(FromQueryResult)]
        struct OfRole {
            role: Role,
            permission: Permission,
            reach: Reach,
        }
        let access_role: RelationDef =
            access_role_permissions::Entity::belongs_to(access_roles::Entity)
                .from((P::SchoolId, P::AccessRoleId))
                .to((access_roles::Column::SchoolId, access_roles::Column::Id))
                .into();
        // Only names this version knows: another one would fail, and lock everybody out
        let q = access_role_permissions::Entity::find()
            .filter(P::Permission.is_in(Permission::iter()))
            .join(JoinType::InnerJoin, access_role)
            .filter(access_roles::Column::Role.is_not_null())
            .select_only()
            .column(access_roles::Column::Role)
            .columns([P::Permission, P::Reach]);
        let roles = db.rows::<_, OfRole>(q).await?.into_iter();
        let mut own = HashMap::new();
        for part in user_ids.chunks(1000) {
            let q = user_permissions::Entity::find()
                .filter(user_permissions::Column::UserId.is_in(part.to_vec()))
                .filter(user_permissions::Column::Permission.is_in(Permission::iter()));
            own.extend(db.all(q).await?.into_iter().map(|r| {
                let right = OwnRight {
                    reach: r.reach,
                    ends_on: r.ends_on,
                };
                ((r.user_id, r.permission), right)
            }));
        }
        Ok(Self {
            roles: roles.map(|r| ((r.role, r.permission), r.reach)).collect(),
            own,
        })
    }

    fn of_role(&self, role: Role, permission: Permission) -> Reach {
        if role == Role::SchoolAdmin || permission.admin_only() || permission == OpenAs {
            return start(role, permission);
        }
        let changed = self.roles.get(&(role, permission)).copied();
        changed.unwrap_or(start(role, permission))
    }

    /// The highest of these roles.
    fn of_roles(&self, roles: &[Role], permission: Permission) -> Reach {
        let all = roles.iter().map(|r| self.of_role(*r, permission));
        all.max().unwrap_or(Reach::None)
    }

    /// What was set for this one person, unless it has ended.
    fn own(&self, user_id: u64, permission: Permission) -> Option<OwnRight> {
        let own = self.own.get(&(user_id, permission)).copied();
        own.filter(|o| o.ends_on.is_none_or(|day| day >= today_in_india()))
    }

    /// `own`, where it counts: nothing set for a person changes an admin or an admin's right.
    fn own_reach(&self, user_id: Option<u64>, roles: &[Role], p: Permission) -> Option<Reach> {
        if roles.contains(&Role::SchoolAdmin) || p.admin_only() {
            return None;
        }
        Some(self.own(user_id?, p)?.reach)
    }

    /// The one calculation of what a person with these roles may do. `user_id` must have been
    /// loaded; without one it says what the roles alone give.
    pub fn rights(&self, user_id: Option<u64>, roles: &[Role]) -> Rights {
        // A parent or student never has a right here, whatever is stored
        if !roles.iter().any(|r| STAFF.contains(r)) {
            return Rights::default();
        }
        let set = |p: Permission| {
            let own = self.own_reach(user_id, roles, p);
            own.unwrap_or_else(|| self.of_roles(roles, p))
        };
        let works = |p: &Permission| p.needs().iter().all(|n| set(*n) == Reach::School);
        let having = Permission::iter().filter(works).map(|p| (p, set(p)));
        Rights(having.filter(|(_, reach)| *reach > Reach::None).collect())
    }

    /// The most this person can have without anybody giving them more: less than the role can end
    /// by itself, and a right that does nothing works as soon as the needed one is there.
    pub fn most(&self, user_id: Option<u64>, roles: &[Role]) -> Rights {
        if !roles.iter().any(|r| STAFF.contains(r)) {
            return Rights::default();
        }
        let most = Permission::iter().map(|p| {
            let own = self.own_reach(user_id, roles, p).unwrap_or(Reach::None);
            (p, std::cmp::max(own, self.of_roles(roles, p)))
        });
        Rights(most.filter(|(_, reach)| *reach > Reach::None).collect())
    }
}

pub(crate) async fn roles_by_user(db: &SchoolDb, user_ids: &[u64]) -> Res<HashMap<u64, Vec<Role>>> {
    let mut all: HashMap<u64, Vec<Role>> = HashMap::new();
    for part in user_ids.chunks(1000) {
        let q = user_roles::Entity::find()
            .filter(user_roles::Column::UserId.is_in(part.to_vec()))
            .order_by_asc(user_roles::Column::Role);
        for r in db.all(q).await? {
            all.entry(r.user_id).or_default().push(r.role);
        }
    }
    Ok(all)
}

/// The sections whose students somebody may see.
#[derive(Debug, PartialEq)]
pub enum Sections {
    /// Also of students who are in no section
    All,
    Only(Vec<u64>),
}

impl Sections {
    pub fn has(&self, section: Option<u64>) -> bool {
        match self {
            Sections::All => true,
            Sections::Only(ids) => section.is_some_and(|s| ids.contains(&s)),
        }
    }
}

/// For which subject in which section somebody may do something.
#[derive(Debug, PartialEq)]
pub enum Subjects {
    All,
    /// Section and subject. Without a subject: every one of this section
    Only(Vec<(u64, Option<u64>)>),
}

impl Subjects {
    /// `named`: what the school set-up says about this teacher, without a subject as class teacher.
    fn of(reach: Reach, named: Vec<(u64, Option<u64>)>) -> Self {
        match reach {
            Reach::School => Subjects::All,
            Reach::Taught => Subjects::Only(named),
            Reach::Class => {
                let class = named.into_iter().filter(|(_, subject)| subject.is_none());
                Subjects::Only(class.collect())
            }
            Reach::None => Subjects::Only(vec![]),
        }
    }

    pub fn has(&self, section: u64, subject: u64) -> bool {
        let fits =
            |(s, own): &(u64, Option<u64>)| *s == section && own.is_none_or(|own| own == subject);
        match self {
            Subjects::All => true,
            Subjects::Only(all) => all.iter().any(fits),
        }
    }

    /// For every subject of the section, also one added later.
    pub fn whole(&self, section: u64) -> bool {
        match self {
            Subjects::All => true,
            Subjects::Only(all) => all
                .iter()
                .any(|(s, subject)| *s == section && subject.is_none()),
        }
    }

    /// For at least one subject.
    pub fn any(&self, section: u64) -> bool {
        match self {
            Subjects::All => true,
            Subjects::Only(all) => all.iter().any(|(s, _)| *s == section),
        }
    }
}

impl Auth {
    /// What this person is named for in a year, as long as they are a teacher.
    pub(crate) async fn named(&self, year: u64) -> Res<Vec<teacher_assignments::Model>> {
        use teacher_assignments::Column as Ta;
        if !self.roles.contains(&Role::Teacher) {
            return Ok(vec![]);
        }
        let q = teachers::Entity::find().filter(teachers::Column::UserId.eq(self.user.id));
        let Some(teacher) = self.db.one(q).await? else {
            return Ok(vec![]);
        };
        let q = teacher_assignments::Entity::find()
            .filter(Ta::TeacherId.eq(teacher.id))
            .filter(Ta::AcademicYearId.eq(year));
        Ok(self.db.all(q).await?)
    }

    /// The one place that says for which sections of a year this person has a right.
    pub async fn sections(&self, permission: Permission, year: u64) -> Res<Sections> {
        let reach = self.rights.reach(permission);
        let mut rows = match reach {
            Reach::School => return Ok(Sections::All),
            Reach::None => vec![],
            Reach::Class | Reach::Taught => self.named(year).await?,
        };
        rows.retain(|r| reach == Reach::Taught || r.subject_id.is_none());
        Ok(Sections::Only(rows.iter().map(|r| r.section_id).collect()))
    }

    /// The same for what belongs to one subject, such as homework: a class teacher has every subject
    /// of the own section, and whoever only teaches there the subjects they are named for.
    pub async fn subjects(&self, permission: Permission, year: u64) -> Res<Subjects> {
        let reach = self.rights.reach(permission);
        let rows = match reach {
            Reach::School | Reach::None => vec![],
            Reach::Class | Reach::Taught => self.named(year).await?,
        };
        let named = rows.into_iter().map(|r| (r.section_id, r.subject_id));
        Ok(Subjects::of(reach, named.collect()))
    }

    /// Refuses when one of these people may do something, now or later, that this person may not:
    /// whoever can block them or give them a new password could otherwise act as them. Also of those who
    /// have left, because they can come back.
    pub async fn must_cover(&self, user_ids: &[u64]) -> Res<()> {
        match self.with_more_rights(user_ids).await?.is_empty() {
            true => Ok(()),
            false => Err(err(StatusCode::FORBIDDEN, "more_rights_than_you")),
        }
    }

    /// Those of these people whom `must_cover` refuses.
    pub(crate) async fn with_more_rights(&self, user_ids: &[u64]) -> Res<HashSet<u64>> {
        let roles = roles_by_user(&self.db, user_ids).await?;
        let changes = Changes::load(&self.db, user_ids).await?;
        let theirs = roles
            .iter()
            .map(|(id, r)| (*id, changes.most(Some(*id), r)));
        let more = theirs.filter(|(_, r)| !self.rights.covers(r));
        Ok(more.map(|(id, _)| id).collect())
    }
}

// ── There is always an admin ────────────────────────────────────────────────

/// The user IDs of the school's admins, held until the end of the transaction. Whoever blocks a
/// login, takes a role or changes rights takes them first, so all of these take turns in a school.
pub(crate) async fn locked_admins(db: &SchoolDb) -> Res<Vec<u64>> {
    let q = user_roles::Entity::find()
        .filter(user_roles::Column::Role.eq(Role::SchoolAdmin))
        .lock_exclusive();
    Ok(db.all(q).await?.into_iter().map(|r| r.user_id).collect())
}

/// Call before `user_id` is blocked, stops being an admin or leaves. `admins` are the locked ones. One
/// who will leave does not count either: on that day nobody would be asked any more.
pub(crate) async fn not_the_last_admin(db: &SchoolDb, admins: &[u64], user_id: u64) -> Res<()> {
    if !admins.contains(&user_id) {
        return Ok(());
    }
    let others = admins.iter().copied().filter(|id| *id != user_id);
    let leaving = staff_members::Entity::find()
        .filter(staff_members::Column::SchoolId.eq(db.school_id()))
        .filter(staff_members::Column::LeftOn.is_not_null())
        .select_only()
        .column(staff_members::Column::UserId);
    let others = users::Entity::find()
        .filter(users::Column::Id.is_in(others))
        .filter(users::Column::Id.not_in_subquery(leaving.into_query()))
        .filter(users::Column::IsActive.eq(true));
    match db.count(others).await? {
        0 => Err(bad("last_admin")),
        _ => Ok(()),
    }
}

// ── Looking at rights ───────────────────────────────────────────────────────

#[derive(Serialize, ToSchema)]
pub struct Right {
    pub permission: Permission,
    pub reach: Reach,
}

#[derive(Serialize, ToSchema)]
pub struct PermissionInfo {
    pub permission: Permission,
    /// Can also be given for the own class (CLASS) or for all sections taught (TAUGHT)
    pub by_section: bool,
    /// Cannot be given to anybody but a school admin
    pub admin_only: bool,
    /// Does nothing without these, each for the whole school
    pub needs: &'static [Permission],
    /// The module it belongs to. Empty for what every school has
    pub module: Option<Module>,
}

#[derive(Serialize, ToSchema)]
pub struct RoleRights {
    pub role: Role,
    /// As set, also those that do nothing because a needed one is missing
    pub rights: Vec<Right>,
}

#[derive(Serialize, ToSchema)]
pub struct Access {
    pub permissions: Vec<PermissionInfo>,
    pub roles: Vec<RoleRights>,
}

/// Roles whose rights can be seen here. A driver and other staff have none of these, a parent or student never.
const ROLES: [Role; 4] = [
    Role::SchoolAdmin,
    Role::Principal,
    Role::Accountant,
    Role::Teacher,
];

/// All permissions, and what each role may do in this school
#[utoipa::path(get, path = "/access", tag = "permissions", responses((status = 200, body = Access)))]
pub async fn get_access(a: Auth) -> Res<Json<Access>> {
    let changes = Changes::load(&a.db, &[]).await?;
    let permissions = Permission::iter().map(|permission| PermissionInfo {
        permission,
        by_section: permission.by_section(),
        admin_only: permission.admin_only(),
        needs: permission.needs(),
        module: permission.module(),
    });
    let roles = ROLES.into_iter().map(|role| {
        let rights = Permission::iter().map(|permission| Right {
            permission,
            reach: changes.of_role(role, permission),
        });
        RoleRights {
            role,
            rights: rights.collect(),
        }
    });
    Ok(Json(Access {
        permissions: permissions.collect(),
        roles: roles.collect(),
    }))
}

/// Set for one person, in place of what the roles say
#[derive(Clone, Copy, PartialEq, Serialize, ToSchema)]
pub struct OwnRight {
    pub reach: Reach,
    /// The last day it holds
    pub ends_on: Option<NaiveDate>,
}

#[derive(Serialize, ToSchema)]
pub struct PersonRight {
    pub permission: Permission,
    pub by_role: Reach,
    /// Empty when nothing was set, or when it has ended
    pub own: Option<OwnRight>,
    /// What holds now. NONE also when a needed right is missing
    pub now: Reach,
}

#[derive(Serialize, ToSchema)]
pub struct PersonAccess {
    pub user_id: u64,
    pub name: String,
    pub login_id: String,
    /// What this person logs in with
    pub login_number: Option<String>,
    pub roles: Vec<Role>,
    pub rights: Vec<PersonRight>,
}

/// The roles of a staff member. 404 for anybody who does not work here.
async fn staff_roles(db: &SchoolDb, user_id: u64) -> Res<Vec<Role>> {
    let roles = roles_by_user(db, &[user_id]).await?.remove(&user_id);
    roles
        .filter(|roles| roles.iter().any(|r| STAFF.contains(r)))
        .ok_or(NOT_FOUND)
}

/// What one staff member may do, and why
#[utoipa::path(get, path = "/access/people/{user_id}", tag = "permissions", params(("user_id" = u64, Path)),
    responses((status = 200, body = PersonAccess), (status = 404, body = ApiError)))]
pub async fn get_person(a: Auth, Path(user_id): Path<u64>) -> Res<Json<PersonAccess>> {
    let db = &a.db;
    let roles = staff_roles(db, user_id).await?;
    let user = db
        .one(users::Entity::find_by_id(user_id))
        .await?
        .ok_or(NOT_FOUND)?;
    let changes = Changes::load(db, &[user_id]).await?;
    let now = changes.rights(Some(user_id), &roles);
    let rights = Permission::iter().map(|permission| PersonRight {
        permission,
        by_role: changes.of_roles(&roles, permission),
        own: changes.own(user_id, permission),
        now: now.reach(permission),
    });
    Ok(Json(PersonAccess {
        user_id,
        name: user.name,
        login_id: user.login_id,
        login_number: user.login_number,
        rights: rights.collect(),
        roles,
    }))
}

#[derive(Serialize, ToSchema)]
pub struct Holder {
    pub user_id: u64,
    pub name: String,
    pub login_id: String,
    pub roles: Vec<Role>,
    pub reach: Reach,
    /// Set for this person, not by the role
    pub own: bool,
    pub ends_on: Option<NaiveDate>,
}

/// Everybody who works here today, with the roles, and what the school has changed for them.
async fn who_works_here(db: &SchoolDb) -> Res<(HashMap<u64, Vec<Role>>, Changes)> {
    let staff = roles_now(db).filter(user_roles::Column::Role.is_in(STAFF.iter().copied()));
    let mut ids: Vec<u64> = db
        .all(staff)
        .await?
        .into_iter()
        .map(|r| r.user_id)
        .collect();
    ids.sort_unstable();
    ids.dedup();
    let changes = Changes::load(db, &ids).await?;
    Ok((roles_by_user(db, &ids).await?, changes))
}

fn with_right(
    roles: &HashMap<u64, Vec<Role>>,
    changes: &Changes,
    permission: Permission,
) -> HashMap<u64, Reach> {
    let reach = |id: &u64, roles: &Vec<Role>| changes.rights(Some(*id), roles).reach(permission);
    let all = roles.iter().map(|(id, roles)| (*id, reach(id, roles)));
    all.filter(|(_, reach)| *reach > Reach::None).collect()
}

/// What everybody who works here may do today, with the roles, by user ID. Also of blocked logins.
pub(crate) async fn everybody(db: &SchoolDb) -> Res<Vec<(u64, Vec<Role>, Rights)>> {
    let (roles, changes) = who_works_here(db).await?;
    let all = roles.into_iter().map(|(id, roles)| {
        let rights = changes.rights(Some(id), &roles);
        (id, roles, rights)
    });
    Ok(all.collect())
}

/// The user IDs of those who have this right today. Also of blocked logins.
pub(crate) async fn holders(db: &SchoolDb, permission: Permission) -> Res<Vec<u64>> {
    let (roles, changes) = who_works_here(db).await?;
    Ok(with_right(&roles, &changes, permission)
        .into_keys()
        .collect())
}

/// Who has this right now, by name. Without blocked logins and those who have left.
#[utoipa::path(get, path = "/access/permissions/{permission}/people", tag = "permissions",
    params(("permission" = Permission, Path), PageQuery), responses((status = 200, body = Page<Holder>)))]
pub async fn list_holders(
    a: Auth,
    Path(permission): Path<Permission>,
    Query(q): Query<PageQuery>,
) -> Res<Json<Page<Holder>>> {
    use users::Column as U;
    #[derive(FromQueryResult)]
    struct Person {
        id: u64,
        name: String,
        login_id: String,
    }
    let db = &a.db;
    let (roles, changes) = who_works_here(db).await?;
    let reach = with_right(&roles, &changes, permission);
    let holders = users::Entity::find()
        .filter(U::Id.is_in(reach.keys().copied()))
        .filter(U::IsActive.eq(true))
        .order_by_asc(U::Name)
        .order_by_asc(U::Id);
    let page: Page<Person> = db
        .page(holders, q.page.unwrap_or(1), q.size.unwrap_or(25))
        .await?;
    let rows = page.rows.into_iter().map(|u| {
        let roles = roles[&u.id].clone();
        // Nothing set for an admin has any effect
        let own = changes
            .own(u.id, permission)
            .filter(|_| !roles.contains(&Role::SchoolAdmin));
        Holder {
            user_id: u.id,
            name: u.name,
            login_id: u.login_id,
            reach: reach[&u.id],
            own: own.is_some(),
            ends_on: own.and_then(|o| o.ends_on),
            roles,
        }
    });
    Ok(Json(Page {
        rows: rows.collect(),
        total: page.total,
    }))
}

// ── Changing rights ─────────────────────────────────────────────────────────

impl Auth {
    pub(crate) fn needs_two_step(&self) -> Res<()> {
        match self.user.totp_enabled {
            true => Ok(()),
            false => Err(err(StatusCode::FORBIDDEN, "two_step_needed")),
        }
    }
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SetRoleRight {
    reach: Reach,
}

/// Change what a role may do in this school
#[utoipa::path(put, path = "/access/roles/{role}/{permission}", tag = "permissions",
    params(("role" = Role, Path), ("permission" = Permission, Path)),
    responses((status = 204), (status = 403, body = ApiError), (status = 422, body = ApiError)))]
pub async fn set_role_right(
    a: Auth,
    Path((role, permission)): Path<(Role, Permission)>,
    Json(b): Json<SetRoleRight>,
) -> Res<StatusCode> {
    use access_role_permissions::Column as P;
    a.needs_two_step()?;
    if role == Role::SchoolAdmin {
        return Err(bad("admin_has_all"));
    }
    if !ROLES.contains(&role) {
        return Err(bad("not_a_staff_role"));
    }
    if permission.admin_only() {
        return Err(bad("only_admins"));
    }
    if permission == OpenAs {
        return Err(bad("open_as_person_only"));
    }
    if !permission.takes(b.reach) {
        return Err(bad("not_understood"));
    }
    let db = &a.db;
    locked_admins(db).await?;
    let old = Changes::load(db, &[]).await?.of_role(role, permission);
    // Twice is no mistake
    if old == b.reach {
        return Ok(StatusCode::NO_CONTENT);
    }
    let q = access_roles::Entity::find().filter(access_roles::Column::Role.eq(role));
    let id = match db.one(q).await? {
        Some(r) => r.id,
        None => {
            let row = access_roles::ActiveModel {
                role: Set(Some(role)),
                ..Default::default()
            };
            db.insert(row).await?
        }
    };
    let q = access_role_permissions::Entity::delete_many()
        .filter(P::AccessRoleId.eq(id))
        .filter(P::Permission.eq(permission));
    db.delete(q).await?;
    // Back at the start value there is nothing to keep
    if b.reach != start(role, permission) {
        db.insert(access_role_permissions::ActiveModel {
            access_role_id: Set(id),
            permission: Set(permission),
            reach: Set(b.reach),
            ..Default::default()
        })
        .await?;
    }
    let data = |reach| json!({ "role": role, "permission": permission, "reach": reach });
    db.audit(
        &a.actor,
        "role_rights_changed",
        "access_role",
        Some(id),
        Some(data(old)),
        Some(data(b.reach)),
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SetPersonRight {
    /// Empty: as the role says again
    reach: Option<Reach>,
    /// The last day it holds. Empty: without an end
    ends_on: Option<NaiveDate>,
}

/// Give one staff member more or less than the role
#[utoipa::path(put, path = "/access/people/{user_id}/{permission}", tag = "permissions",
    params(("user_id" = u64, Path), ("permission" = Permission, Path)),
    responses((status = 204), (status = 403, body = ApiError), (status = 404, body = ApiError), (status = 422, body = ApiError)))]
pub async fn set_person_right(
    a: Auth,
    Path((user_id, permission)): Path<(u64, Permission)>,
    Json(b): Json<SetPersonRight>,
) -> Res<StatusCode> {
    use user_permissions::Column as P;
    a.needs_two_step()?;
    let db = &a.db;
    locked_admins(db).await?;
    if staff_roles(db, user_id).await?.contains(&Role::SchoolAdmin) {
        return Err(bad("admin_has_all"));
    }
    if permission.admin_only() {
        return Err(bad("only_admins"));
    }
    if b.reach.is_some_and(|r| !permission.takes(r)) {
        return Err(bad("not_understood"));
    }
    if b.ends_on.is_some_and(|day| day < today_in_india()) {
        return Err(bad("date_past"));
    }
    let new = b.reach.map(|reach| OwnRight {
        reach,
        ends_on: b.ends_on,
    });
    let changes = Changes::load(db, &[user_id]).await?;
    // As stored, also when it has ended
    let old = changes.own.get(&(user_id, permission)).copied();
    if old == new {
        return Ok(StatusCode::NO_CONTENT);
    }
    if permission == OpenAs {
        Box::pin(crate::open_as::end_by(db, user_id)).await?;
    }
    let q = user_permissions::Entity::delete_many()
        .filter(P::UserId.eq(user_id))
        .filter(P::Permission.eq(permission));
    db.delete(q).await?;
    if let Some(right) = new {
        db.insert(user_permissions::ActiveModel {
            user_id: Set(user_id),
            permission: Set(permission),
            reach: Set(right.reach),
            ends_on: Set(right.ends_on),
            given_by: Set(a.user.id),
            ..Default::default()
        })
        .await?;
    }
    let data = |right: Option<OwnRight>| {
        json!({ "permission": permission, "reach": right.map(|r| r.reach),
            "ends_on": right.and_then(|r| r.ends_on) })
    };
    db.audit(
        &a.actor,
        "person_rights_changed",
        "user",
        Some(user_id),
        Some(data(old)),
        Some(data(new)),
    )
    .await?;
    a.db.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn role(role: Role, permission: Permission, reach: Reach) -> Changes {
        Changes {
            roles: HashMap::from([((role, permission), reach)]),
            ..Default::default()
        }
    }

    fn own(permission: Permission, reach: Reach, ends_on: Option<NaiveDate>) -> Changes {
        Changes {
            own: HashMap::from([((1, permission), OwnRight { reach, ends_on })]),
            ..Default::default()
        }
    }

    #[test]
    fn a_needed_right_needs_no_other() {
        for p in Permission::iter() {
            for n in p.needs() {
                assert!(n.needs().is_empty(), "{p:?} needs {n:?}");
            }
        }
        // And every start value works by itself
        for r in Role::iter() {
            let rights = Changes::default().rights(None, &[r]);
            for p in Permission::iter() {
                assert_eq!(rights.reach(p), start(r, p), "{r:?} {p:?}");
            }
        }
    }

    #[test]
    fn the_highest_role_counts_and_the_own_right_replaces_it() {
        let both = [Role::Teacher, Role::Accountant];
        let none = Changes::default();
        assert_eq!(none.rights(None, &both).reach(SeeStudents), Reach::School);
        let less = own(SeeStudents, Reach::Class, None);
        assert_eq!(less.rights(Some(1), &both).reach(SeeStudents), Reach::Class);
        assert_eq!(
            less.rights(Some(2), &both).reach(SeeStudents),
            Reach::School
        );
        let today = today_in_india();
        let more = own(SeeLog, Reach::School, Some(today));
        assert!(more.rights(Some(1), &both).has(SeeLog));
        let ended = own(SeeLog, Reach::School, today.pred_opt());
        assert!(!ended.rights(Some(1), &both).has(SeeLog));
    }

    #[test]
    fn a_right_falls_with_the_one_it_needs() {
        let c = own(ChangeBuses, Reach::School, None);
        assert!(c.rights(Some(1), &[Role::Accountant]).has(ChangeBuses));
        assert!(!c.rights(Some(1), &[Role::Driver]).has(ChangeBuses));
        // Needed for the whole school, not for some sections
        let c = role(Role::Teacher, ManageLogins, Reach::School);
        assert!(!c.rights(None, &[Role::Teacher]).has(ManageLogins));
    }

    #[test]
    fn a_subject_teacher_has_only_the_own_subjects() {
        let (maths, hindi) = (1, 2);
        // Class teacher of 5, who also teaches Maths there and in 6
        let named = vec![(5, None), (5, Some(maths)), (6, Some(maths))];
        let may = |reach: Reach| {
            let subjects = Subjects::of(reach, named.clone());
            [(5, maths), (5, hindi), (6, maths), (6, hindi), (7, maths)]
                .map(|(section, subject)| subjects.has(section, subject))
        };
        assert_eq!(may(Reach::School), [true; 5]);
        assert_eq!(may(Reach::Taught), [true, true, true, false, false]);
        assert_eq!(may(Reach::Class), [true, true, false, false, false]);
        assert_eq!(may(Reach::None), [false; 5]);
    }

    #[test]
    fn the_most_counts_what_rests_today() {
        let today = today_in_india();
        let principal = [Role::Principal];
        let less = own(SeeLog, Reach::None, Some(today));
        assert!(!less.rights(Some(1), &principal).has(SeeLog));
        assert!(less.most(Some(1), &principal).has(SeeLog));
        let resting = own(ChangeStaff, Reach::School, None);
        assert!(!resting.rights(Some(1), &[Role::Driver]).has(ChangeStaff));
        assert!(resting.most(Some(1), &[Role::Driver]).has(ChangeStaff));
        assert!(!resting.most(Some(2), &[Role::Driver]).has(ChangeStaff));
        // What has ended does not come back
        let ended = own(SeeLog, Reach::School, today.pred_opt());
        assert_eq!(ended.most(Some(1), &[Role::Driver]), Rights::default());
        let resting = role(Role::Teacher, ManageLogins, Reach::School);
        assert!(resting.most(None, &[Role::Teacher]).has(ManageLogins));
        // The rest is as in `rights`
        let c = own(ChangePermissions, Reach::School, None);
        assert!(!c.most(Some(1), &principal).has(ChangePermissions));
        assert_eq!(c.most(Some(1), &[Role::Parent]), Rights::default());
        let admin = [Role::SchoolAdmin];
        assert_eq!(less.most(Some(1), &admin), less.rights(Some(1), &admin));
    }

    #[test]
    fn nothing_stored_touches_admins_parents_and_students() {
        let everything = Changes::default().rights(None, &[Role::SchoolAdmin]);
        assert_eq!(everything.0.len(), Permission::iter().count());
        let less = own(SeeStudents, Reach::None, None);
        assert_eq!(less.rights(Some(1), &[Role::SchoolAdmin]), everything);
        let less = role(Role::SchoolAdmin, SeeStudents, Reach::None);
        assert_eq!(less.rights(None, &[Role::SchoolAdmin]), everything);
        for c in [
            own(ChangePermissions, Reach::School, None),
            role(Role::Principal, ChangePermissions, Reach::School),
        ] {
            assert!(!c.rights(Some(1), &[Role::Principal]).has(ChangePermissions));
        }
        let more = own(SeeLog, Reach::School, None);
        let family = [Role::Parent, Role::Student];
        assert_eq!(more.rights(Some(1), &family), Rights::default());
    }

    #[test]
    fn more_is_covered_by_no_less() {
        let of = |r| Changes::default().rights(None, &[r]);
        let (principal, teacher) = (of(Role::Principal), of(Role::Teacher));
        assert!(of(Role::SchoolAdmin).covers(&principal) && of(Role::SchoolAdmin).covers(&teacher));
        // A class teacher sees codes, marks attendance, sets homework, decides about the leave of
        // students, enters marks and writes remarks, a principal only when the school says so
        assert!(!principal.covers(&teacher));
        let mut more = role(Role::Principal, StudentCodes, Reach::School);
        assert!(!more.rights(None, &[Role::Principal]).covers(&teacher));
        let mark = (Role::Principal, MarkAttendance);
        more.roles.insert(mark, Reach::School);
        assert!(!more.rights(None, &[Role::Principal]).covers(&teacher));
        let set = (Role::Principal, SetHomework);
        more.roles.insert(set, Reach::School);
        assert!(!more.rights(None, &[Role::Principal]).covers(&teacher));
        let decide = (Role::Principal, DecideStudentLeave);
        more.roles.insert(decide, Reach::School);
        assert!(!more.rights(None, &[Role::Principal]).covers(&teacher));
        // And enters term exam marks, and writes the remarks of report cards
        more.roles
            .insert((Role::Principal, EnterMarks), Reach::School);
        assert!(!more.rights(None, &[Role::Principal]).covers(&teacher));
        more.roles
            .insert((Role::Principal, WriteRemarks), Reach::School);
        assert!(more.rights(None, &[Role::Principal]).covers(&teacher));
        assert!(principal.covers(&principal) && teacher.covers(&of(Role::Driver)));
        assert!(!of(Role::Accountant).covers(&principal) && !teacher.covers(&principal));
    }
}
