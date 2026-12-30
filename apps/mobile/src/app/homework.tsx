import { byDue, get, localName, type Schema } from "@vidya/shared";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { api } from "@/api";
import { Assignment } from "@/Assignment";
import { AssignmentForm } from "@/AssignmentForm";
import { Assignments } from "@/Assignments";
import { useToday } from "@/attendance";
import { c } from "@/colors";
import { Body, LastDay, Noted, nextPage, rowsOf } from "@/homework";
import { icons } from "@/icons";
import { Who } from "@/MonthGrid";
import { may, useMe } from "@/session";
import { TopBar } from "@/TopBar";
import { Box, Button, Choice, ErrorLine, Heading, Loading, Picture, Problem, Screen, T, usePull } from "@/ui";

/** Teachers set and check, families look. With `id` it is the page of one, with `form` the one to set or change it. `section`: for this class. */
export default function Homework() {
  const { t } = useTranslation();
  const { id, form, section: asked } = useLocalSearchParams<{ id?: string; form?: string; section?: string }>();
  /** Opened from a class */
  const section = Number(asked) || undefined;
  const me = useMe();
  const teaches = may(me, "SEE_HOMEWORK");
  const both = teaches && me.roles.some((r) => r === "PARENT" || r === "STUDENT");
  const [children, setChildren] = useState(!teaches);
  if (teaches && form) return <AssignmentForm id={id ? Number(id) : undefined} section={section} />;
  if (teaches && id) return <Assignment key={id} id={Number(id)} />;
  const top = both && (
    <View style={s.choices} accessibilityRole="radiogroup">
      <Choice text={t("attendance.myClasses")} on={!children} onPress={() => setChildren(false)} />
      <Choice text={t("home.children")} on={children} onPress={() => setChildren(true)} />
    </View>
  );
  return children || !teaches ? <Family top={top} /> : <Assignments top={top} start={section} />;
}

const load = async (student: number, page: number) => (await get(api.GET("/api/v1/me/homework", { params: { query: { student, page } } }))).rows;

/** What the section of a child has to do, and what the teachers have noted about this child. */
function Family({ top }: { top: ReactNode }) {
  const { t } = useTranslation();
  const { students } = useMe();
  const today = useToday();
  const [chosen, setChosen] = useState<number>();
  const child = students.find((x) => x.id === chosen) ?? students[0];
  const q = useInfiniteQuery({
    queryKey: ["homework", "mine", child?.id], queryFn: ({ pageParam }) => load(child!.id, pageParam), enabled: !!child, initialPageParam: 1, getNextPageParam: nextPage,
  });
  const { hasNextPage, isFetching, isError, fetchNextPage } = q;
  const { open, earlier } = byDue(rowsOf(q.data?.pages), today);
  // The latest last day comes first. With very much to do, the nearest ones are on a later page
  const more = hasNextPage && !earlier.length && !isError;
  useEffect(() => { if (more && !isFetching) void fetchNextPage(); }, [more, isFetching, fetchNextPage]);
  return (
    <Screen row={<TopBar />} title={t("home.homework")} refreshControl={usePull(q.refetch)}>
      {top}
      {child && <Who child={child} onChoose={setChosen} />}
      {!child ? <Box><T>{t("home.noChildren")}</T></Box> : q.isPending || more ? <Loading /> : !q.data ? <Problem error={q.error} retry={() => void q.refetch()} /> : (
        <>
          <ErrorLine error={q.error} />
          {!open.length && !earlier.length ? (
            <View style={s.empty}>
              <Picture of={icons.homework} style={s.big} />
              <T kind="heading" style={s.center}>{t("homework.none")}</T>
              <T color={c.muted} style={s.center}>{t("homework.noneText")}</T>
            </View>
          ) : (
            <>
              <View style={s.part}>
                <Heading>{t("homework.open")}</Heading>
                {open.length ? open.map((x) => <Item key={x.id} row={x} />) : <T>{t("homework.noneOpen")}</T>}
              </View>
              {earlier.length > 0 && (
                <View style={s.part}>
                  <Heading>{t("homework.earlier")}</Heading>
                  {earlier.map((x) => <Item key={x.id} row={x} />)}
                </View>
              )}
            </>
          )}
          {hasNextPage && <Button kind="quiet" text={t("app.older")} busy={q.isFetchingNextPage} onPress={() => void fetchNextPage()} />}
        </>
      )}
    </Screen>
  );
}

function Item({ row: x }: { row: Schema["MyHomework"]["rows"]["rows"][number] }) {
  const { t } = useTranslation();
  return (
    <Box>
      <View>
        <T kind="small" color={c.muted}>{localName({ name: x.subject, name_hi: x.subject_hi })}, {t("homework.by", { by: x.by })}</T>
        <T kind="heading">{x.title}</T>
      </View>
      {x.body && <Body key={x.body} text={x.body} fold />}
      <LastDay on={x.due_on} />
      {x.status && <Noted check={x.status} remarks={x.remarks} />}
    </Box>
  );
}

const s = StyleSheet.create({
  center: { textAlign: "center" },
  part: { gap: 14 },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", gap: 14, padding: 20 },
  big: { width: 96, height: 96 },
});
