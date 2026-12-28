import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { ArrowLeft, ChevronDown, ChevronRight, Plus, UserPlus } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject, type SyntheticEvent } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Failure, get, school, type Schema } from "@/api";
import { SearchBox } from "@/common/DataTable";
import { Choice, Field } from "@/common/fields";
import { Note } from "@/common/modules";
import { Passwords, type ShownPassword } from "@/common/NewPasswords";
import { FormError, Load } from "@/common/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { number } from "@/i18n";
import { cn } from "@/lib/utils";
import { LoginCard, LoginState } from "./LoginCard";
import { childName, childNames, opensWith, PersonInfo, SamePeople, seen, useInFull, useNotByYou, useSettled, type Person } from "./Person";
import { Relation } from "./PersonForm";
import { useReload } from "./session";

type Student = Schema["LinkedChild"];
type Linked = Schema["LinkedParent"];
type Changed = Schema["ParentsChanged"];
type With<T extends string> = { kind: T; student: Student; parents: Linked[]; parent: Linked };
/** What the office has started, with the family as it was on the screen */
type Act = { kind: "add"; student: Student; parents: Linked[] } | With<"first"> | With<"remove"> | With<"separate"> | With<"join">;
/** The last step hands the answer over with the words for the message */
type Done = (r: Changed, said: string) => void;

const REASON_MAX = 300;
/** The server finds this many */
const FOUND_MAX = 20;
const personOf = (p: Linked): Person => ({ ...p, user_id: p.user_id!, login_id: p.login_id! });

/**
 * The box for all changes, and what starts one. The page holds it, not the box of the student: first
 * passwords and new login IDs are shown once, so they also show when that box has gone meanwhile.
 */
export function useParentLinks() {
  const reload = useReload();
  const [act, setAct] = useState<Act | null>(null);
  const [made, setMade] = useState<{ logins: ShownPassword[] } & Pick<Changed, "renamed" | "instead">>();
  // After a change the button that started it may be gone, with its parent. This one stays
  const add = useRef<HTMLButtonElement>(null);
  const saved = useRef(false);
  // Not one that was started while the answer was on its way
  const end = (a: Act) => setAct((now) => (now === a ? null : now));
  const close = () => { setMade(undefined); setAct(null); };
  const done = (a: Act): Done => (r, said) => {
    toast.success(said);
    saved.current = true;
    if (r.logins.length || r.renamed.length || r.instead.length) {
      const logins = r.logins.map((l) => ({ ...l, children: childNames(l.children) }));
      setMade((old) => ({ logins: [...(old?.logins ?? []), ...logins], renamed: [...(old?.renamed ?? []), ...r.renamed], instead: [...(old?.instead ?? []), ...r.instead] }));
    }
    end(a);
    void reload();
  };
  const box = (
    // What is shown only once goes with its own button, not with Escape
    <Dialog open={!!act || !!made} onOpenChange={(o) => !o && !made && close()} disablePointerDismissal>
      <DialogContent data-print={made ? "" : undefined} showCloseButton={!made} finalFocus={() => (saved.current && add.current) || true}>
        {made ? <Passwords list={made.logins} renamed={made.renamed} instead={made.instead} onClose={close} /> : act && <Flow act={act} onDone={done(act)} onClose={() => end(act)} />}
      </DialogContent>
    </Dialog>
  );
  const start = (a: Act) => { saved.current = false; setAct(a); };
  return { start, box, add };
}

function Flow({ act, onDone, onClose }: { act: Act; onDone: Done; onClose: () => void }) {
  const p = { onDone, onClose };
  switch (act.kind) {
    case "add": return <Link student={act.student} parents={act.parents} {...p} />;
    case "separate": return <Link student={act.student} parents={act.parents} from={personOf(act.parent)} {...p} />;
    case "join": return <Join one={personOf(act.parent)} {...p} />;
    case "first": return <First act={act} {...p} />;
    case "remove": return <Remove act={act} {...p} />;
  }
}

// ── In the box of the student ───────────────────────────────────────────────

/** The parents of a student with everything that can be changed. `canEdit`: may give passwords and block. */
export function ParentsPart({ id, canEdit, add, onStart, onDone }: {
  id: number; canEdit: boolean; add: RefObject<HTMLButtonElement | null>; onStart: (act: Act) => void; onDone: () => void;
}) {
  const { t } = useTranslation();
  const q = useQuery({
    queryKey: ["admin", "student-parents", id],
    // Somebody else may have changed them a moment ago
    staleTime: 0,
    queryFn: () => get(school.GET("/api/v1/students/{id}/parents", { params: { path: { id } } })),
  });
  return (
    <section className="grid min-w-0 gap-3">
      <h3 className="text-lg font-bold">{t("parents.title")}</h3>
      <Load q={q}>
        {({ student, parents }) => (
          <>
            {parents.map((p) => <ParentCard key={p.guardian_id} parent={p} parents={parents} student={student} canEdit={canEdit} onStart={onStart} onDone={onDone} />)}
            <Button ref={add} variant="outline" className="h-11 justify-self-start" onClick={() => onStart({ kind: "add", student, parents })}><Plus aria-hidden /> {t("parents.add")}</Button>
          </>
        )}
      </Load>
    </section>
  );
}

function ParentCard({ parent: p, parents, student, canEdit, onStart, onDone }: {
  parent: Linked; parents: Linked[]; student: Student; canEdit: boolean; onStart: (act: Act) => void; onDone: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const others = p.children.filter((c) => c.id !== student.id);
  const first = parents.find((x) => x.first_contact);
  const family = { student, parents, parent: p };
  const child = childName(student);
  return (
    <LoginCard
      title={t(`relation.${p.relation}`)} name={p.name} loginId={p.login_id} phone={p.phone} userId={p.user_id}
      active={p.is_active} used={p.has_logged_in} canEdit={canEdit} onDone={onDone}
      state={p.user_id ? <LoginState active={p.is_active} used={p.has_logged_in} unused={t("parents.notYet")} /> : <Badge variant="outline">{t("parents.noLogin")}</Badge>}
      more={
        <div className="grid gap-2">
          <Button variant="outline" className="h-auto min-h-11 justify-self-start py-2 whitespace-normal" aria-expanded={open} onClick={() => setOpen(!open)}>
            {t("parents.options")}<span className="sr-only"> {p.name}</span> <ChevronDown className={cn("transition-transform", open && "rotate-180")} aria-hidden />
          </Button>
          {open && (
            <ul className="divide-y rounded-lg border">
              {!p.first_contact && <Option title={t("parents.makeFirst")} text={first ? t("parents.makeFirstLine", { name: first.name }) : t("parents.makeFirstLineNone")} onPress={() => onStart({ kind: "first", ...family })} />}
              <Option title={t("parents.remove")} text={t("parents.removeLine", { child })} no={parents.length < 2 && t("error.last_parent")} onPress={() => onStart({ kind: "remove", ...family })} />
              {p.user_id && others.length > 0 && <Option title={t("parents.separate")} text={t("parents.separateLine")} onPress={() => onStart({ kind: "separate", ...family })} />}
              {p.user_id && <Option title={t("parents.join")} text={t("parents.joinLine")} onPress={() => onStart({ kind: "join", ...family })} />}
            </ul>
          )}
        </div>
      }
    >
      {(p.first_contact || p.works_here) && (
        <p className="flex flex-wrap gap-2">
          {p.first_contact && <Badge>{t("parents.first")}</Badge>}
          {p.works_here && <Badge variant="outline">{t("parents.worksHere")}</Badge>}
        </p>
      )}
      {others.length > 0 && <p className="break-words">{t(p.is_active ? "parents.alsoSees" : "parents.alsoOf", { children: childNames(others) })}</p>}
      {p.user_id && !p.is_active && <p className="break-words">{t(p.blocked_by_hand ? "parents.staysBlocked" : "parents.blockedAlone")}</p>}
    </LoginCard>
  );
}

/** `no`: why it cannot be done now. The keyboard still gets there, so that this is heard. */
function Option({ title, text, no, onPress }: { title: string; text: string; no?: string | false; onPress: () => void }) {
  return (
    <li>
      <button type="button" className="flex min-h-11 w-full items-center gap-3 px-4 py-3 text-left hover:text-primary aria-disabled:cursor-not-allowed aria-disabled:text-muted-foreground" aria-disabled={!!no} onClick={() => { if (!no) onPress(); }}>
        <span className="min-w-0 flex-1 break-words"><b className="block">{title}</b><span className="block text-sm">{no || text}</span></span>
        {!no && <ChevronRight className="size-5 shrink-0" aria-hidden />}
      </button>
    </li>
  );
}

// ── Parts of every step ─────────────────────────────────────────────────────

/** One step after the other in the same box. `moved`: not the first look, so the heading takes the keyboard along. */
function useSteps<S extends string>(first: S) {
  const [at, setAt] = useState({ step: first, moved: false });
  return { ...at, go: (step: S) => setAt({ step, moved: true }) };
}

function Head({ title, text, moved }: { title: string; text?: string; moved?: boolean }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (moved) ref.current?.focus(); }, [moved]);
  return (
    <DialogHeader>
      <DialogTitle ref={ref} tabIndex={-1} className="pr-8 break-words outline-none">{title}</DialogTitle>
      {text && <DialogDescription className="break-words">{text}</DialogDescription>}
    </DialogHeader>
  );
}

function Buttons({ onBack, onCancel, busy, children }: { onBack?: () => void; onCancel: () => void; busy?: boolean; children?: ReactNode }) {
  const { t } = useTranslation();
  return (
    <DialogFooter>
      {onBack
        ? <Button type="button" variant="outline" className="h-11" disabled={busy} onClick={onBack}><ArrowLeft aria-hidden /> {t("app.back")}</Button>
        : <Button type="button" variant="outline" className="h-11" onClick={onCancel}>{t("app.cancel")}</Button>}
      {children}
    </DialogFooter>
  );
}

/** Under the last look */
function SaveButton({ text, danger, busy, onSave }: { text: string; danger?: boolean; busy: boolean; onSave: () => void }) {
  const { t } = useTranslation();
  const settled = useSettled();
  return <Button variant={danger ? "destructive" : "default"} className="h-11" disabled={busy || !settled} onClick={onSave}>{busy ? t("app.loading") : text}</Button>;
}

function Reason({ value, onChange }: { value: string; onChange: (text: string) => void }) {
  const { t } = useTranslation();
  return <Field label={`${t("parents.reason")} *`} help={t("parents.reasonHelp")} name="reason" value={value} onChange={(e) => onChange(e.target.value)} maxLength={REASON_MAX} autoComplete="off" required />;
}

/** The answer holds first passwords: forgotten with the box. `stay`: nothing is saved, the answer asks or corrects. */
function useChange<V>(send: (v: V) => Promise<Changed>, done: (r: Changed) => void, stay?: (r: Changed) => void) {
  const reload = useReload();
  return useMutation({
    mutationFn: send,
    gcTime: 0,
    onSuccess: (r) => (r.errors.length || r.same.length ? stay?.(r) : done(r)),
    // Something was different from what the screen says, or it is saved and only the answer was lost
    onError: () => void reload(),
  });
}

function ChangeError({ error }: { error: unknown }) {
  const { t } = useTranslation();
  const code = error instanceof Failure ? error.code : undefined;
  if (!code) return <FormError error={error} />;
  if (code === "not_found") return <p role="alert" className="font-medium text-destructive">{t("parents.changed")}</p>;
  return (
    <>
      <FormError error={error} />
      {["offline", "server_error", "unknown"].includes(code) && <Note>{t("parents.maybe")}</Note>}
    </>
  );
}

const parentId = (s: Student) => `P${s.student_id}`;
/** The parent whose login is called P + the ID of this student. While there is one, that ID opens no other login. */
const calledAfter = (student: Student, parents: Linked[]) => parents.find((p) => p.login_id?.toUpperCase() === parentId(student).toUpperCase());

/** What P + student ID opens once this parent is the first contact. `loginId`: empty for a new login, which gets that ID when it is free. */
function useOpens() {
  const { t } = useTranslation();
  return (student: Student, parents: Linked[], to: { name: string; login_id?: string | null; open: boolean }) => {
    const id = parentId(student);
    const called = calledAfter(student, parents);
    const own = !!called && called.login_id === to.login_id;
    const other = own ? undefined : called;
    if (other ? !other.is_active : !to.open) return t("parents.opensNothing", { id, name: (other ?? to).name });
    return own ? t("parents.opensOwn", { id }) : other ? t("parents.opensOther", { id, name: other.name }) : t("parents.opens", { id });
  };
}

/** Said before saving: who cannot log in with P + this student ID any more when another first contact comes. Known only for the student whose parents are on the screen. */
function useLoses() {
  const { t } = useTranslation();
  return (student: Student, parents: Linked[], to?: number | null) => {
    const now = calledAfter(student, parents) ? undefined : parents.find((p) => p.first_contact);
    return now?.user_id && now.is_active && now.user_id !== to ? t("parents.loses", { name: now.name, id: parentId(student) }) : undefined;
  };
}

// ── Looking for somebody ────────────────────────────────────────────────────

function Find({ search, onSearch, refuse, onChoose, onNew }: {
  search: string; onSearch: (text: string) => void;
  /** Why this one cannot be chosen */
  refuse: (p: Person) => string | undefined;
  onChoose: (p: Person) => void;
  /** Only after a search, so that nobody makes a second login for somebody who is here */
  onNew?: () => void;
}) {
  const { t } = useTranslation();
  const long = [...search].length >= 2;
  const q = useQuery({
    queryKey: ["admin", "find-parents", search],
    enabled: long,
    staleTime: 0,
    gcTime: 0,
    queryFn: () => get(school.GET("/api/v1/parents", { params: { query: { search } } })),
    placeholderData: keepPreviousData,
  });
  return (
    <div className="grid min-w-0 gap-3">
      <SearchBox label={t("parents.search")} first={search} onSearch={onSearch} />
      {!long ? <p className="text-muted-foreground">{t("error.search_short")}</p> : (
        <Load q={q}>
          {(people) => (
            <>
              <p role="status" className="text-muted-foreground">
                {people.length ? t(people.length < FOUND_MAX ? "parents.found" : "parents.foundMax", { n: number(people.length) }) : t("parents.foundNone")}
              </p>
              {people.length > 0 && (
                <ul className={cn("divide-y rounded-xl border transition-opacity", q.isPlaceholderData && "opacity-60")} aria-busy={q.isPlaceholderData}>
                  {people.map((p) => {
                    const no = refuse(p);
                    return (
                      <li key={p.user_id}>
                        {no ? <div className="px-4 py-3"><PersonInfo person={p} note={no} /></div> : (
                          <button type="button" className="flex w-full items-center gap-3 px-4 py-3 hover:text-primary" onClick={() => onChoose(p)}>
                            <PersonInfo person={p} /> <ChevronRight className="size-5 shrink-0" aria-hidden />
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
              {onNew && <Button type="button" variant="outline" className="h-auto min-h-11 justify-self-start py-2 whitespace-normal" onClick={onNew}><UserPlus aria-hidden /> {t("parents.new")}</Button>}
            </>
          )}
        </Load>
      )}
    </div>
  );
}

// ── Add a parent, and separate two families ─────────────────────────────────

type Who = { person: Person } | { person?: undefined; name: string; phone: string };

/** Both end with children and somebody who is their parent. `from`: the login that shows them now, when two families are separated. */
function Link({ student, parents, from, onDone, onClose }: { student: Student; parents: Linked[]; from?: Person; onDone: Done; onClose: () => void }) {
  const { t } = useTranslation();
  const inFull = useInFull();
  const opens = useOpens();
  const loses = useLoses();
  const notByYou = useNotByYou();
  const { step, moved, go } = useSteps<"children" | "find" | "details" | "look" | "same">(from ? "children" : "find");
  const [ticked, setTicked] = useState<number[]>([]);
  const [search, setSearch] = useState("");
  const [who, setWho] = useState<Who>({ name: "", phone: "" });
  const [relation, setRelation] = useState("");
  const [first, setFirst] = useState(false);
  const [reason, setReason] = useState("");
  const [same, setSame] = useState<Person[]>([]);
  /** The search that has filled in the form */
  const [taken, setTaken] = useState<string>();
  const onSearch = useCallback((text: string) => setSearch(text), []);

  const { person } = who;
  const name = person ? person.name : who.name.trim();
  const phone = person ? person.phone : who.phone.trim();
  const moving = from ? from.children.filter((c) => ticked.includes(c.id)) : [student];
  const staying = from ? from.children.filter((c) => !ticked.includes(c.id)) : [];
  const children = childNames(moving);
  const now = parents.find((p) => p.first_contact);
  const together = [...(person?.children ?? []), ...moving.filter((c) => !person?.children.some((x) => x.id === c.id))];
  const open = opensWith(person, together);
  const opensFor = opens(student, parents, { name, login_id: person?.login_id, open });

  const m = useChange(
    ({ who: w, sure }: { who: Who; sure: boolean }) => {
      const body = { who: w.person ? { is: "KNOWN" as const, user_id: w.person.user_id } : { is: "NEW" as const, name: w.name, phone: w.phone }, reason, sure, seen: seen(from, w.person) };
      return get(from
        ? school.POST("/api/v1/parents/separate", { body: { ...body, user_id: from.user_id, student_ids: moving.map((c) => c.id) } })
        : school.POST("/api/v1/students/{id}/parents", { params: { path: { id: student.id } }, body: { ...body, relation, first_contact: first } }));
    },
    (r) => onDone(r, from ? t("parents.separated") : t("parents.added", { name, child: children })),
    (r) => {
      if (r.errors.length) return go("details");
      setSame(r.same);
      go("same");
    },
  );
  const wrong = (field: string) => {
    const e = m.data?.errors.find((x) => x.field === field);
    return e && t(`error.${e.code}`);
  };
  const refuse = (p: Person) =>
    p.user_id === from?.user_id ? t("parents.thisLogin") : !from && p.children.some((c) => c.id === student.id) ? t("error.already_linked") : notByYou(p);
  const choose = (p: Person, next: "details" | "look") => { m.reset(); setWho({ person: p }); go(next); };
  const next = (to: typeof step) => (e: SyntheticEvent<HTMLFormElement>) => { e.preventDefault(); go(to); };
  const send = (sure: boolean) => { if (!m.isPending) m.mutate({ who, sure }); };
  const typed = { name, phone, children: [] };
  const lost = from
    ? moving.some((c) => c.id === student.id) && now?.user_id === from.user_id && opensWith(from, staying) && loses(student, parents)
    : first && loses(student, parents, person?.user_id);

  if (step === "children" && from) {
    const all = !staying.length;
    return (
      <form className="grid min-w-0 gap-4" onSubmit={next("find")}>
        <Head key={step} moved={moved} title={t("parents.separateAsk", { name: from.name })} text={t("parents.separateText", { who: inFull({ ...from, children: undefined }) })} />
        <ul className="divide-y rounded-xl border">
          {from.children.map((c) => (
            <li key={c.id}>
              <label className="flex min-h-11 cursor-pointer items-center gap-3 px-4 py-3">
                <Checkbox checked={ticked.includes(c.id)} onCheckedChange={(on) => setTicked(on ? [...ticked, c.id] : ticked.filter((x) => x !== c.id))} />
                <span className="min-w-0 break-words"><b className="block">{childName(c)}</b><span className="text-sm text-muted-foreground tabular-nums">{t("people.studentId")} {c.student_id}</span></span>
              </label>
            </li>
          ))}
        </ul>
        <div role="status" className="empty:-mt-4">{all && <Note>{t("error.one_child_stays")}</Note>}</div>
        <Buttons onCancel={onClose}><Button type="submit" className="h-11" disabled={!ticked.length || all}>{t("app.next")}</Button></Buttons>
      </form>
    );
  }
  if (step === "find") {
    return (
      <>
        <Head key={step} moved={moved} title={t("parents.who", { children })} text={t("parents.whoText")} />
        <Find
          search={search} onSearch={onSearch} refuse={refuse} onChoose={(p) => choose(p, "details")}
          onNew={() => {
            // What was searched for is not typed twice
            if (person || taken !== search) setWho({ name: /\d/.test(search) ? "" : search, phone: /^[\d\s+-]+$/.test(search) ? search : "" });
            setTaken(search);
            go("details");
          }}
        />
        <Buttons onCancel={onClose} onBack={from && (() => go("children"))} />
      </>
    );
  }
  if (step === "details") {
    return (
      <form className="grid min-w-0 gap-4" onSubmit={next("look")}>
        <Head key={step} moved={moved} title={t("parents.details")} text={person ? undefined : t("parents.detailsNew")} />
        {person ? <div className="rounded-xl border p-4"><PersonInfo person={person} /></div> : (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={`${t("people.parentName")} *`} value={who.name} onChange={(e) => setWho({ ...who, name: e.target.value })} maxLength={100} autoComplete="off" required error={wrong("parent")} />
            <Field label={t("people.phone")} help={t("parents.phoneHelp")} type="tel" value={who.phone} onChange={(e) => setWho({ ...who, phone: e.target.value })} maxLength={16} autoComplete="off" error={wrong("phone")} />
          </div>
        )}
        {!from && (
          <>
            <Relation name="relation" value={relation} onChange={setRelation} required error={wrong("relation")} />
            <label className="flex min-h-11 cursor-pointer items-start gap-3">
              <Checkbox className="mt-0.5" checked={first} onCheckedChange={setFirst} />
              <span className="min-w-0 break-words">
                <b className="block">{t("parents.first")}</b>
                <span className="text-sm text-muted-foreground">{now ? t("parents.firstHelp", { name: now.name, opens: opensFor }) : opensFor}</span>
              </span>
            </label>
          </>
        )}
        <Reason value={reason} onChange={setReason} />
        {!!m.data?.errors.length && <p role="alert" className="font-semibold text-destructive">{t("people.notSaved")}</p>}
        <Buttons onCancel={onClose} onBack={() => go("find")}><Button type="submit" className="h-11">{t("app.next")}</Button></Buttons>
      </form>
    );
  }
  if (step === "same") {
    return (
      <>
        <Head key={step} moved={moved} title={t("parents.same")} text={t("parents.sameText", { child: children })} />
        <SamePeople people={same} refuse={refuse} busy={m.isPending} onChoose={(p) => choose(p, "look")} onOther={() => send(true)} />
        <ChangeError error={m.error} />
        <Buttons onCancel={onClose} onBack={() => go("details")} busy={m.isPending} />
      </>
    );
  }
  return (
    <>
      <Head key={step} moved={moved} title={t("parents.look")} text={t("parents.lookText")} />
      {from ? (
        <div className="grid gap-3">
          <h3 className="font-bold">{t("parents.after")}</h3>
          <div className="rounded-xl border p-4">
            <PersonInfo person={{ ...from, children: staying, is_active: opensWith(from, staying) }} note={t(from.works_here ? "parents.keepsOwn" : "parents.getsNew")} />
            <Renames person={from} gone={moving} />
            {lost && <p className="mt-1 break-words">{lost}</p>}
          </div>
          <div className="rounded-xl border p-4">
            {person
              ? <PersonInfo person={{ ...person, children: together, is_active: open }} note={open && t(person.is_active ? "parents.keepsKnown" : "parents.opensAgain")} />
              : <PersonInfo person={{ ...typed, children: moving, is_active: open, blocked_by_hand: false, works_here: false }} note={t("parents.getsFirst")} />}
          </div>
        </div>
      ) : (
        <p className="rounded-xl border p-4 text-base font-semibold break-words">
          {t(open ? (!person ? "parents.lookNew" : person.is_active && person.children.length ? "parents.lookAlso" : "parents.lookSee") : person?.blocked_by_hand ? "parents.lookBlocked" : "parents.lookAlone", { who: inFull(person ?? typed), child: children })}
        </p>
      )}
      {!from && person && !person.is_active && open && <Note>{t("parents.opensAgain")}</Note>}
      <Facts
        rows={[
          ...(from ? [] : [
            [t("people.relation"), relation && t(`relation.${relation}`)],
            [t("parents.first"), now ? t(first ? "parents.firstNow" : "parents.firstNo", { name: now.name }) : t(first || !parents.length ? "app.yes" : "app.no")],
          ] as [string, string][]),
          [t("parents.reason"), reason],
        ]}
      />
      {!from && first && <Note>{opensFor} {lost}</Note>}
      {!from && !person && <Note>{t("parents.passwordAfter")}</Note>}
      <ChangeError error={m.error} />
      <Buttons onCancel={onClose} onBack={() => go("details")} busy={m.isPending}>
        <SaveButton text={t("app.save")} busy={m.isPending} onSave={() => send(false)} />
      </Buttons>
    </>
  );
}

function Facts({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="grid gap-2">
      {rows.map(([k, v]) => (
        <div key={k} className="min-w-0">
          <dt className="text-sm text-muted-foreground">{k}</dt>
          <dd className="break-words">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** P + a student ID is only for a parent of that student, so this login gets another ID once the child has gone. */
function useRename() {
  const { t } = useTranslation();
  return (p: { login_id?: string | null; works_here: boolean }, gone: Student[]) => {
    const child = p.works_here ? undefined : gone.find((c) => p.login_id?.toUpperCase() === `P${c.student_id}`.toUpperCase());
    return child && t("parents.renames", { id: p.login_id, child: childName(child) });
  };
}

function Renames({ person, gone }: { person: Person; gone: Student[] }) {
  const text = useRename()(person, gone);
  return text && <p className="mt-1 break-words">{text}</p>;
}

// ── Join two logins of one person ───────────────────────────────────────────

const plain = (name: string) => name.trim().toLowerCase().split(/\s+/).join(" ");

function Join({ one, onDone, onClose }: { one: Person; onDone: Done; onClose: () => void }) {
  const { t } = useTranslation();
  const inFull = useInFull();
  const notByYou = useNotByYou();
  const { step, moved, go } = useSteps<"find" | "which" | "look">("find");
  const [search, setSearch] = useState("");
  const [two, setTwo] = useState<Person>();
  const [stays, setStays] = useState<number>();
  const [reason, setReason] = useState("");
  const onSearch = useCallback((text: string) => setSearch(text), []);

  const keep = stays === one.user_id ? one : stays === two?.user_id ? two : undefined;
  const close = keep && (keep === one ? two : one);
  const m = useChange(
    ({ keep, close }: { keep: number; close: number }) => get(school.POST("/api/v1/parents/join", { body: { keep, close, reason, seen: seen(one, two) } })),
    (r) => onDone(r, t("parents.joined", { id: keep?.login_id })),
  );
  const refuse = (p: Person) => (p.user_id === one.user_id ? t("parents.thisLogin") : p.works_here && one.works_here ? t("parents.bothWork") : notByYou(p));

  if (step === "find" || !two) {
    return (
      <>
        <Head key="find" moved={moved} title={t("parents.joinAsk", { name: one.name })} text={t("parents.joinText", { who: inFull(one) })} />
        <Find search={search} onSearch={onSearch} refuse={refuse} onChoose={(p) => { setTwo(p); setStays(undefined); m.reset(); go("which"); }} />
        <Buttons onCancel={onClose} />
      </>
    );
  }
  if (step === "which" || !keep || !close) {
    const cannot = (p: Person, other: Person) => (other.works_here ? t("parents.otherWorks") : !p.is_active ? t("parents.blockedCannot") : notByYou(p));
    return (
      <form className="grid min-w-0 gap-4" onSubmit={(e) => { e.preventDefault(); if (keep) go("look"); }}>
        <Head key="which" moved={moved} title={t("parents.which")} text={t("parents.whichText")} />
        <fieldset className="grid min-w-0 gap-3">
          <legend className="sr-only">{t("parents.which")}</legend>
          {([[one, two], [two, one]] as const).map(([p, other]) => {
            const no = cannot(p, other);
            return (
              <Choice key={p.user_id} name="stays" required checked={stays === p.user_id} disabled={!!no} onChange={() => setStays(p.user_id)}>
                <PersonInfo person={p} note={no} />
              </Choice>
            );
          })}
        </fieldset>
        {plain(one.name) !== plain(two.name) && <Note>{t("parents.names")}</Note>}
        {one.phone !== two.phone && <Note>{t("parents.phones")}</Note>}
        <Reason value={reason} onChange={setReason} />
        <Buttons onCancel={onClose} onBack={() => go("find")}><Button type="submit" className="h-11">{t("app.next")}</Button></Buttons>
      </form>
    );
  }
  const children = childNames([...keep.children, ...close.children.filter((c) => !keep.children.some((x) => x.id === c.id))]);
  return (
    <>
      <Head key="look" moved={moved} title={t("parents.look")} text={t("parents.lookText")} />
      <div className="grid gap-3 rounded-xl border p-4 text-base font-semibold break-words">
        <p>{t(children ? "parents.lookStays" : "parents.lookStaysNone", { who: inFull({ ...keep, children: undefined }), children })}</p>
        <p>{t("parents.lookClosed", { who: inFull(close) })}</p>
      </div>
      <Facts rows={[[t("parents.reason"), reason]]} />
      <Note>{t("parents.joinTell", { id: keep.login_id })}</Note>
      <ChangeError error={m.error} />
      <Buttons onCancel={onClose} onBack={() => go("which")} busy={m.isPending}>
        <SaveButton text={t("parents.join")} danger busy={m.isPending} onSave={() => { if (!m.isPending) m.mutate({ keep: keep.user_id, close: close.user_id }); }} />
      </Buttons>
    </>
  );
}

// ── First contact, and remove ───────────────────────────────────────────────

/** Everything on one page: what happens, the reason, the button. */
function OneStep({ title, lines, yes, danger, m, onClose }: {
  title: string; lines: (string | false | undefined)[]; yes: string; danger?: boolean; m: { isPending: boolean; error: unknown; mutate: (reason: string) => void }; onClose: () => void;
}) {
  const { t } = useTranslation();
  const [reason, setReason] = useState("");
  return (
    <form className="grid min-w-0 gap-4" onSubmit={(e) => { e.preventDefault(); if (!m.isPending) m.mutate(reason); }}>
      <Head title={title} />
      <ul className="grid list-disc gap-1.5 pl-5 break-words">{lines.filter(Boolean).map((x) => <li key={x as string}>{x}</li>)}</ul>
      <Reason value={reason} onChange={setReason} />
      <ChangeError error={m.error} />
      <Buttons onCancel={onClose}>
        <Button type="submit" variant={danger ? "destructive" : "default"} className="h-11" disabled={m.isPending}>{m.isPending ? t("app.loading") : yes}</Button>
      </Buttons>
    </form>
  );
}

function First({ act: { student, parents, parent }, onDone, onClose }: { act: With<"first">; onDone: Done; onClose: () => void }) {
  const { t } = useTranslation();
  const inFull = useInFull();
  const opens = useOpens();
  const loses = useLoses();
  const { name } = parent;
  const child = childName(student);
  const now = parents.find((p) => p.first_contact);
  const m = useChange(
    (reason: string) => get(school.POST("/api/v1/students/{id}/parents/{guardian_id}/first", { params: { path: { id: student.id, guardian_id: parent.guardian_id } }, body: { reason } })),
    (r) => onDone(r, t("parents.firstDone", { name })),
  );
  return (
    <OneStep
      title={t("parents.firstAsk", { name, child })} yes={t("parents.makeFirst")} m={m} onClose={onClose}
      lines={[
        now ? t("parents.firstWho", { who: inFull(parent), old: inFull(now) }) : t("parents.firstWhoNone", { who: inFull(parent) }),
        !!parent.user_id && opens(student, parents, { ...parent, open: parent.is_active }),
        loses(student, parents, parent.user_id),
        t("parents.firstKeep"),
      ]}
    />
  );
}

function Remove({ act: { student, parents, parent }, onDone, onClose }: { act: With<"remove">; onDone: Done; onClose: () => void }) {
  const { t } = useTranslation();
  const inFull = useInFull();
  const renames = useRename();
  const loses = useLoses();
  const { name } = parent;
  const child = childName(student);
  const left = parent.children.filter((c) => c.id !== student.id);
  const open = opensWith(parent, left);
  // As the server does it: the one who has been here longest
  const next = parents.filter((p) => p.guardian_id !== parent.guardian_id).sort((a, b) => a.guardian_id - b.guardian_id)[0];
  const m = useChange(
    (reason: string) => get(school.POST("/api/v1/students/{id}/parents/{guardian_id}/remove", { params: { path: { id: student.id, guardian_id: parent.guardian_id } }, body: { reason, seen: parent.user_id ? seen(personOf(parent)) : [] } })),
    (r) => onDone(r, t("parents.removed", { name, child })),
  );
  return (
    <OneStep
      title={t("parents.removeAsk", { name, child })} yes={t("parents.remove")} danger m={m} onClose={onClose}
      lines={[
        t("parents.removeSees", { who: inFull({ ...parent, children: undefined }), child }),
        !!parent.user_id && t("parents.removeOut"),
        !!parent.user_id && (open
          ? t(left.length ? "parents.removeStill" : "parents.removeWorks", { children: childNames(left) })
          : t(parent.blocked_by_hand ? "parents.staysBlocked" : "parents.removeBlocked")),
        parent.first_contact && next && t("parents.removeNext", { name: next.name, child }),
        parent.first_contact && open && loses(student, parents),
        renames(parent, [student]),
      ]}
    />
  );
}
