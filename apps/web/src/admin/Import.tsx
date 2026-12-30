import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CircleCheck, Download, FileSpreadsheet, TriangleAlert, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Failure, get, logins, saveFile, school, type Schema } from "@/api";
import { Heading } from "@/common/DataTable";
import { FormError, Spinner } from "@/common/states";
import { Button, buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { number } from "@/i18n";
import { cn } from "@/lib/utils";
import { Matches, newLogins, type Answers } from "./Matches";
import { may, useMe } from "./session";

type Kind = "students" | "staff";
type Result = Schema["ImportResult"];
/** What the server said about the file, and which answers it had then */
type Look = { result: Result; answers: Answers; /** Asked now and not at the look before */ reopened: Set<string>; problem?: string };
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

async function send(kind: Kind, file: File, save: boolean, answers: Answers = {}): Promise<Result> {
  const form = new FormData();
  form.set("file", file);
  if (kind === "students") form.set("answers", JSON.stringify(answers));
  const init = { params: { query: { save } }, body: { file: "" }, bodySerializer: () => form };
  return get(kind === "students" ? school.POST("/api/v1/imports/students", init) : school.POST("/api/v1/imports/staff", init));
}

function saveLogins(kind: Kind, base64: string) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  saveFile(new Blob([bytes], { type: XLSX }), kind === "students" ? "student-codes-and-parent-passwords.xlsx" : "staff-first-passwords.xlsx");
}

export function ImportPage() {
  const { t } = useTranslation();
  const me = useMe();
  const kinds = (["students", "staff"] as const).filter((k) => may(me, k === "students" ? "CHANGE_STUDENTS" : "CHANGE_STAFF"));
  const [kind, setKind] = useState<Kind>(kinds[0] ?? "students");
  return (
    <>
      <Heading title={t("nav.import")} />
      <div role="tablist" className="grid auto-cols-fr grid-flow-col gap-1 rounded-xl border bg-secondary p-1 sm:w-fit">
        {kinds.map((k) => (
          <button
            key={k}
            role="tab"
            aria-selected={kind === k}
            onClick={() => setKind(k)}
            className={cn("min-h-11 rounded-lg px-5 font-semibold", kind === k && "bg-black text-white")}
          >
            {t(`import.${k}`)}
          </button>
        ))}
      </div>
      {/* Both stay, so that a look at the other one does not lose a hundred answers */}
      {kinds.map((k) => <div key={k} hidden={kind !== k} className="grid min-w-0 gap-5"><Steps kind={k} /></div>)}
    </>
  );
}

function Steps({ kind }: { kind: Kind }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);

  const template = useMutation({ mutationFn: () => saveTemplate(kind) });
  const [look, setLook] = useState<Look>();
  const [answers, setAnswers] = useState<Answers>({});
  const check = useMutation({
    mutationFn: (f: File) => send(kind, f, false),
    onSuccess: (result) => setLook({ result, answers: {}, reopened: new Set() }),
  });
  const save = useMutation({
    mutationFn: (sent: Answers) => send(kind, file!, true, sent),
    onSuccess: (r, sent) => {
      if (!r.saved) {
        // Somebody was changed since the check. An answer counts as long as its question is the same
        const kept = r.matches.filter((m) => sent[m.key]);
        // All questions as before, and still not saved: which answer is the wrong one, nobody can tell
        const none = r.unanswered > 0 && kept.length === r.matches.length;
        const still = none ? {} : Object.fromEntries(kept.map((m) => [m.key, sent[m.key]!]));
        setAnswers(still);
        setLook({
          result: r, answers: sent,
          reopened: new Set(r.matches.filter((m) => !still[m.key]).map((m) => m.key)),
          problem: r.error_count || !r.unanswered ? undefined : none ? "import.changedAll" : "import.changed",
        });
        return;
      }
      if (r.logins_xlsx) saveLogins(kind, r.logins_xlsx);
      setLook(undefined);
      setAnswers({});
      void client.invalidateQueries({ queryKey: ["admin"], predicate: (q) => q.queryKey[1] !== "me" });
    },
  });
  const choose = (f: File | null | undefined) => {
    // Dropped while the last one is being saved: its passwords would be lost
    if (!f || check.isPending || save.isPending) return;
    save.reset();
    setLook(undefined);
    setAnswers({});
    setFile(f);
    check.mutate(f);
  };
  const restart = () => {
    setFile(null);
    setLook(undefined);
    setAnswers({});
    check.reset();
    save.reset();
  };

  // The browser asks before the page is closed with answers in it
  const answered = Object.keys(answers).length > 0;
  useEffect(() => {
    if (!answered) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [answered]);

  if (save.data?.saved) {
    return (
      <section role="status" className="grid justify-items-center gap-4 rounded-xl border p-8 text-center">
        <CircleCheck className="size-14 text-success" aria-hidden />
        <h2 className="text-2xl font-bold">{t("import.saved", { rows: number(save.data.rows) })}</h2>
        <p className="max-w-lg text-muted-foreground">{t(kind === "students" ? "import.savedStudents" : "import.savedText")}</p>
        <div className="flex flex-wrap justify-center gap-3">
          <Button size="lg" onClick={() => saveLogins(kind, save.data.logins_xlsx!)}><Download aria-hidden /> {t("import.again")}</Button>
          <Link to={`/admin/${kind}`} className={cn(buttonVariants({ variant: "outline", size: "lg" }))}>{t("import.see")}</Link>
          <Button variant="outline" size="lg" onClick={restart}>{t("import.another")}</Button>
        </div>
      </section>
    );
  }
  const result = look?.result;
  return (
    <>
      <section className="grid gap-3 rounded-xl border p-5 md:grid-cols-[auto_1fr_auto] md:items-center md:gap-5">
        <Step n={1} />
        <div>
          <h2 className="text-lg font-bold">{t("import.step1")}</h2>
          <p className="text-muted-foreground">
            {t(kind === "students" ? "import.step1Students" : "import.step1Staff")} {t(kind === "students" ? "import.parentPasswordHelp" : "import.passwordHelp")}
          </p>
          {kind === "students" && <p className="mt-2 text-muted-foreground">{t("import.secondParent")}</p>}
          <FormError error={template.error} />
        </div>
        <Button variant="outline" size="lg" disabled={template.isPending} onClick={() => template.mutate()}>
          <Download aria-hidden /> {t("import.download")}
        </Button>
      </section>

      <section
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); choose(e.dataTransfer.files[0]); }}
        className={cn("grid gap-3 rounded-xl border p-5 md:grid-cols-[auto_1fr_auto] md:items-center md:gap-5", over && "border-primary ring-2 ring-primary")}
      >
        <Step n={2} />
        <div className="min-w-0">
          <h2 className="text-lg font-bold">{t("import.step2")}</h2>
          <p className="flex items-center gap-2 text-muted-foreground">
            {file ? <><FileSpreadsheet className="size-5 shrink-0 text-success" aria-hidden /> <span className="truncate">{file.name}</span></> : t("import.drop")}
          </p>
        </div>
        <Button size="lg" variant={result ? "outline" : "default"} disabled={check.isPending || save.isPending} onClick={() => input.current?.click()}>
          <Upload aria-hidden /> {file ? t("import.other") : t("import.choose")}
        </Button>
        <input
          ref={input} type="file" accept=".xlsx" hidden aria-label={t("import.choose")}
          onChange={(e) => { choose(e.target.files?.[0]); e.target.value = ""; }}
        />
      </section>

      {check.isPending && <Spinner text={t("import.checking")} />}
      {save.isPending && <Spinner text={t(kind === "students" ? "import.savingStudents" : "import.saving")} />}
      <FormError error={check.error ?? save.error} />
      {/* Hidden while saving, so that the list stays on its page when it comes back */}
      {look && <div hidden={save.isPending} className="grid min-w-0 gap-5"><Checked look={look} answers={answers} onAnswer={(key, answer) => setAnswers((old) => ({ ...old, [key]: answer }))} onSave={() => { if (!save.isPending) save.mutate(answers); }} /></div>}
    </>
  );
}

function Step({ n }: { n: number }) {
  return <span className="flex size-10 items-center justify-center rounded-full bg-black text-lg font-bold text-white" aria-hidden>{n}</span>;
}

function Checked({ look, answers, onAnswer, onSave }: { look: Look; answers: Answers; onAnswer: (key: string, answer: string) => void; onSave: () => void }) {
  const { t } = useTranslation();
  const { result: r } = look;
  if (r.error_count > 0) return <Mistakes result={r} text={t("import.badText")} />;
  const [head = [], ...lines] = r.sample;
  const asks = r.matches.length > 0;
  // The server has counted those that were answered when it looked
  const parents = r.matches.reduce((n, m) => n + newLogins(m, answers[m.key]) - newLogins(m, look.answers[m.key]), r.new_parents);
  const save = <Button size="lg" onClick={onSave}>{t("import.save")}</Button>;
  return (
    <section className="grid min-w-0 gap-4">
      {look.problem && (
        <div role="alert" className="flex gap-3 rounded-xl bg-destructive p-5 text-white">
          <TriangleAlert className="size-6 shrink-0" aria-hidden /> <p className="min-w-0 font-semibold">{t(look.problem)}</p>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-4 rounded-xl bg-black p-5 text-white">
        <CircleCheck className="size-7 shrink-0" aria-hidden />
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-bold">{t(asks ? "import.goodAsks" : "import.good", { rows: number(r.rows) })}</h2>
          {parents > 0 && <p>{t("import.newParents", { n: number(parents) })}</p>}
          {r.new_classes.length > 0 && <p>{t("import.newClasses")}: {r.new_classes.join(", ")}</p>}
        </div>
        {!asks && save}
      </div>
      {asks && <Matches matches={r.matches} answers={answers} reopened={look.reopened} onAnswer={onAnswer}>{save}</Matches>}
      <h3 className="font-semibold">{t("import.sample")}</h3>
      <div className="overflow-hidden rounded-xl border">
        <Table>
          <TableHeader>
            <TableRow className="bg-secondary hover:bg-secondary">
              {head.map((h) => <TableHead key={h} className="font-semibold">{h}</TableHead>)}
            </TableRow>
          </TableHeader>
          <TableBody>
            {lines.map((l, i) => <TableRow key={i}>{l.map((c, j) => <TableCell key={j}>{c}</TableCell>)}</TableRow>)}
          </TableBody>
        </Table>
      </div>
    </section>
  );
}

/** What is wrong in an Excel file, row by row. */
export function Mistakes({ result: r, text }: { result: Pick<Result, "rows" | "errors" | "error_count">; text: string }) {
  const { t } = useTranslation();
  return (
    <section className="grid gap-4">
      <div role="alert" className="flex gap-3 rounded-xl bg-destructive p-5 text-white">
        <TriangleAlert className="size-6 shrink-0" aria-hidden />
        <div>
          <h2 className="text-lg font-bold">{t("import.bad", { count: r.error_count, rows: number(r.rows) })}</h2>
          <p>{text}</p>
        </div>
      </div>
      <div className="overflow-hidden rounded-xl border">
        <Table>
          <TableHeader>
            <TableRow className="bg-secondary hover:bg-secondary">
              {["row", "column", "problem", "value"].map((k) => <TableHead key={k} className="font-semibold">{t(`import.${k}`)}</TableHead>)}
            </TableRow>
          </TableHeader>
          <TableBody>
            {r.errors.map((e, i) => (
              <TableRow key={i}>
                <TableCell className="font-bold tabular-nums">{e.row}</TableCell>
                <TableCell>{e.column}</TableCell>
                <TableCell className="whitespace-normal">{t(`error.${e.code}`)}</TableCell>
                <TableCell className="max-w-60 truncate">{e.value}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {r.error_count > r.errors.length && <p className="text-muted-foreground">{t("import.more", { n: r.errors.length })}</p>}
    </section>
  );
}

export async function saveTemplate(kind: Kind | "recipients") {
  const r = await logins.admin.fetch(new Request(`/api/v1/imports/${kind}/template`));
  if (!r.ok) throw new Failure("unknown");
  saveFile(await r.blob(), `${kind}.xlsx`);
}
