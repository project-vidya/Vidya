import { addMonths, dayText, leaveDates, monthGrid, monthText, weekdayText, weekdays, whoIsAway, type AwayDay } from "@vidya/shared";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Minus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router";
import { get, school } from "@/api";
import { today as todayHere } from "@/common/modules";
import { Empty, Load } from "@/common/states";
import { Button } from "@/components/ui/button";
import { number } from "@/i18n";
import { cn } from "@/lib/utils";
import { Box } from "./Attendance";
import { loadLeaves, type LeaveRow } from "./leaves";
import { useMe, uses } from "./session";

/** The most the server gives at once */
const SIZE = 100;
const HALVES = ["FIRST", "SECOND"] as const;

/** Everybody of the month: a picture with some missing would be wrong. */
async function loadAll(off: boolean, query: { status: "APPROVED" | "PENDING"; from: string; to: string }) {
  const rows: LeaveRow[] = [];
  for (let page = 1; ; page++) {
    const d = await loadLeaves(off, { ...query, page, size: SIZE });
    rows.push(...d.rows);
    if (!d.rows.length || rows.length >= d.total) return rows;
  }
}

/** A month at a glance: people down, days across. */
export function WhoIsAway({ off, onOpen }: { off: boolean; onOpen: (id: number) => void }) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const now = todayHere();
  const asked = params.get("month") ?? "";
  const month = /^2\d{3}-(0[1-9]|1[0-2])$/.test(asked) ? asked : now.slice(0, 7);
  const days = monthGrid(month).flat().filter((x) => x !== null);
  const [from, to] = [days[0]!, days.at(-1)!];
  const q = useQuery({
    queryKey: ["admin", "staff-leave", "away", month, off],
    queryFn: async () => (await Promise.all((["APPROVED", "PENDING"] as const).map((status) => loadAll(off, { status, from, to })))).flat(),
  });
  // Only of the current school year, and only a help: without it every day looks like a school day
  const calendar = useQuery({ queryKey: ["admin", "calendar", "current"], queryFn: () => get(school.GET("/api/v1/calendar", { params: { query: {} } })), enabled: uses(useMe(), "CALENDAR") });
  const closed = new Set(calendar.data?.closed.map((x) => x.on));
  const go = (by: number) => setParams({ view: "away", month: addMonths(month, by) }, { replace: true });
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" size="icon" className="size-11" aria-label={t("attendance.monthBefore")} onClick={() => go(-1)}><ChevronLeft aria-hidden /></Button>
        <p role="status" className="min-w-48 text-center text-xl font-bold tabular-nums">{monthText(month)}</p>
        <Button variant="outline" size="icon" className="size-11" aria-label={t("attendance.monthAfter")} onClick={() => go(1)}><ChevronRight aria-hidden /></Button>
      </div>
      <Load q={q}>
        {(leaves) => {
          const people = whoIsAway(leaves, from, to, closed);
          if (!people.length) return <Box><Empty title={t("leavePanel.noneAway")} /></Box>;
          const awayToday = people.filter((p) => HALVES.some((h) => p.days[now]?.[h] === "APPROVED"));
          return (
            <>
              {month === now.slice(0, 7) && <p>{t("leavePanel.awayToday")}: <b>{awayToday.length ? awayToday.map((p) => p.name).join(", ") : t("leavePanel.nobody")}</b></p>}
              <ul aria-hidden className="flex flex-wrap gap-x-5 gap-y-1">
                {([["leave.status.APPROVED", { FIRST: "APPROVED", SECOND: "APPROVED" }], ["leave.status.PENDING", { FIRST: "PENDING", SECOND: "PENDING" }], ["leave.half.FIRST", { FIRST: "APPROVED" }]] as const).map(([name, x]) => (
                  <li key={name} className="flex items-center gap-2"><span className="w-7"><Cell day={x} /></span> {t(name)}</li>
                ))}
                {closed.size > 0 && <li className="flex items-center gap-2"><Minus className="size-4 stroke-[3]" /> {t("calendarPanel.noSchool")}</li>}
              </ul>
              <div className="min-w-0 overflow-x-auto rounded-xl border">
                <table className="w-full border-separate border-spacing-0">
                  <thead>
                    <tr>
                      <th scope="col" className="sticky left-0 z-[1] min-w-40 border-r bg-secondary px-3 py-2 text-left">{t("people.name")}</th>
                      {days.map((on, i) => (
                        <th
                          key={on} scope="col" abbr={dayText(on)} aria-current={on === now ? "date" : undefined}
                          className={cn("min-w-8 bg-secondary px-0.5 py-1 text-center font-semibold tabular-nums", closed.has(on) && "text-muted-foreground")}
                        >
                          <span aria-hidden className="block text-xs font-normal">{weekdayShort(on)}</span>
                          <span className={cn("mx-auto grid size-7 place-items-center", on === now && "rounded-full bg-primary text-white")}>{i + 1}</span>
                          <span className="flex h-3 justify-center">{closed.has(on) && <Minus className="size-3 stroke-[4]" aria-label={t("calendarPanel.noSchool")} />}</span>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {people.map((p) => (
                      <tr key={p.user_id}>
                        <th scope="row" className="sticky left-0 z-[1] min-w-40 border-t border-r bg-white px-3 py-2 text-left align-top font-normal">
                          <b className="block max-w-52 break-words">{p.name}</b>
                          {p.leaves.map((l) => (
                            <button key={l.id} className="block min-h-9 text-left text-sm whitespace-nowrap text-primary tabular-nums underline underline-offset-4" onClick={() => onOpen(l.id)}>
                              <span className="sr-only">{t(`leave.status.${l.status}`)}: </span>{leaveDates(l)}
                            </button>
                          ))}
                        </th>
                        {days.map((on) => (
                          <td key={on} className={cn("border-t px-0.5 py-2 align-middle", closed.has(on) && "bg-secondary")}>
                            {p.days[on] && <Cell day={p.days[on]} says={`${weekdayText(on)} ${dayText(on)}`} />}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="text-sm text-muted-foreground tabular-nums">{t("leavePanel.peopleN", { n: number(people.length) })}</p>
            </>
          );
        }}
      </Load>
    </>
  );
}

/** Mo, in the chosen language */
const weekdayShort = (on: string) => weekdays()[(new Date(`${on}T00:00:00Z`).getUTCDay() + 6) % 7]!.name;

/** The left side is the first half of the day. Approved is black, asked for has only a dashed edge: nobody needs to see a colour. */
function Cell({ day, says }: { day: AwayDay; says?: string }) {
  const { t } = useTranslation();
  const words = HALVES.flatMap((h) => (day[h] ? [`${t(`leave.half.${h}`)}: ${t(`leave.status.${day[h]}`)}`] : []));
  const whole = day.FIRST && day.FIRST === day.SECOND;
  return (
    <span className="relative block h-7 w-full" title={whole ? t(`leave.status.${day.FIRST!}`) : words.join(", ")}>
      {HALVES.map((h) => day[h] && (
        <span
          key={h} aria-hidden
          className={cn(
            "absolute inset-y-0", whole ? (h === "FIRST" ? "inset-x-0" : "hidden") : h === "FIRST" ? "left-0 w-1/2" : "right-0 w-1/2",
            "rounded-sm", day[h] === "APPROVED" ? "bg-black" : "border-2 border-dashed border-black",
          )}
        />
      ))}
      {says && <span className="sr-only">{says}: {whole ? t(`leave.status.${day.FIRST!}`) : words.join(", ")}</span>}
    </span>
  );
}
