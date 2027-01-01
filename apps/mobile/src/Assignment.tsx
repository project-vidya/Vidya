import { allChecks, allDone, changedChecks, checkOf, get, isLost, localName, nextCheck, withCheck, withSaved, type CheckDraft, type HomeworkCheck, type HomeworkStudent, type OneCheck, type Schema } from "@vidya/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import Check from "lucide-react-native/icons/check";
import { memo, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet, View } from "react-native";
import { api } from "./api";
import { Counts } from "./Assignments";
import { c } from "./colors";
import { HomeworkPhotos } from "./HomeworkPhotos";
import { Body, LastDay, oneKey, useAsk, useAssignment, useNotSaved } from "./homework";
import { Bar, CheckSign, ChildLine } from "./marks";
import { Children, Status } from "./Section";
import { TopBar } from "./TopBar";
import { Box, Button, ErrorLine, Field, Heading, Loading, Popup, Problem, Screen, T, usePull } from "./ui";

type Detail = Schema["HomeworkDetail"];

/** One assignment of one section, and who has done it. */
export function Assignment({ id }: { id: number }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const notSaved = useNotSaved();
  const q = useAssignment(id);
  const [draft, setDraft] = useState<CheckDraft>({});
  const [more, setMore] = useState<HomeworkStudent>();
  const [sure, setSure] = useState(false);
  const x = q.data;
  const students = x?.students ?? [];
  const changed = x?.may_change ? changedChecks(students, draft) : [];
  const back = useMutation({
    mutationFn: () => get(api.DELETE("/api/v1/homework/{id}", { params: { path: { id } } })),
    // Not the page of this one, which is not there any more
    onSuccess: () => void client.invalidateQueries({ queryKey: ["homework"], predicate: (o) => o.queryKey[1] !== "one" }),
  });
  const save = useMutation({
    mutationFn: (sent: { students: typeof changed; draft: CheckDraft; rows: HomeworkStudent[] }) => get(api.PUT("/api/v1/homework/{id}/checks", { params: { path: { id } }, body: { students: sent.students } })),
    onSuccess: async (_, sent) => {
      // An answer that is on its way does not know this save
      await client.cancelQueries({ queryKey: oneKey(id) });
      client.setQueryData<Detail>(oneKey(id), (d) => d && { ...d, students: withSaved(d.students, sent.students) });
      // Whoever was tapped while it was saving is not saved
      setDraft((d) => Object.fromEntries(Object.entries(d).filter(([child, one]) => one !== sent.draft[Number(child)])));
    },
    onSettled: () => void client.invalidateQueries({ queryKey: ["homework"] }),
  });
  const { question, free } = useAsk(changed.length > 0 && !back.isSuccess, back.isPending || save.isPending);
  // Not above: the answer must not close another page
  const takeBack = () => back.mutate(undefined, { onSuccess: () => { free(); router.back(); } });
  const keep = () => { if (!back.isPending) { back.reset(); setSure(false); } };
  // Whoever left the class while this page was open. Only the last save still knows the names
  const gone = save.isError ? save.variables.rows.filter((row) => draft[row.id] && !students.some((x) => x.id === row.id)) : [];
  const put = useCallback((row: HomeworkStudent, change: Partial<OneCheck>) => setDraft((d) => withCheck(d, row, change)), []);
  const open = students.some((row) => !checkOf(row, draft).status);
  const chosen = more && checkOf(more, draft);
  return (
    <Screen
      row={<TopBar />}
      title={x ? t("attendance.of", { label: `${x.class_name}-${x.section_name}` }) : t("home.homework")}
      refreshControl={usePull(q.refetch)}
      bar={(changed.length > 0 || save.isSuccess) && (
        <View style={s.bar}>
          {save.isError && <Box><ErrorLine error={notSaved(save.error)} /></Box>}
          <Bar n={students.filter((row) => checkOf(row, draft).status === "CHECKED").length} text={t("homework.check.CHECKED")}>
            {changed.length > 0 ? <Button kind="quiet" icon={Check} text={t("app.save")} busy={save.isPending} onPress={() => save.mutate({ students: changed, draft, rows: students })} /> : save.isSuccess && <Status icon={Check} text={t("app.saved")} />}
          </Bar>
        </View>
      )}
    >
      {q.isPending ? <Loading /> : !x ? <Problem error={q.error} retry={() => void q.refetch()} /> : (
        <>
          <ErrorLine error={q.error} />
          {gone.length > 0 && <Box><T kind="strong">{t("homework.gone", { names: gone.map(localName).join(", ") })}</T></Box>}
          <Box>
            <View>
              <T kind="small" color={c.muted}>{localName({ name: x.subject, name_hi: x.subject_hi })}, {t("homework.by", { by: x.by })}</T>
              <T kind="heading">{x.title}</T>
            </View>
            {x.body && <Body text={x.body} />}
            <HomeworkPhotos id={x.id} photos={x.photo_ids} />
            <LastDay on={x.due_on} />
            <Counts row={x} words />
            {x.may_change && (
              <View style={s.pair}>
                <View style={s.fill}><Button kind="quiet" text={t("app.change")} onPress={() => router.push({ pathname: "/homework", params: { id, form: "change" } })} /></View>
                <View style={s.fill}><Button kind="quiet" text={t("homework.takeBack")} onPress={() => setSure(true)} /></View>
              </View>
            )}
          </Box>
          <View style={s.part}>
            <Heading>{t("homework.children")}</Heading>
            {!students.length ? <T>{t(x.checked + x.redo + x.not_done + x.without ? "homework.hidden" : "homework.noChildren")}</T> : (
              <>
                {x.may_change && <T>{t("homework.tap")}</T>}
                {x.may_change && open && <Button kind="quiet" icon={Check} text={t("homework.allDone")} onPress={() => setDraft((d) => allDone(students, d))} />}
                <Children>
                  {students.map((row) => <Child key={row.id} row={row} {...checkOf(row, draft)} put={x.may_change ? put : undefined} onMore={setMore} />)}
                </Children>
              </>
            )}
          </View>
        </>
      )}
      <Popup open={!!more} title={more ? localName(more) : ""} onClose={() => setMore(undefined)}>
        {more && chosen && (
          <>
            <View style={s.picks} accessibilityRole="radiogroup">
              {[...allChecks, null].map((check) => <Pick key={check} check={check} on={chosen.status === check} onPress={() => put(more, { status: check })} />)}
            </View>
            {chosen.status ? <Field label={t("homework.remark")} help={t("homework.remarkHelp")} value={chosen.remarks} onChangeText={(remarks) => put(more, { remarks })} maxLength={300} autoCapitalize="sentences" autoCorrect multiline style={s.remark} />
              : <T>{t("homework.remarkFirst")}</T>}
          </>
        )}
        <Button text={t("app.done")} onPress={() => setMore(undefined)} />
      </Popup>
      <Popup open={sure} title={t("homework.takeBackSure")} onClose={keep}>
        <T>{t("homework.takeBackText")}</T>
        <ErrorLine error={isLost(back.error) ? t("homework.lost") : back.error} />
        <Button kind="danger" text={t("homework.takeBack")} busy={back.isPending} onPress={takeBack} />
        <Button kind="quiet" text={t("app.cancel")} onPress={keep} />
      </Popup>
      {question}
    </Screen>
  );
}

/** A tap goes to the next check. The dots have all of them, and the remark. */
const Child = memo(function Child({ row, status, remarks, put, onMore }: OneCheck & { row: HomeworkStudent; put?: (row: HomeworkStudent, change: Partial<OneCheck>) => void; onMore: (row: HomeworkStudent) => void }) {
  const { t } = useTranslation();
  const dark = status === "NOT_DONE";
  const name = localName(row);
  return (
    <ChildLine
      roll={row.roll_no} name={name} small={[status && remarks, row.said_done_at && t("homework.saidDoneSign")].filter(Boolean).join(" · ") || undefined} word={t(`homework.check.${status ?? "NONE"}`)} sign={<CheckSign check={status} size={36} turned={dark} />} dark={dark} other={t("homework.other", { name })}
      onPress={put && (() => put(row, { status: nextCheck(status) }))} onMore={put && (() => onMore(row))}
    />
  );
});

/** All four in one line, so that the remark has room above the keyboard */
function Pick({ check, on, onPress }: { check: HomeworkCheck | null; on: boolean; onPress: () => void }) {
  const { t } = useTranslation();
  return (
    <Pressable accessibilityRole="radio" accessibilityState={{ checked: on }} onPress={onPress} style={[s.pick, on && s.picked]}>
      <CheckSign check={check} size={36} />
      <T kind="small" numberOfLines={2} style={s.word}>{t(`homework.check.${check ?? "NONE"}`)}</T>
    </Pressable>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  part: { gap: 14 },
  bar: { gap: 8 },
  pair: { flexDirection: "row", gap: 10 },
  picks: { flexDirection: "row", gap: 8 },
  pick: { flex: 1, alignItems: "center", gap: 6, paddingVertical: 12, paddingHorizontal: 4, borderRadius: 22, borderCurve: "continuous", borderWidth: 1.5, borderColor: c.line },
  picked: { borderWidth: 3, borderColor: c.ink },
  word: { fontSize: 12, lineHeight: 17, fontWeight: "600", textAlign: "center" },
  remark: { maxHeight: 110, textAlignVertical: "top" },
});
