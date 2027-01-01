import { get, localName, type Schema } from "@vidya/shared";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { api } from "@/api";
import { c } from "@/colors";
import { useChild } from "@/session";
import { TopBar } from "@/TopBar";
import { Box, Choice, ErrorLine, Loading, Problem, Screen, T, usePull } from "@/ui";

// The syllabus of my child's class, or of my own as a student: the chapters of each subject for each exam, only the subjects taken.
// The school keeps it on the panel. Plan and rules: docs/SYLLABUS.md

type Child = Schema["ChildSyllabus"];

const chapterName = (x: { title: string; title_hi?: string | null }) => localName({ name: x.title, name_hi: x.title_hi });

export default function SyllabusPage() {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["syllabus"], queryFn: () => get(api.GET("/api/v1/me/syllabus")) });
  const [picked, setPicked] = useChild();
  const d = q.data;
  const child = d?.find((x) => x.id === picked) ?? d?.[0];
  return (
    <Screen row={<TopBar />} title={t("syllabus.title")} refreshControl={usePull(q.refetch)}>
      {q.isPending ? <Loading /> : !d ? <Problem error={q.error} retry={() => void q.refetch()} /> : (
        <>
          <ErrorLine error={q.error} />
          {d.length > 1 && (
            <View style={s.choices} accessibilityRole="radiogroup">
              {d.map((x) => <Choice key={x.id} text={localName(x)} on={x.id === child?.id} onPress={() => setPicked(x.id)} />)}
            </View>
          )}
          {child ? <OfChild key={child.id} child={child} /> : <Box><T>{t("syllabus.nothing")}</T></Box>}
        </>
      )}
    </Screen>
  );
}

function OfChild({ child }: { child: Child }) {
  const { t } = useTranslation();
  const lists = child.exams.length ? child.exams.map((e) => ({ id: e.id as number | null, name: localName(e) })) : [];
  // The whole year shows too where something is written for it
  const forYear = child.subjects.some((x) => x.lists.some((l) => l.exam_id == null));
  const all = forYear || !lists.length ? [{ id: null, name: t("syllabus.wholeYear") }, ...lists] : lists;
  const [exam, setExam] = useState<number | null>(all[0]?.id ?? null);
  const filled = child.subjects.some((x) => x.lists.length > 0);
  return (
    <View style={s.part}>
      <T color={c.muted}>{child.class_name} · {child.year}</T>
      {!filled ? <Box><T>{t("syllabus.nothing")}</T></Box> : (
        <>
          {all.length > 1 && (
            <View style={s.choices} accessibilityRole="tablist">
              {all.map((x) => <Choice key={x.id ?? "year"} text={x.name} on={x.id === exam} onPress={() => setExam(x.id)} />)}
            </View>
          )}
          {child.subjects.map((x) => {
            const chapters = x.lists.find((l) => (l.exam_id ?? null) === exam)?.chapters ?? [];
            return (
              <Box key={x.subject_id}>
                <T kind="strong">{localName(x)}</T>
                {chapters.length ? chapters.map((ch) => <T key={ch.position}>{ch.position}. {chapterName(ch)}</T>) : <T color={c.muted}>{t("syllabus.none")}</T>}
              </Box>
            );
          })}
        </>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  part: { gap: 12 },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});
