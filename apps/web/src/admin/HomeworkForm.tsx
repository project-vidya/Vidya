import { dayText, entriesIn, isLost, localName, number, weekdayText, whyClosed, type CalendarEntry } from "@vidya/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Navigate, useSearchParams } from "react-router";
import { toast } from "sonner";
import { Failure, get, school, type Schema } from "@/api";
import { AskLeave } from "@/common/AskLeave";
import { Field, SelectField } from "@/common/fields";
import { Note } from "@/common/modules";
import { Empty, FormError, Load } from "@/common/states";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelectOption } from "@/components/ui/native-select";
import { HomeworkPhotos } from "./HomeworkPhotos";
import { useMe, useReload, uses } from "./session";

type Places = Schema["HomeworkPlaces"];

const TITLE_MAX = 150;
const TEXT_MAX = 2000;
/** The server takes so many at once */
const SECTIONS_MAX = 20;

export const loadPlaces = () => get(school.GET("/api/v1/homework/places"));

/** Says why these classes, by name, have no school on a day. Empty also when the school has no calendar. */
export function useNoSchool() {
  const { t } = useTranslation();
  const q = useQuery({
    queryKey: ["admin", "calendar", "current"],
    queryFn: () => get(school.GET("/api/v1/calendar", { params: { query: { year: undefined } } })),
    enabled: uses(useMe(), "CALENDAR"),
  });
  return (on: string, classes: string[]) => {
    const d = q.data;
    const off = d?.closed.find((x) => x.on === on);
    if (d && off) return t("attendancePanel.closedDay", { why: whyClosed(d.entries.find((e) => e.id === off.entry_id) ?? {}) });
    if (!d?.partly.includes(on)) return;
    const here = entriesIn(d.entries, on, on);
    const of = (kind: CalendarEntry["kind"], name: string) => here.find((e) => e.kind === kind && (!e.classes.length || e.classes.some((c) => c.name === name)));
    // Without any holiday it is a weekly day off, on which others have an extra school day
    const dayOff = here.some((e) => e.kind === "HOLIDAY") ? undefined : {};
    const closed = [...new Set(classes)].flatMap((name) => {
      const why = !of("SCHOOL_DAY", name) && (of("HOLIDAY", name) ?? dayOff);
      return why ? [{ name, why: whyClosed(why) }] : [];
    });
    return closed.length ? t("homeworkPanel.closedSome", { names: closed.map((x) => x.name).join(", "), why: [...new Set(closed.map((x) => x.why))].join(", ") }) : undefined;
  };
}

/** Title, text and last day, read from the form by `readFields`. `d`: the one that is changed. `classes`: for whom, by name */
export function Fields({ d, today, max, classes }: { d?: Schema["HomeworkRow"]; today: string; max?: string; classes: string[] }) {
  const { t } = useTranslation();
  const id = useId();
  const noSchool = useNoSchool();
  const [due, setDue] = useState(d?.due_on ?? "");
  const closed = due && noSchool(due, classes);
  return (
    <>
      <Field label={t("notify.title")} name="title" defaultValue={d?.title} maxLength={TITLE_MAX} autoComplete="off" required />
      <div className="grid gap-1.5">
        <Label htmlFor={id} className="text-[15px] font-semibold">{t("homeworkPanel.text")}</Label>
        <textarea
          id={id} name="body" defaultValue={d?.body ?? ""} maxLength={TEXT_MAX} rows={6} aria-describedby={`${id}-help`}
          className="w-full rounded-lg border border-input bg-background px-3 py-2 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
        />
        <p id={`${id}-help`} className="text-sm text-muted-foreground">{t("homeworkPanel.textHelp")}</p>
      </div>
      <div className="grid gap-1.5">
        <div className="w-full sm:w-60">
          <Field
            label={t("homeworkPanel.dueOn")} help={due && weekdayText(due)} name="due_on" type="date" value={due} max={max} required
            // The day that stands there may be over, only a new one must not
            min={due === d?.due_on ? undefined : today} onChange={(e) => setDue(e.target.value)}
          />
        </div>
        <div role="status">{closed && <Note>{closed}</Note>}</div>
      </div>
    </>
  );
}

export const readFields = (f: FormData) => ({ title: f.get("title") as string, body: (f.get("body") as string) || null, due_on: f.get("due_on") as string });

export function NewHomework() {
  const q = useQuery({ queryKey: ["admin", "homework", "places"], queryFn: loadPlaces });
  const { t } = useTranslation();
  return (
    <Load q={q}>
      {(d) => d.today > d.year_ends_on ? <Note>{t("homework.yearOver", { day: dayText(d.year_ends_on) })}</Note> : d.sections.length ? <Form d={d} /> : <div className="rounded-xl border"><Empty title={t("homeworkPanel.noPlaces")} text={t("homeworkPanel.noPlacesText")} /></div>}
    </Load>
  );
}

function Form({ d }: { d: Places }) {
  const { t } = useTranslation();
  const reload = useReload();
  const [params] = useSearchParams();
  const fitting = (subject: number) => d.sections.filter((s) => s.subject_ids.includes(subject));
  /** Those of `ids` where the subject can be set. When there is only one place, it is chosen already */
  const keep = (subject: number, ids: number[]) => {
    const all = fitting(subject).map((s) => s.section_id);
    return all.length === 1 ? all : all.filter((id) => ids.includes(id));
  };
  // What the list was showing, and what cannot be anything else
  const [subject, setSubject] = useState(() => {
    const asked = Number(params.get("subject"));
    const here = d.sections.find((s) => s.section_id === Number(params.get("section")))?.subject_ids ?? [];
    const only = here.length === 1 ? here[0]! : d.subjects.length === 1 ? d.subjects[0]!.id : 0;
    return d.subjects.some((s) => s.id === asked) ? asked : only;
  });
  const [picked, setPicked] = useState(() => keep(subject, [Number(params.get("section"))]));
  const [tell, setTell] = useState(false);
  const [typed, setTyped] = useState(false);
  const lost = useRef(false);

  const m = useMutation({
    mutationFn: async (f: FormData) => {
      try {
        const body = { ...readFields(f), subject_id: subject, sections: picked, tell };
        const files = f.getAll("file").filter((x): x is File => x instanceof File && x.size > 0);
        if (files.length) {
          const upload = new FormData();
          upload.set("homework", JSON.stringify(body));
          files.forEach((file) => upload.append("file", file));
          return await get(school.POST("/api/v1/homework/photos", {
            body: { homework: "", file: [] }, bodySerializer: () => upload,
          }));
        }
        return await get(school.POST("/api/v1/homework", { body }));
      } catch (e) {
        // The first try has arrived after all, only its answer was lost
        if (lost.current && !f.getAll("file").some((file) => file instanceof File && file.size > 0) && e instanceof Failure && e.code === "homework_exists") return null;
        lost.current = isLost(e);
        throw e;
      }
    },
    onSuccess: (r) => {
      toast.success(t("homeworkPanel.isSet"), { description: r && tell ? t("homeworkPanel.told", { n: number(r.told) }) : undefined });
      void reload();
    },
  });
  // The form goes, and with it the question before leaving it
  const section = params.get("section");
  if (m.isSuccess) return <Navigate to={{ pathname: "/admin/homework", search: section ? `?section=${section}` : "" }} replace />;

  const sections = fitting(subject);
  const classes = [...new Set(sections.map((s) => s.class_name))].map((name) => ({ name, sections: sections.filter((s) => s.class_name === name) }));
  const full = picked.length >= SECTIONS_MAX;
  const add = (ids: number[]) => setPicked([...new Set([...picked, ...ids])].slice(0, SECTIONS_MAX));

  return (
    <form
      className="grid max-w-3xl min-w-0 gap-5 rounded-xl border p-5" onChange={() => setTyped(true)}
      onSubmit={(e) => { e.preventDefault(); if (!m.isPending) m.mutate(new FormData(e.currentTarget)); }}
    >
      <div className="w-full sm:w-80">
        <SelectField label={t("setup.subject")} required value={subject || ""} onChange={(e) => { const next = Number(e.target.value); setSubject(next); setPicked(keep(next, picked)); }}>
          <NativeSelectOption value="" disabled>{t("people.choose")}</NativeSelectOption>
          {d.subjects.map((s) => <NativeSelectOption key={s.id} value={s.id}>{localName(s)}</NativeSelectOption>)}
        </SelectField>
      </div>
      <fieldset className="grid min-w-0 gap-3">
        <legend className="mb-1.5 text-[15px] font-semibold">{t("homeworkPanel.sections")}</legend>
        {!subject ? <p className="text-muted-foreground">{t("homeworkPanel.subjectFirst")}</p> : (
          <>
            <div className="flex flex-wrap gap-x-6 gap-y-3">
              {classes.map((c) => (
                <div key={c.name} className="flex flex-wrap gap-2">
                  {c.sections.map((s) => {
                    const on = picked.includes(s.section_id);
                    return (
                      <label key={s.section_id} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-input px-3 font-medium has-checked:border-black has-checked:ring-1 has-checked:ring-black has-disabled:cursor-not-allowed has-disabled:text-muted-foreground">
                        <input
                          type="checkbox" className="size-5 cursor-[inherit] accent-primary" checked={on} disabled={full && !on}
                          onChange={() => (on ? setPicked(picked.filter((id) => id !== s.section_id)) : add([s.section_id]))}
                          ref={(box) => box?.setCustomValidity(picked.length ? "" : t("homeworkPanel.chooseSection"))}
                        />
                        {s.class_name}-{s.section_name}
                      </label>
                    );
                  })}
                  {c.sections.length > 1 && (
                    <Button
                      type="button" variant="outline" className="h-11" aria-label={t("homeworkPanel.allOf", { name: c.name })}
                      disabled={full || c.sections.every((s) => picked.includes(s.section_id))} onClick={() => add(c.sections.map((s) => s.section_id))}
                    >
                      {t("app.all")}
                    </Button>
                  )}
                </div>
              ))}
            </div>
            {sections.length > 1 && <p role="status" className="text-sm font-medium tabular-nums">{t(full ? "homeworkPanel.most" : "homeworkPanel.chosen", { n: number(picked.length) })}</p>}
          </>
        )}
      </fieldset>
      <Fields today={d.today} max={d.year_ends_on} classes={sections.filter((s) => picked.includes(s.section_id)).map((s) => s.class_name)} />
      <HomeworkPhotos photoIds={[]} canEdit />
      <div className="grid gap-1.5 rounded-lg border border-input p-3">
        <label className="flex min-h-11 cursor-pointer items-center gap-3 font-semibold">
          <input type="checkbox" className="size-5 shrink-0 accent-primary" aria-describedby="tell-help" checked={tell} onChange={(e) => setTell(e.target.checked)} /> {t("homeworkPanel.tell")}
        </label>
        <div id="tell-help"><Note>{t("homeworkPanel.tellHelp")}</Note></div>
      </div>
      <FormError error={m.error} />
      {isLost(m.error) && <p className="font-semibold">{t("homework.lost")}</p>}
      <Button type="submit" className="h-11 justify-self-start" aria-busy={m.isPending}>{t(m.isPending ? "app.loading" : tell ? "homeworkPanel.setAndTell" : "homeworkPanel.set")}</Button>
      <AskLeave unsaved={typed} />
    </form>
  );
}
