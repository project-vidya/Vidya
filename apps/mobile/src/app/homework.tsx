import { byDay, errorText, familyLine, get, givenText, isFamily, localName, startsWithChild, type Schema } from "@vidya/shared";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import Check from "lucide-react-native/icons/check";
import Eye from "lucide-react-native/icons/eye";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { HomeworkPhotos } from "@/HomeworkPhotos";
import { api } from "@/api";
import { Assignment } from "@/Assignment";
import { AssignmentForm } from "@/AssignmentForm";
import { Assignments } from "@/Assignments";
import { c } from "@/colors";
import { Body, codeOf, LastDay, Noted, nextPage, rowsOf, useNotSaved } from "@/homework";
import { icons } from "@/icons";
import { Who } from "@/MonthGrid";
import { may, useAs, useChild, useMe } from "@/session";
import { TopBar } from "@/TopBar";
import { Box, Button, Choice, ErrorLine, Heading, Loading, Picture, Problem, Screen, T, usePull } from "@/ui";

/** Teachers set and check, families look. With `id` it is the page of one, with `form` the one to set or change it. `section`: for this class. */
export default function Homework() {
  const { t } = useTranslation();
  const { id, form, section: asked, view } = useLocalSearchParams<{ id?: string; form?: string; section?: string; view?: string }>();
  /** Opened from a class */
  const section = Number(asked) || undefined;
  const me = useMe();
  const teaches = may(me, "SEE_HOMEWORK");
  const both = teaches && isFamily(me);
  const [as] = useAs();
  const [children, setChildren] = useState(!teaches || startsWithChild(me, view === "family" ? "family" : as, section));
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

const load = (student: number, page: number) => get(api.GET("/api/v1/me/homework", { params: { query: { student, page } } }));
type Mine = Schema["MyHomework"];
type Row = Mine["rows"]["rows"][number];

/** A diary of what the section of a child got, by the day it was given, and what the teachers noted about this child. A parent marks a day as seen, the child says "I've done it". */
function Family({ top }: { top: ReactNode }) {
  const { t } = useTranslation();
  const { students } = useMe();
  const client = useQueryClient();
  const [chosen, setChosen] = useChild();
  const child = students.find((x) => x.id === chosen) ?? students[0];
  const key = ["homework", "mine", child?.id];
  const q = useInfiniteQuery({
    queryKey: key, queryFn: ({ pageParam }) => load(child!.id, pageParam), enabled: !!child, initialPageParam: 1, getNextPageParam: (last: Mine, all: Mine[]) => nextPage(last.rows, all.map((p) => p.rows)),
  });
  const pages = q.data?.pages ?? [];
  const days = byDay(rowsOf(pages.map((p) => p.rows)));
  const seen = new Set(pages.flatMap((p) => p.seen));
  const first = pages[0];
  // The child it was for, who may not be the one on the screen any more
  const mark = useMutation({
    mutationFn: ({ student, day }: { student: number; day: string }) => get(api.PUT("/api/v1/me/homework/seen", { body: { student, day } })),
    onSettled: (_, __, { student }) => void client.invalidateQueries({ queryKey: ["homework", "mine", student] }),
  });
  const done = useMutation({
    mutationFn: ({ id, said }: { id: number; said: boolean; student: number }) => get(api.PUT("/api/v1/me/homework/{id}/done", { params: { path: { id } }, body: { done: said } })),
    onSettled: (_, __, { student }) => void client.invalidateQueries({ queryKey: ["homework", "mine", student] }),
  });
  const notSaved = useNotSaved();
  // Only what went wrong last, and only for this child
  const failed = mark.error ?? done.error;
  const choose = (id?: number) => { mark.reset(); done.reset(); setChosen(id); };
  return (
    <Screen row={<TopBar />} title={t("home.homework")} refreshControl={usePull(q.refetch)}>
      {top}
      {child && <Who child={child} onChoose={choose} />}
      {!child ? <Box><T>{t("home.noChildren")}</T></Box> : q.isPending ? <Loading /> : !q.data ? <Problem error={q.error} retry={() => void q.refetch()} /> : (
        <>
          <ErrorLine error={q.error} />
          {failed && <ErrorLine error={codeOf(failed) === "homework_checked" ? errorText(failed) : notSaved(failed)} />}
          {!days.length ? (
            <View style={s.empty}>
              <Picture of={icons.homework} style={s.big} />
              <T kind="heading" style={s.center}>{t("homework.none")}</T>
              <T color={c.muted} style={s.center}>{t("homework.noneText")}</T>
            </View>
          ) : days.map(({ day, rows }) => (
            <View key={day} style={s.part}>
              <Heading>{givenText(day, first!.today)}</Heading>
              {rows.map((x) => <Item key={x.id} student={child.id} row={x} maySay={!!first?.may_say_done} busy={done.isPending && done.variables.id === x.id} onSay={(said) => { mark.reset(); done.mutate({ id: x.id, said, student: child.id }); }} />)}
              {seen.has(day) ? <T kind="small" color={c.muted}>{t("homework.seenByParent")}</T>
                : first?.may_mark_seen && <Button kind="quiet" icon={Eye} text={t("homework.markSeen")} busy={mark.isPending && mark.variables.day === day} onPress={() => { done.reset(); mark.mutate({ student: child.id, day }); }} />}
            </View>
          ))}
          {q.hasNextPage && <Button kind="quiet" text={t("app.older")} busy={q.isFetchingNextPage} onPress={() => void q.fetchNextPage()} />}
        </>
      )}
    </Screen>
  );
}

function Item({ row: x, student, maySay, busy, onSay }: { row: Row; student: number; maySay: boolean; busy: boolean; onSay: (said: boolean) => void }) {
  const { t } = useTranslation();
  const line = familyLine(x, maySay);
  return (
    <Box>
      <View>
        <T kind="small" color={c.muted}>{localName({ name: x.subject, name_hi: x.subject_hi })}, {t("homework.by", { by: x.by })}</T>
        <T kind="heading">{x.title}</T>
      </View>
      {x.body && <Body key={x.body} text={x.body} fold />}
      <HomeworkPhotos id={x.id} photos={x.photo_ids} student={student} />
      <LastDay on={x.due_on} />
      {line === "checked" && x.status && <Noted check={x.status} remarks={x.remarks} />}
      {line === "said" && <T kind="strong">{t(maySay ? "homework.saidDone" : "homework.childSaidDone")}</T>}
      {line === "said" && maySay && <Button kind="link" text={t("homework.undoDone")} busy={busy} onPress={() => onSay(false)} />}
      {line === "say" && <Button kind="quiet" icon={Check} text={t("homework.sayDone")} busy={busy} onPress={() => onSay(true)} />}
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
