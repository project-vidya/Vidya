import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { KeyRound, Layers, Plus, UsersRound } from "lucide-react";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { get, owner, type Schema } from "@/api";
import { DataTable, Heading, PAGE_SIZE, Pager, SearchBox, type Columns } from "@/common/DataTable";
import { NewPasswords } from "@/common/NewPasswords";
import { Empty, Load } from "@/common/states";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { number } from "@/i18n";
import { SchoolPlan } from "./Plans";

type SchoolRow = Schema["SchoolRow"];

export function SchoolsPage() {
  const { t } = useTranslation();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [admins, setAdmins] = useState<SchoolRow | null>(null);
  const [plan, setPlan] = useState<SchoolRow | null>(null);
  const query = { page, size: PAGE_SIZE, search: search || undefined };
  const q = useQuery({
    queryKey: ["super", "schools", query],
    queryFn: () => get(owner.GET("/api/v1/super/schools", { params: { query } })),
    placeholderData: keepPreviousData,
  });
  const onSearch = useCallback((s: string) => { setSearch(s); setPage(1); }, []);
  const columns: Columns<SchoolRow> = [
    { id: "name", header: t("schools.name"), cell: ({ row }) => <b>{row.original.name}</b> },
    { id: "code", header: t("schools.code"), cell: ({ row }) => row.original.code },
    { id: "board", header: t("schools.board"), cell: ({ row }) => (row.original.board === "OTHER" ? t("schools.OTHER") : row.original.board) },
    { id: "district", header: t("schools.district"), cell: ({ row }) => row.original.district },
    { id: "plan", header: t("schools.plan"), cell: ({ row }) => row.original.plan },
    {
      id: "students",
      header: t("nav.students"),
      cell: ({ row: { original: { students: n, student_limit: max } } }) => {
        if (max == null) return <span className="tabular-nums">{number(n)}</span>;
        const text = t("schools.ofMax", { n: number(n), max: number(max) });
        return n >= max ? <Badge className="tabular-nums">{text}</Badge> : <span className="tabular-nums">{text}</span>;
      },
    },
    {
      id: "status",
      header: t("schools.status"),
      cell: ({ row: { original: s } }) => <Badge variant={s.status === "ACTIVE" ? "success" : "destructive"}>{t(`schools.${s.status}`)}</Badge>,
    },
    {
      id: "admins",
      header: "",
      cell: ({ row }) => (
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => setAdmins(row.original)}><UsersRound aria-hidden /> {t("schools.admins")}</Button>
          <Button variant="outline" onClick={() => setPlan(row.original)}><Layers aria-hidden /> {t("schools.plan")}<span className="sr-only">: {row.original.name}</span></Button>
        </div>
      ),
    },
  ];
  return (
    <>
      <Heading title={t("nav.schools")}>
        <Link to="/super/new-school" className={buttonVariants({ size: "lg" })}><Plus aria-hidden /> {t("schools.add")}</Link>
      </Heading>
      <SearchBox label={t("schools.search")} onSearch={onSearch} />
      <Load q={q}>
        {(d) => d.rows.length ? (
          <>
            <DataTable columns={columns} rows={d.rows} id={(s) => s.id} stale={q.isPlaceholderData} />
            <Pager page={page} total={d.total} onPage={setPage} />
          </>
        ) : (
          <div className="rounded-xl border"><Empty title={t("schools.none")} text={search ? undefined : t("schools.noneText")} /></div>
        )}
      </Load>
      <Dialog open={!!admins} onOpenChange={(o) => !o && setAdmins(null)}>
        <DialogContent>{admins && <Admins school={admins} />}</DialogContent>
      </Dialog>
      <Dialog open={!!plan} onOpenChange={(o) => !o && setPlan(null)} disablePointerDismissal>
        <DialogContent className="sm:max-w-2xl">{plan && <SchoolPlan key={plan.id} school={plan} />}</DialogContent>
      </Dialog>
    </>
  );
}

function Admins({ school }: { school: SchoolRow }) {
  const { t } = useTranslation();
  const q = useQuery({
    queryKey: ["super", "admins", school.id],
    queryFn: () => get(owner.GET("/api/v1/super/schools/{id}/admins", { params: { path: { id: school.id } } })),
  });
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("schools.adminsOf", { name: school.name })}</DialogTitle>
        <DialogDescription>{school.code}</DialogDescription>
      </DialogHeader>
      <Load q={q}>
        {(list) => (
          <ul className="grid gap-2">
            {list.map((a) => (
              <li key={a.user_id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4">
                <span><b className="block">{a.name}</b>{t("people.loginId")}: <b className="tabular-nums">{a.login_number}</b></span>
                <NewPasswords
                  count={1}
                  onDone={() => {}}
                  give={async () => [
                    await get(owner.POST("/api/v1/super/schools/{id}/admins/{user_id}/reset-password", { params: { path: { id: school.id, user_id: a.user_id } } })),
                  ]}
                >
                  {(start) => <Button onClick={start}><KeyRound aria-hidden /> {t("people.newPassword")}</Button>}
                </NewPasswords>
              </li>
            ))}
          </ul>
        )}
      </Load>
    </>
  );
}
