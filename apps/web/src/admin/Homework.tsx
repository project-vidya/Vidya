import { HomeworkPhotos } from "./HomeworkPhotos";
import { allChecks, allDone, changedChecks, checkOf, dayText, textParts, weekdayText, type CheckDraft, type HomeworkCheck, type HomeworkStudent, type OneCheck } from "@vidya/shared";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CheckCheck, Pencil, Plus, Undo2 } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import { toast } from "sonner";
import { Failure, get, school, type Schema } from "@/api";
import { AskDialog, type Ask } from "@/common/AskDialog";
import { AskLeave, leave } from "@/common/AskLeave";
import { DataTable, Heading, PAGE_SIZE, Pager, type Columns } from "@/common/DataTable";
import { SelectField } from "@/common/fields";
import { Note, today } from "@/common/modules";
import { Empty, Load } from "@/common/states";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelectOption } from "@/components/ui/native-select";
import { errorText, localName, number, when } from "@/i18n";
import { cn } from "@/lib/utils";
import { NoticeBox } from "./Attendance";
import { Fields, NewHomework, loadPlaces, readFields, useNoSchool } from "./HomeworkForm";
import { may, orNothing, useMe, useReload, uses } from "./session";

type Row = Schema["HomeworkRow"];
type Detail = Schema["HomeworkDetail"];

const REMARKS_MAX = 300;
/** The most the server gives at once */
const NEWEST = 100;
const COUNTS = [["CHECKED", "checked"], ["REDO", "redo"], ["NOT_DONE", "not_done"], ["NONE", "without"]] as const;

const sectionName = (s: { class_name: string; section_name: string }) => `${s.class_name}-${s.section_name}`;
const subjectName = (s: { subject: string; subject_hi?: string | null }) => localName({ name: s.subject, name_hi: s.subject_hi });
const who = (s: HomeworkStudent) => `${localName(s)} (${s.student_id})`;

export function HomeworkPage() {
  const { t } = useTranslation();
  const me = useMe();
  const off = !uses(me, "ASSIGNMENTS");
  const sets = !off && may(me, "SET_HOMEWORK");
  const [params] = useSearchParams();
  const id = Number(params.get("id"));
  const adding = sets && params.has("new");
  /** Section, subject and page stay in the address, so that the way back leads to the same list */
  const to = (more: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const key of ["id", "new"]) next.delete(key);
    for (const [key, value] of Object.entries(more)) next.set(key, value);
    return { pathname: "/admin/homework", search: next.toString() };
  };
  const back = <Link to={to({})} className={cn(buttonVariants({ variant: "outline" }), "h-11 justify-self-start")}><ArrowLeft aria-hidden /> {t("homeworkPanel.all")}</Link>;
  return (
    <>
      <Heading title={t(adding ? "homeworkPanel.add" : "nav.homework")}>
        {sets && !id && !adding && <Link to={to({ new: "1" })} className={buttonVariants({ className: "h-11" })}><Plus aria-hidden /> {t("homeworkPanel.add")}</Link>}
      </Heading>
      {off && <p className="rounded-xl bg-black p-5 text-white">{t("moduleOff.look")}</p>}
      {(id > 0 || adding) && back}
      {id ? <One key={id} id={id} /> : adding ? <NewHomework /> : <List off={off} sets={sets} to={(id) => to({ id: String(id) })} />}
    </>
  );
}

// ── The list ────────────────────────────────────────────────────────────────

const loadList = (off: boolean, query: { section?: number; subject?: number; page?: number; size: number }) =>
  get(school.GET("/api/v1/homework", { params: { query } })).catch(orNothing<Schema["Page_HomeworkRow"]>(off, { rows: [], total: 0 }));

type Named = { id: number; name: string };
/** The sections and subjects to choose from. A teacher may not ask for those of the school: there they come from the own places and from what was set last. */
function useChoices(off: boolean, sets: boolean): { sections: Named[]; subjects: Named[] } {
  const me = useMe();
  const office = may(me, "SEE_HOMEWORK", true) && may(me, "SEE_SCHOOL");
  const classes = useQuery({ queryKey: ["admin", "classes"], queryFn: () => get(school.GET("/api/v1/classes")), enabled: office });
  const subjects = useQuery({ queryKey: ["admin", "subjects"], queryFn: () => get(school.GET("/api/v1/subjects")), enabled: office });
  const places = useQuery({ queryKey: ["admin", "homework", "places"], queryFn: loadPlaces, enabled: sets && !office });
  const newest = useQuery({ queryKey: ["admin", "homework", "newest", off], queryFn: () => loadList(off, { size: NEWEST }), enabled: !office });
  if (office) {
    return {
      sections: classes.data?.flatMap((c) => c.sections.map((s) => ({ id: s.id, name: `${c.name}-${s.name}` }))) ?? [],
      subjects: subjects.data?.map((s) => ({ id: s.id, name: localName(s) })) ?? [],
    };
  }
  const rows = newest.data?.rows ?? [];
  const once = (all: Named[]) => [...new Map(all.map((x) => [x.id, x])).values()];
  return {
    sections: once([...(places.data?.sections ?? []), ...rows].map((s) => ({ id: s.section_id, name: sectionName(s) }))),
    subjects: once([...(places.data?.subjects ?? []).map((s) => ({ id: s.id, name: localName(s) })), ...rows.map((r) => ({ id: r.subject_id, name: subjectName(r) }))]),
  };
}

function List({ off, sets, to }: { off: boolean; sets: boolean; to: (id: number) => { pathname: string; search: string } }) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const choices = useChoices(off, sets);
  const n = (key: string) => Number(params.get(key)) || undefined;
  const query = { section: n("section"), subject: n("subject"), page: n("page") ?? 1, size: PAGE_SIZE };
  const q = useQuery({ queryKey: ["admin", "homework", "list", query, off], queryFn: () => loadList(off, query), placeholderData: keepPreviousData });
  /** Another section or subject begins at the first page again */
  const set = (key: string, value: string) => setParams((old) => {
    const next = new URLSearchParams(old);
    next.delete("page");
    if (value) next.set(key, value);
    else next.delete(key);
    return next;
  }, { replace: true });
  const filtered = !!query.section || !!query.subject;

  const columns: Columns<Row> = [
    {
      id: "for", header: t("people.class"),
      cell: ({ row: { original: r } }) => <><b className="text-base">{sectionName(r)}</b><p className="min-w-24 whitespace-normal">{subjectName(r)}</p></>,
    },
    {
      id: "title", header: t("notify.title"),
      cell: ({ row: { original: r } }) => (
        <Link to={to(r.id)} state="opened" className="inline-flex min-h-11 max-w-sm min-w-48 items-center font-bold break-words whitespace-normal text-primary underline underline-offset-4">{r.title}</Link>
      ),
    },
    {
      id: "due", header: t("homeworkPanel.dueOn"),
      cell: ({ row: { original: r } }) => <div className="tabular-nums"><b>{dayText(r.due_on)}</b><p className="text-sm text-muted-foreground">{weekdayText(r.due_on)}</p></div>,
    },
    {
      id: "by", header: t("homeworkPanel.by"),
      cell: ({ row: { original: r } }) => <>{r.by}<p className="text-sm text-muted-foreground tabular-nums">{when(r.created_at)}</p></>,
    },
    ...COUNTS.map(([check, key]) => ({
      id: key, header: t(`homework.check.${check}`),
      cell: ({ row: { original: r } }: { row: { original: Row } }) => <span className={cn("tabular-nums", r[key] ? "font-semibold" : "text-muted-foreground")}>{number(r[key])}</span>,
    })),
  ];
  return (
    <>
      <div className="grid gap-4 sm:flex sm:*:w-60">
        {([["section", "people.section", "people.allSections", choices.sections], ["subject", "setup.subject", "homeworkPanel.allSubjects", choices.subjects]] as const).map(([key, label, all, of]) => (
          <SelectField key={key} label={t(label)} value={params.get(key) ?? ""} onChange={(e) => set(key, e.target.value)}>
            <NativeSelectOption value="">{t(all)}</NativeSelectOption>
            {of.map((x) => <NativeSelectOption key={x.id} value={x.id}>{x.name}</NativeSelectOption>)}
          </SelectField>
        ))}
      </div>
      <Load q={q}>
        {(d) => d.rows.length ? (
          <>
            <DataTable columns={columns} rows={d.rows} id={(r) => r.id} stale={q.isPlaceholderData} />
            <Pager page={query.page} total={d.total} onPage={(p) => setParams((old) => { const next = new URLSearchParams(old); next.set("page", String(p)); return next; })} />
          </>
        ) : (
          <div className="rounded-xl border">
            <Empty title={t(filtered ? "homeworkPanel.noneFound" : "homeworkPanel.none")} text={filtered ? t("homeworkPanel.noneFoundText") : off ? undefined : t("homeworkPanel.noneText")} />
          </div>
        )}
      </Load>
    </>
  );
}

// ── One assignment ──────────────────────────────────────────────────────────

const keyOf = (id: number) => ["admin", "homework", "one", id];
const load = (id: number) => get(school.GET("/api/v1/homework/{id}", { params: { path: { id } } }));

function One({ id }: { id: number }) {
  const q = useQuery({ queryKey: keyOf(id), queryFn: () => load(id) });
  return <Load q={q}>{(d) => <Assignment d={d} />}</Load>;
}

/** What somebody else saved since the form was opened with `d`. */
function Newer({ d }: { d: Detail }) {
  const { t } = useTranslation();
  const { data: now } = useQuery({ queryKey: keyOf(d.id), queryFn: () => load(d.id) });
  if (!now || now.version === d.version) return null;
  return (
    <div role="alert" className="grid max-h-60 min-w-0 gap-1 overflow-y-auto rounded-xl bg-black p-4 break-words text-white">
      <p>{t("homework.nowIs")}</p>
      <p className="font-bold">{now.title}</p>
      {now.body && <p className="whitespace-pre-line">{now.body}</p>}
      <p>{t("homeworkPanel.dueOn")}: {weekdayText(now.due_on)} {dayText(now.due_on)}</p>
      <HomeworkPhotos homework={now.id} photoIds={now.photo_ids} canEdit={false} />
    </div>
  );
}

function Assignment({ d }: { d: Detail }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const reload = useReload();
  const navigate = useNavigate();
  const noSchool = useNoSchool()(d.due_on, [d.class_name]);
  // Over what is saved: what a colleague notes meanwhile about other children stays
  const [draft, setDraft] = useState<CheckDraft>({});
  const [left, setLeft] = useState<string[]>([]);
  // A colleague took their check away while a remark was written here
  const [undone, setUndone] = useState<string[]>([]);
  const [ask, setAsk] = useState<Ask | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const opened = useLocation().state === "opened";
  useEffect(() => {
    if (!opened) return;
    window.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }, [opened]);

  const changed = changedChecks(d.students, draft).length;
  const m = useMutation({
    mutationFn: async () => {
      const now = await load(d.id);
      client.setQueryData(keyOf(d.id), now);
      const students = changedChecks(now.students, draft);
      if (students.length) await get(school.PUT("/api/v1/homework/{id}/checks", { params: { path: { id: d.id } }, body: { students } }));
      await reload();
      return {
        gone: d.students.filter((s) => s.id in draft && !now.students.some((x) => x.id === s.id)).map(who),
        // Without a check there is no place for the remark
        kept: now.students.filter((s) => draft[s.id]?.remarks && !checkOf(s, draft).status && d.students.some((x) => x.id === s.id && checkOf(x, draft).status)),
      };
    },
    onSuccess: ({ gone, kept }) => {
      if (kept.length) toast.warning(t("homeworkPanel.undone"));
      else toast.success(t("app.saved"));
      // When the new checks could not be loaded, the draft is the only one that shows them
      if (client.getQueryState(keyOf(d.id))?.status !== "error") setDraft(Object.fromEntries(kept.map((s) => [s.id, draft[s.id]!])));
      setLeft(gone);
      setUndone(kept.map(who));
      heading.current?.focus({ preventScroll: true });
    },
  });
  // What changes while it is being saved would be lost with the draft
  const change = (next: CheckDraft) => { if (!m.isPending) { m.reset(); setDraft(next); } };

  const askChange = () => {
    // The newest that this person was shown
    let seen = d.version;
    const fields = (now: Detail, conflict = false) => (
      <>
        <Newer d={d} />
        <Fields d={d} today={today()} classes={[d.class_name]} />
        {conflict && <p role="alert">{t("homework.photoConflict")}</p>}
        <HomeworkPhotos key={now.version} homework={d.id} photoIds={now.photo_ids} canEdit />
      </>
    );
    const run: Ask["run"] = async (f) => {
        try {
          const body = { ...readFields(f), version: seen, remove_photos: f.getAll("remove_photos").map(Number) };
          const files = f.getAll("file").filter((file): file is File => file instanceof File && file.size > 0);
          if (files.length) {
            const upload = new FormData();
            upload.set("homework", JSON.stringify(body));
            files.forEach((file) => upload.append("file", file));
            await get(school.PUT("/api/v1/homework/{id}/photos", {
              params: { path: { id: d.id } }, body: { homework: "", file: [] }, bodySerializer: () => upload,
            }));
          } else {
            await get(school.PUT("/api/v1/homework/{id}", { params: { path: { id: d.id } }, body }));
          }
        } catch (e) {
          if (e instanceof Failure && e.code === "homework_changed") {
            const now = await load(d.id);
            client.setQueryData(keyOf(d.id), now);
            seen = now.version;
            setAsk((current) => current?.run === run ? { ...current, fields: fields(now, true) } : current);
          }
          throw e;
        }
        await reload();
    };
    setAsk({
      title: t("homeworkPanel.changeAsk"), text: t("homeworkPanel.changeText"),
      fields: fields(d), run,
    });
  };
  const askTakeBack = () => setAsk({
    title: t("homeworkPanel.takeBackAsk"), text: t("homeworkPanel.takeBackText"),
    yes: t("homeworkPanel.takeBack"), danger: true, said: t("homeworkPanel.takenBack"),
    run: () => get(school.DELETE("/api/v1/homework/{id}", { params: { path: { id: d.id } } })),
    done: () => {
      void navigate("/admin/homework", { replace: true });
      void reload();
    },
  });

  const n = (check: HomeworkCheck | null) => d.students.filter((s) => checkOf(s, draft).status === check).length;
  // Somebody who may not see the children still sees the numbers
  const hidden = !d.students.length && COUNTS.some(([, key]) => d[key]);
  return (
    // Not a grid: there the bar could not leave its own row, and would not stay in sight
    <section className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 break-words">
          <h2 ref={heading} tabIndex={-1} className="text-xl font-bold outline-none">{d.title}</h2>
          <p className="text-lg font-semibold">{t("people.class")} {sectionName(d)}, {subjectName(d)}</p>
        </div>
        {d.may_change && (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" className="h-11" onClick={askChange}><Pencil aria-hidden /> {t("app.change")}</Button>
            <Button variant="outline" className="h-11" disabled={changed > 0} onClick={askTakeBack}><Undo2 aria-hidden /> {t("homeworkPanel.takeBack")}</Button>
          </div>
        )}
      </div>
      <HomeworkPhotos homework={d.id} photoIds={d.photo_ids} canEdit={false} />
      <div className="grid gap-1">
        <p className="tabular-nums">{t("homeworkPanel.dueOn")}: <b>{weekdayText(d.due_on)} {dayText(d.due_on)}</b></p>
        {noSchool && <Note>{noSchool}</Note>}
        <p className="text-muted-foreground tabular-nums">{t("homeworkPanel.byAt", { who: d.by, at: when(d.created_at) })}</p>
      </div>
      {d.body && (
        <p className="max-w-3xl rounded-xl border p-5 text-base break-words whitespace-pre-line">
          {textParts(d.body).map((x, i) => (x.link ? <a key={i} href={x.link} target="_blank" rel="noreferrer" className="font-semibold text-primary underline underline-offset-4">{x.text}</a> : x.text))}
        </p>
      )}
      {undone.length > 0 && <NoticeBox title={t("homeworkPanel.undone")} text={t("homeworkPanel.undoneText")} lines={undone} onClose={() => setUndone([])} />}
      {left.length > 0 && <NoticeBox title={t("attendancePanel.leftOut")} text={t("homeworkPanel.leftOutText")} lines={left} onClose={() => setLeft([])} />}
      <ul className="flex flex-wrap gap-x-5 gap-y-1">
        {COUNTS.map(([check, key]) => <li key={key}>{t(`homework.check.${check}`)}: <b className="tabular-nums">{number(hidden ? d[key] : n(check === "NONE" ? null : check))}</b></li>)}
      </ul>
      {!d.students.length ? (hidden ? <Note>{t("homeworkPanel.notSeen")}</Note> : <div className="rounded-xl border"><Empty title={t("year.noStudents")} /></div>) : (
        <>
          {d.may_change && (
            <>
              <Note>{t("homeworkPanel.family")}</Note>
              <p className="hidden text-sm text-muted-foreground md:block">{t("homeworkPanel.keys")}</p>
              <div className="flex flex-wrap items-center gap-3">
                <p className="font-semibold tabular-nums">{t("homeworkPanel.withoutN", { n: number(n(null)) })}</p>
                <Button variant="outline" className="h-11" disabled={!n(null)} onClick={() => change(allDone(d.students, draft))}><CheckCheck aria-hidden /> {t("homeworkPanel.allDone")}</Button>
              </div>
            </>
          )}
          <Children students={d.students} draft={draft} onCheck={d.may_change ? (s, x) => change({ ...draft, [s.id]: { ...draft[s.id], ...x } }) : undefined} />
          {changed > 0 && (
            <div className="sticky bottom-3 z-10 flex flex-wrap items-center gap-3 rounded-xl bg-black p-3 pl-5 text-white">
              {!!m.error && <p role="alert" className="w-full font-semibold">{errorText(m.error)}</p>}
              <p role="status" className="flex-1 font-semibold tabular-nums">{t("attendancePanel.changedN", { n: number(changed) })}</p>
              <Button variant="outline" className="h-11 text-black" onClick={() => leave(() => change({}))}>{t("app.cancel")}</Button>
              <Button className="h-11" aria-busy={m.isPending} onClick={() => { if (!m.isPending) m.mutate(); }}>{t(m.isPending ? "app.loading" : "homeworkPanel.save")}</Button>
            </div>
          )}
        </>
      )}
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
      <AskLeave unsaved={changed > 0} />
    </section>
  );
}

// Each child is a grid of its own, so no column may depend on what is in it
const COLUMNS = "@5xl:grid-cols-[3rem_minmax(8rem,1fr)_minmax(0,31rem)_minmax(10rem,1fr)]";

/** Without `onCheck` it only shows. */
function Children({ students, draft, onCheck }: { students: HomeworkStudent[]; draft: CheckDraft; onCheck?: (s: HomeworkStudent, x: Partial<OneCheck>) => void }) {
  const { t } = useTranslation();
  const word = (check: HomeworkCheck | null) => t(`homework.check.${check ?? "NONE"}`);
  const key = (e: KeyboardEvent<HTMLLIElement>, s: HomeworkStudent) => {
    const check = allChecks[Number(e.key) - 1];
    // In the remark a digit is a digit
    if (!check || !onCheck || e.ctrlKey || e.altKey || e.metaKey || (e.target as HTMLInputElement).type !== "radio") return;
    e.preventDefault();
    onCheck(s, { status: check });
    e.currentTarget.nextElementSibling?.querySelector<HTMLInputElement>("input:checked")?.focus();
  };
  return (
    <div className="@container min-w-0 rounded-xl border">
      <div className={cn("hidden gap-x-4 rounded-t-xl border-b bg-secondary px-4 py-3 font-semibold @5xl:grid", COLUMNS)} aria-hidden>
        <span>{t("people.roll")}</span><span>{t("people.name")}</span><span>{t("homeworkPanel.note")}</span><span>{t("homeworkPanel.remark")}</span>
      </div>
      <ul className="divide-y">
        {students.map((s) => {
          const { status, remarks } = checkOf(s, draft);
          return (
            <li key={s.id} onKeyDown={(e) => key(e, s)} className={cn("grid grid-cols-[2.5rem_minmax(0,1fr)] items-center gap-x-4 gap-y-2 px-4 py-2.5", COLUMNS)}>
              <span className="text-base tabular-nums">{s.roll_no}</span>
              <div className="min-w-0 break-words">
                <p className="text-base font-semibold">{localName(s)}</p>
                <p className="flex flex-wrap gap-x-3 text-sm text-muted-foreground tabular-nums">
                  <span>{s.student_id}</span>
                  {s.said_done_at && <span className="font-semibold text-foreground">{t("homework.saidDoneSign")}</span>}
                  {changedChecks([s], draft).length > 0 && <span className="font-semibold text-foreground">{t("year.notSaved")}</span>}
                </p>
              </div>
              {onCheck ? (
                <>
                  <div role="radiogroup" aria-label={who(s)} className="col-span-2 flex flex-wrap gap-1.5 @5xl:col-span-1">
                    {[...allChecks, null].map((x) => (
                      <label
                        key={x}
                        className={cn(
                          "flex min-h-11 cursor-pointer items-center gap-1.5 rounded-lg border border-input px-2.5 text-sm font-medium has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring has-checked:border-black",
                          x === "NOT_DONE" ? "has-checked:border-primary has-checked:bg-primary has-checked:text-white" : x && "has-checked:bg-black has-checked:text-white",
                        )}
                      >
                        <input
                          type="radio" name={`check-${s.id}`} checked={status === x} onChange={() => onCheck(s, { status: x })}
                          className={cn("size-4 scroll-mt-24 scroll-mb-28 cursor-[inherit] outline-none", x === "NOT_DONE" ? "accent-black" : "accent-primary")}
                        />
                        {word(x)}
                      </label>
                    ))}
                  </div>
                  <Input
                    className="col-span-2 scroll-mt-24 scroll-mb-28 @5xl:col-span-1" aria-label={t("homeworkPanel.remarkFor", { who: who(s) })} placeholder={t("homeworkPanel.remark")} maxLength={REMARKS_MAX} autoComplete="off"
                    disabled={!status} value={status ? remarks : ""} onChange={(e) => onCheck(s, { remarks: e.target.value })}
                  />
                </>
              ) : (
                <>
                  <div className="col-start-2 @5xl:col-start-auto">
                    {status === "CHECKED" || !status ? <span className={cn(!status && "text-muted-foreground")}>{word(status)}</span>
                      : <Badge variant={status === "NOT_DONE" ? "default" : "outline"} className="h-7 px-3 text-sm">{word(status)}</Badge>}
                  </div>
                  {remarks && <p className="col-start-2 break-words @5xl:col-start-auto">{remarks}</p>}
                </>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
