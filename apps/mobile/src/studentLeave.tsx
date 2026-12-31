import { get, leaveDates, number, weekdayText, type Schema } from "@vidya/shared";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { api } from "./api";
import { codeOf, nextPage } from "./homework";
import { useLeaveError } from "./leave";
import { may, useMe } from "./session";
import { T } from "./ui";

// What the pages for leave of students share. All their queries begin with "studentLeave"

// Never old when a page opens, as with staff leave
export const useChildLeaves = () => useQuery({ queryKey: ["studentLeave", "mine"], queryFn: () => get(api.GET("/api/v1/me/student-leaves")), staleTime: 0 });

const loadWaiting = (section_id: number | undefined, page: number) => get(api.GET("/api/v1/student-leaves", { params: { query: { status: "PENDING", section_id, page } } }));
/** What nobody has answered yet, of one section or of all that this person may see. */
export function useWaitingStudents(section?: number) {
  const enabled = may(useMe(), "SEE_STUDENT_LEAVE");
  return useInfiniteQuery({ queryKey: ["studentLeave", "waiting", section], queryFn: ({ pageParam }) => loadWaiting(section, pageParam), enabled, initialPageParam: 1, getNextPageParam: nextPage, staleTime: 0 });
}

/** As `useLeaveError`, with other words where those for the staff do not fit a child. */
export function useStudentLeaveError() {
  const { t } = useTranslation();
  const says = useLeaveError();
  return (e: unknown) => {
    const code = codeOf(e);
    return code === "not_yourself" ? t("studentLeave.ownChild") : code === "leave_note_needed" ? t("studentLeave.noteNeeded") : says(e);
  };
}

/** From when to when, and how many days of school that is */
export function LeaveDays({ leave: l }: { leave: Pick<Schema["FamilyLeave"], "from_date" | "to_date" | "days"> }) {
  const { t } = useTranslation();
  return (
    <View>
      <T kind="strong">{leaveDates(l)}</T>
      <T>{[l.from_date === l.to_date && weekdayText(l.from_date), t("studentLeave.schoolDays", { n: number(l.days) })].filter(Boolean).join(", ")}</T>
    </View>
  );
}
