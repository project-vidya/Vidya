import { audience, audiences, classLabel, splitIds, type To } from "@vidya/shared";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleCheck, Download, Send, Upload } from "lucide-react";
import { useId, useRef, useState, type SyntheticEvent } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useSearchParams } from "react-router";
import { toast } from "sonner";
import { get, school, type Schema } from "@/api";
import { DataTable, Heading, PAGE_SIZE, Pager, type Columns } from "@/common/DataTable";
import { Field } from "@/common/fields";
import { Empty, FormError, Load } from "@/common/states";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { number, when } from "@/i18n";
import { useClasses } from "./Classes";
import { Mistakes, saveTemplate } from "./Import";
import { orNothing, useMe, uses } from "./session";

export function NotificationsPage() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const off = !uses(useMe(), "NOTICES");
  // Students ticked on the students page
  const picked = useLocation().state as string | null;
  // Opened from the page of a class
  const asked = Number(useSearchParams()[0].get("section")) || 0;
  const classes = useClasses().data?.classes ?? [];
  const [section, setSection] = useState(asked);
  const chosen = classes.find((x) => x.section_id === section);
  const [to, setTo] = useState<To>(picked ? "PEOPLE" : asked ? "SECTION" : "SCHOOL");
  const [ids, setIds] = useState(picked ?? "");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [ask, setAsk] = useState(false);
  const [page, setPage] = useState(1);
  const [sent, setSent] = useState(0);
  const area = useId();

  const send = useMutation({
    mutationFn: () => get(school.POST("/api/v1/notifications", { body: { title, body, audience: audience(to, ids, section) } })),
    onSettled: () => setAsk(false),
    onSuccess: (r) => {
      if (r.unknown.length) return;
      toast.success(t("notify.sent", { n: number(r.people) }));
      setTitle("");
      setBody("");
      setIds("");
      setPage(1);
      setSent(sent + 1); // a new, empty Excel part
      void client.invalidateQueries({ queryKey: ["admin", "notifications"] });
    },
  });
  const unknown = send.data?.unknown ?? [];
  const query = { page, size: PAGE_SIZE };
  const q = useQuery({
    queryKey: ["admin", "notifications", query, off],
    queryFn: () => get(school.GET("/api/v1/notifications", { params: { query } })).catch(orNothing<Schema["Page_SentRow"]>(off, { rows: [], total: 0 })),
    placeholderData: keepPreviousData,
  });
  const name = (x: To) => t(x === "SCHOOL" ? "notify.all" : `notify.${x}`);
  const columns: Columns<Schema["SentRow"]> = [
    {
      id: "text",
      header: t("notify.body"),
      cell: ({ row: { original: r } }) => (
        <div className="max-w-xl whitespace-normal">
          <b>{r.title}</b>
          <p className="whitespace-pre-line text-muted-foreground">{r.body}</p>
        </div>
      ),
    },
    { id: "to", header: t("notify.to"), cell: ({ row: { original: r } }) => (r.section ? t("attendance.of", { label: r.section }) : name((r.role ?? r.audience) as To)) },
    { id: "seen", header: t("notify.seenBy"), cell: ({ row: { original: r } }) => t("notify.seen", { seen: number(r.seen), people: number(r.people) }) },
    { id: "when", header: t("notify.sentAt"), cell: ({ row }) => when(row.original.created_at) },
  ];
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    setAsk(true);
  };
  return (
    <>
      {!off && (
        <>
          <Heading title={t("notify.write")} />
          <form onSubmit={submit} className="grid max-w-2xl gap-5 rounded-xl border p-5">
            <div className="grid gap-1.5">
              <Label htmlFor={`${area}-to`} className="text-[15px] font-semibold">{t("notify.to")}</Label>
              <NativeSelect id={`${area}-to`} value={to} onChange={(e) => { setTo(e.target.value as To); send.reset(); }}>
                {audiences.map((x) => <NativeSelectOption key={x} value={x}>{name(x)}</NativeSelectOption>)}
              </NativeSelect>
            </div>
            {to === "SECTION" && (
              <div className="grid gap-1.5">
                <Label htmlFor={`${area}-class`} className="text-[15px] font-semibold">{t("people.class")}</Label>
                <NativeSelect id={`${area}-class`} value={chosen ? section : ""} required aria-describedby={`${area}-class-help`} onChange={(e) => { setSection(Number(e.target.value)); send.reset(); }}>
                  <NativeSelectOption value="" disabled />
                  {classes.map((x) => <NativeSelectOption key={x.section_id} value={x.section_id}>{classLabel(x)}</NativeSelectOption>)}
                </NativeSelect>
                <p id={`${area}-class-help`} className="text-sm text-muted-foreground">{t("notify.sectionHelp")}</p>
              </div>
            )}
            {to === "PEOPLE" && <ExcelList key={sent} onList={setIds} />}
            {to === "PEOPLE" && <Field label={t("notify.ids")} help={t("notify.idsHelp")} value={ids} onChange={(e) => setIds(e.target.value)} required autoCapitalize="none" spellCheck={false} />}
            <Field label={t("notify.title")} value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={150} />
            <div className="grid gap-1.5">
              <Label htmlFor={area} className="text-[15px] font-semibold">{t("notify.body")}</Label>
              <textarea
                id={area} value={body} onChange={(e) => setBody(e.target.value)} required maxLength={1000} rows={5}
                className="w-full rounded-lg border border-input bg-background px-3 py-2 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
              />
            </div>
            {unknown.length > 0 && <p role="alert" className="font-semibold text-destructive">{t("notify.unknown", { ids: unknown.join(", ") })}</p>}
            <FormError error={send.error} />
            <Button type="submit" className="justify-self-start"><Send aria-hidden /> {t("notify.send")}</Button>
          </form>
        </>
      )}
      <Heading title={t("notify.history")} />
      {off && <p className="rounded-xl bg-black p-5 text-white">{t("moduleOff.look")}</p>}
      <Load q={q}>
        {(d) => d.rows.length ? (
          <>
            <DataTable columns={columns} rows={d.rows} id={(r) => r.id} stale={q.isPlaceholderData} />
            <Pager page={page} total={d.total} onPage={setPage} />
          </>
        ) : (
          <div className="rounded-xl border"><Empty title={t("notify.noneSent")} /></div>
        )}
      </Load>
      <Dialog open={ask} onOpenChange={setAsk}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("notify.sure")}</DialogTitle>
            <DialogDescription>
              {t("notify.to")}: {to === "SECTION" && chosen ? t("attendance.of", { label: classLabel(chosen) }) : name(to)}{to === "PEOPLE" && ` (${splitIds(ids).length})`}. {t("notify.sureText")}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAsk(false)}>{t("app.cancel")}</Button>
            <Button disabled={send.isPending} onClick={() => send.mutate()}><Send aria-hidden /> {send.isPending ? t("app.loading") : t("notify.send")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** An Excel list instead of typing IDs. The server checks every row, then the IDs go into the field below. */
function ExcelList({ onList }: { onList: (ids: string) => void }) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const template = useMutation({ mutationFn: () => saveTemplate("recipients") });
  const check = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.set("file", file);
      return get(school.POST("/api/v1/imports/recipients", { body: { file: "" }, bodySerializer: () => form }));
    },
    // A list with a mistake must not leave the IDs of an older list in the field
    onSuccess: (r) => onList(r.error_count ? "" : r.people.map((p) => p.login_id).join(", ")),
  });
  const r = check.data;
  return (
    <section className="grid gap-3 rounded-xl bg-secondary p-4">
      <div>
        <h2 className="font-semibold">{t("notify.excel")}</h2>
        <p className="text-sm text-muted-foreground">{t("notify.excelText")}</p>
      </div>
      <div className="flex flex-wrap gap-3">
        <Button type="button" variant="outline" disabled={template.isPending} onClick={() => template.mutate()}><Download aria-hidden /> {t("import.download")}</Button>
        <Button type="button" variant="outline" disabled={check.isPending} onClick={() => input.current?.click()}>
          <Upload aria-hidden /> {check.isPending ? t("import.checking") : t("import.choose")}
        </Button>
        <input
          ref={input} type="file" accept=".xlsx" hidden aria-label={t("import.choose")}
          onChange={(e) => { const f = e.target.files?.[0]; if (f) check.mutate(f); e.target.value = ""; }}
        />
      </div>
      <FormError error={template.error ?? check.error} />
      {r && (r.error_count > 0 ? <Mistakes result={r} text={t("notify.excelBad")} /> : (
        <div role="status">
          <p className="flex items-center gap-2 font-semibold"><CircleCheck className="size-5 text-success" aria-hidden /> {t("notify.excelGood", { n: number(r.people.length) })}</p>
          <ul className="mt-2 max-h-48 overflow-y-auto text-sm">
            {r.people.map((p) => <li key={p.login_id}><span className="tabular-nums">{p.login_id}</span> {p.name}</li>)}
          </ul>
        </div>
      ))}
    </section>
  );
}
