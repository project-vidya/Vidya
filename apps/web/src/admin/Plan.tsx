import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Eye, Layers } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { get, school, type Schema } from "@/api";
import { AskDialog, type Ask } from "@/common/AskDialog";
import { Heading } from "@/common/DataTable";
import { groupsOf, withHidden, type Module } from "@vidya/shared";
import { day, MODULE_ICON, StudentCount } from "@/common/modules";
import { FormError, Load } from "@/common/states";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type Part = Schema["MyModule"];

/** The page that still shows what is left of a part. Only parts that leave something have one. */
const PAGE: Partial<Record<Module, string>> = { ATTENDANCE: "/admin/attendance", TIMETABLE: "/admin/timetable", ASSIGNMENTS: "/admin/homework", NOTICES: "/admin/notifications", BUSES: "/admin/buses", STAFF_ATTENDANCE: "/admin/staff-attendance", STAFF_LEAVE: "/admin/staff-leave", PAYROLL: "/admin/payroll", REQUESTS: "/admin/parent-requests", CERTIFICATES: "/admin/certificates", PTM: "/admin/ptm", STUDY: "/admin/syllabus", ENQUIRIES: "/admin/admissions" };

/** What the school has, in groups with their parts. What it does not have is never named here, unless it left something to look at. */
export function PlanPage() {
  const { t } = useTranslation();
  const [ask, setAsk] = useState<Ask | null>(null);
  const q = useQuery({ queryKey: ["admin", "plan"], queryFn: () => get(school.GET("/api/v1/plan")) });
  return (
    <>
      <Heading title={t("plans.mine.title")} text={t("plans.mine.text")} />
      <Load q={q}>
        {(d) => {
          const has = groupsOf(d.modules.filter((m) => m.has));
          const before = d.modules.filter((m) => m.group && !m.has);
          return (
            <>
              <section className="grid gap-4 rounded-xl border p-5 md:grid-cols-2">
                <div className="min-w-0">
                  <h2 className="text-muted-foreground">{t("plans.mine.name")}</h2>
                  <p className="text-xl font-bold break-words">{d.plan ?? t("plans.mine.noPlan")}</p>
                  {!d.plan && <p className="text-muted-foreground">{t("plans.mine.noPlanText")}</p>}
                </div>
                <StudentCount students={d.students} limit={d.student_limit} reached={t("plans.mine.reached")} />
              </section>
              <section className="grid min-w-0 gap-2">
                <h2 className="text-xl font-bold">{t("plans.mine.parts")}</h2>
                {has.length > 0 && <p className="text-muted-foreground">{t("plans.mine.partsText")}</p>}
                {has.map(({ group, parts }) => (
                  <div key={group.module} className="divide-y rounded-xl border">
                    <Row module={group.module} control={<ShowHide part={group} stops={parts.filter((m) => m.on)} onAsk={setAsk} />}>
                      {group.hidden && <p className="max-w-prose font-semibold">{t("plans.mine.groupHidden")}</p>}
                    </Row>
                    <ul className="divide-y sm:pl-9">
                      {parts.map((m) => (
                        <Row key={m.module} as="li" module={m.module} control={<ShowHide part={m} group={group} stops={[m]} onAsk={setAsk} />}>
                          {m.ends_on && <p className="font-semibold">{t("plans.mine.lastDay", { date: day(m.ends_on) })}</p>}
                          {!m.on && m.old_data && <LookAt module={m.module} />}
                        </Row>
                      ))}
                    </ul>
                  </div>
                ))}
                <div className="rounded-xl border">
                  <Row module="BASE" control={<p className="font-semibold">{t("plans.mine.always")}</p>} />
                </div>
              </section>
              {before.length > 0 && (
                <section className="grid min-w-0 gap-2">
                  <h2 className="text-xl font-bold">{t("plans.mine.before")}</h2>
                  <p className="text-muted-foreground">{t("plans.mine.beforeText")}</p>
                  <ul className="divide-y rounded-xl border">
                    {before.map((m) => <Row key={m.module} as="li" module={m.module} control={<LookAt module={m.module} />} />)}
                  </ul>
                </section>
              )}
            </>
          );
        }}
      </Load>
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </>
  );
}

/** A group, or as an `li` one of its parts. */
function Row({ as: Tag = "div", module, control, children }: { as?: "div" | "li"; module: Module | "BASE"; control: ReactNode; children?: ReactNode }) {
  const { t } = useTranslation();
  const Icon = module === "BASE" ? Layers : MODULE_ICON[module];
  const Name = Tag === "li" ? "h4" : "h3";
  return (
    <Tag className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 p-4 md:px-5">
      <div className="flex min-w-0 flex-1 basis-64 items-start gap-3">
        <Icon className={cn("mt-0.5 shrink-0", Tag === "li" ? "size-5" : "size-6")} aria-hidden />
        <div className="grid min-w-0 justify-items-start gap-1">
          <Name className={Tag === "li" ? "font-semibold" : "text-lg font-bold"}>{t(`modules.${module}.name`)}</Name>
          {/* The line of a group names all its parts, also those the school does not have */}
          {(Tag === "li" || module === "BASE") && <p className="max-w-prose text-muted-foreground">{t(`modules.${module}.line`)}</p>}
          {children}
        </div>
      </div>
      {/* Under the text on a phone, in line with it */}
      <div className="max-sm:pl-9 sm:w-44">{control}</div>
    </Tag>
  );
}

function LookAt({ module }: { module: Module }) {
  const { t } = useTranslation();
  const to = PAGE[module];
  return to && (
    <Link to={to} className={buttonVariants({ variant: "outline", className: "h-11" })}>
      <Eye aria-hidden /> {t("plans.mine.look")}<span className="sr-only">: {t(`modules.${module}.name`)}</span>
    </Link>
  );
}

/** Saved by itself. The new value shows at once, and the old one again when saving failed. A part cannot be switched while its `group` is hidden. `stops`: the parts that go off with it. */
function ShowHide({ part: { module, hidden }, group, stops, onAsk }: { part: Part; group?: Part; stops: Part[]; onAsk: (ask: Ask) => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  // With "me", which `useReload` leaves out: the menu follows it
  const reload = () => client.invalidateQueries({ queryKey: ["admin"] });
  const m = useMutation({
    mutationFn: (hidden: boolean) => get(school.PUT("/api/v1/plan/modules/{module}", { params: { path: { module } }, body: { hidden } })),
    onSuccess: (_, hidden) => {
      client.setQueryData<Schema["MyPlan"]>(["admin", "plan"], (old) => old && { ...old, modules: withHidden(old.modules, module, hidden) });
      void reload();
    },
    // It may be saved all the same, and only the answer was lost
    onError: () => void reload(),
  });
  const { isSuccess, reset } = m;
  useEffect(() => {
    if (!isSuccess) return;
    const timer = setTimeout(reset, 4000);
    return () => clearTimeout(timer);
  }, [isSuccess, reset]);

  const withGroup = !!group?.hidden;
  const shown = !withGroup && !(m.isPending ? m.variables : hidden);
  const name = t(`modules.${module}.name`);
  // Not `disabled` while saving: that would throw the keyboard out of the switch
  const change = () => {
    if (m.isPending) return;
    if (hidden) return m.mutate(false);
    // Asked first: parents and children lose sight of it too
    onAsk({
      title: t("plans.mine.hideAsk", { name }),
      text: [t("plans.mine.hideText"), ...stops.map((m) => t(`modules.${m.module}.off`, "")), t("plans.mine.hideBack")].join(" "),
      yes: t("plans.mine.hide"),
      run: () => m.mutateAsync(true),
    });
  };
  return (
    <>
      <button
        role="switch" aria-checked={shown} aria-label={name} aria-busy={m.isPending} disabled={withGroup} onClick={change}
        className="group flex min-h-11 items-center gap-2.5 rounded-lg text-left font-semibold disabled:cursor-not-allowed disabled:text-muted-foreground"
      >
        <span className="flex h-7 w-12 shrink-0 items-center rounded-full border-2 border-input bg-white px-0.5 transition-colors group-disabled:border-border group-aria-checked:border-primary group-aria-checked:bg-primary">
          <span className="size-5 rounded-full bg-input transition-transform group-disabled:bg-border group-aria-checked:translate-x-5 group-aria-checked:bg-white" />
        </span>
        {t(shown ? "plans.mine.shown" : withGroup && !hidden ? "plans.mine.withGroup" : "plans.mine.hidden")}
      </button>
      <p role="status" className="flex min-h-5 items-center gap-1 text-sm font-medium">
        {m.isPending ? t("rights.saving") : m.isSuccess && <><Check className="size-4 text-success" aria-hidden /> {t("app.saved")}</>}
      </p>
      {m.isError && <div className="max-w-60 text-sm"><FormError error={m.error} /></div>}
    </>
  );
}
