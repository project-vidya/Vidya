import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { nextBookings } from "@vidya/shared";
import { Award, CalendarCheck, CalendarMinus, CalendarOff, CircleCheck, FileBadge, Handshake, IndianRupee, KeyRound, MessagesSquare, UserRoundPlus, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Failure, get, school } from "@/api";
import { day } from "@/common/modules";
import { Problem, Spinner } from "@/common/states";
import { buttonVariants } from "@/components/ui/button";
import { localName, number } from "@/i18n";
import { cn } from "@/lib/utils";
import { useNewEnquiries } from "./Admissions";
import { loadCertificates } from "./Certificates";
import { useFeeSummary } from "./Fees";
import { loadLeaves } from "./leaves";
import { loadRequests } from "./ParentRequests";
import { loadPtm } from "./Ptm";
import { loadStudentLeaves } from "./StudentLeave";
import { may, useMe, uses } from "./session";

// "To do today" on the first page: one card for each thing that waits, each with one button. Every count
// comes from the route of its own page, which shows each person only what their rights reach, so a
// teacher counts only the own sections. A new part adds one entry to `ENTRIES`, nothing else.

type Thing = { key: string; icon: LucideIcon; title: string; text: string; to: string };
/** `null`: nothing waits, or this person may not see it. `undefined` while it loads */
type Found = { q: UseQueryResult<unknown>; thing?: Thing | null };

function useAttendance(): Found {
  const { t } = useTranslation();
  const me = useMe();
  const q = useQuery({
    queryKey: ["admin", "todo", "attendance"],
    // Between two school years, or before the first, there is no register to mark
    queryFn: () => get(school.GET("/api/v1/attendance", { params: { query: {} } })).catch((e: unknown) => {
      if (e instanceof Failure && ["no_current_year", "day_outside_year"].includes(e.code)) return { sections: [] };
      throw e;
    }),
    enabled: may(me, "SEE_ATTENDANCE") && uses(me, "ATTENDANCE"),
  });
  if (!q.isEnabled) return { q, thing: null };
  if (!q.data) return { q };
  // Only those that this person can mark: the others never go off their list by their own hand
  const open = q.data.sections.filter((s) => !s.saved && !s.closed && s.may !== "NO");
  if (!open.length) return { q, thing: null };
  const names = open.map((s) => `${s.class_name}-${s.section_name}`);
  const shown = names.slice(0, 8).join(", ") + (names.length > 8 ? ` ${t("office.todo.more", { n: number(names.length - 8) })}` : "");
  return { q, thing: { key: "attendance", icon: CalendarCheck, title: t("office.todo.attendance"), text: shown, to: "/admin/attendance" } };
}

function useStudentLeave(): Found {
  const { t } = useTranslation();
  const me = useMe();
  const q = useQuery({
    queryKey: ["admin", "student-leave", "waiting"],
    queryFn: () => loadStudentLeaves(false, { status: "PENDING", size: 1 }),
    enabled: may(me, "SEE_STUDENT_LEAVE") && may(me, "DECIDE_STUDENT_LEAVE") && uses(me, "ATTENDANCE"),
  });
  if (!q.isEnabled) return { q, thing: null };
  if (!q.data) return { q };
  // Those that this person can answer
  const n = q.data.waiting;
  return { q, thing: n ? { key: "studentLeave", icon: CalendarMinus, title: t("office.todo.studentLeave", { n: number(n) }), text: t("office.todo.studentLeaveText"), to: "/admin/student-leave" } : null };
}

function useStaffLeave(): Found {
  const { t } = useTranslation();
  const me = useMe();
  const q = useQuery({
    queryKey: ["admin", "staff-leave", "todo"],
    queryFn: () => loadLeaves(false, { status: "PENDING", size: 100 }),
    enabled: may(me, "SEE_STAFF_LEAVE") && may(me, "DECIDE_STAFF_LEAVE") && uses(me, "STAFF_LEAVE"),
  });
  if (!q.isEnabled) return { q, thing: null };
  if (!q.data) return { q };
  // Nobody answers for their own leave
  const n = q.data.total - q.data.rows.filter((r) => r.user_id === me.id).length;
  return { q, thing: n ? { key: "staffLeave", icon: CalendarOff, title: t("office.todo.staffLeave", { n: number(n) }), text: t("office.todo.staffLeaveText"), to: "/admin/staff-leave" } : null };
}

function usePasswords(): Found {
  const { t } = useTranslation();
  const me = useMe();
  const q = useQuery({
    queryKey: ["admin", "requests", "waiting"],
    queryFn: () => get(school.GET("/api/v1/password-requests", { params: { query: { size: 1 } } })),
    enabled: may(me, "MANAGE_LOGINS"),
  });
  if (!q.isEnabled) return { q, thing: null };
  if (!q.data) return { q };
  const n = q.data.total;
  return { q, thing: n ? { key: "passwords", icon: KeyRound, title: t("office.todo.passwords", { n: number(n) }), text: t("office.todo.passwordsText"), to: "/admin/requests" } : null };
}

function useParentRequests(): Found {
  const { t } = useTranslation();
  const me = useMe();
  const q = useQuery({
    queryKey: ["admin", "parent-requests", "waiting"],
    queryFn: () => loadRequests(false, { status: "WAITING", size: 1 }),
    enabled: may(me, "SEE_REQUESTS") && may(me, "ANSWER_REQUESTS") && uses(me, "REQUESTS"),
  });
  if (!q.isEnabled) return { q, thing: null };
  if (!q.data) return { q };
  const n = q.data.waiting;
  return { q, thing: n ? { key: "requests", icon: MessagesSquare, title: t("office.todo.requests", { n: number(n) }), text: t("office.todo.requestsText"), to: "/admin/parent-requests" } : null };
}

function usePtm(): Found {
  const { t } = useTranslation();
  const me = useMe();
  const q = useQuery({
    queryKey: ["admin", "ptm", "overview", false],
    queryFn: () => loadPtm(false),
    enabled: (may(me, "SEE_PTM") || may(me, "SETUP_PTM")) && uses(me, "PTM"),
  });
  if (!q.isEnabled) return { q, thing: null };
  if (!q.data) return { q };
  const next = nextBookings(q.data.today, q.data.ptms);
  return { q, thing: next ? { key: "ptm", icon: Handshake, title: t("office.todo.ptm", { day: day(next.on_date), n: number(next.booked) }), text: t("office.todo.ptmText"), to: "/admin/ptm" } : null };
}

function useCertificates(): Found {
  const { t } = useTranslation();
  const me = useMe();
  const q = useQuery({
    queryKey: ["admin", "certificates", "waiting"],
    queryFn: () => loadCertificates(false, { state: "WAITING", size: 1 }),
    enabled: may(me, "ISSUE_CERTIFICATES") && uses(me, "CERTIFICATES"),
  });
  if (!q.isEnabled) return { q, thing: null };
  if (!q.data) return { q };
  const n = q.data.waiting;
  return { q, thing: n ? { key: "certificates", icon: FileBadge, title: t("office.todo.certificates", { n: number(n) }), text: t("office.todo.certificatesText"), to: "/admin/certificates" } : null };
}

function useFeesLate(): Found {
  const { t } = useTranslation();
  const me = useMe();
  const q = useFeeSummary(may(me, "SEE_FEES") && uses(me, "FEE_RECORDS"));
  if (!q.isEnabled) return { q, thing: null };
  if (q.data === undefined) return { q };
  const n = q.data?.families_late ?? 0;
  return { q, thing: n ? { key: "feesLate", icon: IndianRupee, title: t("office.todo.feesLate", { n: number(n) }), text: t("office.todo.feesLateText"), to: "/admin/fees?late=1" } : null };
}

function useEnquiries(): Found {
  const { t } = useTranslation();
  const me = useMe();
  const q = useNewEnquiries(may(me, "MANAGE_ADMISSIONS") && uses(me, "ENQUIRIES"));
  if (!q.isEnabled) return { q, thing: null };
  if (!q.data) return { q };
  const n = q.data.new;
  return { q, thing: n ? { key: "enquiries", icon: UserRoundPlus, title: t("office.todo.enquiries", { n: number(n) }), text: t("office.todo.enquiriesText"), to: "/admin/admissions?stage=NEW" } : null };
}

/** Sheets of term marks of an exam that is over, not handed in yet: only those this person sees */
function useMarks(): Found {
  const { t } = useTranslation();
  const me = useMe();
  const q = useQuery({
    queryKey: ["admin", "todo", "marks"],
    queryFn: () => get(school.GET("/api/v1/marks-missing")),
    enabled: may(me, "SEE_MARKS") && uses(me, "EXAMS"),
  });
  if (!q.isEnabled) return { q, thing: null };
  if (!q.data) return { q };
  const n = q.data.total;
  if (!n) return { q, thing: null };
  const names = q.data.sheets.map((s) => `${localName({ name: s.exam, name_hi: s.exam_hi })} ${s.class_name}-${s.section_name} ${localName({ name: s.subject, name_hi: s.subject_hi })}`);
  const shown = names.slice(0, 6).join(", ") + (n > 6 ? ` ${t("office.todo.more", { n: number(n - 6) })}` : "");
  return { q, thing: { key: "marks", icon: Award, title: t("office.todo.marks", { n: number(n) }), text: shown, to: "/admin/gradebook" } };
}

/** In the order the cards show. Each is a hook, always called in this order */
const ENTRIES = [useAttendance, useStudentLeave, useStaffLeave, useMarks, usePasswords, useFeesLate, useParentRequests, useCertificates, usePtm, useEnquiries];

/** Whether this person has any entry at all: else the first page shows no "To do today". */
export const hasTodo = (me: ReturnType<typeof useMe>) =>
  (may(me, "SEE_ATTENDANCE") && uses(me, "ATTENDANCE")) ||
  (may(me, "DECIDE_STUDENT_LEAVE") && may(me, "SEE_STUDENT_LEAVE") && uses(me, "ATTENDANCE")) ||
  (may(me, "DECIDE_STAFF_LEAVE") && may(me, "SEE_STAFF_LEAVE") && uses(me, "STAFF_LEAVE")) ||
  (may(me, "SEE_MARKS") && uses(me, "EXAMS")) ||
  may(me, "MANAGE_LOGINS") ||
  (may(me, "SEE_FEES") && uses(me, "FEE_RECORDS")) ||
  (may(me, "SEE_REQUESTS") && may(me, "ANSWER_REQUESTS") && uses(me, "REQUESTS")) ||
  (may(me, "ISSUE_CERTIFICATES") && uses(me, "CERTIFICATES")) ||
  ((may(me, "SEE_PTM") || may(me, "SETUP_PTM")) && uses(me, "PTM")) ||
  (may(me, "MANAGE_ADMISSIONS") && uses(me, "ENQUIRIES"));

export function TodoToday() {
  const { t } = useTranslation();
  const found = ENTRIES.map((use) => use());
  const things = found.flatMap((f) => (f.thing ? [f.thing] : []));
  const failed = found.filter((f) => f.thing === undefined && f.q.isError);
  const loading = found.some((f) => f.thing === undefined && !f.q.isError);
  return (
    <section aria-labelledby="todo" className="grid gap-3">
      <h2 id="todo" className="text-xl font-bold">{t("office.todo.title")}</h2>
      {things.length > 0 && (
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {things.map(({ key, icon: Icon, title, text, to }) => (
            <li key={key} className="flex min-w-0 items-start gap-3 rounded-xl border p-4">
              <Icon className="mt-0.5 size-6 shrink-0 text-primary" aria-hidden />
              <div className="grid min-w-0 flex-1 gap-1">
                <p className="text-lg leading-snug font-semibold break-words">{title}</p>
                <p className="break-words text-muted-foreground">{text}</p>
              </div>
              <Link to={to} className={cn(buttonVariants(), "h-11 shrink-0")}>
                {t("office.todo.open")}<span className="sr-only">: {title}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {loading && !things.length && <Spinner />}
      {failed.length > 0 && <div className="rounded-xl border"><Problem error={failed[0]!.q.error} retry={() => failed.forEach((f) => void f.q.refetch())} /></div>}
      {!loading && !failed.length && !things.length && (
        <p className="flex items-center gap-3 rounded-xl border p-4 font-semibold">
          <CircleCheck className="size-6 shrink-0 text-primary" aria-hidden /> {t("office.todo.nothing")}
        </p>
      )}
    </section>
  );
}
