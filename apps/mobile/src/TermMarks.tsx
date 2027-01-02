import { cellKey, changedMarks, get, localName, markProgress, markText, number, sheetSteps, type Draft, type ExamMark, type Schema } from "@vidya/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import Check from "lucide-react-native/icons/check";
import { useRef, useState, type ComponentRef } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, TextInput, View } from "react-native";
import { api } from "./api";
import { useClasses } from "./classes";
import { c } from "./colors";
import { codeOf, useAsk, useNotSaved } from "./homework";
import { Bar } from "./marks";
import { TopBar } from "./TopBar";
import { Box, Button, Choice, ErrorLine, Heading, Loading, Press, Problem, Rows, Screen, T, usePull } from "./ui";

type Sheet = Schema["Sheet"];

/** Term exam marks of a section on the phone: the same sheets as on the panel, through the same rules. */
export function TermMarks({ section }: { section: number }) {
  const { t } = useTranslation();
  const classes = useClasses();
  const card = classes.data?.classes.find((x) => x.section_id === section);
  const list = useQuery({ queryKey: ["termMarks", "books"], queryFn: () => get(api.GET("/api/v1/gradebooks", { params: { query: {} } })) });
  const book = list.data?.classes.find((x) => x.class_id === card?.class_id)?.gradebook_id;
  const exams = useQuery({
    queryKey: ["termMarks", "book", book],
    enabled: !!book,
    queryFn: () => get(api.GET("/api/v1/gradebooks/{id}", { params: { path: { id: book! } } })),
  });
  const [exam, setExam] = useState<number>();
  const chosen = exams.data?.exams.find((e) => e.id === exam)?.id ?? exams.data?.exams[0]?.id;
  const sheets = useQuery({
    queryKey: ["termMarks", "section", chosen, section],
    enabled: !!chosen,
    queryFn: () => get(api.GET("/api/v1/exams/{id}/sections/{section}", { params: { path: { id: chosen!, section } } })),
  });
  const pull = usePull(() => Promise.all([classes.refetch(), list.refetch(), book && exams.refetch(), chosen && sheets.refetch()]));
  const pending = classes.isPending || list.isPending || (!!book && exams.isPending);
  const failed = classes.error ? classes : list.error ? list : exams.error ? exams : undefined;
  return (
    <Screen row={<TopBar />} title={card ? `${t("termMarks.title")} · ${card.class_name}-${card.section_name}` : t("termMarks.title")} refreshControl={pull}>
      {pending ? <Loading /> : failed && !exams.data ? <Problem error={failed.error} retry={() => void failed.refetch()} /> : !book || !exams.data?.exams.length ? (
        <Box>
          <T kind="strong">{t("termMarks.noBook")}</T>
          <T color={c.muted}>{t("termMarks.noBookText")}</T>
        </Box>
      ) : (
        <>
          {exams.data.closed && <T color={c.muted}>{t("gradebookPanel.closed")}</T>}
          <View style={s.choices} accessibilityRole="radiogroup">
            {exams.data.exams.map((e) => <Choice key={e.id} text={localName(e)} on={e.id === chosen} onPress={() => setExam(e.id)} />)}
          </View>
          <View style={s.part}>
            <Heading>{t("termMarks.subjects")}</Heading>
            {sheets.isPending ? <Loading /> : !sheets.data ? <Problem error={sheets.error} retry={() => void sheets.refetch()} /> : sheets.data.sheets.length ? (
              <Rows>
                {sheets.data.sheets.map((x) => (
                  <Press key={x.subject_id} style={s.row} onPress={() => router.push({ pathname: "/term-marks", params: { section, exam: chosen, subject: x.subject_id } })} accessibilityLabel={localName({ name: x.subject, name_hi: x.subject_hi })}>
                    <T kind="strong">{localName({ name: x.subject, name_hi: x.subject_hi })}</T>
                    <T>{t(`gradebookPanel.state.${x.state}`)} · {t("gradebookPanel.entered", { n: number(x.entered), of: number(x.students) })}</T>
                  </Press>
                ))}
              </Rows>
            ) : <T>{t("gradebookPanel.noSheets")}</T>}
          </View>
        </>
      )}
    </Screen>
  );
}

export function SheetPage({ exam, section, subject }: { exam: number; section: number; subject: number }) {
  const q = useQuery({
    queryKey: ["termMarks", "sheet", exam, section, subject],
    gcTime: 0,
    queryFn: () => get(api.GET("/api/v1/exams/{id}/sections/{section}/subjects/{subject}", { params: { path: { id: exam, section, subject } } })),
  });
  if (!q.data) {
    return <Screen row={<TopBar />}>{q.isPending ? <Loading /> : <Problem error={q.error} retry={() => void q.refetch()} />}</Screen>;
  }
  return <Entry key={`${exam}:${section}:${subject}`} sheet={q.data} reload={q.refetch} error={q.error} />;
}

const stored = (s: Sheet) => {
  const all = new Map<string, ExamMark>();
  for (const st of s.students) for (const [part, m] of Object.entries(st.marks)) all.set(cellKey({ student_id: st.id, exam_subject_id: Number(part) }), m);
  return all;
};

function Entry({ sheet, reload, error }: { sheet: Sheet; reload: () => Promise<unknown>; error: unknown }) {
  const { t } = useTranslation();
  const notSaved = useNotSaved();
  // Keep edits and the version they started on together, even when the query refreshes.
  const [editing, setEditing] = useState<{ base: Sheet; draft: Draft }>();
  const x = editing?.base ?? sheet;
  const before = stored(x);
  const draft = editing?.draft ?? new Map([...before].map(([k, m]) => [k, markText(m)]));
  const parts = new Map(x.parts.map((p) => [p.id, p]));
  const changes = changedMarks(draft, before, parts, x.grades);
  const { marks, wrong } = changes;
  const { filled, dirty, invalid } = markProgress(draft, changes, x.students.map((st) => x.parts.map((p) => cellKey({ student_id: st.id, exam_subject_id: p.id }))));
  const firstWrong = useRef<ComponentRef<typeof TextInput>>(null);
  if (editing && !dirty && x !== sheet) setEditing(undefined);
  const newer = x.version !== sheet.version;
  const path = { params: { path: { id: x.exam_id, section: x.section_id, subject: x.subject_id } } };
  const save = useMutation({
    mutationFn: () => get(api.PUT("/api/v1/exams/{id}/sections/{section}/subjects/{subject}", { ...path, body: { version: x.version, marks } })),
    onSuccess: async () => { await reload(); setEditing(undefined); },
    onError: (e) => { if (codeOf(e) === "marks_changed") void reload(); },
  });
  const step = useMutation({
    mutationFn: (state: Schema["SheetState"]) => get(api.PUT("/api/v1/exams/{id}/sections/{section}/subjects/{subject}/state", { ...path, body: { state, version: x.version } })),
    onSuccess: () => reload(),
  });
  const busy = save.isPending || step.isPending;
  const { question } = useAsk(dirty, busy);
  const steps = sheetSteps(x.state, x.may_enter, x.may_lock);
  const subject = localName({ name: x.subject, name_hi: x.subject_hi });
  const pull = usePull(reload);
  // After a successful write the previous version cannot be edited again if the read failed.
  if (error && !dirty) return <Screen row={<TopBar />}><Problem error={error} retry={() => void reload()} /></Screen>;
  return (
    <Screen
      row={<TopBar />}
      title={`${x.class_name}-${x.section_name} · ${subject}`}
      refreshControl={pull}
      bar={x.may_enter && (
        <View style={s.bar}>
          {newer && !busy ? <Box>
            <T>{t("termMarks.newer")}</T>
            <Button kind="quiet" text={t("termMarks.discard")} onPress={() => { save.reset(); setEditing(undefined); }} />
          </Box> : save.isError && <Box><ErrorLine error={notSaved(save.error)} /></Box>}
          <Bar n={filled} text={t("gradebookPanel.entered", { n: number(filled), of: number(x.students.length) })}>
            {wrong.length > 0 ? <Button kind="quiet" text={t("termMarks.fix", { n: number(wrong.length) })} onPress={() => firstWrong.current?.focus()} />
              : !newer && marks.length > 0 && <Button kind="quiet" icon={Check} text={t("gradebookPanel.save", { n: number(marks.length) })} busy={busy} onPress={() => save.mutate()} />}
          </Bar>
        </View>
      )}
    >
      {!!error && <Problem error={error} retry={() => void reload()} />}
      <Box>
        <T kind="small" color={c.muted}>{x.exam}</T>
        <T kind="heading">{subject}</T>
        <T>{t(`gradebookPanel.state.${x.state}`)}</T>
        {x.state !== "OPEN" && <T color={c.muted}>{t(`gradebookPanel.stateText.${x.state}`)}</T>}
        {x.closed && <T color={c.muted}>{t("gradebookPanel.closed")}</T>}
        {x.parts.map((p) => <T key={p.id}>{[p.part, p.max_marks != null ? t("gradebookPanel.outOf", { n: number(p.max_marks) }) : t("gradebookPanel.gradeOnly")].filter(Boolean).join(" · ")}</T>)}
      </Box>
      <View style={s.part}>
        <Heading>{t("homework.children")}</Heading>
        {x.may_enter && <T>{t("termMarks.help")}</T>}
        {x.grades.length > 0 && <T color={c.muted}>{x.grades.join(" · ")}</T>}
        {wrong.length > 0 && <T kind="strong">{t("gradebookPanel.wrong", { n: number(wrong.length) })}</T>}
        {!x.students.length ? <T>{t("gradebookPanel.noStudents")}</T> : (
          <View style={s.list}>
            {x.students.map((st) => {
              const name = localName(st);
              return (
                <View key={st.id} style={s.child}>
                  <T kind="strong" style={s.roll}>{st.roll_no ?? ""}</T>
                  <T kind="strong" style={s.fill} numberOfLines={2}>{name}</T>
                  {x.parts.map((p) => {
                    const key = cellKey({ student_id: st.id, exam_subject_id: p.id });
                    const value = draft.get(key) ?? "";
                    return x.may_enter ? (
                      <TextInput
                        key={p.id} accessibilityLabel={[name, p.part].filter(Boolean).join(", ")}
                        ref={key === wrong[0] ? firstWrong : undefined} editable={!busy}
                        style={[s.input, invalid.has(key) && s.wrong]} value={value}
                        onChangeText={(v) => setEditing((old) => ({ base: x, draft: new Map(old?.draft ?? draft).set(key, v) }))}
                        autoCapitalize="characters" maxLength={7} selectTextOnFocus
                      />
                    ) : <T key={p.id} kind="strong" style={s.cell}>{value || "—"}</T>;
                  })}
                </View>
              );
            })}
          </View>
        )}
        <ErrorLine error={step.error} />
        {!dirty && steps.filter((next) => next === "HANDED_IN" || x.may_lock).map((next) => (
          <Button key={next} kind="quiet" text={t(`gradebookPanel.step.${x.state}_${next}`)} busy={step.isPending} onPress={() => step.mutate(next)} />
        ))}
      </View>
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
  list: { gap: 2 },
  child: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 56, paddingHorizontal: 12, borderRadius: 18, borderCurve: "continuous", backgroundColor: c.white },
  roll: { minWidth: 28 },
  cell: { minWidth: 56, textAlign: "center" },
  input: { width: 64, height: 48, borderRadius: 14, borderWidth: 1.5, borderColor: c.line, textAlign: "center", fontSize: 17, fontWeight: "600", color: c.ink },
  wrong: { borderWidth: 2.5, borderColor: c.ink },
});
