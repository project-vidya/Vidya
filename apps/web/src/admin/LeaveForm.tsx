import { useQuery } from "@tanstack/react-query";
import { UserRoundPen } from "lucide-react";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { get, school, type Schema } from "@/api";
import { SearchBox } from "@/common/DataTable";
import { AreaField, Field, SelectField } from "@/common/fields";
import { Note } from "@/common/modules";
import { Load } from "@/common/states";
import { Button } from "@/components/ui/button";
import { NativeSelectOption } from "@/components/ui/native-select";
import { localName, number } from "@/i18n";
import { useLeaveDays } from "./leaves";

type Person = Pick<Schema["StaffRow"], "user_id" | "name" | "login_id" | "job_title">;

const REASON_MAX = 500;
/** More than these nobody reads through: another letter finds the right one */
const FOUND = 8;

export const readLeave = (f: FormData): Schema["EnterLeave"] => ({
  user_id: Number(f.get("user")), type_id: Number(f.get("type")), from_date: f.get("from") as string, to_date: f.get("to") as string,
  half: (f.get("half") as Schema["Half"] | null) || null, reason: f.get("reason") as string,
});

/** Leave for somebody without a phone: first who it is, then the rest with what this person has left. Read from the form by `readLeave`. */
export function EnterFields() {
  const { t } = useTranslation();
  const [person, setPerson] = useState<Person | null>(null);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const days = { type: "date", required: true };
  return (
    <>
      {person ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4">
          <p className="min-w-0 break-words"><b className="text-base">{person.name}</b> <span className="block text-sm text-muted-foreground">{person.login_id}{person.job_title && `, ${person.job_title}`}</span></p>
          <input type="hidden" name="user" value={person.user_id} />
          <Button type="button" variant="outline" className="h-11" autoFocus onClick={() => setPerson(null)}><UserRoundPen aria-hidden /> {t("leavePanel.other")}</Button>
        </div>
      ) : <FindPerson onChoose={setPerson} />}
      {person && <Kinds key={person.user_id} userId={person.user_id} on={from || undefined} />}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label={t("calendarPanel.from")} name="from" value={from} {...days}
          // Most leave is for one day: the last day goes along until it is another one
          onChange={(x) => { const next = x.target.value; if (to === from || to < next) setTo(next); setFrom(next); }}
        />
        <Field label={t("calendarPanel.to")} name="to" min={from || undefined} value={to} {...days} onChange={(x) => setTo(x.target.value)} />
      </div>
      {/* Half a day is possible only for one single day */}
      {from === to && (
        <SelectField label={t("leavePanel.howLong")} name="half" defaultValue="">
          <NativeSelectOption value="">{t("leave.whole")}</NativeSelectOption>
          <NativeSelectOption value="FIRST">{t("leave.half.FIRST")}</NativeSelectOption>
          <NativeSelectOption value="SECOND">{t("leave.half.SECOND")}</NativeSelectOption>
        </SelectField>
      )}
      <AreaField label={`${t("parents.reason")} *`} help={t("leavePanel.reasonHelp")} name="reason" maxLength={REASON_MAX} required />
    </>
  );
}

/** Something that is still missing and is no field of its own: the browser says so when the form is sent. */
const Missing = ({ text }: { text: string }) => (
  <input tabIndex={-1} aria-hidden className="pointer-events-none absolute bottom-0 left-6 size-px opacity-0" ref={(box) => box?.setCustomValidity(text)} />
);

function FindPerson({ onChoose }: { onChoose: (p: Person) => void }) {
  const { t } = useTranslation();
  const [search, setSearch] = useState("");
  const q = useQuery({
    queryKey: ["admin", "staff", "find", search], queryFn: () => get(school.GET("/api/v1/staff", { params: { query: { search, size: FOUND } } })), enabled: !!search,
  });
  const onSearch = useCallback((text: string) => setSearch(text), []);
  return (
    // Enter looks for somebody, it does not send the form
    <fieldset className="grid min-w-0 gap-2" onKeyDown={(e) => { if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") e.preventDefault(); }}>
      <legend className="mb-1.5 text-[15px] font-semibold">{t("leavePanel.who")}</legend>
      <div className="relative">
        <SearchBox label={t("people.searchStaff")} onSearch={onSearch} />
        <Missing text={t("leavePanel.choosePerson")} />
      </div>
      {search && (
        <Load q={q}>
          {(d) => d.rows.length ? (
            <>
              {d.rows.map((p) => (
                <button key={p.user_id} type="button" className="min-h-11 rounded-lg border border-input p-3 text-left break-words transition-colors hover:border-black" onClick={() => onChoose(p)}>
                  <b>{p.name}</b> <span className="text-sm text-muted-foreground">{p.login_id}{p.job_title && `, ${p.job_title}`}</span>
                </button>
              ))}
              {d.total > d.rows.length && <p className="text-sm text-muted-foreground">{t("leavePanel.more", { n: number(d.total - d.rows.length) })}</p>}
            </>
          ) : <p>{t("people.none")}</p>}
        </Load>
      )}
    </fieldset>
  );
}

/** With the days that are left in the school year of `on` */
function Kinds({ userId, on }: { userId: number; on?: string }) {
  const { t } = useTranslation();
  const q = useLeaveDays(userId, on);
  return (
    <div className="relative grid min-w-0 gap-1.5">
      {!q.data?.some((b) => b.is_active) && <Missing text={t("leavePanel.noTypesYet")} />}
      <Load q={q}>
        {(all) => {
          const open = all.filter((b) => b.is_active);
          if (!open.length) return <Note>{t("leavePanel.noTypesYet")}</Note>;
          return (
            <SelectField label={t("leave.kind")} name="type" defaultValue="" required>
              <NativeSelectOption value="" disabled>{t("people.choose")}</NativeSelectOption>
              {open.map((b) => <NativeSelectOption key={b.type_id} value={b.type_id}>{localName(b)} ({b.left == null ? t("leave.noLimit") : t("leave.leftN", { n: number(b.left) })})</NativeSelectOption>)}
            </SelectField>
          );
        }}
      </Load>
    </div>
  );
}
