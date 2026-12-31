import { allChecks, dueText, get, localName, number, type Schema } from "@vidya/shared";
import { useInfiniteQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import Plus from "lucide-react-native/icons/plus";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, StyleSheet, View } from "react-native";
import { api } from "./api";
import { useToday } from "./attendance";
import { c } from "./colors";
import { nextPage, rowsOf, usePlaces } from "./homework";
import { icons } from "./icons";
import { CheckSign } from "./marks";
import { TopBar } from "./TopBar";
import { Button, Choice, ErrorLine, Loading, Picture, Press, Problem, Rows, Screen, T, usePull } from "./ui";

type Row = Schema["HomeworkRow"];
/** More sections than this stand in one line that can be pushed: the office has all of them */
const MANY = 8;

const load = (page: number, section?: number) => get(api.GET("/api/v1/homework", { params: { query: { section, page } } }));
const useList = (section?: number) =>
  useInfiniteQuery({ queryKey: ["homework", "list", section], queryFn: ({ pageParam }) => load(pageParam, section), initialPageParam: 1, getNextPageParam: nextPage });

/** What was given in the own sections, the newest first, with "Give homework" on top. */
export function Assignments({ top, start }: { top: ReactNode; /** The section to begin with */ start?: number }) {
  const { t } = useTranslation();
  const [section, setSection] = useState(start);
  const places = usePlaces();
  const all = useList();
  const q = useList(section);
  const rows = rowsOf(q.data?.pages);
  // Where somebody may set work, and what they only see. No other list says both
  const sections = [...new Map([...(places.data?.sections ?? []), ...rowsOf(all.data?.pages)].map((x) => [x.section_id, `${x.class_name}-${x.section_name}`]))];
  const mayFirst = !!places.data?.sections.length;
  // "Give homework" on top, for the class that is open when there is one
  const mayHere = section ? !!places.data?.sections.some((x) => x.section_id === section) : mayFirst;
  const choices = [
    <Choice key="all" text={t("app.all")} on={!section} onPress={() => setSection(undefined)} />,
    ...sections.map(([id, label]) => <Choice key={id} text={label} on={id === section} onPress={() => setSection(id)} />),
  ];
  return (
    <Screen row={<TopBar />} title={t("home.homework")} refreshControl={usePull(() => Promise.all([q.refetch(), places.isEnabled && places.refetch()]))}>
      {top}
      {mayHere && <Button icon={Plus} text={t("homework.new")} onPress={() => router.push({ pathname: "/homework", params: { form: "new", section } })} />}
      {sections.length > MANY ? <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.wide} contentContainerStyle={s.line} accessibilityRole="radiogroup">{choices}</ScrollView>
        : sections.length > 1 && <View style={s.choices} accessibilityRole="radiogroup">{choices}</View>}
      {q.isPending ? <Loading /> : !q.data ? <Problem error={q.error} retry={() => void q.refetch()} /> : (
        <>
          <ErrorLine error={q.error ?? places.error} />
          {rows.length > 0 ? <Rows>{rows.map((x) => <Line key={x.id} row={x} />)}</Rows> : (
            <View style={s.empty}>
              <Picture of={icons.homework} style={s.big} />
              <T kind="heading" style={s.center}>{t("homework.none")}</T>
              <T color={c.muted} style={s.center}>{t(places.data && !mayFirst ? "homework.noPlace" : "homework.noneSet")}</T>
            </View>
          )}
          {q.hasNextPage && <Button kind="quiet" text={t("app.older")} busy={q.isFetchingNextPage} onPress={() => void q.fetchNextPage()} />}
        </>
      )}
    </Screen>
  );
}

function Line({ row: x }: { row: Row }) {
  const { t } = useTranslation();
  const today = useToday();
  return (
    <Press onPress={() => router.push({ pathname: "/homework", params: { id: x.id } })} style={s.row}>
      <T kind="heading" style={s.label}>{x.class_name}-{x.section_name}</T>
      <View style={s.fill}>
        <T kind="strong" numberOfLines={2}>{x.title}</T>
        <T kind="small" color={c.muted}>{localName({ name: x.subject, name_hi: x.subject_hi })}, {x.by}</T>
        <T kind="small">{t("homework.due", { day: dueText(x.due_on, today) })}</T>
        <Counts row={x} />
      </View>
      <ChevronRight size={20} color={c.muted} />
    </Press>
  );
}

/** How many children have which check */
export function Counts({ row: x, words }: { row: Row; words?: boolean }) {
  const { t } = useTranslation();
  const n = { CHECKED: x.checked, REDO: x.redo, NOT_DONE: x.not_done, NONE: x.without };
  return (
    <View style={s.counts}>
      {[...allChecks, null].filter((check) => n[check ?? "NONE"] > 0).map((check) => (
        <View key={check} style={s.count} accessible accessibilityLabel={`${t(`homework.check.${check ?? "NONE"}`)}: ${number(n[check ?? "NONE"])}`}>
          <CheckSign check={check} size={22} />
          <T kind="small" style={s.strong}>{words && `${t(`homework.check.${check ?? "NONE"}`)}: `}{number(n[check ?? "NONE"])}</T>
        </View>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  center: { textAlign: "center" },
  strong: { fontWeight: "600" },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  // To the edges of the page
  wide: { marginHorizontal: -20, flexGrow: 0 },
  line: { gap: 10, paddingHorizontal: 20 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 68, paddingHorizontal: 18, paddingVertical: 12 },
  label: { minWidth: 56 },
  counts: { flexDirection: "row", flexWrap: "wrap", columnGap: 16, rowGap: 6, marginTop: 6 },
  count: { flexDirection: "row", alignItems: "center", gap: 7 },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", gap: 14, padding: 20 },
  big: { width: 96, height: 96 },
});
