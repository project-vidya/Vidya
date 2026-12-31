import { useQuery } from "@tanstack/react-query";
import { Bus, CircleAlert, FileSpreadsheet, GraduationCap, KeyRound, TriangleAlert, UserRoundCheck, UsersRound, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { get, school } from "@/api";
import { Heading } from "@/common/DataTable";
import { Empty, Load } from "@/common/states";
import { buttonVariants } from "@/components/ui/button";
import { number, localName } from "@/i18n";
import { StartClasses } from "./Classes";
import { may, useMe } from "./session";
import { TodoToday, hasTodo } from "./Todo";

function Tile({ icon: Icon, label, value, to }: { icon: LucideIcon; label: string; value: number; to?: string }) {
  const inside = (
    <>
      <Icon className="size-6 text-primary" aria-hidden />
      <p className="mt-3 text-3xl font-bold tabular-nums">{number(value)}</p>
      <p className="text-muted-foreground">{label}</p>
    </>
  );
  const box = "block rounded-xl border p-4 md:p-5";
  return to ? <Link to={to} className={`${box} transition-colors hover:border-primary`}>{inside}</Link> : <div className={box}>{inside}</div>;
}

/** The first page: what waits for this person today, the classes, and for the office the numbers of the school. */
export function StartPage() {
  const me = useMe();
  return may(me, "SEE_SCHOOL") ? <Office /> : <><Heading title={localName(me.school)} />{hasTodo(me) && <TodoToday />}<StartClasses /></>;
}

function Office() {
  const { t } = useTranslation();
  const me = useMe();
  const seesStudents = may(me, "SEE_STUDENTS");
  const seesStaff = may(me, "SEE_STAFF");
  const adds = may(me, "CHANGE_STUDENTS");
  const q = useQuery({ queryKey: ["admin", "dashboard"], queryFn: () => get(school.GET("/api/v1/dashboard")) });
  return (
    <Load q={q}>
      {(d) => (
        <>
          <Heading title={localName(me.school)} text={t("dashboard.year", { year: d.year })} />
          {d.code_guessing && (
            <section className="flex items-start gap-3 rounded-xl bg-black p-5 text-white">
              <TriangleAlert className="mt-0.5 size-6 shrink-0" aria-hidden />
              <div className="min-w-0">
                <h2 className="text-lg font-bold">{t("codes.guessing")}</h2>
                <p>{t("codes.guessingText")}</p>
              </div>
            </section>
          )}
          {d.student_limit != null && d.students >= d.student_limit && (
            <p className="flex items-start gap-3 rounded-xl border p-4 font-semibold">
              <CircleAlert className="size-6 shrink-0 text-primary" aria-hidden /> {t("dashboard.limit", { n: number(d.students), max: number(d.student_limit) })}
            </p>
          )}
          {hasTodo(me) && <TodoToday />}
          {d.students === 0 && adds && (
            <div className="rounded-xl border">
              <Empty title={t("dashboard.empty")} text={t("dashboard.emptyText")}>
                <Link to="/admin/import" className={buttonVariants({ size: "lg", className: "mt-3" })}><FileSpreadsheet aria-hidden /> {t("dashboard.start")}</Link>
              </Empty>
            </div>
          )}
          {d.classes.length > 0 && <StartClasses />}
          <h2 className="text-xl font-bold">{t("dashboard.numbers")}</h2>
          <section className="grid grid-cols-2 gap-3 lg:grid-cols-3">
            <Tile icon={GraduationCap} label={t("dashboard.students")} value={d.students} to={seesStudents ? "/admin/students" : undefined} />
            <Tile icon={UsersRound} label={t("dashboard.parents")} value={d.parents} />
            <Tile icon={UserRoundCheck} label={t("dashboard.teachers")} value={d.teachers} to={seesStaff ? "/admin/staff?role=TEACHER" : undefined} />
            <Tile icon={Bus} label={t("dashboard.office")} value={d.staff} to={seesStaff ? "/admin/staff" : undefined} />
            <Tile icon={KeyRound} label={t("dashboard.neverLoggedIn")} value={d.never_logged_in} />
            <Tile icon={KeyRound} label={t("dashboard.requests")} value={d.password_requests} to={may(me, "MANAGE_LOGINS") ? "/admin/requests" : undefined} />
          </section>
        </>
      )}
    </Load>
  );
}
