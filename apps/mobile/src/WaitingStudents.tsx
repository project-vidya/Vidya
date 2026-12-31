import { localName, type Schema } from "@vidya/shared";
import { router } from "expo-router";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { c } from "./colors";
import { rowsOf } from "./homework";
import { icons } from "./icons";
import { LeaveDays, useWaitingStudents } from "./studentLeave";
import { TopBar } from "./TopBar";
import { Button, ErrorLine, Loading, Picture, Press, Problem, Rows, Screen, T, usePull } from "./ui";

/** Requests for students that nobody has answered yet. What was answered stands in the school panel. */
export function WaitingStudents({ top, section }: { top: ReactNode; section?: number }) {
  const { t } = useTranslation();
  const q = useWaitingStudents(section);
  const rows = rowsOf(q.data?.pages);
  return (
    <Screen row={<TopBar />} title={t("studentLeave.title")} refreshControl={usePull(q.refetch)}>
      {top}
      {q.isPending ? <Loading /> : !q.data ? <Problem error={q.error} retry={() => void q.refetch()} /> : (
        <>
          <ErrorLine error={q.error} />
          {rows.length > 0 ? <Rows>{rows.map((l) => <Line key={l.id} l={l} />)}</Rows> : (
            <View style={s.empty}>
              <Picture of={icons.leave} style={s.big} />
              <T kind="heading" style={s.center}>{t("leavePanel.noneWaiting")}</T>
              <T color={c.muted} style={s.center}>{t("studentLeave.inPanel")}</T>
            </View>
          )}
          {q.hasNextPage && <Button kind="quiet" text={t("app.older")} busy={q.isFetchingNextPage} onPress={() => void q.fetchNextPage()} />}
        </>
      )}
    </Screen>
  );
}

const Line = ({ l }: { l: Schema["StudentLeaveRow"] }) => {
  const { t } = useTranslation();
  return (
    <Press onPress={() => router.push({ pathname: "/student-leave", params: { view: "staff", id: l.id, student: l.student_id } })} style={s.row}>
      <View style={s.fill}>
        <T kind="heading">{localName(l)}</T>
        <T color={c.muted}>{t("attendance.of", { label: `${l.class_name}-${l.section_name}` })}</T>
        <LeaveDays leave={l} />
      </View>
      <ChevronRight size={20} color={c.muted} />
    </Press>
  );
};

const s = StyleSheet.create({
  fill: { flex: 1 },
  center: { textAlign: "center" },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 68, paddingHorizontal: 20, paddingVertical: 12 },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", gap: 14, padding: 20 },
  big: { width: 96, height: 96 },
});
