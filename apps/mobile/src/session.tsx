import { Failure, get, type Use } from "@vidya/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, use, useEffect, useSyncExternalStore, type ReactNode } from "react";
import { forgetAlerts } from "./alerts";
import { api, login, stored, type Me } from "./api";
import { begin, forgetClass, isAway, keptMe } from "./attendance";
import { endTrip, stopSending } from "./trip";
import { Loading, Problem } from "./ui";

/** `null`: nobody is logged in. */
const SessionContext = createContext<Me | null>(null);
export const useSession = () => use(SessionContext);
export function useMe(): Me {
  const me = useSession();
  if (!me) throw new Error("useMe outside of a login");
  return me;
}

/** Whether this person has the right, for the whole school or only for the own classes. */
export const may = (me: Me, permission: Me["rights"][number]["permission"]) => me.rights.some((r) => r.permission === permission);

/** Whether the school has this part of the app now. */
export const uses = (me: Me, module: Me["modules"][number]) => me.modules.includes(module);

/** A student logs in with a code from the school and has no password to change. */
export const hasPassword = (me: Me) => me.roles.some((r) => r !== "STUDENT");

/** One of the roles is work here. The server leaves them out when somebody has left. */
export const worksHere = (me: Me) => me.roles.some((r) => r !== "PARENT" && r !== "STUDENT");

/** Everybody who works here sees the own attendance, and no other. */
export const seesMyDays = (me: Me) => uses(me, "STAFF_ATTENDANCE") && worksHere(me);

/** Everybody who works here asks for leave. */
export const seesMyLeave = (me: Me) => uses(me, "STAFF_LEAVE") && worksHere(me);

/** The requests of all the others. Who answers them, the server says for each one. */
export const seesStaffLeave = (me: Me) => seesMyLeave(me) && may(me, "SEE_STAFF_LEAVE");
/** Everybody who works here sees the own payslips. The page also opens from a message while the part is off, then with those from before. */
export const seesPayslips = (me: Me) => uses(me, "PAYROLL") && worksHere(me);

/** For those who drive a bus and for parents. The server shows students no bus. */
export const seesBus = (me: Me) => uses(me, "BUSES") && me.roles.some((r) => r === "DRIVER" || r === "PARENT");

/** For those who mark classes the phone keeps what they need without internet. */
export const marksClasses = (me: Me) => may(me, "MARK_ATTENDANCE") && uses(me, "ATTENDANCE");

/** Whoever sees classes, and families. */
export const seesAttendance = (me: Me) => uses(me, "ATTENDANCE") && (may(me, "SEE_ATTENDANCE") || me.roles.some((r) => r === "PARENT" || r === "STUDENT"));

/** Families ask for leave of a child and see what became of it. */
export const seesChildLeave = (me: Me) => uses(me, "ATTENDANCE") && me.roles.some((r) => r === "PARENT" || r === "STUDENT");
/** The requests for leave of students. Who answers them, the server says for each one. */
export const seesStudentRequests = (me: Me) => uses(me, "ATTENDANCE") && may(me, "SEE_STUDENT_LEAVE");
export const seesStudentLeave = (me: Me) => seesChildLeave(me) || seesStudentRequests(me);

/** Parents write to the school and read its answers. */
export const seesOwnRequests = (me: Me) => me.roles.includes("PARENT") && uses(me, "REQUESTS");
/** The requests of all parents, for the office. */
export const seesParentRequests = (me: Me) => may(me, "SEE_REQUESTS") && uses(me, "REQUESTS");
export const seesRequests = (me: Me) => seesOwnRequests(me) || seesParentRequests(me);
/** Parents ask for certificates of their children. */
export const seesCertificates = (me: Me) => me.roles.includes("PARENT") && uses(me, "CERTIFICATES");

/** Parents see the PTMs of their children and book a time. */
export const seesPtm = (me: Me) => me.roles.includes("PARENT") && uses(me, "PTM");
/** Everybody of the school, as the calendar. Which events each sees, the server decides. */
export const seesEvents = (me: Me) => uses(me, "EVENTS");

/** Class teachers, and the office, set one up from the page of a class. */
export const setsPtm = (me: Me) => uses(me, "PTM") && may(me, "SETUP_PTM");

/** Families read the syllabus of the class, only the subjects taken. */
export const seesSyllabus = (me: Me) => uses(me, "STUDY") && me.roles.some((r) => r === "PARENT" || r === "STUDENT");

/** Families see the week of the class, teachers their own lessons. */
export const seesTimetable = (me: Me) => uses(me, "TIMETABLE") && me.roles.some((r) => r === "PARENT" || r === "STUDENT" || r === "TEACHER");

/** The week of any class, opened from the class. */
export const seesAnyWeek = (me: Me) => uses(me, "TIMETABLE") && may(me, "SEE_TIMETABLE");

/** Families see the assignments of the class, teachers those of the own sections. */
export const seesHomework = (me: Me) => uses(me, "ASSIGNMENTS") && (may(me, "SEE_HOMEWORK") || me.roles.some((r) => r === "PARENT" || r === "STUDENT"));

/** Report cards, the date sheet and class test results of the own children, or of oneself as a student. */
export const seesResults = (me: Me) => uses(me, "EXAMS") && me.roles.some((r) => r === "PARENT" || r === "STUDENT");
/** Library loans of oneself or a linked child. */
export const seesLibrary = (me: Me) => uses(me, "LIBRARY") && me.roles.some((r) => r === "PARENT" || r === "STUDENT");
/** A parent sees the fees of the own children. A student's own login never does. */
export const seesFees = (me: Me) => uses(me, "FEE_RECORDS") && me.roles.includes("PARENT");
/** Who takes payments and reminds parents */
export const seesFeeDesk = (me: Me) => uses(me, "FEE_RECORDS") && may(me, "COLLECT_FEES");

// ---- What somebody has chosen on home. Every page follows it until logout, and the next person starts fresh

type Chosen = { child?: number; use?: Use };
let chosen: Chosen = {};
const listeners = new Set<() => void>();
const subscribe = (f: () => void) => (listeners.add(f), () => void listeners.delete(f));
function choose(next: Chosen) {
  chosen = { ...chosen, ...next };
  for (const f of listeners) f();
}
const forgetChosen = () => ((chosen = {}), listeners.forEach((f) => f()));

/** The child a family looks at: the switch on home, and every page of a child follows it. Empty: the first one. */
export function useChild(): [number | undefined, (id?: number) => void] {
  return [useSyncExternalStore(subscribe, () => chosen.child), (child) => choose({ child })];
}

/** How somebody who is both staff and family uses the app now: "Use the app as". */
export function useAs(): [Use | undefined, (use: Use) => void] {
  return [useSyncExternalStore(subscribe, () => chosen.use), (use) => choose({ use })];
}

/** Opened from what the phone kept, because there was no internet. It asks again until the server has answered. */
type Session = Me & { kept?: true };

async function load(): Promise<Session | null> {
  if (!(await login.ready())) {
    // The school may have ended this login while the app was closed, and `onEnd` did not hear of it
    await forgetAlerts().catch(() => undefined);
    await forgetClass().catch(() => undefined);
    return null;
  }
  const { ended } = login;
  const me = await get(api.GET("/api/v1/me"));
  // Logged out while the answer was on its way. If somebody else is in by now, this was not about them
  if (ended !== login.ended && login.token) throw new Failure("signed_out");
  if (!login.token) return null;
  // Without a store the app works, only not without internet
  await begin(me, marksClasses(me)).catch(() => undefined);
  return me;
}

/** Whoever marks classes can open the app without internet, as long as the login was not ended. */
async function loadKept(): Promise<Session | null> {
  const me = (await stored.load()) ? await keptMe().catch(() => null) : null;
  if (me) await begin(me, true).catch(() => undefined);
  return me && { ...me, kept: true };
}

/** `open`: somebody is on the screen already, and stays there without internet. */
export async function startSession(open: boolean): Promise<Session | null> {
  try {
    return await load();
  } catch (e) {
    const kept = isAway(e) && !open ? await loadKept() : null;
    if (kept) return kept;
    throw e;
  }
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const q = useQuery({
    queryKey: ["me"],
    queryFn: () => startSession(!!client.getQueryData(["me"])),
    staleTime: (q) => (q.state.data?.kept ? 0 : 30_000),
    refetchInterval: (q) => (q.state.data?.kept ? 30_000 : false),
  });
  useEffect(() => {
    login.onEnd = () => {
      // Nothing of the last person stays in memory for the next one
      client.removeQueries({ predicate: (q) => q.queryKey[0] !== "me" });
      client.setQueryData(["me"], null);
      forgetChosen();
      void forgetAlerts().catch(() => undefined);
      void forgetClass().catch(() => undefined);
      void stopSending();
    };
  }, [client]);
  if (q.data !== undefined) return <SessionContext value={q.data}>{children}</SessionContext>;
  return q.isError ? <Problem error={q.error} retry={() => void q.refetch()} /> : <Loading />;
}

export async function logout() {
  await endTrip().catch(() => undefined);
  const refresh_token = await stored.load();
  // Without internet the phone still forgets the login
  await api.POST("/api/v1/auth/logout", { body: { refresh_token } }).catch(() => undefined);
  await login.end();
}
