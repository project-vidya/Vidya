import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { toast } from "sonner";
import { get, school, type Schema } from "@/api";
import { DataTable, type Columns } from "@/common/DataTable";
import { SelectField } from "@/common/fields";
import { Empty, FormError, Load } from "@/common/states";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { NativeSelectOption } from "@/components/ui/native-select";
import { localName, number } from "@/i18n";
import { may, useMe, useReload } from "./session";

type Year = Schema["YearRow"];
/** The server takes this many students at a time */
const AT_ONCE = 200;

/** The subjects of a class in a school year. Without a year: the current one */
export const useClassSubjects = (id: number, year?: number, enabled = true) => useQuery({
  queryKey: ["admin", "class-subjects", id, year ?? "current"],
  // Never from memory: saving would write old ticks back
  gcTime: 0,
  enabled,
  queryFn: () => get(school.GET("/api/v1/classes/{id}/subjects", { params: { path: { id }, query: { year } } })),
});

const useYears = (enabled = true) => useQuery({ queryKey: ["admin", "years"], enabled, queryFn: () => get(school.GET("/api/v1/years")) });

/** The year that was picked, else the current one. `past`: nothing of it can be changed any more. */
function chosenYear(rows: Year[], picked?: number) {
  const current = rows.find((y) => y.is_current);
  const year = rows.find((y) => y.id === picked) ?? current;
  return { year, past: !!year && !!current && year.starts_on < current.starts_on };
}

function YearSelect({ rows, value, onChange }: { rows: Year[]; value: number; onChange: (year?: number) => void }) {
  const { t } = useTranslation();
  return (
    <SelectField label={t("setup.year")} value={value} onChange={(e) => onChange(rows.find((y) => y.id === Number(e.target.value) && !y.is_current)?.id)}>
      {rows.map((y) => <NativeSelectOption key={y.id} value={y.id}>{y.name}</NativeSelectOption>)}
    </SelectField>
  );
}

const Closed = () => {
  const { t } = useTranslation();
  return <p className="font-semibold">{t("error.year_closed")}</p>;
};

// ── The subjects of a class ─────────────────────────────────────────────────

export function ClassSubjects({ classId, onClose }: { classId: number; onClose: () => void }) {
  const { t } = useTranslation();
  const changes = may(useMe(), "CHANGE_CLASSES");
  const years = useYears();
  const [picked, setPicked] = useState<number>();
  const now = useClassSubjects(classId, picked);
  const all = useQuery({ queryKey: ["admin", "subjects"], queryFn: () => get(school.GET("/api/v1/subjects")), enabled: changes });
  return (
    <Load q={years}>
      {(rows) => {
        const { year, past } = chosenYear(rows, picked);
        if (!year) return <Empty title={t("error.no_current_year")} />;
        return (
          <>
            <YearSelect rows={rows} value={year.id} onChange={setPicked} />
            {past && <Closed />}
            <Load q={now}>
              {(has) => !changes || past ? (
                has.length ? (
                  <ul className="divide-y rounded-xl border">
                    {has.map((s) => (
                      <li key={s.subject_id} className="flex flex-wrap justify-between gap-2 px-4 py-3">
                        <b className="min-w-0 break-words">{localName(s)}</b>
                        {s.optional && <span className="text-muted-foreground">{t("setup.optional")}</span>}
                      </li>
                    ))}
                  </ul>
                ) : <Empty title={t("setup.noClassSubjects")} />
              ) : (
                <Load q={all}>
                  {(list) => list.length
                    ? <SubjectTicks key={year.id} classId={classId} year={year.id} now={has} all={list} onDone={onClose} />
                    : (
                      <Empty title={t("setup.noSubjects")} text={t("setup.noSubjectsText")}>
                        <Link to="?part=subjects" className={buttonVariants({ size: "lg", className: "mt-3" })}>{t("setup.addSubject")}</Link>
                      </Empty>
                    )}
                </Load>
              )}
            </Load>
          </>
        );
      }}
    </Load>
  );
}

function SubjectTicks({ classId, year, now, all, onDone }: {
  classId: number;
  year: number;
  now: Schema["ClassSubject"][];
  all: Schema["SubjectRow"][];
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const reload = useReload();
  /** Subject to whether it is optional */
  const [has, setHas] = useState(() => new Map(now.map((s) => [s.subject_id, s.optional])));
  const set = (id: number, optional?: boolean) => {
    const next = new Map(has);
    if (optional === undefined) next.delete(id);
    else next.set(id, optional);
    setHas(next);
  };
  const m = useMutation({
    mutationFn: () => get(school.PUT("/api/v1/classes/{id}/subjects", {
      params: { path: { id: classId } },
      body: { year, subjects: [...has].map(([subject_id, optional]) => ({ subject_id, optional })) },
    })),
    onSuccess: () => {
      toast.success(t("app.saved"));
      void reload();
      onDone();
    },
  });
  return (
    <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
      <ul className="divide-y rounded-xl border">
        {all.map((s) => {
          const optional = has.get(s.id);
          return (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-x-3 px-4 py-1">
              <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-3">
                <Checkbox checked={optional !== undefined} onCheckedChange={(on) => set(s.id, on ? false : undefined)} />
                <b className="min-w-0 break-words">{localName(s)}</b>
              </label>
              {optional !== undefined && (
                <button
                  type="button" role="switch" aria-checked={optional} aria-label={t("setup.optionalFor", { name: localName(s) })}
                  onClick={() => set(s.id, !optional)}
                  className="group flex min-h-11 items-center gap-2.5 rounded-lg font-semibold"
                >
                  <span className="flex h-7 w-12 shrink-0 items-center rounded-full border-2 border-input bg-white px-0.5 transition-colors group-aria-checked:border-primary group-aria-checked:bg-primary">
                    <span className="size-5 rounded-full bg-input transition-transform group-aria-checked:translate-x-5 group-aria-checked:bg-white" />
                  </span>
                  {t("setup.optional")}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      <FormError error={m.error} />
      <Button type="submit" className="h-11" disabled={m.isPending}>{m.isPending ? t("app.loading") : t("setup.saveSubjects")}</Button>
    </form>
  );
}

// ── Who takes an optional one ───────────────────────────────────────────────

const useChoices = (section: number, year?: number) => useQuery({
  queryKey: ["admin", "student-subjects", section, year ?? "current"],
  gcTime: 0,
  queryFn: () => get(school.GET("/api/v1/sections/{id}/student-subjects", { params: { path: { id: section }, query: { year } } })),
});

/** Nothing at all for a class without optional subjects. */
export function OptionalSubjects({ section }: { section: number }) {
  const { t } = useTranslation();
  const me = useMe();
  // Saving names the year, and the years are for those who see the school
  const years = useYears(may(me, "SEE_SCHOOL"));
  const [picked, setPicked] = useState<number>();
  const current = useChoices(section);
  const q = useChoices(section, picked);
  if (current.data && !current.data.subjects.length) return null;
  const { year, past } = chosenYear(years.data ?? [], picked);
  return (
    <section className="grid min-w-0 content-start gap-3">
      <h2 className="text-xl font-bold">{t("setup.optionalSubjects")}</h2>
      {year && <div className="max-w-sm"><YearSelect rows={years.data ?? []} value={year.id} onChange={setPicked} /></div>}
      {past && <Closed />}
      {years.isError && <FormError error={years.error} />}
      <Load q={q}>
        {(d) => !d.subjects.length || !d.students.length
          ? <div className="rounded-xl border"><Empty title={t(d.subjects.length ? "year.noStudents" : "setup.noOptional")} /></div>
          : <Choices key={year?.id} section={section} year={may(me, "CHANGE_STUDENTS") && !past ? year?.id : undefined} data={d} />}
      </Load>
    </section>
  );
}

/** `year`: the one to save in. Without it nothing can be changed. */
function Choices({ section, year, data }: { section: number; year?: number; data: Schema["StudentSubjects"] }) {
  const { t } = useTranslation();
  const reload = useReload();
  /** Only the students whose ticks were touched */
  const [picked, setPicked] = useState(() => new Map<number, number[]>());
  const of = (s: Schema["StudentChoice"]) => picked.get(s.id) ?? s.subject_ids;
  const changed = data.students.filter((s) => of(s).length !== s.subject_ids.length || of(s).some((x) => !s.subject_ids.includes(x)));
  const m = useMutation({
    mutationFn: async (year: number) => {
      const students = changed.map((s) => ({ id: s.id, subject_ids: of(s) }));
      for (let i = 0; i < students.length; i += AT_ONCE) {
        await get(school.PUT("/api/v1/sections/{id}/student-subjects", { params: { path: { id: section } }, body: { year, students: students.slice(i, i + AT_ONCE) } }));
      }
    },
    onSuccess: async () => {
      toast.success(t("app.saved"));
      await reload();
      setPicked(new Map());
    },
  });
  const columns: Columns<Schema["StudentChoice"]> = [
    { id: "roll", header: t("people.roll"), cell: ({ row: { original: s } }) => s.roll_no != null && number(s.roll_no) },
    { id: "name", header: t("people.name"), cell: ({ row: { original: s } }) => <b>{localName(s)}</b> },
    ...data.subjects.map((x): Columns<Schema["StudentChoice"]>[number] => ({
      id: String(x.subject_id),
      header: localName(x),
      cell: ({ row: { original: s } }) => (
        <Checkbox
          checked={of(s).includes(x.subject_id)} disabled={!year || m.isPending} aria-label={t("setup.takes", { name: localName(s), subject: localName(x) })}
          onCheckedChange={(on) => setPicked(new Map(picked).set(s.id, on ? [...of(s), x.subject_id] : of(s).filter((id) => id !== x.subject_id)))}
        />
      ),
    })),
  ];
  return (
    <>
      <DataTable columns={columns} rows={data.students} id={(s) => s.id} />
      <FormError error={m.error} />
      {year && <Button className="h-11 justify-self-start" disabled={!changed.length || m.isPending} onClick={() => m.mutate(year)}>{m.isPending ? t("app.loading") : t("setup.saveChoices")}</Button>}
    </>
  );
}
