import { createContext, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import createClient from "openapi-fetch";
import { toast } from "sonner";
import { weekdayName, type paths } from "@vidya/shared";
import { get, school, type Schema } from "@/api";
import { Heading, Pager, PAGE_SIZE } from "@/common/DataTable";
import { PasswordField } from "@/common/fields";
import { Empty, FormError, Load, OfflineBar, Problem, Spinner } from "@/common/states";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { day } from "@/common/modules";
import { localName, when } from "@/i18n";
import { may, useMe } from "./session";

type Opening = {
  id: number;
  name: string;
  access_token: string;
  expires_at: string;
};

const StartOpening = createContext<(session: Opening) => void>(() => {});

export function OpenAsHost({ children }: { children: ReactNode }) {
  const [opening, setOpening] = useState<Opening | null>(null);
  if (opening) return <OpenAsPreview opening={opening} close={() => setOpening(null)} />;
  return <StartOpening value={setOpening}>{children}</StartOpening>;
}

export function OpenAsAction({ userId, name }: { userId: number; name: string }) {
  const { t } = useTranslation();
  const me = useMe();
  const startOpening = useContext(StartOpening);
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const mounted = useRef(false);
  const pending = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  if (!may(me, "OPEN_AS") || me.id === userId) return null;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    pending.current = true;
    const form = new FormData(event.currentTarget);
    const password = String(form.get("password") ?? "");
    const passwordField = event.currentTarget.elements.namedItem("password");
    if (passwordField instanceof HTMLInputElement) passwordField.value = "";
    const reason = String(form.get("reason") ?? "").trim();
    setBusy(true);
    setError(undefined);
    try {
      const next = await get(school.POST("/api/v1/people/{id}/open-as", {
        params: { path: { id: userId } },
        body: { password, reason },
      }));
      if (mounted.current) {
        startOpening(next);
      } else {
        const result = await school.DELETE("/api/v1/open-as/{id}", { params: { path: { id: next.id } } });
        if (!result.response.ok) toast.error(t("openAs.stopFailed"));
      }
    } catch (err) {
      if (mounted.current) setError(err);
      else toast.error(t("openAs.stopFailed"));
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  if (!show) return <Button variant="outline" onClick={() => setShow(true)}>{t("openAs.start", { name })}</Button>;
  return (
    <form className="grid gap-3 rounded-xl border p-4" onSubmit={submit}>
      <p>{t("openAs.info")}</p>
      {me.two_step ? (
        <>
          <Label htmlFor="open-as-reason">{t("openAs.reason")}</Label>
          <textarea id="open-as-reason" name="reason" className="min-h-20 rounded-md border bg-white px-3 py-2" maxLength={500} required />
          <PasswordField label={t("openAs.password")} name="password" autoComplete="current-password" maxLength={128} required />
          <FormError error={error} />
        </>
      ) : <p role="alert">{t("error.two_step_needed")}</p>}
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" type="button" disabled={busy} onClick={() => setShow(false)}>{t("app.cancel")}</Button>
        {me.two_step && <Button type="submit" disabled={busy}>{busy ? t("app.loading") : t("openAs.start", { name })}</Button>}
      </div>
    </form>
  );
}

type PreviewData = {
  me: Schema["Me"];
  classes?: Schema["MyClasses"];
  calendar?: Schema["SchoolCalendar"];
  timetable?: Schema["MyTimetable"];
};

async function allowed<T>(call: Promise<{ data?: T; error?: unknown; response: Response }>) {
  const result = await call;
  return result.response.status === 403 ? undefined : get(Promise.resolve(result));
}
type PreviewState = { data: PreviewData } | { error: unknown } | { ended: true } | null;

function OpenAsPreview({ opening, close }: { opening: Opening; close: () => void }) {
  const { t } = useTranslation();
  const [state, setState] = useState<PreviewState>(null);
  const [attempt, setAttempt] = useState(0);
  const [ending, setEnding] = useState(false);
  const [expiresAt] = useState(() => Math.min(Date.parse(opening.expires_at), Date.now() + 15 * 60_000));
  useEffect(() => {
    if (ending) return;
    let controller = new AbortController();
    let ended = false;
    const end = () => {
      ended = true;
      controller.abort();
      setState({ ended: true });
    };
    const timer = window.setTimeout(end, Math.max(0, expiresAt - Date.now()));
    const load = () => {
      if (ended || !(expiresAt > Date.now())) return;
      controller.abort();
      controller = new AbortController();
      const { signal } = controller;
      const preview = createClient<paths>({
        credentials: "omit",
        cache: "no-store",
        headers: { Authorization: `Bearer ${opening.access_token}` },
        fetch: (request) => fetch(request).then((response) => {
          if (!signal.aborted && response.status === 401) end();
          return response;
        }),
      });
      void (async () => {
        try {
          const me = await get(preview.GET("/api/v1/me", { signal }));
          if (signal.aborted) return;
          const calendar = me.modules.includes("CALENDAR") ? allowed(preview.GET("/api/v1/calendar", { signal })) : undefined;
          const timetable = me.modules.includes("TIMETABLE") ? allowed(preview.GET("/api/v1/me/timetable", { signal })) : undefined;
          const classes = allowed(preview.GET("/api/v1/me/classes", { signal }));
          const [classData, calendarData, timetableData] = await Promise.all([classes, calendar, timetable]);
          if (!signal.aborted) setState({ data: { me, classes: classData, calendar: calendarData, timetable: timetableData } });
        } catch (error) {
          if (!signal.aborted) setState({ error });
        }
      })();
    };
    load();
    window.addEventListener("focus", load);
    return () => {
      ended = true;
      controller.abort();
      window.clearTimeout(timer);
      window.removeEventListener("focus", load);
    };
  }, [opening, attempt, ending, expiresAt]);

  async function stop() {
    setEnding(true);
    setState({ ended: true });
    try {
      const result = await school.DELETE("/api/v1/open-as/{id}", { params: { path: { id: opening.id } } });
      if (!result.response.ok) toast.error(t("openAs.stopFailed"));
    } catch {
      toast.error(t("openAs.stopFailed"));
    } finally {
      close();
    }
  }

  return (
    <div>
      <header className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-3 bg-black px-5 py-3 text-white">
        <h1 className="text-lg font-semibold">{t("openAs.viewing", { name: opening.name })}</h1>
        <Button className="bg-white text-black hover:bg-neutral-200" disabled={ending} onClick={() => void stop()}>{t("openAs.stop")}</Button>
      </header>
      <OfflineBar />
      <main className="mx-auto grid max-w-3xl gap-5 p-5">
        {ending ? <Spinner /> : state == null ? <Spinner /> : "ended" in state ? (
          <Empty title={t("openAs.ended")}><Button onClick={close}>{t("app.close")}</Button></Empty>
        ) : "error" in state ? (
          <Problem error={state.error} retry={() => { setState(null); setAttempt(attempt + 1); }} />
        ) : (
          <PreviewPages data={state.data} />
        )}
      </main>
    </div>
  );
}

function PreviewPages({ data: { me, classes, calendar, timetable } }: { data: PreviewData }) {
  const { t } = useTranslation();
  const periods = new Map(timetable?.periods.map((period) => [period.id, period.name]));
  return (
    <>
      <Heading title={me.name} />
      <p>{me.roles.map((role) => t(`role.${role}`)).join(", ")}</p>
      {!!classes?.classes.length && (
        <section className="grid gap-2">
          <h2 className="text-lg font-semibold">{t("attendance.myClasses")}</h2>
          <ul className="divide-y rounded-xl border">
            {classes.classes.map((section) => <li className="p-3" key={section.section_id}>{section.class_name} · {section.section_name}</li>)}
          </ul>
        </section>
      )}
      {timetable && (
        <section className="grid gap-2">
          <h2 className="text-lg font-semibold">{t("nav.timetable")}</h2>
          {timetable.lessons.length ? (
            <ul className="divide-y rounded-xl border">
              {timetable.lessons.map((lesson) => (
                <li className="grid gap-1 p-3" key={`${lesson.weekday}-${lesson.section_id}-${lesson.period_id}`}>
                  <b>{localName({ name: lesson.subject, name_hi: lesson.subject_hi })}</b>
                  <span>{[weekdayName(lesson.weekday), periods.get(lesson.period_id), lesson.class_name, lesson.section_name].filter(Boolean).join(" · ")}</span>
                </li>
              ))}
            </ul>
          ) : <Empty title={t("openAs.empty")} />}
        </section>
      )}
      {calendar && (
        <section className="grid gap-2">
          <h2 className="text-lg font-semibold">{t("nav.calendar")}</h2>
          {calendar.entries.length ? (
            <ul className="divide-y rounded-xl border">
              {calendar.entries.map((entry) => (
                <li className="grid gap-1 p-3" key={entry.id}>
                  <b>{localName({ name: entry.title, name_hi: entry.title_hi })}</b>
                  <span>{[...new Set([entry.from_date, entry.to_date])].map(day).join(" – ")}</span>
                </li>
              ))}
            </ul>
          ) : <Empty title={t("openAs.empty")} />}
        </section>
      )}
      {!classes?.classes.length && !timetable && !calendar && <Empty title={t("openAs.empty")} />}
    </>
  );
}

export function OpenAsSessions() {
  const { t } = useTranslation();
  const [page, setPage] = useState(1);
  const q = useQuery({
    queryKey: ["admin", "open-as-sessions", page],
    queryFn: () => get(school.GET("/api/v1/open-as/sessions", { params: { query: { page, size: PAGE_SIZE } } })),
  });
  return (
    <>
      <Heading title={t("openAs.history")} />
      <Load q={q}>{({ rows, total }) => rows.length ? (
        <>
          <ul className="divide-y rounded-xl border">
            {rows.map((entry) => (
              <li className="grid gap-1 p-4" key={entry.id}>
                <b>{t("openAs.auditWho", { opener: `${entry.opener_name} (${entry.opener_login_id})`, target: `${entry.target_name} (${entry.target_login_id})` })}</b>
                <span className="tabular-nums">{when(entry.started_at)} · {when(entry.ended_at ?? entry.expires_at)}</span>
                <p className="whitespace-pre-wrap break-words">{t("audit.reason", { reason: entry.reason })}</p>
                {(entry.device || entry.ip) && <p className="break-all text-sm text-muted-foreground">{[entry.device, entry.ip].filter(Boolean).join(" · ")}</p>}
              </li>
            ))}
          </ul>
          <Pager page={page} total={total} onPage={setPage} />
        </>
      ) : <Empty title={t("audit.none")} />}</Load>
    </>
  );
}
