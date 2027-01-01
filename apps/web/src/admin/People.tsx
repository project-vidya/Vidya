import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { Bell, CalendarClock, CalendarMinus, FileBadge, KeyRound, Pencil, Plus, UserCheck, UserMinus } from "lucide-react";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate, useSearchParams } from "react-router";
import { toast } from "sonner";
import { get, school, type Schema } from "@/api";
import { AskDialog, type Ask } from "@/common/AskDialog";
import { DataTable, Heading, PAGE_SIZE, Pager, SearchBox, type Columns } from "@/common/DataTable";
import { Field, SelectField } from "@/common/fields";
import { Note } from "@/common/modules";
import { NewPasswords } from "@/common/NewPasswords";
import { Empty, FormError, Load } from "@/common/states";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { number, when } from "@/i18n";
import { ReasonField } from "./Attendance";
import { issuesTc, useIssueTc } from "./Certificates";
import { OneCode, PickedCodes, seesCode, seesCodes } from "./Codes";
import { LeaveDays } from "./LeaveDays";
import { give, LoginCard, LoginState } from "./LoginCard";
import { OpenAsAction } from "./OpenAs";
import { ParentsPart, useParentLinks } from "./Parents";
import { SalarySection } from "./PersonPay";
import { Avatar, PhotoPart } from "./Photo";
import { AddDialog, EditStaff, EditStudent, STAFF, StaffForm, StudentForm, today } from "./PersonForm";
import { day, PersonRights } from "./Rights";
import { may, useMe, useReload, uses } from "./session";

type Student = Schema["StudentRow"];
type Staff = Schema["StaffRow"];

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
  const linksParents = may(me, "LINK_PARENTS");
  const reload = useReload();
  const go = useNavigate();
  const { params, set, onSearch, page } = useFilters();
  const [picked, setPicked] = useState<Map<number, Student>>(new Map());
  const [open, setOpen] = useState<number | null>(null);
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);
  const links = useParentLinks();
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
        <button className="flex min-h-10 items-center gap-3 text-left" onClick={() => setOpen(s.id)} aria-label={t("people.open", { name: s.name })}>
          {s.photo != null && <Avatar whose={{ kind: "student", id: s.id }} photo={s.photo} name={s.name} small />}
          <span>
            <span className="block font-semibold hover:text-primary">{s.name}</span>
            {s.name_hi && <span className="block text-sm text-muted-foreground">{s.name_hi}</span>}
          </span>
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
    { id: "login", header: t("people.login"), cell: ({ row: { original: s } }) => <LoginState active={s.is_active} used={s.has_logged_in} unused={t("dashboard.neverLoggedIn")} /> },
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
  const issueTc = useIssueTc();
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
      <AddDialog open={adding} title={t("people.addStudent")} next={linksParents ? t("parents.later") : undefined} onClose={() => setAdding(false)}>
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
              <PhotoPart key={`photo-${shown.id}`} whose={{ kind: "student", id: shown.id }} photo={shown.photo} name={shown.name} canEdit={changes} onDone={reload} />
              <LoginCard
                title={t("people.student")} name={shown.name} loginId={shown.student_id} userId={shown.user_id}
                active={shown.is_active} used={shown.has_logged_in} canEdit={givesLogins} onDone={reload} coded
              >
                {seesCode(me, classes.data, shown) && <OneCode key={shown.id} student={shown} />}
              </LoginCard>
              {linksParents ? <ParentsPart key={shown.id} id={shown.id} canEdit={givesLogins} add={links.add} onStart={links.start} onDone={reload} /> : shown.parents.map((p) => (
                <LoginCard
                  key={p.user_id ?? p.name} title={[t(`relation.${p.relation}`), p.first_contact && shown.parents.length > 1 && t("parents.first")].filter(Boolean).join(", ")} name={p.name} loginId={p.login_number} phone={p.phone}
                  userId={p.user_id} active={p.is_active} used={p.has_logged_in} canEdit={givesLogins} onDone={reload}
                />
              ))}
              <StudentDetails id={shown.id} />
              {may(me, "SEE_STUDENT_LEAVE") && uses(me, "ATTENDANCE") && (
                <Link to={`/admin/student-leave?student=${shown.id}`} className={buttonVariants({ variant: "outline", className: "h-11 justify-self-start" })}>
                  <CalendarMinus aria-hidden /> {t("studentLeave.ofStudent")}
                </Link>
              )}
              {changes && (
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" className="h-11" onClick={() => setEditing(true)}><Pencil aria-hidden /> {t("app.change")}</Button>
                  <Button variant="outline" className="h-11" onClick={() => setStatus(shown, left ? "ACTIVE" : "LEFT")}>
                    {left ? <UserCheck aria-hidden /> : <UserMinus aria-hidden />} {t(left ? "people.hasReturned" : "people.hasLeft")}
                  </Button>
                  {!left && issuesTc(me) && (
                    <Button variant="outline" className="h-11" onClick={() => setAsk(issueTc(shown, close))}><FileBadge aria-hidden /> {t("desk.issueTc")}</Button>
                  )}
                </div>
              )}
              <AskDialog ask={ask} onClose={() => setAsk(null)} />
            </>
          ))}
          {shown && links.box}
        </DialogContent>
      </Dialog>
      {!shown && links.box}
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
  const left = params.get("left") === "1" || undefined;
  const query = { page, size: PAGE_SIZE, search: params.get("search") ?? undefined, role, left };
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
        <button className="flex min-h-10 items-center gap-3 text-left" onClick={() => setOpen(s.user_id)} aria-label={t("people.open", { name: s.name })}>
          {s.photo != null && <Avatar whose={{ kind: "staff", id: s.user_id }} photo={s.photo} name={s.name} small />}
          <span className="grid content-center justify-items-start gap-1">
            <span className="font-semibold hover:text-primary">{s.name}</span>
            <LastDay on={s.left_on} />
          </span>
        </button>
      ),
    },
    { id: "id", header: t("people.staffId"), cell: ({ row }) => row.original.login_id },
    { id: "job", header: t("people.job"), cell: ({ row }) => row.original.job_title && <span className="block max-w-56 min-w-32 break-words whitespace-normal">{row.original.job_title}</span> },
    { id: "roles", header: t("people.role"), cell: ({ row }) => row.original.roles.map((r) => t(`role.${r}`)).join(", ") },
    { id: "phone", header: t("people.phone"), cell: ({ row }) => <span className="tabular-nums">{row.original.phone}</span> },
    { id: "last", header: t("people.lastLogin"), cell: ({ row: { original: s } }) => (s.last_login_at ? when(s.last_login_at) : t("people.never")) },
    { id: "login", header: t("people.login"), cell: ({ row: { original: s } }) => (hasLeft(s) ? <Badge variant="outline">{t("people.staffGone")}</Badge> : <LoginState active={s.is_active} used={s.has_logged_in} />) },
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
        <NativeSelect aria-label={t("people.whichStaff")} value={left ? "1" : ""} onChange={(e) => set({ left: e.target.value })}>
          <NativeSelectOption value="">{t("people.staffHere")}</NativeSelectOption>
          <NativeSelectOption value="1">{t("people.staffGone")}</NativeSelectOption>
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
                <DialogDescription>{[`${t("people.staffId")}: ${shown.login_id}`, shown.job_title, shown.email].filter(Boolean).join(", ")}</DialogDescription>
              </DialogHeader>
              <PhotoPart key={`photo-${shown.user_id}`} whose={{ kind: "staff", id: shown.user_id }} photo={shown.photo} name={shown.name} canEdit={changes} onDone={reload} />
              <LoginCard
                title={shown.roles.map((r) => t(`role.${r}`)).join(", ")} name={shown.name} loginId={shown.login_number} phone={shown.phone}
                userId={shown.user_id} active={shown.is_active} used={shown.has_logged_in} state={hasLeft(shown) && <Badge variant="outline">{t("people.staffGone")}</Badge>}
                // The login of somebody who has left opens nothing any more, but for the own children
                canEdit={may(me, "MANAGE_LOGINS") && shown.user_id !== me.id && (!hasLeft(shown) || shown.roles.includes("PARENT"))} onDone={reload}
              />
              {shown.is_active && shown.has_logged_in && !shown.roles.some((role) => role === "SCHOOL_ADMIN" || role === "PRINCIPAL") && (
                <OpenAsAction key={shown.user_id} userId={shown.user_id} name={shown.name} />
              )}
              {may(me, "SEE_STAFF_LEAVE") && <LeaveDays key={`leave-${shown.user_id}`} userId={shown.user_id} name={shown.name} />}
              {shown.left_on && <StillNamed key={`named-${shown.user_id}`} userId={shown.user_id} />}
              {changes && (
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" className="h-11" onClick={() => setEditing(true)}><Pencil aria-hidden /> {t("app.change")}</Button>
                  {shown.user_id !== me.id && <Leaving staff={shown} onDone={() => { close(); void reload(); }} />}
                </div>
              )}
              {may(me, "SEE_SALARIES") && uses(me, "PAYROLL") && <SalarySection key={`salary-${shown.user_id}`} userId={shown.user_id} />}
              {may(me, "CHANGE_PERMISSIONS") && <Roles key={shown.user_id} staff={shown} onDone={reload} />}
              {may(me, "CHANGE_PERMISSIONS") && <PersonRights key={`rights-${shown.user_id}`} userId={shown.user_id} />}
            </>
          ))}
        </DialogContent>
      </Dialog>
    </>
  );
}

/** The last working day is over. It still counts itself. */
const hasLeft = (s: Pick<Staff, "left_on">) => !!s.left_on && s.left_on < today();

/** For somebody who leaves or has left */
function LastDay({ on }: { on?: string | null }) {
  const { t } = useTranslation();
  return on && <Badge variant="outline" className="tabular-nums">{t("people.lastDayOn", { day: day(on) })}</Badge>;
}

const useDetail = (userId: number) => useQuery({ queryKey: ["admin", "staff-details", userId], queryFn: () => get(school.GET("/api/v1/staff/{user_id}", { params: { path: { user_id: userId } } })) });

/** Lessons and subjects that still have the name of somebody who leaves, and where they can be given to somebody else. */
function StillNamed({ userId }: { userId: number }) {
  const { t } = useTranslation();
  const me = useMe();
  const { data } = useDetail(userId);
  const { lessons = 0, subjects = 0, classes = 0 } = data?.still_named ?? {};
  // It only helps: without an answer nothing is missing that anybody waits for
  if (!lessons && !subjects && !classes) return null;
  const link = buttonVariants({ variant: "outline", className: "h-auto min-h-11 py-2 text-center whitespace-normal" });
  return (
    <section className="grid min-w-0 gap-2 rounded-xl border p-4">
      <h3 className="font-semibold">{t("people.stillNamed")}</h3>
      <ul className="grid list-disc gap-1 pl-5 tabular-nums">
        {lessons > 0 && <li>{t("people.stillLessons", { n: number(lessons) })}</li>}
        {subjects > 0 && <li>{t("people.stillSubjects", { n: number(subjects) })}</li>}
        {classes > 0 && <li>{t("people.stillClasses", { n: number(classes) })}</li>}
      </ul>
      <p className="text-muted-foreground">{t("people.stillText")}</p>
      <div className="flex flex-wrap gap-2 empty:hidden">
        {lessons > 0 && may(me, "SEE_TIMETABLE") && uses(me, "TIMETABLE") && <Link to={`/admin/timetable?teacher=${userId}`} className={link}>{t("people.toTimetable")}</Link>}
        {subjects + classes > 0 && may(me, "SEE_SCHOOL") && <Link to="/admin/setup" className={link}>{t("people.toSetup")}</Link>}
      </div>
    </section>
  );
}

/** Somebody leaves the school, on another day than was said, or not after all. */
function Leaving({ staff: s, onDone }: { staff: Staff; onDone: () => void }) {
  const { t } = useTranslation();
  const [ask, setAsk] = useState<Ask | null>(null);
  const over = hasLeft(s);
  const save = (last_day: string | null, f: FormData) =>
    get(school.PUT("/api/v1/staff/{user_id}/leaving", { params: { path: { user_id: s.user_id } }, body: { last_day, back_on: (f.get("back_on") as string | null) || undefined, reason: f.get("reason") as string } }));
  const askDay = () => setAsk({
    title: t(s.left_on ? "people.changeLastDayAsk" : "people.leavesAsk", { name: s.name }),
    text: t("people.leavesText", { name: s.name }),
    fields: <LeavingFields staff={s} />,
    said: t("people.leavesDone"),
    run: (f) => save(f.get("last_day") as string, f),
    done: onDone,
  });
  const askStays = () => setAsk({
    title: t(over ? "people.backAsk" : "people.staysAsk", { name: s.name }),
    text: t(over ? "people.cameBackText" : "people.staysText"),
    fields: <>{over && <Field label={`${t("people.backOn")} *`} help={t("people.backOnHelp")} name="back_on" type="date" defaultValue={today()} min={s.left_on ?? undefined} max={today()} required />}<ReasonField /></>,
    yes: t(over ? "people.cameBack" : "people.stays"),
    said: over ? t("people.backDone", { name: s.name }) : undefined,
    run: (f) => save(null, f),
    done: onDone,
  });
  return (
    <>
      {s.left_on && <Button variant="outline" className="h-11" onClick={askStays}><UserCheck aria-hidden /> {t(over ? "people.cameBack" : "people.stays")}</Button>}
      <Button variant="outline" className="h-11" onClick={askDay}>
        {s.left_on ? <CalendarClock aria-hidden /> : <UserMinus aria-hidden />} {t(s.left_on ? "people.changeLastDay" : "people.leaves")}
      </Button>
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </>
  );
}

function LeavingFields({ staff: s }: { staff: Staff }) {
  const { t } = useTranslation();
  const { data } = useDetail(s.user_id);
  const now = today();
  return (
    <>
      {s.roles.includes("PARENT") && <Note>{t("people.leavesParent", { name: s.name })}</Note>}
      <Field
        label={`${t("people.lastDay")} *`} name="last_day" type="date" defaultValue={s.left_on ?? now} required
        // At most a year ahead
        min={data?.joined_on ?? "1930-01-01"} max={`${Number(now.slice(0, 4)) + 1}${now.slice(4)}`}
      />
      <ReasonField />
      <StillNamed userId={s.user_id} />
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
