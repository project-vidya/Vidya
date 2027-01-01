# Library

A school can keep a catalog and lend its copies to students. Library is a part of LMS. Plans with the whole LMS include it, and it has its own switch.

## School panel

The Library menu opens the copy catalog. Add a copy with its accession number, title and optional author. Add a separate copy for each physical book. An accession number is unique within the school. Search by accession number, title or author, or filter for available, on loan or overdue. On loan includes overdue copies. Open the title to see the copy's loan history.

With the right to manage the library, issue an available copy to a current student you can see in the student picker. The form starts with a due date 14 calendar days from today. The office can change it. A copy becomes overdue the day after its due date in India. Record the return on the catalog row. The loan remains in the copy history, and the copy can be issued again. A student leaving the school does not close any loan.

School admins and principals have library rights by default. See the library gives access to the catalog and loan dates. Borrowers' names and admission numbers appear only where the staff member has the right to see those students. Manage the library also allows adding and editing copies and recording returns. Checkout also needs access to the borrower through See students. Setting a parent's password or linking a parent requires See the library, because their login shows their children's loans.

## Phone

Parents see the current and returned loans of the chosen child. Students see their own. The page is in the side menu and on the family home under More when it does not fit on the home screen. It uses the same child switch as the other family pages.

## Records

The tables are school-scoped. A transaction holds the copy during checkout and return. The database permits only one open loan per copy. An issue retry with the same request ID returns the same loan. Repeating the return of an old loan leaves any newer loan alone. Catalog and circulation changes are in the activity log.

The first version covers student borrowers, one copy at a time. Fines, replacement payments, reservations, bulk import and external ISBN lookups are outside this version.
