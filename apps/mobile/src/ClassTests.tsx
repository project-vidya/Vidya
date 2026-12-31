import { changedTestMarks, dayText, get, isLost, localName, marksText, number, testMarkText, testState, type Schema } from "@vidya/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import Check from "lucide-react-native/icons/check";
import Plus from "lucide-react-native/icons/plus";
import Send from "lucide-react-native/icons/send";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, Switch, TextInput, View } from "react-native";
import { api } from "./api";
import { useToday } from "./attendance";
import { c } from "./colors";
import { DayField } from "./DayField";
import { useAsk, useNotSaved } from "./homework";
import { Bar } from "./marks";
import { TopBar } from "./TopBar";
import { Box, Button, Choice, ErrorLine, Field, Heading, Loading, Popup, Press, Problem, Rows, Screen, T, usePull } from "./ui";

type Test = Schema["ClassTest"];

const listKey = (section: number) => ["classTests", "section", section];
const oneKey = (id: number) => ["classTests", "one", id];

/** This year's class tests of a section, and planning a new one. */
export function ClassTestList({ section }: { section: number }) {
  const { t } = useTranslation();
  const q = useQuery({
    queryKey: listKey(section),
    queryFn: () => get(api.GET("/api/v1/sections/{id}/class-tests", { params: { path: { id: section } } })),
  });
  const [planning, setPlanning] = useState(false);
  const x = q.data;
  return (
    <Screen row={<TopBar />} title={x ? `${t("classTests.title")} · ${x.class_name}-${x.section_name}` : t("classTests.title")} refreshControl={usePull(q.refetch)}>
      {q.isPending ? <Loading /> : !x ? <Problem error={q.error} retry={() => void q.refetch()} /> : (
        <>
          <ErrorLine error={q.error} />
          {x.may_plan.length ? <Button icon={Plus} text={t("classTests.plan")} onPress={() => setPlanning(true)} /> : <T color={c.muted}>{t("classTests.notYours")}</T>}
          {x.tests.length ? (
            <Rows>
              {x.tests.map((row) => (
                <Press key={row.id} style={s.row} onPress={() => router.push({ pathname: "/class-tests", params: { id: row.id } })} accessibilityLabel={`${localName({ name: row.subject, name_hi: row.subject_hi })}, ${row.topic}`}>
                  <T kind="small" color={c.muted}>{localName({ name: row.subject, name_hi: row.subject_hi })} · {dayText(row.held_on)} · {t("classTests.outOf", { max: marksText(row.max_marks) })}</T>
                  <T kind="strong">{row.topic}</T>
                  <T>{t(`classTests.state.${testState(row)}`)}{row.shared_at ? "" : ` · ${t("classTests.entered", { n: number(row.entered), of: number(row.students) })}`}</T>
                </Press>
              ))}
            </Rows>
          ) : (
            <Box>
              <T kind="strong">{t("classTests.none")}</T>
              <T color={c.muted}>{t("classTests.noneText")}</T>
            </Box>
          )}
          {planning && <Plan section={section} subjects={x.may_plan} onClose={() => setPlanning(false)} />}
        </>
      )}
    </Screen>
  );
}

function Plan({ section, subjects, onClose }: { section: number; subjects: Schema["HomeworkSubject"][]; onClose: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const notSaved = useNotSaved();
  const today = useToday();
  const [subject, setSubject] = useState(subjects[0]!.id);
  const [on, setOn] = useState(today);
  const [topic, setTopic] = useState("");
  const [max, setMax] = useState("20");
  const [tell, setTell] = useState(true);
  const plan = useMutation({
    mutationFn: () => get(api.POST("/api/v1/sections/{id}/class-tests", { params: { path: { id: section } }, body: { subject_id: subject, held_on: on, topic, max_marks: Number(max), tell } })),
    onSuccess: () => void client.invalidateQueries({ queryKey: ["classTests"] }),
  });
  const last = `${Number(today.slice(0, 4)) + 1}${today.slice(4)}`;
  return (
    <Popup open title={t("classTests.plan")} onClose={() => !plan.isPending && onClose()}>
      {subjects.length > 1 && (
        <View style={s.choices} accessibilityRole="radiogroup">
          {subjects.map((x) => <Choice key={x.id} text={localName(x)} on={x.id === subject} onPress={() => setSubject(x.id)} />)}
        </View>
      )}
      <DayField label={t("classTests.day")} on={on} today={today} first={today} last={last} choose={setOn} />
      <Field label={t("classTests.topic")} help={t("classTests.topicHelp")} value={topic} onChangeText={setTopic} maxLength={150} autoCapitalize="sentences" />
      <Field label={t("classTests.max")} value={max} onChangeText={setMax} keyboardType="number-pad" maxLength={4} />
      <View style={s.tell}>
        <View style={s.fill}>
          <T kind="strong">{t("classTests.tell")}</T>
          <T kind="small" color={c.muted}>{t("classTests.tellHelp")}</T>
        </View>
        <Switch value={tell} onValueChange={setTell} accessibilityLabel={t("classTests.tell")} />
      </View>
      <ErrorLine error={notSaved(plan.error)} />
      <Button text={t("classTests.plan")} busy={plan.isPending} onPress={() => plan.mutate(undefined, { onSuccess: onClose })} />
      <Button kind="quiet" text={t("app.cancel")} onPress={() => !plan.isPending && onClose()} />
    </Popup>
  );
}

/** The marks of one class test, entered like a register: a number or AB. Then shared with the families. */
export function ClassTestMarks({ id }: { id: number }) {
  const q = useQuery({
    queryKey: oneKey(id),
    // Never from memory: saving would send an old version
    gcTime: 0,
    queryFn: () => get(api.GET("/api/v1/class-tests/{id}", { params: { path: { id } } })),
  });
  if (!q.data) {
    return (
      <Screen row={<TopBar />} refreshControl={undefined}>
        {q.isPending ? <Loading /> : <Problem error={q.error} retry={() => void q.refetch()} />}
      </Screen>
    );
  }
  return <Entry key={q.data.version} test={q.data} reload={() => void q.refetch()} />;
}

function Entry({ test: x, reload }: { test: Test; reload: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const notSaved = useNotSaved();
  const stored = new Map(x.students.map((st) => [st.id, { marks: st.marks, absent: st.absent }]));
  const [draft, setDraft] = useState(() => new Map(x.students.map((st) => [st.id, testMarkText(stored.get(st.id)!)])));
  const [ask, setAsk] = useState<"share" | "back">();
  const { marks, wrong } = changedTestMarks(draft, stored, x.max_marks);
  const done = () => { void client.invalidateQueries({ queryKey: ["classTests"] }); reload(); };
  const save = useMutation({
    mutationFn: () => get(api.PUT("/api/v1/class-tests/{id}/marks", { params: { path: { id: x.id } }, body: { version: x.version, marks } })),
    onSuccess: done,
  });
  const share = useMutation({
    mutationFn: () => get(api.POST("/api/v1/class-tests/{id}/share", { params: { path: { id: x.id } }, body: { version: x.version } })),
    onSuccess: () => { setAsk(undefined); done(); },
  });
  const back = useMutation({
    mutationFn: () => get(api.DELETE("/api/v1/class-tests/{id}", { params: { path: { id: x.id }, query: { version: x.version } } })),
    onSuccess: () => void client.invalidateQueries({ queryKey: ["classTests", "section"] }),
  });
  const { question, free } = useAsk(marks.length > 0 && !back.isSuccess, save.isPending || share.isPending || back.isPending);
  const takeBack = () => back.mutate(undefined, { onSuccess: () => { free(); router.back(); } });
  const filled = x.students.filter((st) => (draft.get(st.id) ?? "").trim()).length;
  const subject = localName({ name: x.subject, name_hi: x.subject_hi });
  return (
    <Screen
      row={<TopBar />}
      title={`${x.class_name}-${x.section_name} · ${subject}`}
      refreshControl={usePull(async () => reload())}
      bar={x.may_enter && (
        <View style={s.bar}>
          {save.isError && <Box><ErrorLine error={notSaved(save.error)} /></Box>}
          <Bar n={filled} text={t("classTests.entered", { n: number(filled), of: number(x.students.length) })}>
            {marks.length > 0 || wrong.length > 0 ? <Button kind="quiet" icon={Check} text={t("classTests.save", { n: number(marks.length) })} busy={save.isPending} onPress={() => !wrong.length && save.mutate()} />
              : <Button kind="quiet" icon={Send} text={t("classTests.share")} onPress={() => setAsk("share")} />}
          </Bar>
        </View>
      )}
    >
      <Box>
        <T kind="small" color={c.muted}>{subject} · {dayText(x.held_on)}</T>
        <T kind="heading">{x.topic}</T>
        <T>{t("classTests.outOf", { max: marksText(x.max_marks) })}</T>
        {x.told && <T color={c.muted}>{t("classTests.told")}</T>}
        {x.shared_at ? <T kind="strong">{t("classTests.state.SHARED")}</T> : <T color={c.muted}>{t("classTests.onlyYou")}</T>}
        {x.average != null && <T>{t("results.average", { n: marksText(x.average) })}</T>}
      </Box>
      <View style={s.part}>
        <Heading>{t("homework.children")}</Heading>
        {x.may_enter && <T>{t("classTests.howToEnter")}</T>}
        {wrong.length > 0 && <T kind="strong" color={c.ink}>{t("classTests.wrong", { n: number(wrong.length), max: marksText(x.max_marks) })}</T>}
        {!x.students.length ? <T>{t("classTests.noStudents")}</T> : (
          <View style={s.list}>
            {x.students.map((st) => {
              const name = localName(st);
              const value = draft.get(st.id) ?? "";
              return (
                <View key={st.id} style={[s.child, wrong.includes(st.id) && s.wrong]}>
                  <T kind="strong" style={s.roll}>{st.roll_no ?? ""}</T>
                  <T kind="strong" style={s.fill} numberOfLines={2}>{name}</T>
                  {x.may_enter ? (
                    <TextInput
                      accessibilityLabel={`${name}, ${t("classTests.max")} ${marksText(x.max_marks)}`}
                      style={s.input} value={value} onChangeText={(v) => setDraft(new Map(draft).set(st.id, v))}
                      keyboardType="default" autoCapitalize="characters" maxLength={7} selectTextOnFocus
                    />
                  ) : <T kind="strong">{st.absent ? t("results.absent") : st.marks != null ? marksText(st.marks) : "—"}</T>}
                </View>
              );
            })}
          </View>
        )}
        {x.may_enter && <Button kind="quiet" text={t("classTests.takeBack")} onPress={() => setAsk("back")} />}
      </View>
      <Popup open={ask === "share"} title={t("classTests.shareSure")} onClose={() => !share.isPending && setAsk(undefined)}>
        <T>{t("classTests.shareText")}</T>
        <ErrorLine error={isLost(share.error) ? t("homework.lost") : share.error} />
        <Button icon={Send} text={t("classTests.share")} busy={share.isPending} onPress={() => share.mutate()} />
        <Button kind="quiet" text={t("app.cancel")} onPress={() => !share.isPending && setAsk(undefined)} />
      </Popup>
      <Popup open={ask === "back"} title={t("classTests.takeBackSure")} onClose={() => !back.isPending && setAsk(undefined)}>
        <T>{t("classTests.takeBackText")}</T>
        <ErrorLine error={isLost(back.error) ? t("homework.lost") : back.error} />
        <Button kind="danger" text={t("classTests.takeBack")} busy={back.isPending} onPress={takeBack} />
        <Button kind="quiet" text={t("app.cancel")} onPress={() => !back.isPending && setAsk(undefined)} />
      </Popup>
      {question}
    </Screen>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  part: { gap: 14 },
  bar: { gap: 8 },
  row: { gap: 2, paddingVertical: 12 },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  tell: { flexDirection: "row", alignItems: "center", gap: 12 },
  list: { gap: 2 },
  child: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 56, paddingHorizontal: 12, borderRadius: 18, borderCurve: "continuous", backgroundColor: c.white },
  wrong: { borderWidth: 2, borderColor: c.ink },
  roll: { minWidth: 28 },
  input: { width: 76, height: 48, borderRadius: 14, borderWidth: 1.5, borderColor: c.line, textAlign: "center", fontSize: 18, fontWeight: "600", color: c.ink },
});
