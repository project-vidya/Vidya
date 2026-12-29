import { byAbsent, dayText, timeText, whyClosed } from "@vidya/shared";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Check, UserRoundPen } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router";
import { Failure, get, school, type Schema } from "@/api";
import { AskDialog, type Ask } from "@/common/AskDialog";
import { Heading } from "@/common/DataTable";
import { Choice } from "@/common/fields";
import { Note, today as todayHere } from "@/common/modules";
import { Empty, Load, Spinner } from "@/common/states";
import { Button } from "@/components/ui/button";
import { localName, number } from "@/i18n";
import { cn } from "@/lib/utils";
import { Box, DayBar, isDay, useDayName } from "./Attendance";
import { useMe, useReload, uses } from "./session";

type Day = Schema["SubstituteDay"];
type Lesson = Schema["LessonToCover"];

const sectionName = (l: Lesson) => `${l.class_name}-${l.section_name}`;
const subjectName = (l: Lesson) => localName({ name: l.subject, name_hi: l.subject_hi });
const sameLesson = (a: Lesson) => (b: Lesson) => a.section_id === b.section_id && a.period_id === b.period_id;
const useDay = (on: string) => useQuery({
  queryKey: ["admin", "substitutes", on], queryFn: () => get(school.GET("/api/v1/substitutes", { params: { query: { on } } })),
  // The buttons for the day need to know the last one also while another day loads
  placeholderData: keepPreviousData,
});

export function SubstitutesPage() {
  const { t } = useTranslation();
  const me = useMe();
  const both = uses(me, "STAFF_LEAVE") && uses(me, "TIMETABLE");
  return (
    <>
      <Heading title={t("nav.substitutes")} text={t("substitutePanel.text")} />
      {both ? <Page /> : <Box><Empty title={t("error.module_off")} /></Box>}
    </>
  );
}

function Page() {
  const [params, setParams] = useSearchParams();
  const asked = params.get("on");
  const on = isDay(asked) ? asked : todayHere();
  const q = useDay(on);
  const today = q.data?.today ?? todayHere();
  return (
    <>
      {/* Until the server has said which day is the last one, only the way back is open */}
      <DayBar on={on} today={today} last={q.data?.last_day ?? today} onGo={(at) => setParams({ on: at }, { replace: true })} />
      {q.isPlaceholderData ? <Spinner /> : <Load q={q}>{(d) => <OneDay key={on} d={d} />}</Load>}
    </>
  );
}

function OneDay({ d }: { d: Day }) {
  const { t } = useTranslation();
  const dayName = useDayName();
  const reload = useReload();
  const [ask, setAsk] = useState<Ask | null>(null);
  if (d.closed) return <Box><Empty title={t("attendancePanel.closedDay", { why: whyClosed(d.closed) })} /></Box>;
  if (!d.periods.length) return <Box><Empty title={t("timetablePanel.nothing")} /></Box>;
  if (!d.lessons.length) return <Box><Empty title={t("substitutePanel.none")} text={t("substitutePanel.noneText")} /></Box>;
  const teachers = byAbsent(d.lessons);
  const covered = d.lessons.filter((l) => l.covered_by).length;

  const askWho = (l: Lesson) => setAsk({
    title: t("substitutePanel.ask", { name: l.absent.name }),
    text: [dayName(d.on), periodText(d, l), `${t("people.class")} ${sectionName(l)}`, subjectName(l)].join(", "),
    fields: <Teachers on={d.on} lesson={l} />,
    yes: t("substitutePanel.save"),
    run: async (f) => {
      const user = f.get("teacher");
      // Everybody in the list was taken by somebody else in the meantime
      if (user === null) throw new Failure("teacher_not_free");
      const body = { on: d.on, section_id: l.section_id, period_id: l.period_id, user_id: user ? Number(user) : null };
      // Also after an error: somebody else may have been quicker, and the list in the question becomes the new one
      await get(school.PUT("/api/v1/substitutes", { body })).finally(() => reload());
    },
  });
  return (
    <>
      <p role="status" className={cn("rounded-xl p-5 text-lg font-bold tabular-nums", covered < d.lessons.length ? "bg-black text-white" : "border")}>
        {covered === d.lessons.length && <Check className="mr-2 inline size-5" aria-hidden />}
        {t("substitutePanel.sum", { n: number(covered), all: number(d.lessons.length) })}
      </p>
      {teachers.map(({ teacher, lessons, covered }) => (
        <section key={teacher.user_id} className="grid min-w-0 gap-2">
          <h2 className="flex flex-wrap items-baseline justify-between gap-x-4 text-xl font-bold">
            <span className="min-w-0 break-words">{t("substitutePanel.away", { name: teacher.name })}</span>
            <span className="text-base font-normal tabular-nums">{t("substitutePanel.sum", { n: number(covered), all: number(lessons.length) })}</span>
          </h2>
          <ul className="divide-y rounded-xl border">
            {lessons.map((l) => <Line key={`${l.period_id}-${l.section_id}`} d={d} l={l} onAsk={() => askWho(l)} />)}
          </ul>
        </section>
      ))}
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </>
  );
}

function periodText(d: Day, l: Lesson) {
  const p = d.periods.find((x) => x.id === l.period_id);
  return p ? `${p.name} (${timeText(p.starts_at)} - ${timeText(p.ends_at)})` : "";
}

function Line({ d, l, onAsk }: { d: Day; l: Lesson; onAsk: () => void }) {
  const { t } = useTranslation();
  // Whoever has it now is not in the list of those who are free
  const nobodyFree = d.may_change && !l.free.length && !l.covered_by;
  return (
    <li className="grid items-center gap-x-4 gap-y-2 p-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
      <div className="min-w-0 break-words">
        <p className="text-base font-semibold">{t("people.class")} {sectionName(l)}, {subjectName(l)}</p>
        <p className="text-sm text-muted-foreground tabular-nums">{periodText(d, l)}{l.room && `, ${t("timetablePanel.inRoom", { room: l.room })}`}</p>
      </div>
      <div className="min-w-0 break-words">
        {l.covered_by ? <p>{t("substitutePanel.takes")}: <b>{l.covered_by.name}</b></p>
          : nobodyFree ? <Note>{t("substitutePanel.nobodyFree")}</Note> : <p className="font-semibold text-primary">{t("substitutePanel.open")}</p>}
      </div>
      {d.may_change && !nobodyFree && (
        <Button variant={l.covered_by ? "outline" : "default"} className="h-11 justify-self-start md:justify-self-end" aria-label={`${t(l.covered_by ? "app.change" : "substitutePanel.choose")}: ${sectionName(l)}, ${periodText(d, l)}`} onClick={onAsk}>
          <UserRoundPen aria-hidden /> {t(l.covered_by ? "app.change" : "substitutePanel.choose")}
        </Button>
      )}
    </li>
  );
}

/** Who is free then, the best first, as the list is now. The first one is chosen already when nobody has the lesson. */
function Teachers({ on, lesson }: { on: string; lesson: Lesson }) {
  const { t } = useTranslation();
  const l = useDay(on).data?.lessons.find(sameLesson(lesson)) ?? lesson;
  const fits = (yes: boolean, text: string) => yes && <span className="inline-flex items-start gap-1 font-medium"><Check className="mt-0.5 size-4 shrink-0 stroke-[3]" aria-hidden /> {text}</span>;
  return (
    <>
      <fieldset className="grid max-h-96 gap-2 overflow-y-auto p-0.5">
        <legend className="sr-only">{t("substitutePanel.choose")}</legend>
        {l.covered_by && <Choice name="teacher" value={l.covered_by.user_id} defaultChecked><b>{l.covered_by.name}</b> <span className="block text-sm">{t("substitutePanel.now")}</span></Choice>}
        {l.free.map((x, i) => (
          <Choice key={x.user_id} name="teacher" value={x.user_id} defaultChecked={!l.covered_by && i === 0} required>
            <b>{x.name}</b>
            <span className="flex flex-wrap gap-x-4 gap-y-0.5 text-sm">
              {fits(x.teaches_subject, t("substitutePanel.subject", { subject: subjectName(l) }))}
              {fits(x.teaches_section, t("substitutePanel.section", { section: sectionName(l) }))}
              <span className="tabular-nums">{t("substitutePanel.lessons", { n: number(x.lessons) })}</span>
            </span>
          </Choice>
        ))}
        {l.covered_by && <Choice name="teacher" value="">{t("substitutePanel.nobody")}</Choice>}
      </fieldset>
      {!l.free.length && <Note>{t("substitutePanel.nobodyFree")}</Note>}
      <Note>{t("substitutePanel.told", { day: dayText(on) })}</Note>
    </>
  );
}
