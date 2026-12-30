import { errorText, get, isLost, leaveDates, localName, number, weekdayText, type LeaveStatus, type Schema } from "@vidya/shared";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import Check from "lucide-react-native/icons/check";
import Hourglass from "lucide-react-native/icons/hourglass";
import X from "lucide-react-native/icons/x";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { api } from "./api";
import { c } from "./colors";
import { codeOf, nextPage } from "./homework";
import { seesStaffLeave, useMe } from "./session";
import { T } from "./ui";

// What the pages for staff leave share. All their queries begin with "leave"

type Leave = Schema["LeaveShown"];

export const loadMine = () => get(api.GET("/api/v1/me/leaves"));
// Never old when a page opens: somebody comes here because a message says that there is an answer or a request
export const useMine = () => useQuery({ queryKey: ["leave", "mine"], queryFn: loadMine, staleTime: 0 });

const loadWaiting = (page: number) => get(api.GET("/api/v1/staff-leaves", { params: { query: { status: "PENDING", page } } }));
/** What nobody has answered yet, of everybody. Only for who may see it. */
export function useWaiting() {
  const enabled = seesStaffLeave(useMe());
  return useInfiniteQuery({ queryKey: ["leave", "waiting"], queryFn: ({ pageParam }) => loadWaiting(pageParam), enabled, initialPageParam: 1, getNextPageParam: nextPage, staleTime: 0 });
}

/** What went wrong, or that nobody knows: asking and answering twice does no harm, the server knows the first one. */
export function useLeaveError() {
  const { t } = useTranslation();
  return (e: unknown) => {
    const code = codeOf(e);
    return !e ? null : code === "offline" ? t("leave.offline") : isLost(e) ? t("homework.lost") : errorText(e);
  };
}

const signs = { PENDING: Hourglass, APPROVED: Check, REFUSED: X, CANCELLED: null } as const;
/** Approved is black, waiting dashed, refused has a thick edge. The word always stands beside it. */
export function Status({ status }: { status: LeaveStatus }) {
  const { t } = useTranslation();
  const Icon = signs[status];
  const color = status === "APPROVED" ? c.white : status === "CANCELLED" ? c.muted : c.ink;
  return (
    <View style={[s.status, s[status]]}>
      {Icon && <Icon size={16} strokeWidth={2.8} color={color} />}
      <T kind="small" color={color} style={s.word}>{t(`leave.status.${status}`)}</T>
    </View>
  );
}

/** From when to when, how many days it takes, and which kind of leave */
export function What({ leave: l }: { leave: Leave }) {
  const { t } = useTranslation();
  const kind = localName({ name: l.type_name, name_hi: l.type_name_hi });
  return (
    <View>
      <T kind="strong">{leaveDates(l)}</T>
      <T>{[l.half ? t(`leave.half.${l.half}`) : l.from_date === l.to_date && weekdayText(l.from_date), t("leave.days", { n: number(l.days) })].filter(Boolean).join(", ")}</T>
      <T kind="small" color={c.muted}>{l.is_paid ? kind : `${kind} (${t("leave.unpaid")})`}</T>
    </View>
  );
}

const s = StyleSheet.create({
  status: { alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 6, borderRadius: 16, borderCurve: "continuous", paddingHorizontal: 12, paddingVertical: 4, borderWidth: 1.5, borderColor: c.field, backgroundColor: c.white },
  PENDING: { borderStyle: "dashed", borderColor: c.ink },
  APPROVED: { backgroundColor: c.ink, borderColor: c.ink },
  REFUSED: { borderWidth: 2.5, borderColor: c.ink },
  CANCELLED: {},
  word: { fontWeight: "600", flexShrink: 1 },
});
