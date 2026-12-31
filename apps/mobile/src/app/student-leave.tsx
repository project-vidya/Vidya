import { number } from "@vidya/shared";
import { router, useLocalSearchParams } from "expo-router";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { ChildLeaveForm } from "@/ChildLeaveForm";
import { ChildLeaves } from "@/ChildLeaves";
import { may, seesChildLeave, useMe } from "@/session";
import { StudentLeaveAnswer } from "@/StudentLeaveAnswer";
import { useWaitingStudents } from "@/studentLeave";
import { Choice } from "@/ui";
import { WaitingStudents } from "@/WaitingStudents";

/**
 * Leave of students. A family sees that of the own children, with `form` a new request. With `view=staff` it is the list of those who wait
 * for an answer, of one section with `section_id`, and with `id` and `student` one of them.
 */
export default function StudentLeavePage() {
  const { t } = useTranslation();
  const { view, id, student, form, section_id } = useLocalSearchParams<{ view?: string; id?: string; student?: string; form?: string; section_id?: string }>();
  const me = useMe();
  const family = seesChildLeave(me);
  const sees = may(me, "SEE_STUDENT_LEAVE");
  const section = section_id ? Number(section_id) : undefined;
  const waiting = useWaitingStudents(section).data?.pages[0]?.waiting ?? 0;
  if (family && form) return <ChildLeaveForm />;
  if (sees && id && student) return <StudentLeaveAnswer key={id} id={Number(id)} student={Number(student)} />;
  const staff = sees && (!family || view === "staff");
  const top = sees && family && (
    <View style={s.choices} accessibilityRole="radiogroup">
      <Choice text={t(me.roles.includes("PARENT") ? "home.children" : "home.me")} on={!staff} onPress={() => router.setParams({ view: "mine" })} />
      <Choice text={waiting ? `${t("leave.requests")} (${number(waiting)})` : t("leave.requests")} on={staff} onPress={() => router.setParams({ view: "staff" })} />
    </View>
  );
  return staff ? <WaitingStudents top={top} section={section} /> : <ChildLeaves top={top} />;
}

const s = StyleSheet.create({ choices: { flexDirection: "row", flexWrap: "wrap", gap: 10 } });
