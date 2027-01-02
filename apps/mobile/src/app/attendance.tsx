import { useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { sendWaiting, useDay, usePrepare, useToday } from "@/attendance";
import { Classes } from "@/AttendanceClasses";
import { Month } from "@/Month";
import { Section } from "@/Section";
import { marksClasses, may, useMe } from "@/session";
import { TopBar } from "@/TopBar";
import { Notes } from "@/Unsent";
import { Choice, Loading, Screen } from "@/ui";

/** Class teachers mark their section, the office looks at all of them, families see a month. With `section` it is the page of one section. */
export default function Attendance() {
  const { section, on } = useLocalSearchParams<{ section?: string; on?: string }>();
  const me = useMe();
  const classes = may(me, "SEE_ATTENDANCE");
  const family = me.roles.some((r) => r === "PARENT" || r === "STUDENT");
  if (section && classes) return <Section key={`${section} ${on}`} id={Number(section)} start={on} />;
  // Somebody who was class teacher until now may still have something here that was not taken
  return classes ? <School family={family} /> : <Month top={<Notes />} />;
}

function School({ family }: { family: boolean }) {
  const { t } = useTranslation();
  const me = useMe();
  const [chosen, setChosen] = useState<"classes" | "children">();
  const day = useDay(useToday());
  usePrepare(marksClasses(me));
  useEffect(() => void sendWaiting(), []);
  const sections = day.data?.sections;
  if (day.isPending) return <Screen row={<TopBar />} title={t("home.attendance")}><Loading /></Screen>;
  // A teacher without a class most likely comes for the own children
  const view = !family ? "classes" : (chosen ?? (sections?.length === 0 ? "children" : "classes"));
  const top = (leave: (go: () => void) => void) => family && (
    <View style={s.choices} accessibilityRole="radiogroup">
      {(["classes", "children"] as const).map((x) => (
        <Choice key={x} text={t(x === "children" ? "home.children" : sections?.length === 1 ? "attendance.myClass" : "attendance.myClasses")} on={view === x} onPress={() => { if (view !== x) leave(() => setChosen(x)); }} />
      ))}
    </View>
  );
  const now = top((go) => go());
  if (view === "children") return <Month top={<>{now}<Notes /></>} />;
  // One section: open it at once
  return sections?.length === 1 ? <Section key={sections[0]!.section_id} id={sections[0]!.section_id} top={top} /> : <Classes top={now} />;
}

const s = StyleSheet.create({ choices: { flexDirection: "row", flexWrap: "wrap", gap: 10 } });
