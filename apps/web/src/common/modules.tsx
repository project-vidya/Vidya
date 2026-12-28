import { Award, Bell, BookOpen, Bus, CalendarCheck, CircleAlert, IndianRupee, NotebookPen, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { Schema } from "@/api";
import { number } from "@/i18n";
import { cn } from "@/lib/utils";

// For the pages of plans, of the platform owner and of the school. Names and lines are in `modules` of the texts.

export type Module = Schema["Module"];

/** A new module on the server does not compile until it has one. */
export const MODULE_ICON: Record<Module, LucideIcon> = {
  NOTICES: Bell,
  ATTENDANCE: CalendarCheck,
  LEARNING: NotebookPen,
  EXAMS: Award,
  BUSES: Bus,
  FEES: IndianRupee,
  STUDY: BookOpen,
};

/** 2027-03-31 as 31/03/2027 */
export const day = (iso: string) => iso.split("-").reverse().join("/");
/** Today in India, as a date field wants it */
export const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

export function Note({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-start gap-2 text-sm font-medium">
      <CircleAlert className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden /> <span className="min-w-0">{children}</span>
    </p>
  );
}

/** Students and the limit of the plan. `reached`: what to say then. Nobody is ever refused. */
export function StudentCount({ students, limit, reached }: { students: number; limit?: number | null; reached: string }) {
  const { t } = useTranslation();
  const full = !!limit && students >= limit;
  return (
    <div className="grid gap-2">
      <p>
        {t("plans.students")}: <b className="tabular-nums">{limit ? t("plans.of", { n: number(students), limit: number(limit) }) : number(students)}</b>
        <span className="block text-sm text-muted-foreground">{t(limit ? "plans.withoutLeft" : "plans.noLimit")}</span>
      </p>
      {!!limit && (
        <div className="h-2 max-w-sm overflow-hidden rounded-full bg-secondary" aria-hidden>
          <div className={cn("h-full rounded-full", full ? "bg-primary" : "bg-black")} style={{ width: `${Math.min(100, (students / limit) * 100)}%` }} />
        </div>
      )}
      {full && <Note>{reached}</Note>}
    </div>
  );
}
