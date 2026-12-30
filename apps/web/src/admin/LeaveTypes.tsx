import { useQuery } from "@tanstack/react-query";
import { Pencil, Plus } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { get, school, type Schema } from "@/api";
import { AskDialog, type Ask } from "@/common/AskDialog";
import { DataTable, type Columns } from "@/common/DataTable";
import { Field, SelectField } from "@/common/fields";
import { Note } from "@/common/modules";
import { Empty, Load } from "@/common/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelectOption } from "@/components/ui/native-select";
import { localName, number } from "@/i18n";
import { Box } from "./Attendance";
import { useReload } from "./session";

type Kind = Schema["LeaveType"];
/** What a new one begins with. Never a number of days: that is for the school to say */
type Start = Pick<Kind, "name" | "name_hi" | "is_paid" | "counts_days_off">;

const NAME_MAX = 40;
const NAMES = ["casual", "sick", "earned", "maternity", "unpaid"] as const;
const EMPTY: Start = { name: "", name_hi: "", is_paid: true, counts_days_off: false };

export function LeaveTypes() {
  const { t } = useTranslation();
  const reload = useReload();
  const [ask, setAsk] = useState<Ask | null>(null);
  const q = useQuery({ queryKey: ["admin", "staff-leave", "types"], queryFn: () => get(school.GET("/api/v1/leave-types")) });

  const askKind = (all: Kind[], k?: Kind, start?: Start) => setAsk({
    title: k ? t("leavePanel.changeType", { name: localName(k) }) : t("leavePanel.addType"),
    fields: <TypeFields k={k} start={start} there={all} />,
    run: (f) => {
      const text = (name: string) => (f.get(name) as string).trim();
      const body = {
        name: text("name"), name_hi: text("name_hi") || null, days_per_year: text("days") ? Number(text("days")) : null,
        // Fields that cannot be changed any more are not in the form
        is_paid: k?.used ? k.is_paid : text("paid") === "1", counts_days_off: k?.used ? k.counts_days_off : f.has("every"), is_active: k ? f.has("active") : true,
      };
      return k ? get(school.PUT("/api/v1/leave-types/{id}", { params: { path: { id: k.id } }, body })) : get(school.POST("/api/v1/leave-types", { body }));
    },
    done: () => void reload(),
  });

  const columns = (all: Kind[]): Columns<Kind> => [
    {
      id: "name", header: t("calendarPanel.name"),
      cell: ({ row: { original: k } }) => (
        <div className="max-w-64 min-w-32 break-words whitespace-normal"><b className="text-base">{k.name}</b>{k.name_hi && <p className="text-sm text-muted-foreground">{k.name_hi}</p>}</div>
      ),
    },
    { id: "days", header: t("audit.field.days_per_year"), cell: ({ row: { original: k } }) => (k.days_per_year == null ? t("leave.noLimit") : <b className="tabular-nums">{number(k.days_per_year)}</b>) },
    { id: "paid", header: t("audit.field.paid"), cell: ({ row: { original: k } }) => t(k.is_paid ? "app.yes" : "app.no") },
    { id: "every", header: t("leavePanel.whichDays"), cell: ({ row: { original: k } }) => t(k.counts_days_off ? "leavePanel.everyDay" : "leavePanel.schoolDays") },
    { id: "active", header: t("audit.field.status"), cell: ({ row: { original: k } }) => <Badge variant="outline" className="h-7 px-3 text-sm">{t(k.is_active ? "leavePanel.on" : "leavePanel.off")}</Badge> },
    {
      id: "change", header: "",
      cell: ({ row: { original: k } }) => (
        <div className="flex justify-end"><Button variant="outline" size="icon" className="size-11" aria-label={`${t("app.change")}: ${localName(k)}`} onClick={() => askKind(all, k)}><Pencil aria-hidden /></Button></div>
      ),
    },
  ];
  return (
    <section className="grid min-w-0 gap-4">
      <Load q={q}>
        {(all) => all.length ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="max-w-prose text-muted-foreground">{t("leavePanel.typesText")}</p>
              <Button className="h-11" onClick={() => askKind(all)}><Plus aria-hidden /> {t("leavePanel.addType")}</Button>
            </div>
            <DataTable columns={columns(all)} rows={all} id={(k) => k.id} />
          </>
        ) : (
          <Box>
            <Empty title={t("leavePanel.noTypes")} text={t("leavePanel.noTypesText")}>
              <Usual there={all} onPick={(start) => askKind(all, undefined, start)} />
              <Button className="h-11" onClick={() => askKind(all)}><Plus aria-hidden /> {t("leavePanel.addOwn")}</Button>
            </Empty>
          </Box>
        )}
      </Load>
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </section>
  );
}

/** Names that most schools know, as far as they are not there yet. */
function Usual({ there, onPick }: { there: Kind[]; onPick: (start: Start) => void }) {
  const { t } = useTranslation();
  // Both names are saved, whatever the language of the page is
  const names = NAMES.map((key) => ({ key, name: t(`leavePanel.names.${key}`, { lng: "en" }), name_hi: t(`leavePanel.names.${key}`, { lng: "hi" }) }));
  const missing = names.filter((x) => !there.some((k) => k.name.toLowerCase() === x.name.toLowerCase()));
  return missing.length > 0 && (
    <div className="my-3 flex flex-wrap justify-center gap-2">
      {missing.map(({ key, ...x }) => (
        <Button key={key} type="button" variant="outline" className="h-auto min-h-11 whitespace-normal" onClick={() => onPick({ ...x, is_paid: key !== "unpaid", counts_days_off: key === "maternity" })}>
          <Plus aria-hidden /> {localName(x)}
        </Button>
      ))}
    </div>
  );
}

function TypeFields({ k, start: first, there }: { k?: Kind; start?: Start; there: Kind[] }) {
  const { t } = useTranslation();
  const [start, setStart] = useState<Start>(k ?? first ?? EMPTY);
  const tick = "flex min-h-11 cursor-pointer items-center gap-3 font-semibold";
  return (
    <>
      {!k && !first && <Usual there={there} onPick={setStart} />}
      {/* A new key puts another name into the fields */}
      <div key={start.name} className="grid gap-4">
        <Field label={`${t("leavePanel.nameEn")} *`} name="name" defaultValue={start.name} maxLength={NAME_MAX} autoComplete="off" required />
        <Field label={t("calendarPanel.nameHi")} help={t("calendarPanel.nameHiHelp")} name="name_hi" defaultValue={start.name_hi ?? ""} maxLength={NAME_MAX} autoComplete="off" lang="hi" />
        <Field label={t("audit.field.days_per_year")} help={t("leavePanel.daysHelp")} name="days" type="number" min={0} max={366} step={0.5} defaultValue={k?.days_per_year ?? ""} />
        {k?.used ? <Note>{t("leavePanel.fixed", { paid: t(k.is_paid ? "leave.paid" : "leave.unpaid"), days: t(k.counts_days_off ? "leavePanel.everyDay" : "leavePanel.schoolDays") })}</Note> : (
          <>
            <SelectField label={t("leavePanel.paidAsk")} name="paid" defaultValue={start.is_paid ? "1" : "0"}>
              <NativeSelectOption value="1">{t("leave.paid")}</NativeSelectOption>
              <NativeSelectOption value="0">{t("leave.unpaid")}</NativeSelectOption>
            </SelectField>
            <div>
              <label className={tick}><input type="checkbox" name="every" className="size-5 shrink-0 accent-primary" defaultChecked={start.counts_days_off} aria-describedby="every-help" /> {t("leavePanel.every")}</label>
              <p id="every-help" className="text-sm text-muted-foreground">{t("leavePanel.everyHelp")}</p>
            </div>
          </>
        )}
        {k && (
          <div>
            <label className={tick}><input type="checkbox" name="active" className="size-5 shrink-0 accent-primary" defaultChecked={k.is_active} aria-describedby="active-help" /> {t("leavePanel.active")}</label>
            <p id="active-help" className="text-sm text-muted-foreground">{t("leavePanel.activeHelp")}</p>
          </div>
        )}
      </div>
    </>
  );
}
