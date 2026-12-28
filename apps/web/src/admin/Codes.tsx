import { useMutation, useQuery } from "@tanstack/react-query";
import { Eye, EyeOff, KeyRound, Printer, RefreshCw } from "lucide-react";
import { useRef, useState, type RefObject } from "react";
import { createPortal, flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router";
import { Failure, get, school, type Schema } from "@/api";
import { AskDialog, type Ask } from "@/common/AskDialog";
import { CodeSigns } from "@/common/CodeSigns";
import { Heading } from "@/common/DataTable";
import { SelectField } from "@/common/fields";
import { Note } from "@/common/modules";
import { Empty, FormError, Load, Spinner } from "@/common/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelectOption } from "@/components/ui/native-select";
import { localName, number } from "@/i18n";
import { cn } from "@/lib/utils";
import { may, useMe, type Me } from "./session";

// Whoever has a code can log in as that child, and every look stands in the activity log. So codes
// come only when somebody asks for them, and live only in the state of what shows them: never in a
// query, which would load them again by itself and keep them.

type Row = Schema["StudentCode"];
type Of = Schema["CodesOf"];
type Student = Schema["MyStudent"];

/** The server takes this many single students at a time */
const AT_ONCE = 200;
/** 28/12/2026, the day in India */
const dayOf = (at: string | Date) => new Date(at).toLocaleDateString("en-GB", { timeZone: "Asia/Kolkata" });
const classOf = (s: Student) => (s.class_name ? `${s.class_name}-${s.section_name}` : "");

/** Codes come only with the student, so both rights count. */
export const seesCodes = (me: Me) => may(me, "STUDENT_CODES") && may(me, "SEE_STUDENTS");
const seesAllCodes = (me: Me) => may(me, "STUDENT_CODES", true) && may(me, "SEE_STUDENTS", true);
/** Whether the server would show this person the code of this student. */
export const seesCode = (me: Me, classes: Schema["ClassRow"][] | undefined, s: Student) =>
  seesAllCodes(me) ||
  !!classes?.find((c) => c.name === s.class_name)?.sections.find((x) => x.name === s.section_name)?.codes;

/** The codes of a section or of some students. `forget` them when they leave the screen. */
function useCodes(all: Of) {
  const [rows, setRows] = useState<Row[]>();
  // An answer that comes after `forget` is dropped
  const turn = useRef(0);
  const show = useMutation({
    mutationFn: async () => {
      const mine = turn.current;
      const got = await get(school.POST("/api/v1/student-codes/show", { body: all }));
      if (mine === turn.current) setRows(got);
    },
  });
  const forget = () => {
    turn.current++;
    setRows(undefined);
    show.reset();
  };
  /** New codes for all, or for one of them */
  const renew = async (student?: number) => {
    const mine = turn.current;
    try {
      const got = await get(school.POST("/api/v1/student-codes/new", { body: student ? { of: "STUDENTS", student_ids: [student] } : all }));
      if (mine !== turn.current) return;
      setRows((old) => (student && old ? old.map((r) => got.find((n) => n.student.id === r.student.id) ?? r) : got));
    } catch (e) {
      // It may be done all the same, and only the answer was lost: then the codes shown here are the old ones
      if (mine === turn.current && e instanceof Failure && ["offline", "server_error", "unknown"].includes(e.code)) forget();
      throw e;
    }
  };
  return { rows, show, forget, renew };
}
type Codes = ReturnType<typeof useCodes>;

/** The question before one child gets a new code. `first`: it has none that could stop working. */
function useAskOne(codes: Codes) {
  const { t } = useTranslation();
  return (s: Student, first = false): Ask => ({
    title: t("codes.askOne", { name: s.name }),
    text: t(first ? "codes.askFirstText" : "codes.askOneText"),
    yes: t("codes.new"),
    said: t("codes.renewed", { name: s.name }),
    run: () => codes.renew(s.id),
  });
}

function ShowButton({ codes, one, ref }: { codes: Codes; one?: boolean; ref?: RefObject<HTMLButtonElement | null> }) {
  const { t } = useTranslation();
  const { rows, show, forget } = codes;
  const Icon = rows ? EyeOff : Eye;
  return (
    // One button for both, and not `disabled` while loading: the keyboard stays where it is
    <Button
      ref={ref} variant={rows ? "outline" : "default"} className="h-11" aria-expanded={!!rows} aria-busy={show.isPending}
      onClick={() => { if (rows) forget(); else if (!show.isPending) show.mutate(); }}
    >
      <Icon aria-hidden /> {t(rows ? (one ? "codes.hideOne" : "codes.hide") : one ? "codes.showOne" : "codes.show")}
    </Button>
  );
}

function State({ row }: { row: Row }) {
  const { t } = useTranslation();
  if (!row.code) return null;
  return (
    <div className="grid justify-items-start gap-1">
      <Badge variant={row.used ? "success" : "outline"}>{t(row.used ? "codes.used" : "codes.unused")}</Badge>
      {row.made_at && <span className="text-sm text-muted-foreground tabular-nums">{t("codes.made", { date: dayOf(row.made_at) })}</span>}
    </div>
  );
}

// ── The page ────────────────────────────────────────────────────────────────

export function CodesPage() {
  const { t } = useTranslation();
  const everywhere = seesAllCodes(useMe());
  const [params, setParams] = useSearchParams();
  const q = useQuery({ queryKey: ["admin", "classes"], queryFn: () => get(school.GET("/api/v1/classes")) });
  return (
    <>
      <Heading title={t("nav.codes")} text={t("codes.text")} />
      <Load q={q}>
        {(classes) => {
          const mine = classes.flatMap((c) => c.sections.filter((s) => s.codes).map((s) => ({ ...s, name: `${c.name}-${s.name}` })));
          if (!mine.length) {
            return (
              <div className="rounded-xl border">
                <Empty title={t(everywhere ? "setup.noClasses" : "codes.noClass")} text={t(everywhere ? "people.noClass" : "codes.noClassText")} />
              </div>
            );
          }
          const chosen = mine.length === 1 ? mine[0] : mine.find((s) => s.id === Number(params.get("section")));
          return (
            <>
              {mine.length > 1 && (
                <div className="max-w-sm">
                  <SelectField label={t("year.pick")} value={chosen?.id ?? ""} onChange={(e) => setParams(e.target.value ? { section: e.target.value } : {}, { replace: true })}>
                    <NativeSelectOption value="">{t("people.choose")}</NativeSelectOption>
                    {mine.map((s) => <NativeSelectOption key={s.id} value={s.id}>{t("people.class")} {s.name} ({number(s.students)})</NativeSelectOption>)}
                  </SelectField>
                </div>
              )}
              {chosen && <SectionCodes key={chosen.id} section={chosen} />}
            </>
          );
        }}
      </Load>
    </>
  );
}

/** `section` with the class in its name */
function SectionCodes({ section }: { section: Schema["SectionRow"] }) {
  const { t } = useTranslation();
  const codes = useCodes({ of: "SECTION", section_id: section.id });
  const name = `${t("people.class")} ${section.name}`;
  return (
    <section className="grid min-w-0 gap-4">
      <h2 className="text-xl font-bold">{name}</h2>
      <CodeList codes={codes} title={name} newAll={t("codes.newAll")} />
    </section>
  );
}

// ── The list, on the page and in the box of the ticked students ─────────────

/** `title`: the class, for the printed list. Without it every row names its own. */
function CodeList({ codes, title, newAll }: { codes: Codes; title?: string; newAll: string }) {
  const { t } = useTranslation();
  const askOne = useAskOne(codes);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [sheet, setSheet] = useState<"list" | "slips">("list");
  const toggle = useRef<HTMLButtonElement>(null);
  const { rows, show } = codes;
  const without = rows?.filter((r) => !r.code).length ?? 0;
  const print = (what: typeof sheet) => {
    flushSync(() => setSheet(what));
    window.print();
  };
  const renewAll = (n: number) => setAsk({
    title: t("codes.askAll", { n: number(n) }),
    text: t("codes.askAllText"),
    yes: newAll,
    danger: true,
    said: t("codes.renewedAll"),
    run: () => codes.renew(),
  });
  return (
    <div className="@container grid min-w-0 gap-4">
      <div className="flex flex-wrap gap-2">
        <ShowButton codes={codes} ref={toggle} />
        {!!rows?.length && (
          <>
            <Button variant="outline" className="h-11" onClick={() => print("list")}><Printer aria-hidden /> {t("codes.printList")}</Button>
            <Button variant="outline" className="h-11" disabled={without === rows.length} onClick={() => print("slips")}><Printer aria-hidden /> {t("codes.printSlips")}</Button>
            <Button variant="outline" className="h-11" onClick={() => renewAll(rows.length)}><RefreshCw aria-hidden /> {newAll}</Button>
          </>
        )}
      </div>
      <FormError error={show.error} />
      {show.isPending && <Spinner />}
      <p role="status" className="text-muted-foreground empty:-mt-4">{rows && t("setup.studentsN", { n: number(rows.length) })}</p>
      {without > 0 && <Note>{t("codes.without", { n: number(without) })}</Note>}
      {rows && (rows.length ? (
        <>
          <div className="min-w-0 overflow-hidden rounded-xl border">
            {/* Only where there is room for columns. Below that every row says what is what */}
            <div className={cn("hidden bg-secondary px-4 py-3 font-semibold", COLUMNS)} aria-hidden>
              <span>{t("people.roll")}</span><span>{t("people.name")}</span><span>{t("codes.code")}</span><span>{t("codes.phone")}</span>
            </div>
            <ul className="divide-y @3xl:border-t">
              {rows.map((r) => {
                const s = r.student;
                return (
                  <li key={s.id} className={cn("grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-3 p-4", COLUMNS)}>
                    <span className="hidden tabular-nums @3xl:block">{s.roll_no}</span>
                    <div className="col-span-2 min-w-0 break-words @3xl:col-span-1">
                      <p className="font-semibold">{s.name}</p>
                      {s.name_hi && <p className="text-sm" lang="hi">{s.name_hi}</p>}
                      <p className="flex flex-wrap gap-x-3 text-sm text-muted-foreground tabular-nums">
                        {s.roll_no != null && <span className="@3xl:hidden">{t("people.roll")} {s.roll_no}</span>}
                        {!title && s.class_name && <span>{t("people.class")} {classOf(s)}</span>}
                        <span>{t("people.studentId")} {s.student_id}</span>
                      </p>
                    </div>
                    <div className="col-span-2 @3xl:col-span-1">
                      {r.code ? <CodeSigns code={r.code} /> : <span className="font-semibold text-destructive">{t("codes.none")}</span>}
                    </div>
                    <div><State row={r} /></div>
                    <Button variant="outline" className="h-11" onClick={() => setAsk(askOne(s, !r.made_at))}>
                      <KeyRound aria-hidden /> {t("codes.new")}<span className="sr-only"> {s.name}</span>
                    </Button>
                  </li>
                );
              })}
            </ul>
          </div>
          {createPortal(<Sheet what={sheet} rows={rows} title={title} />, document.body)}
        </>
      ) : <div className="rounded-xl border"><Empty title={t("year.noStudents")} /></div>)}
      {/* The list goes when the answer to "New code" was lost, and its buttons with it */}
      <AskDialog ask={ask} onClose={() => setAsk(null)} finalFocus={() => rows ? true : toggle.current} />
    </div>
  );
}
const COLUMNS = "@3xl:grid @3xl:grid-cols-[3.5rem_minmax(0,1fr)_10rem_11rem_8.5rem] @3xl:gap-x-4";

// ── On paper ────────────────────────────────────────────────────────────────

/** Never on the screen. `data-print` in index.css hides everything else when printing. */
function Sheet({ what, rows, title }: { what: "list" | "slips"; rows: Row[]; title?: string }) {
  return (
    <div data-print="page" className="hidden bg-white text-black print:block">
      {what === "list" ? <PaperList rows={rows} title={title} /> : <Slips rows={rows} />}
    </div>
  );
}

/** For the teacher's folder. Low rows, so that a class of 40 fits on one page of A4. */
function PaperList({ rows, title }: { rows: Row[]; title?: string }) {
  const { t } = useTranslation();
  const me = useMe();
  // A teacher may not read the school years. Their list still says on which day it was printed
  const years = useQuery({ queryKey: ["admin", "years"], enabled: may(me, "SEE_SCHOOL"), queryFn: () => get(school.GET("/api/v1/years")) });
  const year = years.data?.find((y) => y.is_current)?.name;
  const cell = "border border-black px-[2mm] py-[0.8mm] text-left align-middle";
  return (
    <div className="text-[10pt] leading-tight">
      <p>{localName(me.school)}</p>
      <h1 className="text-[15pt] font-bold">{t("nav.codes")}{title && `: ${title}`}</h1>
      <p className="mb-[3mm]">{year && `${t("dashboard.year", { year })}. `}{t("codes.printed", { date: dayOf(new Date()) })}</p>
      <table className="w-full border-collapse">
        <thead>
          <tr>
            {!title && <th className={cell}>{t("people.class")}</th>}
            <th className={cell}>{t("people.roll")}</th>
            <th className={cell}>{t("people.name")}</th>
            <th className={cell}>{t("people.studentId")}</th>
            <th className={cell}>{t("codes.code")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ student: s, code }) => (
            <tr key={s.id} className="break-inside-avoid">
              {!title && <td className={cell}>{classOf(s)}</td>}
              <td className={cn(cell, "tabular-nums")}>{s.roll_no}</td>
              <td className={cell}>{s.name}{s.name_hi && <span lang="hi">, {s.name_hi}</span>}</td>
              <td className={cn(cell, "tabular-nums")}>{s.student_id}</td>
              <td className={cell}>{code ? <CodeSigns code={code} className="text-[12pt]" /> : t("codes.none")}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-[3mm]">{t("codes.listKeep")}</p>
    </div>
  );
}

/** Two across, to cut out along the lines. Each pair is a block of its own, which no browser breaks at the page end. */
function Slips({ rows }: { rows: Row[] }) {
  const { t } = useTranslation();
  const me = useMe();
  const slips = rows.flatMap((r) => (r.code ? [{ ...r.student, code: r.code }] : []));
  const pairs = Array.from({ length: Math.ceil(slips.length / 2) }, (_, i) => slips.slice(i * 2, i * 2 + 2));
  return pairs.map((pair) => (
    <div key={pair[0]!.id} className="grid break-inside-avoid grid-cols-2">
      {pair.map((s) => (
        <div key={s.id} className="-mt-px -ml-px flex min-w-0 flex-col border border-dashed border-black p-[4mm] text-[9pt] leading-snug break-words">
          <p>{localName(me.school)}</p>
          <p className="text-[12pt] leading-tight font-bold">{s.name}</p>
          {s.name_hi && <p className="text-[11pt] leading-tight" lang="hi">{s.name_hi}</p>}
          <p>
            {[s.class_name && `${t("people.class")} ${classOf(s)}`, s.roll_no != null && `${t("people.roll")} ${s.roll_no}`, `${t("people.studentId")} ${s.student_id}`].filter(Boolean).join(", ")}
          </p>
          <p className="my-[3mm] self-start rounded-md border-2 border-black px-[4mm] py-[2.5mm]"><CodeSigns code={s.code} className="text-[24pt]" /></p>
          <p className="mt-auto">{t("codes.slipDo")}</p>
          <p>{t("codes.slipKeep")}</p>
        </div>
      ))}
    </div>
  ));
}

// ── The ticked students ─────────────────────────────────────────────────────

/** The button for the black bar and its box. `picked`: how many are ticked, also those whose codes this person may not see. */
export function PickedCodes({ students, picked }: { students: number[]; picked: number }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const codes = useCodes({ of: "STUDENTS", student_ids: students });
  const tooMany = students.length > AT_ONCE;
  const start = () => {
    setOpen(true);
    if (!tooMany) codes.show.mutate();
  };
  const close = () => {
    setOpen(false);
    codes.forget();
  };
  return (
    <>
      <Button onClick={start}><KeyRound aria-hidden /> {t("codes.picked")}</Button>
      <Dialog open={open} onOpenChange={(o) => !o && close()}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader className="pr-8">
            <DialogTitle>{t("codes.picked")}</DialogTitle>
            <DialogDescription>{tooMany ? t("codes.tooMany", { n: number(students.length), max: number(AT_ONCE) }) : t("codes.text")}</DialogDescription>
          </DialogHeader>
          {!tooMany && students.length < picked && <Note>{t("codes.notAll", { n: number(students.length), all: number(picked) })}</Note>}
          {!tooMany && <CodeList codes={codes} newAll={t("codes.newPicked")} />}
        </DialogContent>
      </Dialog>
    </>
  );
}

// ── One student, in the box of People ───────────────────────────────────────

export function OneCode({ student }: { student: Student }) {
  const { t } = useTranslation();
  const codes = useCodes({ of: "STUDENTS", student_ids: [student.id] });
  const askOne = useAskOne(codes);
  const [ask, setAsk] = useState<Ask | null>(null);
  const { rows, show } = codes;
  const row = rows?.[0];
  return (
    <>
      <div role="status" className="empty:-mt-3">
        {show.isPending ? t("app.loading") : row && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-secondary px-4 py-3">
            {row.code ? <CodeSigns code={row.code} /> : <b>{t("codes.none")}</b>}
            <State row={row} />
          </div>
        )}
      </div>
      <FormError error={show.error} />
      <div className="flex flex-wrap gap-2">
        <ShowButton codes={codes} one />
        <Button variant="outline" className="h-11" onClick={() => { if (!show.isPending) setAsk(askOne(student, row && !row.made_at)); }}>
          <KeyRound aria-hidden /> {t("codes.new")}
        </Button>
      </div>
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </>
  );
}
