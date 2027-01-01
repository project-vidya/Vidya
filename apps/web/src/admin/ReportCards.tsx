import { marksText, partText, subjectExamText, type Card } from "@vidya/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowLeft, Eye, FileDown, Printer, Save, Send } from "lucide-react";
import { useState } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { Link, useNavigate, useSearchParams } from "react-router";
import { toast } from "sonner";
import { get, saveFile, school, type Schema } from "@/api";
import { AskDialog, type Ask } from "@/common/AskDialog";
import { Heading } from "@/common/DataTable";
import { AreaField } from "@/common/fields";
import { Note, day } from "@/common/modules";
import { Empty, FormError, Load } from "@/common/states";
import { YearChoice } from "@/common/YearChoice";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { localName, number } from "@/i18n";
import { cn } from "@/lib/utils";
import { useGradebook } from "./Gradebook";
import { useMe, useReload, uses } from "./session";

type SectionCards = Schema["SectionCards"];
type StudentCard = Schema["StudentCard"];

/** Where the page is, in the address. `exam` 0 is the card of the whole year */
function useWhere() {
  const [params] = useSearchParams();
  const n = (key: string) => (params.has(key) ? Number(params.get(key)) : undefined);
  const where = { year: n("year"), book: n("book"), section: n("section"), exam: n("exam") };
  const to = (more: Partial<Record<keyof typeof where, number | undefined>>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(more)) {
      if (value === undefined) next.delete(key);
      else next.set(key, String(value));
    }
    return { pathname: "/admin/report-cards", search: next.toString() };
  };
  return { ...where, to };
}

const Back = ({ to, text }: { to: ReturnType<ReturnType<typeof useWhere>["to"]>; text: string }) => (
  <Link to={to} className={cn(buttonVariants({ variant: "outline" }), "h-11 justify-self-start")}><ArrowLeft aria-hidden /> {text}</Link>
);

export function ReportCardsPage() {
  const { t } = useTranslation();
  const me = useMe();
  const w = useWhere();
  const top = <Heading title={t("nav.reportCards")} text={t("reportCardsPanel.text")} />;
  const offNote = !uses(me, "EXAMS") && <p className="rounded-xl bg-black p-5 text-white">{t("moduleOff.look")}</p>;
  return <>{top}{offNote}{w.book ? <Book id={w.book} /> : <Classes />}</>;
}

function Classes() {
  const { t } = useTranslation();
  const w = useWhere();
  const navigate = useNavigate();
  const list = useQuery({
    queryKey: ["admin", "gradebooks", w.year ?? "current"],
    queryFn: () => get(school.GET("/api/v1/gradebooks", { params: { query: { year: w.year } } })),
  });
  return (
    <Load q={list}>
      {(l) => {
        const books = l.classes.filter((c) => c.gradebook_id);
        return (
          <div className="grid gap-5">
            <YearChoice years={l.years} value={l.year_id} onChange={(year) => void navigate(w.to({ year }))} />
            {l.closed && <Note>{t("gradebookPanel.closed")}</Note>}
            {books.length ? (
              <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {books.map((c) => (
                  <li key={c.class_id} className="grid content-between gap-3 rounded-xl border p-4">
                    <p className="text-lg font-semibold">{t("gradebookPanel.class", { name: c.class_name })}</p>
                    <Link to={w.to({ book: c.gradebook_id ?? undefined })} className={buttonVariants({ className: "h-11 justify-self-start" })}>{t("gradebookPanel.open")}</Link>
                  </li>
                ))}
              </ul>
            ) : <Empty title={t("gradebookPanel.noClasses")} text={t("gradebookPanel.noClassesText")} />}
          </div>
        );
      }}
    </Load>
  );
}

function Book({ id }: { id: number }) {
  const { t } = useTranslation();
  const w = useWhere();
  const book = useGradebook(id);
  return (
    <Load q={book}>
      {(b) => {
        const name = t("gradebookPanel.class", { name: b.class_name });
        const kinds = [...b.exams.map((e) => ({ id: e.id, name: localName(e) })), { id: 0, name: t("results.wholeYear") }];
        const exam = w.exam ?? b.exams[0]?.id ?? 0;
        return (
          <div className="grid gap-5">
            <Back to={w.to({ book: undefined, section: undefined, exam: undefined })} text={t("gradebookPanel.classes")} />
            <h2 className="text-xl font-bold">{name}</h2>
            {b.closed && <Note>{t("gradebookPanel.closed")}</Note>}
            {!b.exams.length ? <Empty title={t("reportCardsPanel.noExams")} /> : (
              <>
                <div className="grid gap-2">
                  <span className="font-medium">{t("reportCardsPanel.card")}</span>
                  <div className="flex flex-wrap gap-2" role="group" aria-label={t("reportCardsPanel.card")}>
                    {kinds.map((k) => (
                      <Link key={k.id} to={w.to({ exam: k.id })} aria-current={k.id === exam} className={buttonVariants({ variant: k.id === exam ? "default" : "outline", className: "h-11" })}>{k.name}</Link>
                    ))}
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {b.sections.map((s) => (
                    <Link key={s.id} to={w.to({ section: s.id, exam })} aria-current={s.id === w.section} className={buttonVariants({ variant: s.id === w.section ? "default" : "outline", className: "h-11" })}>
                      {t("reportCardsPanel.section", { name: `${b.class_name}-${s.name}` })}
                    </Link>
                  ))}
                </div>
                {w.section && <Section key={`${w.section}-${exam}`} book={id} section={w.section} exam={exam} />}
              </>
            )}
          </div>
        );
      }}
    </Load>
  );
}

function stateOf(s: StudentCard): "NONE" | "SAME" | "CHANGED" {
  if (!s.published.length) return "NONE";
  return s.changed ? "CHANGED" : "SAME";
}

function Section({ book, section, exam }: { book: number; section: number; exam: number }) {
  const { t } = useTranslation();
  const reload = useReload();
  const [ask, setAsk] = useState<Ask | null>(null);
  const [look, setLook] = useState<StudentCard | null>(null);
  const [printing, setPrinting] = useState<Card[]>([]);
  const examId = exam || undefined;
  const page = useQuery({
    queryKey: ["admin", "report-cards", book, section, exam],
    gcTime: 0,
    queryFn: () => get(school.GET("/api/v1/gradebooks/{id}/sections/{section}/report-cards", { params: { path: { id: book, section }, query: { exam: examId } } })),
  });
  const print = (cards: Card[]) => {
    flushSync(() => setPrinting(cards));
    window.print();
  };
  return (
    <>
      <Load q={page}>
        {(p) => <Cards p={p} book={book} section={section} examId={examId} done={() => { void reload(); void page.refetch(); }} setAsk={setAsk} setLook={setLook} print={print} />}
      </Load>
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
      <Dialog open={!!look} onOpenChange={(o) => !o && setLook(null)}>
        <DialogContent className="max-h-[90vh] max-w-3xl overflow-auto">
          <DialogHeader><DialogTitle>{look ? localName(look) : ""}</DialogTitle></DialogHeader>
          {look && (
            <div className="grid gap-4">
              {look.changed && <Note>{t("reportCardsPanel.draft")}</Note>}
              <ReportCard card={look.card} />
              {look.published.length > 0 && (
                <div className="grid gap-1">
                  <b>{t("reportCardsPanel.older")}</b>
                  <ul className="grid gap-1">
                    {look.published.map((v) => <li key={v.id}>{t("reportCardsPanel.version", { n: v.version, day: day(v.published_at.slice(0, 10)) })}{v.reason && ` · ${v.reason}`}</li>)}
                  </ul>
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" className="h-11" onClick={() => print([look.card])}><Printer aria-hidden /> {t("reportCardsPanel.printOne")}</Button>
                {look.published.length > 0 && <PdfButtons id={look.published[look.published.length - 1]!.id} name={look.admission_no} />}
              </div>
              {look.published.length > 0 && look.changed && <p className="text-sm text-muted-foreground">{t("reportCardsPanel.pdfPublished")}</p>}
            </div>
          )}
        </DialogContent>
      </Dialog>
      {/* Never on the screen. `data-print` in index.css hides everything else when printing */}
      <div data-print="page" className="hidden bg-white text-black print:block">
        {printing.map((card, i) => <div key={i} className="break-after-page p-[8mm]"><ReportCard card={card} /></div>)}
      </div>
    </>
  );
}

function Cards({ p, book, section, examId, done, setAsk, setLook, print }: {
  p: SectionCards; book: number; section: number; examId?: number; done: () => void;
  setAsk: (a: Ask) => void; setLook: (s: StudentCard) => void; print: (cards: Card[]) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<Map<number, string>>(new Map());
  /** As the server keeps it: spaces folded */
  const folded = (text: string) => text.split(/\s+/).filter(Boolean).join(" ");
  const changedRemarks = [...draft].filter(([id, text]) => folded(text) !== (p.students.find((s) => s.student_id === id)?.card.remark ?? ""));
  const remarks = useMutation({
    mutationFn: () => get(school.PUT("/api/v1/gradebooks/{id}/sections/{section}/remarks", {
      params: { path: { id: book, section } },
      body: { exam_id: examId ?? null, remarks: changedRemarks.map(([student_id, text]) => ({ student_id, remark: folded(text) || null })) },
    })),
    onSuccess: () => { toast.success(t("app.saved")); setDraft(new Map()); done(); },
  });
  const going = p.students.filter((s) => s.changed);
  const again = going.some((s) => s.published.length);
  const blocked = p.missing.length > 0 || p.students.some((s) => s.gaps.length) || changedRemarks.length > 0;
  const publish = () => setAsk({
    title: t("reportCardsPanel.publishSure"),
    text: t("reportCardsPanel.publishText"),
    fields: again ? <AreaField name="reason" label={t("reportCardsPanel.reason")} help={t("reportCardsPanel.reasonHelp")} maxLength={300} required /> : undefined,
    yes: t("reportCardsPanel.publish", { n: number(going.length) }),
    run: async (form) => {
      const reason = String(form.get("reason") ?? "") || null;
      const r = await get(school.POST("/api/v1/gradebooks/{id}/sections/{section}/report-cards", { params: { path: { id: book, section } }, body: { exam_id: examId ?? null, reason } }));
      toast.success(t("reportCardsPanel.done", { new: number(r.new), corrected: number(r.corrected), unchanged: number(r.unchanged) }));
    },
    said: t("app.saved"),
    done,
  });
  return (
    <div className="grid gap-4">
      <h3 className="text-lg font-semibold">{`${p.class_name}-${p.section_name}`}</h3>
      {p.missing.length > 0 && (
        <div className="grid gap-1 rounded-xl border border-destructive p-4">
          <b>{t("reportCardsPanel.missing")}</b>
          <ul className="list-disc ps-5">
            {p.missing.map((m, i) => <li key={i}>{t("reportCardsPanel.sheet", { exam: m.exam, subject: localName({ name: m.subject, name_hi: m.subject_hi }), state: t(`gradebookPanel.state.${m.state}`) })}</li>)}
          </ul>
        </div>
      )}
      <FormError error={remarks.error} />
      <div className="flex flex-wrap gap-2">
        {p.may_remark && <Button className="h-11" disabled={!changedRemarks.length || remarks.isPending} onClick={() => remarks.mutate()}><Save aria-hidden /> {t("reportCardsPanel.saveRemarks", { n: number(changedRemarks.length) })}</Button>}
        {p.may_publish && <Button className="h-11" disabled={blocked || !going.length} onClick={publish}><Send aria-hidden /> {t("reportCardsPanel.publish", { n: number(going.length) })}</Button>}
        {!!p.students.length && <Button variant="outline" className="h-11" onClick={() => print(p.students.map((s) => s.card))}><Printer aria-hidden /> {t("reportCardsPanel.print")}</Button>}
      </div>
      {!p.students.length ? <Empty title={t("reportCardsPanel.noStudents")} /> : (
        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full text-left">
            <thead className="bg-muted">
              <tr>
                <th className="px-3 py-2">{t("gradebookPanel.roll")}</th>
                <th className="px-3 py-2">{t("gradebookPanel.student")}</th>
                <th className="px-3 py-2">{t("results.grade")}</th>
                <th className="px-3 py-2">{t("reportCardsPanel.remark")}</th>
                <th className="px-3 py-2"><span className="sr-only">{t("reportCardsPanel.look")}</span></th>
              </tr>
            </thead>
            <tbody>
              {p.students.map((s) => {
                const state = stateOf(s);
                const text = draft.get(s.student_id) ?? s.card.remark ?? "";
                return (
                  <tr key={s.student_id} className="border-t align-top">
                    <td className="px-3 py-2">{s.roll_no ?? ""}</td>
                    <td className="px-3 py-2">
                      <div className="grid gap-1">
                        <b>{localName(s)}</b>
                        <Badge variant={state === "SAME" ? "default" : "outline"}>{t(`reportCardsPanel.state.${state}`)}</Badge>
                        {s.gaps.length > 0 && <span className="text-destructive">{t("reportCardsPanel.gaps", { list: s.gaps.join(", ") })}</span>}
                      </div>
                    </td>
                    <td className="px-3 py-2">{[s.card.percent != null && `${marksText(s.card.percent)}%`, s.card.grade].filter(Boolean).join(" · ")}</td>
                    <td className="min-w-64 px-3 py-2">
                      {p.may_remark ? (
                        <Input aria-label={t("reportCardsPanel.remark")} title={t("reportCardsPanel.remarkHelp")} className="h-11" maxLength={300} value={text} onChange={(e) => setDraft(new Map(draft).set(s.student_id, e.target.value))} />
                      ) : (s.card.remark ?? "")}
                    </td>
                    <td className="px-3 py-2"><Button variant="outline" className="h-11" onClick={() => setLook(s)}><Eye aria-hidden /> {t("reportCardsPanel.look")}</Button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** The published card as a PDF, in English or Hindi, made by the server with the logo. */
function PdfButtons({ id, name }: { id: number; name: string }) {
  const { t } = useTranslation();
  const m = useMutation({
    mutationFn: async (lang: "en" | "hi") => {
      const call = school.GET("/api/v1/report-cards/{id}/pdf", { params: { path: { id }, query: { lang } }, parseAs: "blob" });
      const pdf = await get(call as Promise<{ data?: Blob; error?: unknown; response: Response }>);
      saveFile(pdf, `report-card-${name.replace(/[^A-Za-z0-9-]+/g, "_")}-${lang}.pdf`);
    },
  });
  return (
    <>
      <Button variant="outline" className="h-11" disabled={m.isPending} onClick={() => m.mutate("en")}><FileDown aria-hidden /> {t("reportCardsPanel.pdfEnglish")}</Button>
      <Button variant="outline" className="h-11" disabled={m.isPending} onClick={() => m.mutate("hi")}><FileDown aria-hidden /> {t("reportCardsPanel.pdfHindi")}</Button>
      <FormError error={m.error} />
    </>
  );
}

/** One report card as printed: the same for a draft and for what was published */
export function ReportCard({ card }: { card: Card }) {
  const { t } = useTranslation();
  const title = card.kind === "YEAR" ? t("results.wholeYear") : localName({ name: card.title, name_hi: card.title_hi });
  const many = card.exams.length > 1;
  return (
    <article className="grid gap-3 text-sm">
      <header className="grid gap-1 text-center">
        <h4 className="text-lg font-bold">{localName({ name: card.school, name_hi: card.school_hi })}</h4>
        <p className="font-semibold">{t("results.title")} · {title}</p>
        <p>{t("results.of", { label: `${card.class_name}-${card.section_name}`, year: card.year })}</p>
      </header>
      <p>
        <b>{localName({ name: card.student, name_hi: card.student_hi })}</b>
        {" · "}{t("results.admissionNo", { n: card.admission_no })}
        {card.roll_no != null && ` · ${t("results.roll", { n: card.roll_no })}`}
      </p>
      <table className="w-full border text-left">
        <thead>
          <tr className="border-b">
            <th className="px-2 py-1">{t("results.subject")}</th>
            {card.exams.map((e, i) => <th key={i} className="px-2 py-1">{localName(e)}{many && ` (${t("results.counts", { n: number(e.weight) })})`}</th>)}
            {many && <th className="px-2 py-1">%</th>}
            <th className="px-2 py-1">{t("results.grade")}</th>
          </tr>
        </thead>
        <tbody>
          {card.subjects.map((s, i) => (
            <tr key={i} className="border-b">
              <td className="px-2 py-1">{localName({ name: s.subject, name_hi: s.subject_hi })}</td>
              {s.exams.map((e, j) => (
                <td key={j} className="px-2 py-1">
                  {subjectExamText(e)}
                  {e.parts.length > 1 && <span className="block text-xs">{e.parts.map((x) => `${x.part} ${partText(x)}`).join(", ")}</span>}
                </td>
              ))}
              {many && <td className="px-2 py-1">{s.percent != null ? marksText(s.percent) : ""}</td>}
              <td className="px-2 py-1">{s.grade ?? ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="font-semibold">
        {card.total != null && card.max_total != null && card.percent != null
          ? t("results.total", { marks: marksText(card.total), max: marksText(card.max_total), percent: marksText(card.percent) })
          : card.percent != null && t("results.yearPercent", { percent: marksText(card.percent) })}
        {card.grade && ` · ${t("results.overallGrade", { grade: card.grade })}`}
        {" · "}{t(card.passed ? "results.passed" : "results.notPassed")}
      </p>
      <p className="text-xs">{t("results.legend")}</p>
      {card.remark && <p><b>{t("results.remark")}:</b> {card.remark}</p>}
      <p className="pt-8 text-center text-xs">{t("results.signatures")}</p>
    </article>
  );
}
