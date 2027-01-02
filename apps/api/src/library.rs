//! Physical copies and their loans. Checkout and return take the copy lock so that the same copy
//! can only be with one borrower at a time, and a late return of an old loan cannot end a new one.

use crate::{
    auth::{Auth, my_students},
    db::{Page, SchoolDb},
    error::*,
    models::{academic_years, library_copies, library_loans, student_enrollments, students},
    people::{PageQuery, active_enrolled, contains, search_text},
    rights::{Permission, Reach, Sections},
    setup::{Made, shared_year},
    superadmin::today_in_india,
};
use axum::{
    Json,
    extract::{Path, Query},
    http::StatusCode,
};
use chrono::{Datelike, NaiveDate};
use sea_orm::{sea_query::Expr, *};
use serde::{Deserialize, Serialize};
use serde_json::json;
use utoipa::{IntoParams, ToSchema};

use {library_copies::Column as C, library_loans::Column as L};

#[derive(Clone, Copy, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum LibraryFilter {
    Available,
    OnLoan,
    Overdue,
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct CatalogQuery {
    search: Option<String>,
    #[param(inline)]
    status: Option<LibraryFilter>,
    page: Option<u64>,
    size: Option<u64>,
}

#[derive(Serialize, FromQueryResult, ToSchema)]
pub struct LibraryCopy {
    id: u64,
    accession_no: String,
    title: String,
    author: Option<String>,
    /// Both fields are empty when the copy is available.
    open_loan_id: Option<u64>,
    due_on: Option<NaiveDate>,
}

#[derive(Serialize, ToSchema)]
pub struct LibraryCatalog {
    #[serde(flatten)]
    copies: Page<LibraryCopy>,
    /// Today's date in India, used to decide whether an open loan is overdue.
    today: NaiveDate,
}

fn copies_with_loan() -> Select<library_copies::Entity> {
    let open_loan: RelationDef = library_copies::Entity::belongs_to(library_loans::Entity)
        .from((C::SchoolId, C::Id))
        .to((L::SchoolId, L::OpenCopyId))
        .into();
    library_copies::Entity::find()
        .select_only()
        .columns([C::Id, C::AccessionNo, C::Title, C::Author])
        .column_as(L::Id, "open_loan_id")
        .column(L::DueOn)
        .join(JoinType::LeftJoin, open_loan)
}

/// Search physical copies by accession number, title or author.
#[utoipa::path(get, path = "/library/copies", tag = "library", params(CatalogQuery),
    responses((status = 200, body = LibraryCatalog)))]
pub async fn library_catalog(a: Auth, Query(q): Query<CatalogQuery>) -> Res<Json<LibraryCatalog>> {
    let today = today_in_india();
    let mut copies = copies_with_loan()
        .order_by_asc(C::Title)
        .order_by_asc(C::Id);
    if let Some(text) = search_text(q.search) {
        copies = copies.filter(
            Condition::any()
                .add(C::AccessionNo.like(contains(&text)))
                .add(C::Title.like(contains(&text)))
                .add(C::Author.like(contains(&text))),
        );
    }
    let copies = match q.status {
        Some(LibraryFilter::Available) => copies.filter(L::Id.is_null()),
        Some(LibraryFilter::OnLoan) => copies.filter(L::Id.is_not_null()),
        Some(LibraryFilter::Overdue) => copies.filter(L::DueOn.lt(today)),
        None => copies,
    };
    let copies =
        a.db.page(copies, q.page.unwrap_or(1), q.size.unwrap_or(25))
            .await?;
    Ok(Json(LibraryCatalog { copies, today }))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct LibraryCopyForm {
    accession_no: String,
    title: String,
    author: Option<String>,
}

fn clean(text: &str, max: usize, code: &'static str) -> Res<String> {
    let text = text.trim();
    if text.is_empty() || text.chars().any(char::is_control) || text.chars().count() > max {
        return Err(bad(code));
    }
    Ok(text.into())
}

impl LibraryCopyForm {
    fn checked(self) -> Res<Self> {
        let author = self
            .author
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        Ok(Self {
            accession_no: clean(&self.accession_no, 40, "library_bad_accession")?,
            title: clean(&self.title, 200, "library_bad_title")?,
            author: author
                .map(|s| clean(s, 160, "library_bad_author"))
                .transpose()?,
        })
    }
}

async fn held_copy(db: &SchoolDb, id: u64) -> Res<library_copies::Model> {
    db.one(library_copies::Entity::find_by_id(id).lock_exclusive())
        .await?
        .ok_or(NOT_FOUND)
}

async fn log_library(a: &Auth, action: &str, entity: &str, id: u64) -> Res<()> {
    a.db.audit(&a.actor, action, entity, Some(id), None, None)
        .await
}

#[utoipa::path(post, path = "/library/copies", tag = "library", request_body = LibraryCopyForm,
    responses((status = 200, body = Made), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn add_library_copy(a: Auth, Json(b): Json<LibraryCopyForm>) -> Res<Json<Made>> {
    let b = b.checked()?;
    let id =
        a.db.insert(library_copies::ActiveModel {
            accession_no: Set(b.accession_no),
            title: Set(b.title),
            author: Set(b.author),
            ..Default::default()
        })
        .await?;
    log_library(&a, "library_copy_added", "library_copy", id).await?;
    a.db.commit().await?;
    Ok(Json(Made { id }))
}

#[utoipa::path(put, path = "/library/copies/{id}", tag = "library", params(("id" = u64, Path)), request_body = LibraryCopyForm,
    responses((status = 200, body = Made), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn edit_library_copy(
    a: Auth,
    Path(id): Path<u64>,
    Json(b): Json<LibraryCopyForm>,
) -> Res<Json<Made>> {
    let b = b.checked()?;
    let copy = held_copy(&a.db, id).await?;
    let fields: Vec<_> = [
        (copy.accession_no != b.accession_no, "accession_no"),
        (copy.title != b.title, "title"),
        (copy.author != b.author, "author"),
    ]
    .into_iter()
    .filter_map(|(changed, field)| changed.then_some(field))
    .collect();
    if !fields.is_empty() {
        let update = library_copies::Entity::update_many()
            .filter(C::Id.eq(id))
            .col_expr(C::AccessionNo, Expr::value(b.accession_no))
            .col_expr(C::Title, Expr::value(b.title))
            .col_expr(C::Author, Expr::value(b.author));
        a.db.update(update).await?;
        a.db.audit(
            &a.actor,
            "library_copy_edited",
            "library_copy",
            Some(id),
            None,
            Some(json!({ "fields": fields })),
        )
        .await?;
    }
    a.db.commit().await?;
    Ok(Json(Made { id }))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct LibraryIssue {
    student_id: u64,
    due_on: NaiveDate,
    client_id: String,
}

async fn may_issue_to(a: &Auth, year: u64, student: u64) -> Res<()> {
    let query = active_enrolled(year).filter(student_enrollments::Column::StudentId.eq(student));
    let enrolled = a.db.one(query).await?.ok_or(NOT_FOUND)?;
    let reach = a.sections(Permission::SeeStudents, year).await?;
    if !reach.has(Some(enrolled.section_id)) {
        return Err(NOT_FOUND);
    }
    Ok(())
}

#[utoipa::path(post, path = "/library/copies/{id}/loans", tag = "library", params(("id" = u64, Path)), request_body = LibraryIssue,
    responses((status = 200, body = Made), (status = 403, body = ApiError), (status = 404, body = ApiError), (status = 409, body = ApiError), (status = 422, body = ApiError)))]
pub async fn issue_library_copy(
    a: Auth,
    Path(id): Path<u64>,
    Json(b): Json<LibraryIssue>,
) -> Res<Json<Made>> {
    if !a.rights.has(Permission::SeeStudents) {
        return Err(FORBIDDEN);
    }
    let client_id = crate::attendance::uuid(&b.client_id)?;
    let year = shared_year(&a.db).await?.id;
    let copy = held_copy(&a.db, id).await?;
    let q = library_loans::Entity::find().filter(L::ClientId.eq(&client_id));
    if let Some(loan) = a.db.one(q).await? {
        if (loan.copy_id, loan.student_id, loan.due_on, loan.issued_by)
            == (copy.id, b.student_id, b.due_on, a.user.id)
        {
            return Ok(Json(Made { id: loan.id }));
        }
        return Err(err(StatusCode::CONFLICT, "already_exists"));
    }
    may_issue_to(&a, year, b.student_id).await?;
    let today = today_in_india();
    if b.due_on < today || b.due_on.year() > 9999 {
        return Err(bad("library_bad_due"));
    }
    let open = library_loans::Entity::find().filter(L::OpenCopyId.eq(copy.id));
    if a.db.one(open).await?.is_some() {
        return Err(err(StatusCode::CONFLICT, "library_already_issued"));
    }
    let loan =
        a.db.insert(library_loans::ActiveModel {
            copy_id: Set(copy.id),
            student_id: Set(b.student_id),
            client_id: Set(client_id),
            issued_by: Set(a.user.id),
            issued_on: Set(today),
            due_on: Set(b.due_on),
            ..Default::default()
        })
        .await?;
    log_library(&a, "library_copy_issued", "library_loan", loan).await?;
    a.db.commit().await?;
    Ok(Json(Made { id: loan }))
}

/// Return this particular loan. Repeating its return after the copy is lent out again is harmless.
#[utoipa::path(put, path = "/library/loans/{id}/return", tag = "library", params(("id" = u64, Path)),
    responses((status = 200, body = Made), (status = 404, body = ApiError)))]
pub async fn return_library_copy(a: Auth, Path(id): Path<u64>) -> Res<Json<Made>> {
    let q = library_loans::Entity::find_by_id(id);
    let loan = a.db.one(q.clone()).await?.ok_or(NOT_FOUND)?;
    held_copy(&a.db, loan.copy_id).await?;
    let loan = a.db.one(q).await?.ok_or(NOT_FOUND)?;
    if loan.returned_on.is_none() {
        let today = today_in_india();
        let update = library_loans::Entity::update_many()
            .filter(L::Id.eq(id))
            .col_expr(L::ReturnedOn, Expr::value(today));
        a.db.update(update).await?;
        log_library(&a, "library_copy_returned", "library_loan", id).await?;
    }
    a.db.commit().await?;
    Ok(Json(Made { id }))
}

#[derive(Serialize, FromQueryResult, ToSchema)]
pub struct LibraryDates {
    id: u64,
    issued_on: NaiveDate,
    due_on: NaiveDate,
    returned_on: Option<NaiveDate>,
}

#[derive(FromQueryResult)]
struct CopyLoan {
    student_id: u64,
    #[sea_orm(nested)]
    dates: LibraryDates,
}

#[derive(Serialize, ToSchema)]
pub struct LibraryBorrower {
    student_id: String,
    name: String,
    name_hi: Option<String>,
}

#[derive(Serialize, ToSchema)]
pub struct LibraryHistoryRow {
    #[serde(flatten)]
    dates: LibraryDates,
    borrower: Option<LibraryBorrower>,
}

async fn borrowers_in_reach(a: &Auth, ids: Vec<u64>) -> Res<Vec<students::Model>> {
    use {academic_years::Column as Y, student_enrollments::Column as E, students::Column as S};
    let q = students::Entity::find().filter(S::Id.is_in(ids));
    match a.rights.reach(Permission::SeeStudents) {
        Reach::None => Ok(vec![]),
        Reach::School => Ok(a.db.all(q).await?),
        _ => {
            let current = academic_years::Entity::find().filter(Y::IsCurrent.eq(true));
            let Some(year) = a.db.one(current).await? else {
                return Ok(vec![]);
            };
            let Sections::Only(sections) = a.sections(Permission::SeeStudents, year.id).await?
            else {
                return Ok(a.db.all(q).await?);
            };
            let enrolment: RelationDef = students::Entity::belongs_to(student_enrollments::Entity)
                .from((S::SchoolId, S::Id))
                .to((E::SchoolId, E::StudentId))
                .into();
            let q = q
                .join(JoinType::InnerJoin, enrolment)
                .filter(E::AcademicYearId.eq(year.id))
                .filter(E::SectionId.is_in(sections));
            Ok(a.db.all(q).await?)
        }
    }
}

/// Keep the history of each copy, including returns. A borrower is named only within the viewer's
/// student-list rights.
#[utoipa::path(get, path = "/library/copies/{id}/loans", tag = "library", params(("id" = u64, Path), PageQuery),
    responses((status = 200, body = Page<LibraryHistoryRow>), (status = 404, body = ApiError)))]
pub async fn library_history(
    a: Auth,
    Path(id): Path<u64>,
    Query(q): Query<PageQuery>,
) -> Res<Json<Page<LibraryHistoryRow>>> {
    a.db.one(library_copies::Entity::find_by_id(id))
        .await?
        .ok_or(NOT_FOUND)?;
    let loans = library_loans::Entity::find()
        .filter(L::CopyId.eq(id))
        .order_by_desc(L::Id);
    let page: Page<CopyLoan> =
        a.db.page(loans, q.page.unwrap_or(1), q.size.unwrap_or(25))
            .await?;
    let ids = page.rows.iter().map(|l| l.student_id).collect();
    let borrowers: std::collections::HashMap<_, _> = borrowers_in_reach(&a, ids)
        .await?
        .into_iter()
        .map(|s| (s.id, s))
        .collect();
    let rows = page
        .rows
        .into_iter()
        .map(|l| LibraryHistoryRow {
            dates: l.dates,
            borrower: borrowers.get(&l.student_id).map(|s| LibraryBorrower {
                student_id: s.admission_no.clone(),
                name: s.name.clone(),
                name_hi: s.name_hi.clone(),
            }),
        })
        .collect();
    Ok(Json(Page {
        rows,
        total: page.total,
    }))
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub struct MyLibraryQuery {
    student: u64,
    page: Option<u64>,
    size: Option<u64>,
}

#[derive(Serialize, FromQueryResult, ToSchema)]
pub struct MyLibraryLoan {
    #[serde(flatten)]
    #[sea_orm(nested)]
    dates: LibraryDates,
    accession_no: String,
    title: String,
    author: Option<String>,
}

#[derive(Serialize, ToSchema)]
pub struct MyLibrary {
    #[serde(flatten)]
    loans: Page<MyLibraryLoan>,
    today: NaiveDate,
}

#[utoipa::path(get, path = "/me/library", tag = "library", params(MyLibraryQuery),
    responses((status = 200, body = MyLibrary), (status = 404, body = ApiError)))]
pub async fn my_library_loans(a: Auth, Query(q): Query<MyLibraryQuery>) -> Res<Json<MyLibrary>> {
    let student = students::Entity::find_by_id(q.student).filter(my_students(&a).await?);
    a.db.one(student).await?.ok_or(NOT_FOUND)?;
    let copy: RelationDef = library_loans::Entity::belongs_to(library_copies::Entity)
        .from((L::SchoolId, L::CopyId))
        .to((C::SchoolId, C::Id))
        .into();
    let loans = library_loans::Entity::find()
        .select_only()
        .columns([L::Id, L::IssuedOn, L::DueOn, L::ReturnedOn])
        .columns([C::AccessionNo, C::Title, C::Author])
        .join(JoinType::InnerJoin, copy)
        .filter(L::StudentId.eq(q.student))
        .order_by_asc(L::ReturnedOn.is_not_null())
        .order_by_desc(L::ReturnedOn)
        .order_by_desc(L::Id);
    let loans =
        a.db.page(loans, q.page.unwrap_or(1), q.size.unwrap_or(25))
            .await?;
    Ok(Json(MyLibrary {
        loans,
        today: today_in_india(),
    }))
}
