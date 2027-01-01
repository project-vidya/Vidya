import { dayText, get, localName, marksText, partText, subjectExamText, type Card } from "@vidya/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import FileDown from "lucide-react-native/icons/file-down";
import { useLocalSearchParams } from "expo-router";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Linking, StyleSheet, View } from "react-native";
import { api } from "@/api";
import type { ViewOnly } from "@/openAs";
import { server } from "@/server";
import { c } from "@/colors";
import { useChild, useMe } from "@/session";
import { TopBar } from "@/TopBar";
import { Box, Button, Choice, ErrorLine, Heading, Loading, Press, Problem, Rows, Screen, T, usePull } from "@/ui";

type Tab = "card" | "dateSheet" | "tests";

/** For families: the published report cards of a child, the date sheet, and class test results. Never the marks of others. */
export default function ReportCard() {
  const { t } = useTranslation();
  const { students } = useMe();
  const asked = useLocalSearchParams<{ student?: string; tab?: string }>();
  // A message names its child; otherwise the child chosen on home
  const [picked, setPicked] = useChild();
  const [asking, setAsking] = useState<number | undefined>(Number(asked.student) || undefined);
  const chosen = asking ?? picked;
  const setChosen = (id: number) => (setAsking(undefined), setPicked(id));
  const child = students.find((x) => x.id === chosen) ?? students[0];
  const top = students.length > 1 && (
    <View style={s.choices} accessibilityRole="radiogroup">
      {students.map((x) => <Choice key={x.id} text={localName(x)} on={x.id === child?.id} onPress={() => setChosen(x.id)} />)}
    </View>
  );
  if (!child) return <Screen row={<TopBar />} title={t("results.title")}><T>{t("results.none")}</T></Screen>;
  return <Results student={child.id} top={top} initial={asked.tab === "tests" || asked.tab === "dateSheet" ? asked.tab : "card"} />;
}

type Page = { student: number; top: ReactNode; preview?: ViewOnly };

/** The same published results when looking as a family, without a PDF or the usual navigation. */
export function Results({ student, top, preview, initial = "card" }: Page & { initial?: Tab }) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>(initial);
  const tabs = (
    <>
      {top}
      <View style={s.choices} accessibilityRole="tablist">
        {(["card", "dateSheet", "tests"] as const).map((x) => <Choice key={x} text={t(`results.tabs.${x}`)} on={tab === x} onPress={() => setTab(x)} />)}
      </View>
    </>
  );
  const Page = tab === "dateSheet" ? DateSheet : tab === "tests" ? Tests : Cards;
  return <Page key={student} student={student} top={tabs} preview={preview} />;
}

/** Opens the card as a PDF in the phone's browser, by a link that works once for five minutes. */
function PdfButton({ id }: { id: number }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language === "hi" ? "hi" : "en";
  const m = useMutation({
    mutationFn: async () => {
      const { path } = await get(api.POST("/api/v1/me/report-cards/{id}/pdf-link", { params: { path: { id }, query: { lang } } }));
      await Linking.openURL(`${server}${path}`);
    },
  });
  return (
    <>
      <Button kind="quiet" icon={FileDown} text={m.isPending ? t("results.pdfOpening") : t("results.pdf")} busy={m.isPending} onPress={() => m.mutate()} />
      <ErrorLine error={m.error} />
    </>
  );
}

function Cards({ student, top, preview }: Page) {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["results", "cards", student], queryFn: () => get((preview ?? api).GET("/api/v1/me/report-cards", { params: { query: { student } } })) });
  const [open, setOpen] = useState<number>();
  const one = useQuery({
    queryKey: ["results", "card", open],
    enabled: !!open,
    queryFn: () => get((preview ?? api).GET("/api/v1/me/report-cards/{id}", { params: { path: { id: open! } } })),
  });
  const pull = usePull(() => (open ? one.refetch() : q.refetch()));
  if (open) {
    return (
      <Screen row={!preview && <TopBar />} title={t("results.title")} refreshControl={pull}>
        <Button kind="quiet" text={t("app.back")} onPress={() => setOpen(undefined)} />
        {one.isPending ? <Loading /> : !one.data ? <Problem error={one.error} retry={() => void one.refetch()} /> : (
          <>
            <T color={c.muted}>{t(one.data.corrected ? "results.corrected" : "results.published", { day: dayText(one.data.published_at.slice(0, 10)) })}</T>
            <CardView card={one.data.card} />
            {!preview && <PdfButton id={one.data.id} />}
          </>
        )}
      </Screen>
    );
  }
  return (
    <Screen row={!preview && <TopBar />} title={t("results.title")} refreshControl={pull}>
      {top}
      {q.isPending ? <Loading /> : !q.data ? <Problem error={q.error} retry={() => void q.refetch()} /> : q.data.cards.length ? (
        <Rows>
          {q.data.cards.map((x) => {
            const title = x.kind === "YEAR" ? t("results.wholeYear") : localName({ name: x.title, name_hi: x.title_hi });
            return (
              <Press key={x.id} style={s.row} onPress={() => setOpen(x.id)} accessibilityLabel={`${title}, ${x.year}`}>
                <T kind="small" color={c.muted}>{t("results.of", { label: `${x.class_name}-${x.section_name}`, year: x.year })}</T>
                <T kind="strong">{title}</T>
                <T color={c.muted}>{t(x.corrected ? "results.corrected" : "results.published", { day: dayText(x.published_at.slice(0, 10)) })}</T>
              </Press>
            );
          })}
        </Rows>
      ) : (
        <Box>
          <T kind="strong">{t("results.none")}</T>
          <T color={c.muted}>{t("results.noneText")}</T>
        </Box>
      )}
    </Screen>
  );
}

function CardView({ card }: { card: Card }) {
  const { t } = useTranslation();
  const title = card.kind === "YEAR" ? t("results.wholeYear") : localName({ name: card.title, name_hi: card.title_hi });
  const many = card.exams.length > 1;
  return (
    <Box>
      <View>
        <T kind="small" color={c.muted}>{localName({ name: card.school, name_hi: card.school_hi })}</T>
        <T kind="heading">{title}</T>
        <T>{t("results.of", { label: `${card.class_name}-${card.section_name}`, year: card.year })}</T>
        <T kind="strong">{localName({ name: card.student, name_hi: card.student_hi })}</T>
        <T color={c.muted}>{[t("results.admissionNo", { n: card.admission_no }), card.roll_no != null && t("results.roll", { n: card.roll_no })].filter(Boolean).join(" · ")}</T>
      </View>
      <View style={s.table}>
        {card.subjects.map((x, i) => (
          <View key={i} style={s.line}>
            <View style={s.fill}>
              <T kind="strong">{localName({ name: x.subject, name_hi: x.subject_hi })}</T>
              {x.exams.map((e, j) => (
                <T key={j} kind="small" color={c.muted}>
                  {[many && localName(card.exams[j]!), subjectExamText(e), e.parts.length > 1 && e.parts.map((p) => `${p.part} ${partText(p)}`).join(", ")].filter(Boolean).join(" · ")}
                </T>
              ))}
            </View>
            <T kind="strong">{[many && x.percent != null && `${marksText(x.percent)}%`, x.grade].filter(Boolean).join(" · ")}</T>
          </View>
        ))}
      </View>
      <T kind="strong">
        {card.total != null && card.max_total != null && card.percent != null
          ? t("results.total", { marks: marksText(card.total), max: marksText(card.max_total), percent: marksText(card.percent) })
          : card.percent != null ? t("results.yearPercent", { percent: marksText(card.percent) }) : ""}
      </T>
      {card.grade && <T>{t("results.overallGrade", { grade: card.grade })}</T>}
      <T>{t(card.passed ? "results.passed" : "results.notPassed")}</T>
      <T kind="small" color={c.muted}>{t("results.legend")}</T>
      {card.remark && (
        <View>
          <T kind="small" color={c.muted}>{t("results.remark")}</T>
          <T>{card.remark}</T>
        </View>
      )}
    </Box>
  );
}

function DateSheet({ student, top, preview }: Page) {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["results", "dateSheet", student], queryFn: () => get((preview ?? api).GET("/api/v1/me/date-sheet", { params: { query: { student } } })) });
  return (
    <Screen row={!preview && <TopBar />} title={t("results.title")} refreshControl={usePull(q.refetch)}>
      {top}
      {q.isPending ? <Loading /> : !q.data ? <Problem error={q.error} retry={() => void q.refetch()} /> : q.data.exams.length ? q.data.exams.map((e, i) => (
        <View key={i} style={s.part}>
          <Heading>{localName(e)}</Heading>
          <Rows>
            {e.days.map((d, j) => (
              <View key={j} style={s.row}>
                <T kind="strong">{dayText(d.exam_date)}</T>
                <T>{[localName({ name: d.subject, name_hi: d.subject_hi }), d.part].filter(Boolean).join(", ")}</T>
                {d.starts_at && <T color={c.muted}>{d.ends_at ? t("results.time", { from: d.starts_at, to: d.ends_at }) : d.starts_at}</T>}
              </View>
            ))}
          </Rows>
        </View>
      )) : (
        <Box>
          <T kind="strong">{t("results.noDateSheet")}</T>
          <T color={c.muted}>{t("results.noDateSheetText")}</T>
        </Box>
      )}
    </Screen>
  );
}

function Tests({ student, top, preview }: Page) {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["results", "tests", student], queryFn: () => get((preview ?? api).GET("/api/v1/me/class-tests", { params: { query: { student } } })) });
  const subject = (x: { subject: string; subject_hi?: string | null }) => localName({ name: x.subject, name_hi: x.subject_hi });
  return (
    <Screen row={!preview && <TopBar />} title={t("results.title")} refreshControl={usePull(q.refetch)}>
      {top}
      {q.isPending ? <Loading /> : !q.data ? <Problem error={q.error} retry={() => void q.refetch()} /> : (
        <>
          <ErrorLine error={q.error} />
          {q.data.coming.length > 0 && (
            <View style={s.part}>
              <Heading>{t("results.coming")}</Heading>
              <Rows>
                {q.data.coming.map((x, i) => <T key={i} style={s.row}>{t("results.testOn", { subject: subject(x), day: dayText(x.held_on), topic: x.topic, max: marksText(x.max_marks) })}</T>)}
              </Rows>
            </View>
          )}
          <View style={s.part}>
            <Heading>{t("results.results")}</Heading>
            {q.data.results.length ? (
              <Rows>
                {q.data.results.map((x, i) => (
                  <View key={i} style={s.row}>
                    <T kind="small" color={c.muted}>{subject(x)} · {dayText(x.held_on)}</T>
                    <T kind="strong">{x.topic}</T>
                    <T>{x.absent || x.marks == null ? t("results.testAbsent") : t("results.testMark", { marks: marksText(x.marks), max: marksText(x.max_marks) })}</T>
                    {x.average != null && <T color={c.muted}>{t("results.average", { n: marksText(x.average) })}</T>}
                  </View>
                ))}
              </Rows>
            ) : <T>{t("results.noTests")}</T>}
            <T kind="small" color={c.muted}>{t("results.testsNote")}</T>
          </View>
        </>
      )}
    </Screen>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  part: { gap: 12 },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  row: { gap: 2, paddingVertical: 12 },
  table: { gap: 2 },
  line: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: c.line },
});
