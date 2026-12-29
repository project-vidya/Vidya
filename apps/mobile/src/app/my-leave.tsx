import { number } from "@vidya/shared";
import { router, useLocalSearchParams } from "expo-router";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useWaiting } from "@/leave";
import { LeaveAnswer } from "@/LeaveAnswer";
import { LeaveForm } from "@/LeaveForm";
import { MyLeave } from "@/MyLeave";
import { seesStaffLeave, useMe } from "@/session";
import { Choice } from "@/ui";
import { WaitingLeave } from "@/WaitingLeave";

/** Everybody who works here asks for leave. With `view=staff` it is the list of those who wait for an answer, with `id` one of them, with `form` a new request. */
export default function LeavePage() {
  const { t } = useTranslation();
  const { view, id, form } = useLocalSearchParams<{ view?: string; id?: string; form?: string }>();
  const sees = seesStaffLeave(useMe());
  const waiting = useWaiting().data?.pages[0]?.total ?? 0;
  if (form) return <LeaveForm />;
  if (sees && id) return <LeaveAnswer key={id} id={Number(id)} />;
  const staff = sees && view === "staff";
  const top = sees && (
    <View style={s.choices} accessibilityRole="radiogroup">
      <Choice text={t("home.myLeave")} on={!staff} onPress={() => router.setParams({ view: "mine" })} />
      <Choice text={waiting ? `${t("nav.staffLeave")} (${number(waiting)})` : t("nav.staffLeave")} on={staff} onPress={() => router.setParams({ view: "staff" })} />
    </View>
  );
  return staff ? <WaitingLeave top={top} /> : <MyLeave top={top} />;
}

const s = StyleSheet.create({ choices: { flexDirection: "row", flexWrap: "wrap", gap: 10 } });
