import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { Lock, LockOpen, NotebookPen, Send } from "lucide-react";
import { useState, type SyntheticEvent } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router";
import { toast } from "sonner";
import { get, school, type Schema } from "@/api";
import { AskDialog, type Ask } from "@/common/AskDialog";
import { DataTable, Heading, PAGE_SIZE, Pager, type Columns } from "@/common/DataTable";
import { AreaField, SelectField } from "@/common/fields";
import { Empty, FormError, Load } from "@/common/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelectOption } from "@/components/ui/native-select";
import { localName, number, when } from "@/i18n";
import { Box } from "./Attendance";
import { may, orNothing, useMe, useReload, uses } from "./session";

// Parents' requests: parents write in the app, the office answers or keeps a note. Plan and rules: docs/REQUESTS.md

type Row = Schema["ParentRequestRow"];
type Status = Schema["RequestStatus"];
type Kind = Schema["RequestKind"];
type Query = { status?: Status; kind?: Kind; student_id?: number; page?: number; size?: number };

const STATUSES: Status[] = ["WAITING", "ANSWERED", "CLOSED"];
const KINDS: Kind[] = ["COMPLAINT", "REQUEST", "SUGGESTION"];
const MESSAGE_MAX = 1000;

/** With the part off the office can still read what is there. All queries begin with "parent-requests" */
export const loadRequests = (off: boolean, query: Query) =>
  get(school.GET("/api/v1/requests", { params: { query } })).catch(orNothing<Schema["ParentRequests"]>(off, { rows: [], total: 0, waiting: 0 }));

/** "Child 1, 5-A", or the whole school */
export function useAbout() {
  const { t } = useTranslation();
  return (s?: Schema["DeskStudent"] | null) => {
    if (!s) return t("desk.aboutNobody");
    const at = s.class_name ? `, ${s.class_name}-${s.section_name}` : "";
    return `${localName(s)}${at}${s.status === "ACTIVE" ? "" : ` (${t("desk.left")})`}`;
  };
}

function StatusBadge({ status }: { status: Status }) {
  const { t } = useTranslation();
  return <Badge variant={status === "WAITING" ? "default" : "outline"} className="h-7 px-3 text-sm">{t(`desk.status.${status}`)}</Badge>;
}

export function ParentRequestsPage() {
  const { t } = useTranslation();
  const me = useMe();
  const off = !uses(me, "REQUESTS");
  const [params, setParams] = useSearchParams();
  const [shown, setShown] = useState<number | null>(null);
  const status = STATUSES.find((s) => s === params.get("status"));
  const kind = KINDS.find((k) => k === params.get("kind"));
  const page = Number(params.get("page")) || 1;
  const query = { status: status ?? "WAITING", kind, page, size: PAGE_SIZE };
  const all = { ...query, status: params.get("status") === "ALL" ? undefined : query.status };
  const q = useQuery({ queryKey: ["admin", "parent-requests", "list", all, off], queryFn: () => loadRequests(off, all), placeholderData: keepPreviousData });
  const set = (change: Record<string, string>) => setParams((old) => {
    const next = new URLSearchParams(old);
    next.delete("page");
    for (const [k, v] of Object.entries(change)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    return next;
  }, { replace: true });
  return (
    <>
      <Heading title={t("nav.parentRequests")} text={t("desk.panelText")} />
      {off && <p className="rounded-xl bg-black p-5 text-white">{t("moduleOff.look")}</p>}
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-full sm:w-64">
          <SelectField label={t("audit.field.status")} value={params.get("status") ?? "WAITING"} onChange={(e) => set({ status: e.target.value })}>
            {STATUSES.map((s) => <NativeSelectOption key={s} value={s}>{t(`desk.status.${s}`)}</NativeSelectOption>)}
            <NativeSelectOption value="ALL">{t("desk.all")}</NativeSelectOption>
          </SelectField>
        </div>
        <div className="w-full sm:w-56">
          <SelectField label={t("desk.kindLabel")} value={kind ?? ""} onChange={(e) => set({ kind: e.target.value })}>
            <NativeSelectOption value="">{t("desk.all")}</NativeSelectOption>
            {KINDS.map((k) => <NativeSelectOption key={k} value={k}>{t(`desk.kind.${k}`)}</NativeSelectOption>)}
          </SelectField>
        </div>
      </div>
      <Load q={q}>
        {(d) => d.rows.length || page > 1 ? (
          <>
            <List rows={d.rows} stale={q.isPlaceholderData} onOpen={(r) => setShown(r.id)} />
            <Pager page={page} total={d.total} onPage={(p) => setParams((old) => { const next = new URLSearchParams(old); next.set("page", String(p)); return next; }, { replace: true })} />
          </>
        ) : (
          <Box>
            {query.status === "WAITING" && !params.get("status") ? <Empty title={t("desk.noneWaiting")} text={off ? undefined : t("desk.noneWaitingText")} /> : <Empty title={t("desk.none")} />}
          </Box>
        )}
      </Load>
      <Dialog open={shown != null} onOpenChange={(o) => !o && setShown(null)}>
        <DialogContent className="max-h-[90vh] overflow-auto">{shown != null && <One key={shown} id={shown} off={off} />}</DialogContent>
      </Dialog>
    </>
  );
}

function List({ rows, stale, onOpen }: { rows: Row[]; stale: boolean; onOpen: (r: Row) => void }) {
  const { t } = useTranslation();
  const about = useAbout();
  const columns: Columns<Row> = [
    {
      id: "who", header: t("desk.writtenBy"),
      cell: ({ row: { original: r } }) => (
        <button className="min-h-11 max-w-64 min-w-36 text-left whitespace-normal" onClick={() => onOpen(r)} aria-label={t("desk.open", { name: r.written_by })}>
          <span className="block font-semibold break-words text-primary underline underline-offset-4">{r.written_by}</span>
          <span className="block text-sm text-muted-foreground tabular-nums">{r.written_by_id}</span>
        </button>
      ),
    },
    { id: "about", header: t("desk.about"), cell: ({ row: { original: r } }) => <span className="break-words">{about(r.student)}</span> },
    { id: "kind", header: t("desk.kindLabel"), cell: ({ row: { original: r } }) => t(`desk.kind.${r.kind}`) },
    {
      id: "message", header: t("desk.message"),
      cell: ({ row: { original: r } }) => (
        <div className="max-w-96 min-w-48 whitespace-normal">
          <p className="break-words">{r.message}</p>
          {r.replies > 0 && <p className="text-sm text-muted-foreground tabular-nums">{t("desk.replies", { n: number(r.replies) })}</p>}
        </div>
      ),
    },
    { id: "when", header: t("desk.updated"), cell: ({ row: { original: r } }) => <span className="tabular-nums">{when(r.updated_at)}</span> },
    { id: "status", header: t("audit.field.status"), cell: ({ row: { original: r } }) => <StatusBadge status={r.status} /> },
  ];
  return <DataTable columns={columns} rows={rows} id={(r) => r.id} stale={stale} />;
}

function One({ id, off }: { id: number; off: boolean }) {
  const { t } = useTranslation();
  const me = useMe();
  const about = useAbout();
  const reload = useReload();
  const [ask, setAsk] = useState<Ask | null>(null);
  const q = useQuery({ queryKey: ["admin", "parent-requests", "one", id], queryFn: () => get(school.GET("/api/v1/requests/{id}", { params: { path: { id } } })) });
  const answers = !off && may(me, "ANSWER_REQUESTS");
  const setStatus = (status: "CLOSED" | "WAITING") => setAsk({
    title: t(status === "CLOSED" ? "desk.close" : "desk.openAgain"), text: status === "CLOSED" ? t("desk.closeText") : undefined,
    yes: t(status === "CLOSED" ? "desk.close" : "desk.openAgain"), said: t(status === "CLOSED" ? "desk.closed" : "desk.opened"),
    run: () => get(school.PUT("/api/v1/requests/{id}/status", { params: { path: { id } }, body: { status } })).finally(() => { void reload(); void q.refetch(); }),
  });
  return (
    <Load q={q}>
      {(r) => (
        <>
          <DialogHeader>
            <DialogTitle className="pr-8 break-words">{t(`desk.kind.${r.kind}`)}: {r.written_by}</DialogTitle>
            <DialogDescription className="break-words">{t("desk.about")}: {about(r.student)}. {r.written_by_id}</DialogDescription>
          </DialogHeader>
          <StatusBadge status={r.status} />
          <Said who={r.written_by} at={r.created_at} text={r.message} />
          {r.replies.map((x, i) => (
            <Said key={i} who={x.from_family ? t("desk.fromFamily") : x.by} at={x.created_at} text={x.message} note={x.internal} school={!x.from_family} />
          ))}
          {answers && <AnswerForm id={id} done={() => { void reload(); void q.refetch(); }} />}
          {answers && (
            <div className="flex flex-wrap gap-2">
              {r.status !== "CLOSED"
                ? <Button variant="outline" className="h-11" onClick={() => setStatus("CLOSED")}><Lock aria-hidden /> {t("desk.close")}</Button>
                : <Button variant="outline" className="h-11" onClick={() => setStatus("WAITING")}><LockOpen aria-hidden /> {t("desk.openAgain")}</Button>}
            </div>
          )}
          <AskDialog ask={ask} onClose={() => setAsk(null)} />
        </>
      )}
    </Load>
  );
}

/** One message of the talk: of the parent, an answer of the school, or a note that stays in the office. */
function Said({ who, at, text, note, school: fromSchool }: { who: string; at: string; text: string; note?: boolean; school?: boolean }) {
  const { t } = useTranslation();
  return (
    <div className={`min-w-0 rounded-xl border p-4 ${note ? "border-dashed" : fromSchool ? "border-black" : ""}`}>
      <p className="text-sm text-muted-foreground">
        <b className="text-foreground">{who}</b>, <span className="tabular-nums">{when(at)}</span>
        {note && <span className="font-semibold text-foreground"> · {t("desk.note")}: {t("desk.noteOnly")}</span>}
      </p>
      <p className="break-words whitespace-pre-line">{text}</p>
    </div>
  );
}

function AnswerForm({ id, done }: { id: number; done: () => void }) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const m = useMutation({
    mutationFn: (internal: boolean) => get(school.POST("/api/v1/requests/{id}/replies", { params: { path: { id } }, body: { message: text.trim(), internal } })),
    onSuccess: (_, internal) => {
      toast.success(t(internal ? "desk.noted" : "desk.sent"));
      setText("");
    },
    // Also after an error: only the answer of the server may have been lost
    onSettled: done,
  });
  const send = (internal: boolean) => (e?: SyntheticEvent) => {
    e?.preventDefault();
    if (text.trim() && !m.isPending) m.mutate(internal);
  };
  return (
    <form className="grid gap-3" onSubmit={send(false)}>
      <AreaField label={t("desk.answer")} help={t("desk.answerHelp")} rows={3} maxLength={MESSAGE_MAX} value={text} onChange={(e) => setText(e.target.value)} required />
      <FormError error={m.error} />
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" className="h-11" disabled={m.isPending || !text.trim()} onClick={send(true)}><NotebookPen aria-hidden /> {t("desk.saveNote")}</Button>
        <Button type="submit" className="h-11" disabled={m.isPending || !text.trim()}><Send aria-hidden /> {m.isPending ? t("app.loading") : t("desk.send")}</Button>
      </div>
    </form>
  );
}
