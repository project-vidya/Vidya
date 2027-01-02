import { addDays, dayText, localName, type paths } from "@vidya/shared";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { Failure, get, school, type Schema } from "@/api";
import { AskDialog, type Ask } from "@/common/AskDialog";
import { DataTable, Heading, PAGE_SIZE, Pager, SearchBox, type Columns } from "@/common/DataTable";
import { Field, SelectField } from "@/common/fields";
import { Empty, FormError, Load, Problem } from "@/common/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelectOption } from "@/components/ui/native-select";
import { FindStudent, type Student } from "./StudentLeave";
import { may, useMe, uses } from "./session";

type Copy = Schema["LibraryCatalog"]["rows"][number];
type Filter = NonNullable<NonNullable<paths["/api/v1/library/copies"]["get"]["parameters"]["query"]>["status"]>;
type History = Schema["LibraryHistoryRow"];
const filters: Filter[] = ["AVAILABLE", "ON_LOAN", "OVERDUE"];
const key = ["admin", "library"];
const accessDenied = (error: unknown) => error instanceof Failure && ["forbidden", "module_off", "signed_out"].includes(error.code);

export function LibraryPage() {
  const { t } = useTranslation();
  const me = useMe();
  const client = useQueryClient();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<Filter | undefined>();
  const [page, setPage] = useState(1);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [history, setHistory] = useState<Copy | null>(null);
  const on = uses(me, "LIBRARY");
  const manages = on && may(me, "MANAGE_LIBRARY");
  const issues = manages && may(me, "SEE_STUDENTS");
  const query = { search, status, page, size: PAGE_SIZE };
  const catalog = useQuery({
    queryKey: [...key, "copies", query],
    queryFn: () => get(school.GET("/api/v1/library/copies", { params: { query } })),
    enabled: on,
    placeholderData: keepPreviousData,
  });
  const onSearch = useCallback((text: string) => {
    setSearch(text);
    setPage(1);
  }, []);
  const reload = () => client.invalidateQueries({ queryKey: key });
  const copyForm = (copy?: Copy) => setAsk({
    title: t(copy ? "library.editCopy" : "library.addCopy"),
    fields: <>
      <Field label={t("library.accession")} name="accession_no" defaultValue={copy?.accession_no} maxLength={40} required autoFocus />
      <Field label={t("library.bookTitle")} name="title" defaultValue={copy?.title} maxLength={200} required />
      <Field label={t("library.author")} name="author" defaultValue={copy?.author ?? ""} maxLength={160} />
    </>,
    run: async (f) => {
      const body = { accession_no: String(f.get("accession_no")), title: String(f.get("title")), author: String(f.get("author")) || null };
      if (copy) await get(school.PUT("/api/v1/library/copies/{id}", { params: { path: { id: copy.id } }, body }));
      else await get(school.POST("/api/v1/library/copies", { body }));
      await reload();
    },
  });
  const issue = (copy: Copy, today: string) => {
    const client_id = crypto.randomUUID();
    setAsk({
      title: t("library.issue"),
      text: t("library.copyName", { title: copy.title, accession: copy.accession_no }),
      fields: <IssueFields today={today} />,
      yes: t("library.issue"),
      said: t("library.issued"),
      run: (f) => get(school.POST("/api/v1/library/copies/{id}/loans", {
        params: { path: { id: copy.id } },
        body: { client_id, student_id: Number(f.get("student")), due_on: String(f.get("due_on")) },
      })).finally(reload),
    });
  };
  const giveBack = (copy: Copy, id: number) => setAsk({
    title: t("library.returnCopy"),
    text: t("library.copyName", { title: copy.title, accession: copy.accession_no }),
    yes: t("library.returnCopy"),
    said: t("library.returned"),
    run: () => get(school.PUT("/api/v1/library/loans/{id}/return", { params: { path: { id } } })).finally(reload),
  });
  const columns = (today: string): Columns<Copy> => [
    { id: "accession", header: t("library.accession"), cell: ({ row }) => <span className="tabular-nums">{row.original.accession_no}</span> },
    {
      id: "title", header: t("library.bookTitle"), cell: ({ row: { original: copy } }) => (
        <div className="min-w-44 max-w-80 break-words whitespace-normal">
          <button type="button" onClick={() => setHistory(copy)} className="min-h-9 text-left font-semibold text-primary underline underline-offset-4">
            {copy.title}
          </button>
          {copy.author && <p className="text-sm text-muted-foreground">{copy.author}</p>}
        </div>
      ),
    },
    {
      id: "status", header: t("audit.field.status"), cell: ({ row: { original: copy } }) => {
        const state = copy.due_on ? (copy.due_on < today ? "OVERDUE" : "ON_LOAN") : "AVAILABLE";
        return <Badge variant={state === "OVERDUE" ? "destructive" : "outline"}>{t("library.status." + state)}</Badge>;
      },
    },
    { id: "due", header: t("library.dueOn"), cell: ({ row }) => row.original.due_on ? dayText(row.original.due_on) : "—" },
    ...(manages ? [{
      id: "actions", header: t("library.actions"), cell: ({ row: { original: copy } }) => {
        const loan = copy.open_loan_id;
        return <div className="flex flex-wrap gap-2">
          {loan != null
            ? <Button disabled={catalog.isPlaceholderData} size="sm" onClick={() => giveBack(copy, loan)}>{t("library.returnCopy")}</Button>
            : issues && <Button disabled={catalog.isPlaceholderData} size="sm" onClick={() => issue(copy, today)}>{t("library.issue")}</Button>}
          <Button disabled={catalog.isPlaceholderData} variant="outline" size="sm" onClick={() => copyForm(copy)}>{t("library.editCopy")}</Button>
        </div>;
      },
    }] satisfies Columns<Copy> : []),
  ];
  return (
    <>
      <Heading title={t("nav.library")} text={t("library.catalog")}>
        {manages && <Button className="h-11" onClick={() => copyForm()}>{t("library.addCopy")}</Button>}
      </Heading>
      {on ? <>
        <div className="flex flex-wrap items-end gap-3">
          <SearchBox label={t("library.search")} onSearch={onSearch} />
          <div className="w-full sm:w-56">
            <SelectField label={t("audit.field.status")} value={status ?? ""} onChange={(e) => {
              setStatus(filters.find((f) => f === e.target.value));
              setPage(1);
            }}>
              <NativeSelectOption value="">{t("library.all")}</NativeSelectOption>
              {filters.map((f) => <NativeSelectOption key={f} value={f}>{t("library.status." + f)}</NativeSelectOption>)}
            </SelectField>
          </div>
        </div>
        {accessDenied(catalog.error) ? <Problem error={catalog.error} /> : <Load q={catalog}>
          {(d) => <>
            <FormError error={catalog.error} />
            {d.rows.length
              ? <DataTable columns={columns(d.today)} rows={d.rows} id={(r) => r.id} stale={catalog.isPlaceholderData} />
              : <div className="rounded-xl border"><Empty title={t("library.emptyCatalog")} /></div>}
            <Pager page={page} total={d.total} onPage={setPage} />
          </>}
        </Load>}
      </> : <div className="rounded-xl border"><Empty title={t("error.module_off")} /></div>}
      <AskDialog ask={on ? ask : null} onClose={() => setAsk(null)} />
      <Dialog open={on && !!history} onOpenChange={(open) => !open && setHistory(null)}>
        <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-3xl">
          {on && history && <CopyHistory key={history.id} copy={history} />}
        </DialogContent>
      </Dialog>
    </>
  );
}

function IssueFields({ today }: { today: string }) {
  const { t } = useTranslation();
  const [student, setStudent] = useState<Student | null>(null);
  return <>
    {student ? (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4">
        <p className="min-w-0 break-words">
          <b>{localName(student)}</b>
          <span className="block text-sm text-muted-foreground">{student.student_id}</span>
        </p>
        <input type="hidden" name="student" value={student.id} />
        <Button type="button" variant="outline" onClick={() => setStudent(null)}>{t("studentLeave.otherStudent")}</Button>
      </div>
    ) : <FindStudent onChoose={setStudent} />}
    <Field label={t("library.dueOn")} type="date" name="due_on" min={today} defaultValue={addDays(today, 14)} required />
  </>;
}

function CopyHistory({ copy }: { copy: Copy }) {
  const { t } = useTranslation();
  const [page, setPage] = useState(1);
  const me = useMe();
  const reach = me.rights.find((r) => r.permission === "SEE_STUDENTS")?.reach;
  const q = useQuery({
    queryKey: [...key, "history", copy.id, page, reach],
    queryFn: () => get(school.GET("/api/v1/library/copies/{id}/loans", { params: { path: { id: copy.id }, query: { page, size: PAGE_SIZE } } })),
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  });
  const namesVisible = !!reach && reach !== "NONE" && q.isSuccess && q.isFetchedAfterMount && q.fetchStatus === "idle";
  const columns: Columns<History> = [
    {
      id: "borrower", header: t("library.borrower"), cell: ({ row: { original: loan } }) => namesVisible && loan.borrower ? (
        <div>
          <b>{localName(loan.borrower)}</b>
          <p className="text-sm text-muted-foreground">{loan.borrower.student_id}</p>
        </div>
      ) : "—",
    },
    { id: "issued", header: t("library.issuedOn"), cell: ({ row }) => dayText(row.original.issued_on) },
    { id: "due", header: t("library.dueOn"), cell: ({ row }) => dayText(row.original.due_on) },
    { id: "returned", header: t("library.returnedOn"), cell: ({ row }) => row.original.returned_on ? dayText(row.original.returned_on) : t("library.status.ON_LOAN") },
  ];
  return <>
    <DialogHeader>
      <DialogTitle>{t("library.history")}</DialogTitle>
      <DialogDescription>{t("library.copyName", { title: copy.title, accession: copy.accession_no })}</DialogDescription>
    </DialogHeader>
    {accessDenied(q.error) ? <Problem error={q.error} /> : <Load q={q}>
      {(data) => <>
        <FormError error={q.error} />
        {data.rows.length
          ? <DataTable columns={columns} rows={data.rows} id={(r) => r.id} />
          : <Empty title={t("library.emptyLoans")} />}
        <Pager page={page} total={data.total} onPage={setPage} />
      </>}
    </Load>}
  </>;
}
