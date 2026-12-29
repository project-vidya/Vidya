import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { Ban, Bell, Check, KeyRound, Pencil, Plus, UserCheck, UserMinus } from "lucide-react";
import { useCallback, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams } from "react-router";
import { toast } from "sonner";
import { get, school, type Schema } from "@/api";
import { AskDialog, type Ask } from "@/common/AskDialog";
import { DataTable, Heading, PAGE_SIZE, Pager, SearchBox, type Columns } from "@/common/DataTable";
import { SelectField } from "@/common/fields";
import { NewPasswords } from "@/common/NewPasswords";
import { Empty, FormError, Load } from "@/common/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { when } from "@/i18n";
import { OneCode, PickedCodes, seesCode, seesCodes } from "./Codes";
import { AddDialog, EditStaff, EditStudent, STAFF, StaffForm, StudentForm } from "./PersonForm";
import { day, PersonRights } from "./Rights";
import { may, useMe, useReload, uses } from "./session";

type Student = Schema["StudentRow"];
type Staff = Schema["StaffRow"];

const give = (ids: number[]) => () => get(school.POST("/api/v1/users/reset-passwords", { body: { user_ids: ids } }));

/** `coded`: a student, who has a code and no first password */
function LoginState({ active, used, coded }: { active: boolean; used: boolean; coded?: boolean }) {
  const { t } = useTranslation();
  if (!active) return <Badge variant="destructive">{t("people.blocked")}</Badge>;
  return used ? <Badge variant="success">{t("people.active")}</Badge> : <Badge variant="outline">{t(coded ? "dashboard.neverLoggedIn" : "people.firstPassword")}</Badge>;
}

/** Page, search and filters live in the address, so Back and a shared link work. */
function useFilters() {
  const [params, setParams] = useSearchParams();
  const set = useCallback(
    (change: Record<string, string>) =>
      setParams((old) => {
        const next = new URLSearchParams(old);
        if (Object.entries(change).every(([k, v]) => (old.get(k) ?? "") === v)) return old;
        if (!("page" in change)) next.delete("page");
        for (const [k, v] of Object.entries(change)) if (v) next.set(k, v); else next.delete(k);
        return next;
      }, { replace: true }),
    [setParams],
  );
  const onSearch = useCallback((search: string) => set({ search }), [set]);
  return { params, set, onSearch, page: Number(params.get("page")) || 1 };
}

export function StudentsPage() {
  const { t } = useTranslation();
  const me = useMe();
  const changes = may(me, "CHANGE_STUDENTS");
  const givesLogins = may(me, "MANAGE_LOGINS");
  const sends = may(me, "SEND_NOTIFICATIONS") && uses(me, "NOTICES");
  const reload = useReload();
  const go = useNavigate();
  const { params, set, onSearch, page } = useFilters();
  const [picked, setPicked] = useState<Map<number, Student>>(new Map());
  const [open, setOpen] = useState<number | null>(null);
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);
  const num = (k: string) => Number(params.get(k)) || undefined;
  const left = params.get("left") === "1" || undefined;
  const query = { page, size: PAGE_SIZE, search: params.get("search") ?? undefined, class_id: num("class"), section_id: num("section"), left };

  const classes = useQuery({ queryKey: ["admin", "classes"], queryFn: () => get(school.GET("/api/v1/classes")) });
  const q = useQuery({
    queryKey: ["admin", "students", query],
    queryFn: () => get(school.GET("/api/v1/students", { params: { query } })),
    placeholderData: keepPreviousData,
  });
  const rows = q.data?.rows ?? [];
  const toggle = (list: Student[], on: boolean) =>
    setPicked((old) => {
      const next = new Map(old);
      for (const s of list) if (on) next.set(s.id, s); else next.delete(s.id);
      return next;
    });
  const allPicked = rows.length > 0 && rows.every((r) => picked.has(r.id));

  const columns: Columns<Student> = [
    {
      id: "name",
      header: t("people.name"),
      cell: ({ row: { original: s } }) => (
        <button className="min-h-10 text-left" onClick={() => setOpen(s.id)} aria-label={t("people.open", { name: s.name })}>
          <span className="block font-semibold hover:text-primary">{s.name}</span>
          {s.name_hi && <span className="block text-sm text-muted-foreground">{s.name_hi}</span>}
        </button>
      ),
    },
    { id: "id", header: t("people.studentId"), cell: ({ row }) => <span className="tabular-nums">{row.original.student_id}</span> },
    { id: "class", header: t("people.class"), cell: ({ row: { original: s } }) => (s.class_name ? `${s.class_name}-${s.section_name}` : "") },
    { id: "roll", header: t("people.roll"), cell: ({ row }) => row.original.roll_no ?? "" },
    {
      id: "parent",
      header: t("people.parent"),
      cell: ({ row }) => row.original.parents.map((p) => (
        <span key={p.user_id ?? p.name} className="block">
          {p.name} {p.phone && <span className="text-muted-foreground tabular-nums">{p.phone}</span>}
        </span>
      )),
    },
    { id: "login", header: t("people.login"), cell: ({ row: { original: s } }) => <LoginState active={s.is_active} used={s.has_logged_in} coded /> },
  ];
  if (givesLogins || sends || seesCodes(me)) {
    columns.unshift({
      id: "pick",
      header: () => <Checkbox checked={allPicked} onCheckedChange={(on) => toggle(rows, on)} aria-label={t("people.selectAll")} />,
      cell: ({ row: { original: s } }) => (
        <Checkbox checked={picked.has(s.id)} onCheckedChange={(on) => toggle([s], on)} aria-label={t("people.select", { name: s.name })} />
      ),
    });
  }
  const chosen = [...picked.values()];
  const withCode = chosen.filter((s) => seesCode(me, classes.data, s)).map((s) => s.id);
  const parentLogins = [...new Set(chosen.flatMap((s) => s.parents.flatMap((p) => p.user_id ?? [])))];
  const sections = classes.data?.find((c) => c.id === query.class_id)?.sections ?? [];
  // A teacher whom the school has not named for any section yet
  const noOwnClass = !may(me, "SEE_STUDENTS", true) && classes.data?.length === 0;
  const done = () => { setPicked(new Map()); void reload(); };
  const shown = rows.find((r) => r.id === open);
  const close = () => { setOpen(null); setEditing(false); };
  const setStatus = (s: Student, status: Schema["StudentStatus"]) => setAsk({
    title: t(status === "LEFT" ? "people.leftAsk" : "people.backAsk", { name: s.name }),
    text: t(status === "LEFT" ? "people.leftText" : "people.backText"),
    yes: t(status === "LEFT" ? "people.hasLeft" : "people.hasReturned"),
    danger: status === "LEFT",
    said: t(status === "LEFT" ? "people.leftDone" : "people.backDone", { name: s.name }),
    // Gone before this year began: then there is no class to come back to
    fields: status === "ACTIVE" && !s.class_name && (
      <SelectField label={t("people.class")} name="section" required defaultValue="">
        <NativeSelectOption value="">{t("people.choose")}</NativeSelectOption>
        {classes.data?.flatMap((c) => c.sections.map((x) => <NativeSelectOption key={x.id} value={x.id}>{c.name}-{x.name}</NativeSelectOption>))}
      </SelectField>
    ),
    run: (f) => get(school.PUT("/api/v1/students/{id}/status", { params: { path: { id: s.id } }, body: { status, section_id: Number(f.get("section")) || undefined } })),
    done: () => { close(); toggle([s], false); void reload(); },
  });

  return (
    <>
      <Heading title={t("nav.students")}>{changes && <Button className="h-11" onClick={() => setAdding(true)}><Plus aria-hidden /> {t("people.addStudent")}</Button>}</Heading>
      <div className="flex flex-wrap gap-3">
        <SearchBox label={t("people.searchStudents")} first={params.get("search")} onSearch={onSearch} />
        <NativeSelect aria-label={t("people.class")} value={params.get("class") ?? ""} onChange={(e) => set({ class: e.target.value, section: "" })}>
          <NativeSelectOption value="">{t("people.allClasses")}</NativeSelectOption>
          {classes.data?.map((c) => <NativeSelectOption key={c.id} value={c.id}>{t("people.class")} {c.name}</NativeSelectOption>)}
        </NativeSelect>
        <NativeSelect aria-label={t("people.section")} value={params.get("section") ?? ""} disabled={!sections.length} onChange={(e) => set({ section: e.target.value })}>
          <NativeSelectOption value="">{t("people.allSections")}</NativeSelectOption>
          {sections.map((s) => <NativeSelectOption key={s.id} value={s.id}>{s.name}</NativeSelectOption>)}
        </NativeSelect>
        <NativeSelect aria-label={t("people.which")} value={left ? "1" : ""} onChange={(e) => { setPicked(new Map()); set({ left: e.target.value }); }}>
          <NativeSelectOption value="">{t("people.present")}</NativeSelectOption>
          <NativeSelectOption value="1">{t("people.gone")}</NativeSelectOption>
        </NativeSelect>
      </div>
      {chosen.length > 0 && (
        <div className="sticky top-16 z-10 flex flex-wrap items-center gap-3 rounded-xl bg-black p-3 pl-5 text-white md:top-3">
          <b className="flex-1">{t("people.selected", { n: chosen.length })}</b>
          {sends && <Button onClick={() => void go("/admin/notifications", { state: chosen.map((s) => s.student_id).join(", ") })}><Bell aria-hidden /> {t("notify.toPicked")}</Button>}
          {withCode.length > 0 && <PickedCodes students={withCode} picked={chosen.length} />}
          {givesLogins && parentLogins.length > 0 && (
            <NewPasswords count={parentLogins.length} give={give(parentLogins)} onDone={done}>
              {(start) => <Button onClick={start}><KeyRound aria-hidden /> {t("people.newForParents")}</Button>}
            </NewPasswords>
          )}
          <Button variant="outline" onClick={() => setPicked(new Map())}>{t("people.clear")}</Button>
        </div>
      )}
      <Load q={q}>
        {(d) =>
          d.rows.length ? (
            <>
              <DataTable columns={columns} rows={d.rows} id={(s) => s.id} stale={q.isPlaceholderData} />
              <Pager page={page} total={d.total} onPage={(p) => set({ page: String(p) })} />
            </>
          ) : (
            <div className="rounded-xl border"><Empty title={t(noOwnClass ? "people.noOwnClass" : "people.none")} text={t(noOwnClass ? "people.noOwnClassText" : "people.noneText")} /></div>
          )
        }
      </Load>
      <AddDialog open={adding} title={t("people.addStudent")} onClose={() => setAdding(false)}>
        {(saved) => <StudentForm onCancel={() => setAdding(false)} onSaved={saved} />}
      </AddDialog>
      <Dialog open={!!shown} onOpenChange={(o) => !o && close()} disablePointerDismissal={editing}>
        <DialogContent>
          {shown && (editing ? (
            <>
              <DialogHeader>
                <DialogTitle>{shown.name}</DialogTitle>
                <DialogDescription>{t("people.studentId")}: {shown.student_id}</DialogDescription>
              </DialogHeader>
              <EditStudent id={shown.id} onCancel={() => setEditing(false)} onSaved={() => setEditing(false)} />
            </>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>{shown.name}</DialogTitle>
                <DialogDescription>
                  {shown.class_name
                    ? <>{t("people.class")} {shown.class_name}-{shown.section_name}, {t("people.roll")} {shown.roll_no ?? "-"}</>
                    : <>{t("people.studentId")}: {shown.student_id}</>}
                </DialogDescription>
              </DialogHeader>
              <LoginCard
                title={t("people.student")} name={shown.name} loginId={shown.student_id} userId={shown.user_id}
                active={shown.is_active} used={shown.has_logged_in} canEdit={givesLogins} onDone={reload} coded
              >
                {seesCode(me, classes.data, shown) && <OneCode key={shown.id} student={shown} />}
              </LoginCard>
              {shown.parents.map((p) => (
                <LoginCard
                  key={p.user_id ?? p.name} title={t(`relation.${p.relation}`)} name={p.name} loginId={p.login_id} phone={p.phone}
                  userId={p.user_id} active={p.is_active} used={p.has_logged_in} canEdit={givesLogins} onDone={reload}
                />
              ))}
              <StudentDetails id={shown.id} />
              {changes && (
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" className="h-11" onClick={() => setEditing(true)}><Pencil aria-hidden /> {t("app.change")}</Button>
                  <Button variant="outline" className="h-11" onClick={() => setStatus(shown, left ? "ACTIVE" : "LEFT")}>
                    {left ? <UserCheck aria-hidden /> : <UserMinus aria-hidden />} {t(left ? "people.hasReturned" : "people.hasLeft")}
                  </Button>
                </div>
              )}
              <AskDialog ask={ask} onClose={() => setAsk(null)} />
            </>
          ))}
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Without what is empty. The server leaves out what this person may not see. */
function StudentDetails({ id }: { id: number }) {
  const { t } = useTranslation();
  // Not the key of the form, which must never start with old values
  const q = useQuery({ queryKey: ["admin", "student-details", id], queryFn: () => get(school.GET("/api/v1/students/{id}", { params: { path: { id } } })) });
  return (
    // While loading as high as one line of it, so that the box hardly moves
    <div className="empty:hidden [&>[role=alert]]:p-4 [&>[role=status]]:p-4">
      <Load q={q}>
        {(s) => {
          const details = [
            ["dob", s.dob && day(s.dob)], ["gender", s.gender && t(`gender.${s.gender}`)], ["blood", s.blood], ["ppp", s.ppp],
            ["srn", s.srn], ["pen", s.pen], ["apaar", s.apaar], ["address", s.address],
          ].filter(([, v]) => v);
          return details.length > 0 && (
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-xl border p-4">
              {details.map(([k, v]) => (
                <div key={k} className={k === "address" ? "col-span-2 min-w-0" : "min-w-0"}>
                  <dt className="text-sm text-muted-foreground">{t(`people.${k}`)}</dt>
                  <dd className="font-semibold break-words tabular-nums">{v}</dd>
                </div>
              ))}
            </dl>
          );
        }}
      </Load>
    </div>
  );
}

/** `coded`: a student. The code stands in `children`, and there is no password to give. */
function LoginCard({ title, name, loginId, phone, userId, active, used, canEdit, onDone, coded, children }: {
  title: string; name: string; loginId?: string | null; phone?: string | null; userId?: number | null;
  active: boolean; used: boolean; canEdit: boolean; onDone: () => void; coded?: boolean; children?: ReactNode;
}) {
  const { t } = useTranslation();
  const block = useMutation({
    mutationFn: (is_active: boolean) =>
      get(school.PUT("/api/v1/users/{user_id}/active", { params: { path: { user_id: userId! } }, body: { is_active } })),
    onSuccess: (_, on) => { toast.success(on ? t("people.allowedNow") : t("people.blockedNow")); onDone(); },
  });
  return (
    <section className="grid gap-3 rounded-xl border p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm text-muted-foreground">{title}</p>
          <p className="font-semibold">{name}</p>
          {phone && <a href={`tel:+91${phone}`} className="tabular-nums underline underline-offset-4">{phone}</a>}
        </div>
        <LoginState active={active} used={used} coded={coded} />
      </div>
      {loginId && <p>{t(coded ? "people.studentId" : "people.loginId")}: <b className="tabular-nums">{loginId}</b></p>}
      {children}
      <FormError error={block.error} />
      {canEdit && userId && (
        <div className="flex flex-wrap gap-2">
          {!coded && (
            <NewPasswords count={1} give={give([userId])} onDone={onDone}>
              {(start) => <Button onClick={start}><KeyRound aria-hidden /> {t("people.newPassword")}</Button>}
            </NewPasswords>
          )}
          <Button variant="outline" disabled={block.isPending} onClick={() => block.mutate(!active)}>
            {active ? <Ban aria-hidden /> : <Check aria-hidden />} {active ? t("people.block") : t("people.allow")}
          </Button>
        </div>
      )}
    </section>
  );
}

export function StaffPage() {
  const { t } = useTranslation();
  const me = useMe();
  const changes = may(me, "CHANGE_STAFF");
  const reload = useReload();
  const { params, set, onSearch, page } = useFilters();
  const [open, setOpen] = useState<number | null>(null);
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const role = STAFF.find((r) => r === params.get("role"));
  const query = { page, size: PAGE_SIZE, search: params.get("search") ?? undefined, role };
  const q = useQuery({
    queryKey: ["admin", "staff", query],
    queryFn: () => get(school.GET("/api/v1/staff", { params: { query } })),
    placeholderData: keepPreviousData,
  });
  const columns: Columns<Staff> = [
    {
      id: "name",
      header: t("people.name"),
      cell: ({ row: { original: s } }) => (
        <button className="min-h-10 text-left font-semibold hover:text-primary" onClick={() => setOpen(s.user_id)} aria-label={t("people.open", { name: s.name })}>
          {s.name}
        </button>
      ),
    },
    { id: "id", header: t("people.staffId"), cell: ({ row }) => row.original.login_id },
    { id: "roles", header: t("people.role"), cell: ({ row }) => row.original.roles.map((r) => t(`role.${r}`)).join(", ") },
    { id: "phone", header: t("people.phone"), cell: ({ row }) => <span className="tabular-nums">{row.original.phone}</span> },
    { id: "last", header: t("people.lastLogin"), cell: ({ row: { original: s } }) => (s.last_login_at ? when(s.last_login_at) : t("people.never")) },
    { id: "login", header: t("people.login"), cell: ({ row: { original: s } }) => <LoginState active={s.is_active} used={s.has_logged_in} /> },
  ];
  const shown = q.data?.rows.find((r) => r.user_id === open);
  const close = () => { setOpen(null); setEditing(false); };
  return (
    <>
      <Heading title={t("nav.staff")}>{changes && <Button className="h-11" onClick={() => setAdding(true)}><Plus aria-hidden /> {t("people.addStaff")}</Button>}</Heading>
      <div className="flex flex-wrap gap-3">
        <SearchBox label={t("people.searchStaff")} first={params.get("search")} onSearch={onSearch} />
        <NativeSelect aria-label={t("people.role")} value={role ?? ""} onChange={(e) => set({ role: e.target.value })}>
          <NativeSelectOption value="">{t("people.allRoles")}</NativeSelectOption>
          {STAFF.map((r) => <NativeSelectOption key={r} value={r}>{t(`role.${r}`)}</NativeSelectOption>)}
        </NativeSelect>
      </div>
      <Load q={q}>
        {(d) =>
          d.rows.length ? (
            <>
              <DataTable columns={columns} rows={d.rows} id={(s) => s.user_id} stale={q.isPlaceholderData} />
              <Pager page={page} total={d.total} onPage={(p) => set({ page: String(p) })} />
            </>
          ) : (
            <div className="rounded-xl border"><Empty title={t("people.none")} text={t("people.noneText")} /></div>
          )
        }
      </Load>
      <AddDialog open={adding} title={t("people.addStaff")} onClose={() => setAdding(false)}>
        {(saved) => <StaffForm onCancel={() => setAdding(false)} onSaved={saved} />}
      </AddDialog>
      <Dialog open={!!shown} onOpenChange={(o) => !o && close()} disablePointerDismissal={editing}>
        <DialogContent>
          {shown && (editing ? (
            <>
              <DialogHeader>
                <DialogTitle>{shown.name}</DialogTitle>
                <DialogDescription>{t("people.staffId")}: {shown.login_id}</DialogDescription>
              </DialogHeader>
              <EditStaff userId={shown.user_id} onCancel={() => setEditing(false)} onSaved={() => setEditing(false)} />
            </>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>{shown.name}</DialogTitle>
                <DialogDescription>{shown.email ?? shown.roles.map((r) => t(`role.${r}`)).join(", ")}</DialogDescription>
              </DialogHeader>
              <LoginCard
                title={shown.roles.map((r) => t(`role.${r}`)).join(", ")} name={shown.name} loginId={shown.login_id} phone={shown.phone}
                userId={shown.user_id} active={shown.is_active} used={shown.has_logged_in}
                canEdit={may(me, "MANAGE_LOGINS") && shown.user_id !== me.id} onDone={reload}
              />
              {changes && <Button variant="outline" className="h-11 w-fit" onClick={() => setEditing(true)}><Pencil aria-hidden /> {t("app.change")}</Button>}
              {may(me, "CHANGE_PERMISSIONS") && <Roles key={shown.user_id} staff={shown} onDone={reload} />}
              {may(me, "CHANGE_PERMISSIONS") && <PersonRights key={`rights-${shown.user_id}`} userId={shown.user_id} />}
            </>
          ))}
        </DialogContent>
      </Dialog>
    </>
  );
}

function Roles({ staff, onDone }: { staff: Staff; onDone: () => void }) {
  const { t } = useTranslation();
  const [roles, setRoles] = useState(staff.roles.filter((r) => STAFF.includes(r)));
  const m = useMutation({
    mutationFn: () => get(school.PUT("/api/v1/staff/{user_id}/roles", { params: { path: { user_id: staff.user_id } }, body: { roles } })),
    onSuccess: () => { toast.success(t("people.rolesSaved")); onDone(); },
  });
  return (
    <fieldset className="grid gap-1 rounded-xl border p-4">
      <legend className="px-1 font-semibold">{t("people.roles")}</legend>
      {STAFF.map((r) => (
        <label key={r} className="flex min-h-11 cursor-pointer items-center gap-3">
          <Checkbox checked={roles.includes(r)} onCheckedChange={(on) => setRoles(on ? [...roles, r] : roles.filter((x) => x !== r))} />
          {t(`role.${r}`)}
        </label>
      ))}
      <FormError error={m.error} />
      <Button variant="outline" className="mt-2 w-fit" disabled={m.isPending || !roles.length} onClick={() => m.mutate()}>
        {t("people.saveRoles")}
      </Button>
    </fieldset>
  );
}
