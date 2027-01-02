import {
  Award, Banknote, Bell, BellRing, BookOpen, Bus, CalendarCheck, CalendarDays, CalendarOff, CircleAlert, ClipboardList, Clock, DoorOpen, FileBadge, GraduationCap, Handshake, Images,
  IndianRupee, LibraryBig, LifeBuoy, MapPinned, MessagesSquare, MessageCircleQuestionMark, NotebookPen, Receipt, ReceiptIndianRupee, Smartphone, Sun, UserRoundCheck, UserRoundPlus, UsersRound,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { number } from "@/i18n";
import { cn } from "@/lib/utils";
import type { Module } from "@vidya/shared";

// For the pages of plans, of the platform owner and of the school. Names and lines are in `modules` of the texts.

/** A new module on the server does not compile until it has one. */
export const MODULE_ICON: Record<Module, LucideIcon> = {
  EVERYDAY: Sun,
  ATTENDANCE: CalendarCheck,
  NOTICES: Bell,
  CALENDAR: CalendarDays,
  EVENTS: Images,
  LMS: GraduationCap,
  TIMETABLE: Clock,
  ASSIGNMENTS: NotebookPen,
  EXAMS: Award,
  LIBRARY: LibraryBig,
  STUDY: BookOpen,
  TRANSPORT: Bus,
  BUSES: MapPinned,
  BUS_STOPS: BellRing,
  SUPPORT: LifeBuoy,
  REQUESTS: MessagesSquare,
  CERTIFICATES: FileBadge,
  PTM: Handshake,
  FEES: IndianRupee,
  FEE_RECORDS: ReceiptIndianRupee,
  FEE_RECEIPTS: Receipt,
  ONLINE_PAYMENT: Smartphone,
  ADMISSIONS: DoorOpen,
  ENQUIRIES: MessageCircleQuestionMark,
  ADMISSION_FORMS: ClipboardList,
  ENROLMENT: UserRoundPlus,
  STAFF: UsersRound,
  STAFF_ATTENDANCE: UserRoundCheck,
  STAFF_LEAVE: CalendarOff,
  PAYROLL: Banknote,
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
