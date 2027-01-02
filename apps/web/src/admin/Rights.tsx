import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Check, ChevronRight, CircleAlert, Pencil, ShieldCheck, UsersRound, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { toast } from "sonner";
import { get, school, type Schema } from "@/api";
import { AskDialog, type Ask } from "@/common/AskDialog";
import { Heading, PAGE_SIZE, Pager } from "@/common/DataTable";
import { Field, SelectField } from "@/common/fields";
import { Empty, FormError, Load } from "@/common/states";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { cn } from "@/lib/utils";
import { today } from "./PersonForm";
import { useMe, useReload, uses } from "./session";

type Permission = Schema["Permission"];
type Reach = Schema["Reach"];
type Role = Schema["Role"];
type Info = Schema["PermissionInfo"];

const GROUPS = ["families", "staff", "school", "messages", "safety"] as const;
/** Where each right stands on the page. A new one on the server does not compile until it has a place. */
const GROUP: Record<Permission, (typeof GROUPS)[number]> = {
  SEE_STUDENTS: "families",
  SEE_PARENT_PHONES: "families",
  SEE_PRIVATE_DETAILS: "families",
  CHANGE_STUDENTS: "families",
  LINK_PARENTS: "families",
  STUDENT_CODES: "families",
  SEE_ATTENDANCE: "families",
  MARK_ATTENDANCE: "families",
  CORRECT_ATTENDANCE: "families",
  SEE_STUDENT_LEAVE: "families",
  DECIDE_STUDENT_LEAVE: "families",
  SEE_HOMEWORK: "families",
  SET_HOMEWORK: "families",
  SEE_MARKS: "families",
  ENTER_MARKS: "families",
  LOCK_MARKS: "families",
  CORRECT_MARKS: "families",
  MANAGE_EXAMS: "school",
  CHANGE_SYLLABUS: "school",
  MANAGE_ADMISSIONS: "families",
  WRITE_REMARKS: "families",
  PUBLISH_REPORT_CARDS: "school",
  SEE_REQUESTS: "families",
  ANSWER_REQUESTS: "families",
  ISSUE_CERTIFICATES: "families",
  SEE_PTM: "families",
  SETUP_PTM: "families",
  SEE_FEES: "school",
  COLLECT_FEES: "school",
  MANAGE_FEES: "school",
  SEE_LIBRARY: "school",
  MANAGE_LIBRARY: "school",
  SEE_STAFF: "staff",
  CHANGE_STAFF: "staff",
  MANAGE_LOGINS: "staff",
  SEE_STAFF_ATTENDANCE: "staff",
  MARK_STAFF_ATTENDANCE: "staff",
  SEE_STAFF_LEAVE: "staff",
  DECIDE_STAFF_LEAVE: "staff",
  SEE_SALARIES: "staff",
  PREPARE_PAYROLL: "staff",
  APPROVE_PAYROLL: "staff",
  CHANGE_CALENDAR: "school",
  CHANGE_EVENTS: "school",
  SEE_TIMETABLE: "school",
  CHANGE_TIMETABLE: "school",
  SEE_SCHOOL: "school",
  CHANGE_CLASSES: "school",
  MANAGE_YEAR: "school",
  SEND_NOTIFICATIONS: "messages",
  SEE_BUSES: "messages",
  CHANGE_BUSES: "messages",
  SEE_LOG: "safety",
  OPEN_AS: "safety",
  CHANGE_PERMISSIONS: "safety",
};
/** Asked about once before a role gets them */
const ASK_FIRST: Permission[] = ["MANAGE_LOGINS", "LINK_PARENTS", "STUDENT_CODES", "CHANGE_STAFF", "CHANGE_STUDENTS", "CHANGE_CLASSES", "MANAGE_YEAR", "SEE_SALARIES", "PREPARE_PAYROLL", "APPROVE_PAYROLL", "CORRECT_MARKS", "COLLECT_FEES", "MANAGE_FEES"];
/** From less to more */
const REACHES: Reach[] = ["NONE", "CLASS", "TAUGHT", "SCHOOL"];
/** Side by side only where there is room for three roles. Below that one role is shown at a time. */
const COLUMNS = "xl:grid xl:grid-cols-[minmax(0,1fr)_8rem_8rem_13rem] xl:gap-x-5";

export const day = (iso: string) => iso.split("-").reverse().join("/");
const useAccess = () => useQuery({ queryKey: ["admin", "access"], queryFn: () => get(school.GET("/api/v1/access")) });

/** Only a teacher has classes, so for everybody else it is yes or no. What is set now always stays in the list. */
const choices = (info: Info, teacher: boolean, now: Reach) =>
  REACHES.filter((r) => r === "NONE" || r === "SCHOOL" || r === now || (info.by_section && teacher));

/** What has to be on for the whole school before this right does anything */
const missing = (info: Info, reach: (p: Permission) => Reach | undefined) =>
  reach(info.permission) === "NONE" ? [] : info.needs.filter((n) => reach(n) !== "SCHOOL");

function useWords() {
  const { t } = useTranslation();
  return {
    name: (p: Permission) => t(`rights.${p}.name`),
    line: (p: Permission) => t(`rights.${p}.line`),
    names: (all: Permission[]) => all.map((p) => t(`rights.${p}.name`)).join(", "),
    reach: (info: Info, r: Reach) => (info.by_section ? t(`rights.reach.${r}`) : t(r === "NONE" ? "app.no" : "app.yes")),
  };
}

function Note({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-start gap-2 text-sm font-medium">
      <CircleAlert className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden /> <span className="min-w-0">{children}</span>
    </p>
  );
}

/** For a right of a part that the school does not use now */
function OffNote({ info }: { info: Info }) {
  const { t } = useTranslation();
  const me = useMe();
  return info.module && !uses(me, info.module) && <Note>{t("moduleOff.right")}</Note>;
}

function TwoStepNotice() {
  const { t } = useTranslation();
  return (
    <section className="flex flex-wrap items-center justify-between gap-4 rounded-xl bg-black p-5 text-white">
      <div className="min-w-0 flex-1 basis-60">
        <p className="text-lg font-bold">{t("rights.lookOnly")}</p>
        <p className="text-[#c3cbd5]">{t("rights.lookOnlyText")}</p>
      </div>
      <Link to="/admin/account" className={buttonVariants({ className: "h-11" })}>{t("rights.toAccount")}</Link>
    </section>
  );
}

// ── The page: what each role may do ─────────────────────────────────────────

export function RightsPage() {
  const { t } = useTranslation();
  const words = useWords();
  const locked = !useMe().two_step;
  const q = useAccess();
  const [role, setRole] = useState<Role>("PRINCIPAL");
  const [ask, setAsk] = useState<Ask | null>(null);
  const [who, setWho] = useState<Info | null>(null);

  return (
    <>
      <Heading title={t("rights.title")} text={t("rights.text")} />
      {locked && <TwoStepNotice />}
      <section className="flex items-start gap-3 rounded-xl border p-4">
        <ShieldCheck className="mt-0.5 size-6 shrink-0 text-primary" aria-hidden />
        <div className="grid min-w-0 gap-1">
          <p className="font-bold">{t("rights.admin")}</p>
          <p className="text-muted-foreground">{t("rights.adminText")}</p>
          <p className="text-muted-foreground">{t("rights.others")}</p>
        </div>
      </section>
      <Load q={q}>
        {(d) => {
          const roles = d.roles.filter((r) => r.role !== "SCHOOL_ADMIN");
          const reachOf = (r: Schema["RoleRights"]) => (p: Permission) => r.rights.find((x) => x.permission === p)?.reach;
          // Only the chosen role on a phone, all of them side by side on a wide screen
          const only = (r: Role) => (r === role ? "" : "max-xl:hidden");
          return (
            // Not a grid: in one, the sticky lines below would not leave their own row
            <div className="flex min-w-0 flex-col gap-6">
              <div role="group" aria-label={t("rights.show")} className="sticky top-16 z-10 -mx-4 grid grid-cols-3 gap-2 border-b bg-white px-4 py-2 md:top-0 xl:hidden">
                {roles.map((r) => (
                  <button
                    key={r.role} aria-pressed={r.role === role} onClick={() => setRole(r.role)}
                    className="min-h-11 min-w-0 rounded-lg border border-input px-1 font-semibold aria-pressed:border-black aria-pressed:bg-black aria-pressed:text-white"
                  >
                    {t(`role.${r.role}`)}
                  </button>
                ))}
              </div>
              {/* The names stand on every switch as well, for those who hear the page */}
              <div className={cn("sticky top-0 z-10 hidden rounded-xl bg-black px-5 py-3 font-semibold text-white", COLUMNS)} aria-hidden>
                <span>{t("rights.right")}</span>
                {roles.map((r) => <span key={r.role}>{t(`role.${r.role}`)}</span>)}
              </div>
              {GROUPS.map((g) => (
                <section key={g} className="grid min-w-0 gap-2">
                  <h2 className="text-xl font-bold">{t(`rights.group.${g}`)}</h2>
                  {g === "families" && <p className="text-muted-foreground">{t("rights.reachHelp")}</p>}
                  <ul className="divide-y rounded-xl border">
                    {d.permissions.filter((p) => GROUP[p.permission] === g && p.permission !== "OPEN_AS").map((p) => (
                      <li key={p.permission} className={cn("flex flex-wrap items-start justify-between gap-x-4 gap-y-2 p-4 xl:px-5", COLUMNS)}>
                        <div className="w-full min-w-0">
                          <h3 className="text-base font-semibold">{words.name(p.permission)}</h3>
                          <p className="max-w-prose text-muted-foreground">{words.line(p.permission)}</p>
                          <OffNote info={p} />
                        </div>
                        {p.admin_only ? (
                          <p className="flex min-h-11 items-center font-semibold xl:col-span-3">{t("rights.adminOnly")}</p>
                        ) : roles.map((r) => (
                          <div key={r.role} className={cn("min-w-0", only(r.role))}>
                            <RoleRight role={r.role} info={p} reach={reachOf(r)(p.permission) ?? "NONE"} missing={missing(p, (x) => (x === p.permission ? "SCHOOL" : reachOf(r)(x)))} locked={locked} onAsk={setAsk} />
                          </div>
                        ))}
                        <button
                          className="flex min-h-11 items-center gap-2 font-medium underline underline-offset-4 hover:text-primary xl:col-start-1 xl:justify-self-start"
                          onClick={() => setWho(p)}
                        >
                          <UsersRound className="size-4 shrink-0" aria-hidden /> {t("rights.who")}<span className="sr-only"> {words.name(p.permission)}</span>
                        </button>
                        {!p.admin_only && roles.map((r) => {
                          const m = missing(p, reachOf(r));
                          return m.length > 0 && (
                            <div key={r.role} className={cn("w-full xl:col-span-full", only(r.role))}>
                              <Note><b>{t(`role.${r.role}`)}:</b> {t("rights.needs", { rights: words.names(m) })}</Note>
                            </div>
                          );
                        })}
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          );
        }}
      </Load>
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
      <Dialog open={!!who} onOpenChange={(o) => !o && setWho(null)}>
        <DialogContent>{who && <WhoHas key={who.permission} info={who} />}</DialogContent>
      </Dialog>
    </>
  );
}

/** One switch, saved by itself. The new value shows at once, and the old one again when saving failed. */
function RoleRight({ role, info, reach, missing, locked, onAsk }: {
  role: Role;
  info: Info;
  reach: Reach;
  /** Would do nothing without these */
  missing: Permission[];
  locked: boolean;
  onAsk: (ask: Ask) => void;
}) {
  const { t } = useTranslation();
  const words = useWords();
  const client = useQueryClient();
  const reload = useReload();
  const { permission } = info;
  const m = useMutation({
    mutationFn: (to: Reach) => get(school.PUT("/api/v1/access/roles/{role}/{permission}", { params: { path: { role, permission } }, body: { reach: to } })),
    onSuccess: (_, to) => {
      client.setQueryData<Schema["Access"]>(["admin", "access"], (old) => old && {
        ...old,
        roles: old.roles.map((r) => (r.role !== role ? r : { ...r, rights: r.rights.map((x) => (x.permission === permission ? { ...x, reach: to } : x)) })),
      });
      void reload();
    },
    // It may be saved all the same, and only the answer was lost
    onError: () => void reload(),
  });
  const { isSuccess, reset } = m;
  useEffect(() => {
    if (!isSuccess) return;
    const timer = setTimeout(reset, 4000);
    return () => clearTimeout(timer);
  }, [isSuccess, reset]);

  const now = m.isPending ? m.variables : reach;
  const list = choices(info, role === "TEACHER", now);
  const label = `${t(`role.${role}`)}: ${words.name(permission)}`;
  // Not `disabled` while saving: that would throw the keyboard out of the switch
  const change = (to: Reach) => {
    if (m.isPending || to === reach) return;
    if (reach !== "NONE" || !ASK_FIRST.includes(permission)) return m.mutate(to);
    onAsk({
      title: t("rights.ask", { role: t(`role.${role}`), right: words.name(permission) }),
      text: missing.length ? words.line(permission) : `${words.line(permission)} ${t("rights.askText")}`,
      fields: missing.length > 0 && <Note>{t("rights.needs", { rights: words.names(missing) })}</Note>,
      yes: t("rights.allow"),
      run: () => m.mutateAsync(to),
    });
  };

  return (
    <>
      {list.length > 2 ? (
        <NativeSelect
          aria-label={label} value={now} disabled={locked} aria-busy={m.isPending} onChange={(e) => change(e.target.value as Reach)}
          className="w-52 max-w-full has-[select:disabled]:opacity-100 [&_select]:font-semibold [&_select:disabled]:bg-secondary"
        >
          {list.map((r) => <NativeSelectOption key={r} value={r}>{words.reach(info, r)}</NativeSelectOption>)}
        </NativeSelect>
      ) : (
        <button
          role="switch" aria-checked={now !== "NONE"} aria-label={label} aria-busy={m.isPending} disabled={locked}
          onClick={() => change(now === "NONE" ? "SCHOOL" : "NONE")}
          className="group flex min-h-11 min-w-24 items-center gap-2.5 rounded-lg font-semibold disabled:cursor-not-allowed"
        >
          <span className="flex h-7 w-12 shrink-0 items-center rounded-full border-2 border-input bg-white px-0.5 transition-colors group-aria-checked:border-primary group-aria-checked:bg-primary group-[[aria-checked=true]:disabled]:border-muted-foreground group-[[aria-checked=true]:disabled]:bg-muted-foreground">
            <span className="size-5 rounded-full bg-input transition-transform group-aria-checked:translate-x-5 group-aria-checked:bg-white" />
          </span>
          {t(now === "NONE" ? "app.no" : "app.yes")}
        </button>
      )}
      <p role="status" className="flex min-h-5 items-center gap-1 text-sm font-medium">
        {m.isPending ? t("rights.saving") : m.isSuccess && <><Check className="size-4 text-success" aria-hidden /> {t("app.saved")}</>}
      </p>
      {m.isError && <div className="text-sm"><FormError error={m.error} /></div>}
    </>
  );
}

// ── Who has a right ─────────────────────────────────────────────────────────

/** The people who have it now. A press on one shows the rights of that person in the same box. */
function WhoHas({ info }: { info: Info }) {
  const { t } = useTranslation();
  const words = useWords();
  const { permission } = info;
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<Schema["Holder"] | null>(null);
  const [last, setLast] = useState<number>();
  const q = useQuery({
    queryKey: ["admin", "access", permission, page],
    queryFn: () => get(school.GET("/api/v1/access/permissions/{permission}/people", { params: { path: { permission }, query: { page, size: PAGE_SIZE } } })),
    placeholderData: keepPreviousData,
  });
  if (open) {
    return (
      <>
        <Button variant="outline" className="h-11 justify-self-start" autoFocus onClick={() => { setLast(open.user_id); setOpen(null); }}>
          <ArrowLeft aria-hidden /> {t("app.back")}
        </Button>
        <DialogHeader>
          <DialogTitle>{open.name}</DialogTitle>
          <DialogDescription>{t("people.staffId")}: {open.login_id}</DialogDescription>
        </DialogHeader>
        <PersonRights userId={open.user_id} />
      </>
    );
  }
  return (
    <>
      <DialogHeader>
        <DialogTitle className="pr-8">{words.name(permission)}</DialogTitle>
        <DialogDescription>{t("rights.whoText")}</DialogDescription>
      </DialogHeader>
      <Load q={q}>
        {(d) => (
          <>
            {d.rows.length ? (
              <ul className={cn("min-w-0 divide-y rounded-xl border transition-opacity", q.isPlaceholderData && "opacity-60")} aria-busy={q.isPlaceholderData}>
                {d.rows.map((p) => (
                  <li key={p.user_id}>
                    <button className="flex w-full items-center gap-3 px-4 py-3 text-left hover:text-primary" autoFocus={p.user_id === last} onClick={() => setOpen(p)}>
                      <span className="min-w-0 flex-1 break-words">
                        <b className="block">{p.name}</b>
                        <span className="block text-sm text-muted-foreground">{p.roles.map((r) => t(`role.${r}`)).join(", ")}</span>
                        <span className="block text-sm text-foreground">
                          {info.by_section && `${words.reach(info, p.reach)}. `}
                          {t(p.own ? "rights.own" : "rights.byRole")}
                          {p.ends_on && `, ${t("rights.until", { date: day(p.ends_on) })}`}
                        </span>
                      </span>
                      <ChevronRight className="size-5 shrink-0" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            ) : <Empty title={t("rights.nobody")} />}
            <div className="empty:hidden [&_button]:h-11"><Pager page={page} total={d.total} onPage={setPage} /></div>
          </>
        )}
      </Load>
    </>
  );
}

// ── One person ──────────────────────────────────────────────────────────────

/** What one staff member may do now, and more or less than the role. Stands inside a dialog that names the person. */
export function PersonRights({ userId }: { userId: number }) {
  const { t } = useTranslation();
  const words = useWords();
  const locked = !useMe().two_step;
  const access = useAccess();
  const q = useQuery({
    queryKey: ["admin", "access-person", userId],
    queryFn: () => get(school.GET("/api/v1/access/people/{user_id}", { params: { path: { user_id: userId } } })),
  });
  return (
    <Load q={q}>
      {(person) => person.roles.includes("SCHOOL_ADMIN") ? (
        <p className="flex items-start gap-3 rounded-xl border p-4 font-semibold">
          <ShieldCheck className="size-6 shrink-0 text-primary" aria-hidden /> {t("rights.personAdmin")}
        </p>
      ) : (
        <Load q={access}>
          {(d) => {
            const set = (p: Permission) => {
              const r = person.rights.find((x) => x.permission === p);
              return r?.own?.reach ?? r?.by_role;
            };
            return (
              <section className="grid min-w-0 gap-4">
                <h3 className="text-lg font-bold">{t("rights.person")}</h3>
                {locked && <TwoStepNotice />}
                {GROUPS.map((g) => {
                  const rows = d.permissions.filter((p) => GROUP[p.permission] === g && !p.admin_only);
                  return (
                    <div key={g} className="grid min-w-0 gap-2">
                      <h4 className="font-semibold text-muted-foreground">{t(`rights.group.${g}`)}</h4>
                      <ul className="divide-y rounded-xl border">
                        {rows.map((info) => {
                          const right = person.rights.find((x) => x.permission === info.permission);
                          const lacks = words.names(missing(info, set));
                          return right && (
                            <PersonRight key={info.permission} userId={userId} teacher={person.roles.includes("TEACHER")} info={info} right={right} lacks={lacks} locked={locked} />
                          );
                        })}
                      </ul>
                    </div>
                  );
                })}
              </section>
            );
          }}
        </Load>
      )}
    </Load>
  );
}

function PersonRight({ userId, teacher, info, right, lacks, locked }: {
  userId: number; teacher: boolean; info: Info; right: Schema["PersonRight"]; lacks: string; locked: boolean;
}) {
  const { t } = useTranslation();
  const words = useWords();
  const reload = useReload();
  const { permission } = info;
  const { own, by_role } = right;
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<Reach | "">("");
  const button = useRef<HTMLButtonElement>(null);
  const m = useMutation({
    mutationFn: (body: Schema["SetPersonRight"]) =>
      get(school.PUT("/api/v1/access/people/{user_id}/{permission}", { params: { path: { user_id: userId, permission } }, body })),
    onSuccess: () => { toast.success(t("app.saved")); void reload(); close(); },
    // It may be saved all the same, and only the answer was lost
    onError: () => void reload(),
  });
  const close = () => { setOpen(false); m.reset(); button.current?.focus(); };
  const start = () => { setChoice(own?.reach ?? ""); setOpen(true); };
  const more = own ? REACHES.indexOf(own.reach) - REACHES.indexOf(by_role) : 0;
  const has = right.now !== "NONE";
  const Icon = has ? Check : X;

  return (
    <li className="grid min-w-0 gap-3 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-semibold">{words.name(permission)}</p>
          <p className="flex items-center gap-1.5">
            <Icon className={cn("size-4 shrink-0", has ? "text-success" : "text-muted-foreground")} strokeWidth={3} aria-hidden />
            {words.reach(info, right.now)}
          </p>
          <p className={cn("text-sm", own ? "font-semibold" : "text-muted-foreground")}>
            {t(!own ? "rights.byRole" : more > 0 ? "rights.more" : more < 0 ? "rights.less" : "rights.own")}
            {own?.ends_on && `, ${t("rights.until", { date: day(own.ends_on) })}`}
          </p>
        </div>
        <Button ref={button} variant="outline" className="h-11 max-sm:px-3" disabled={locked} aria-expanded={open} onClick={() => (open ? close() : start())}>
          <Pencil aria-hidden /> {t("app.change")}<span className="sr-only"> {words.name(permission)}</span>
        </Button>
      </div>
      <OffNote info={info} />
      {lacks && <Note>{t("rights.needs", { rights: lacks })}</Note>}
      {open && (
        <form
          className="grid gap-4 border-t pt-3"
          onSubmit={(e) => {
            e.preventDefault();
            const ends_on = new FormData(e.currentTarget).get("ends_on") as string | null;
            m.mutate({ reach: choice || null, ends_on: (choice && ends_on) || null });
          }}
        >
          <p className="text-sm text-muted-foreground">{words.line(permission)}</p>
          <SelectField label={t("rights.may")} value={choice} autoFocus onChange={(e) => setChoice(e.target.value as Reach | "")}>
            <NativeSelectOption value="">{t("rights.byRole")}: {words.reach(info, by_role)}</NativeSelectOption>
            {choices(info, teacher, own?.reach ?? "NONE").map((r) => <NativeSelectOption key={r} value={r}>{words.reach(info, r)}</NativeSelectOption>)}
          </SelectField>
          {choice && <Field label={t("rights.lastDay")} help={t("rights.lastDayHelp")} name="ends_on" type="date" min={today()} defaultValue={own?.ends_on ?? ""} />}
          <FormError error={m.error} />
          <DialogFooter className="pt-0">
            <Button type="button" variant="outline" className="h-11" onClick={close}>{t("app.cancel")}</Button>
            <Button type="submit" className="h-11" disabled={m.isPending}>{m.isPending ? t("rights.saving") : t("app.save")}</Button>
          </DialogFooter>
        </form>
      )}
    </li>
  );
}
