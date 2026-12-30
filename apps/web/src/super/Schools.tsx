import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, Layers, Plus, UsersRound } from "lucide-react";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { get, owner, type Schema } from "@/api";
import { DataTable, Heading, PAGE_SIZE, Pager, SearchBox, type Columns } from "@/common/DataTable";
import { Field } from "@/common/fields";
import { NewPasswords, PasswordList } from "@/common/NewPasswords";
import { Empty, FormError, Load } from "@/common/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { number } from "@/i18n";
import { SchoolPlan } from "./Plans";

type SchoolRow = Schema["SchoolRow"];

export function SchoolsPage() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [adding, setAdding] = useState(false);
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
        <Button size="lg" onClick={() => setAdding(true)}><Plus aria-hidden /> {t("schools.add")}</Button>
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
      {adding && <AddSchool onClose={() => { setAdding(false); void client.invalidateQueries({ queryKey: ["super", "schools"] }); }} />}
      <Dialog open={!!admins} onOpenChange={(o) => !o && setAdmins(null)}>
        <DialogContent>{admins && <Admins school={admins} />}</DialogContent>
      </Dialog>
      <Dialog open={!!plan} onOpenChange={(o) => !o && setPlan(null)} disablePointerDismissal>
        <DialogContent className="sm:max-w-2xl">{plan && <SchoolPlan key={plan.id} school={plan} />}</DialogContent>
      </Dialog>
    </>
  );
}

function AddSchool({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const m = useMutation({
    mutationFn: (f: FormData) => {
      const text = (k: string) => String(f.get(k) ?? "").trim();
      return get(owner.POST("/api/v1/super/schools", {
        body: {
          name: text("name"), name_hi: text("name_hi") || undefined, code: text("code"), slug: text("slug"), board: text("board"),
          district: text("district") || undefined, admin_name: text("admin_name"), admin_login_id: text("admin_login_id"),
        },
      }));
    },
  });
  const made = m.data;
  const copy = async () => {
    await navigator.clipboard.writeText(`${made!.admin.name}\t${made!.admin.login_number}\t${made!.admin.password}`);
    toast.success(t("app.copied"));
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} disablePointerDismissal>
      <DialogContent data-print={made ? "" : undefined} className="sm:max-w-2xl" showCloseButton={!made}>
        {made ? (
          <PasswordList list={[made.admin]} onCopy={copy} onClose={onClose} />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{t("schools.add")}</DialogTitle>
              <DialogDescription className="sr-only">{t("schools.add")}</DialogDescription>
            </DialogHeader>
            <form className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); m.mutate(new FormData(e.currentTarget)); }}>
              <Field label={t("schools.name")} name="name" maxLength={150} required />
              <Field label={t("schools.nameHi")} name="name_hi" maxLength={150} />
              <Field label={t("schools.code")} help={t("schools.codeHelp")} name="code" maxLength={20} required />
              <Field label={t("schools.slug")} help={t("schools.slugHelp")} name="slug" maxLength={40} required />
              <div className="grid content-start gap-1.5">
                <Label htmlFor="board" className="text-[15px] font-semibold">{t("schools.board")}</Label>
                <NativeSelect id="board" name="board" className="w-full">
                  <NativeSelectOption value="HBSE">HBSE</NativeSelectOption>
                  <NativeSelectOption value="CBSE">CBSE</NativeSelectOption>
                  <NativeSelectOption value="OTHER">{t("schools.OTHER")}</NativeSelectOption>
                </NativeSelect>
              </div>
              <Field label={t("schools.district")} name="district" maxLength={60} />
              <Field label={t("schools.adminName")} name="admin_name" maxLength={100} required />
              <Field label={t("schools.adminId")} name="admin_login_id" maxLength={30} defaultValue="ADMIN1" required />
              <div className="sm:col-span-2"><FormError error={m.error} /></div>
              <DialogFooter className="sm:col-span-2">
                <Button variant="outline" onClick={onClose}>{t("app.cancel")}</Button>
                <Button type="submit" disabled={m.isPending}>{t("schools.add")}</Button>
              </DialogFooter>
            </form>
          </>
        )}
      </DialogContent>
    </Dialog>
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
