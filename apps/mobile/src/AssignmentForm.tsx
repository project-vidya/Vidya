import { calendarDay, dayText, dueText, get, localName, nextSchoolDay, noSchool, number, type Schema, type SchoolCalendar } from "@vidya/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import CalendarDays from "lucide-react-native/icons/calendar-days";
import Check from "lucide-react-native/icons/check";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { api } from "./api";
import { c } from "./colors";
import { Body, LastDay, codeOf, oneKey, useAsk, useAssignment, useNotSaved, usePlaces } from "./homework";
import { MonthGrid, MonthStepper } from "./MonthGrid";
import { useMe, uses } from "./session";
import { TopBar } from "./TopBar";
import { Box, Button, Choice, ErrorLine, Field, Loading, Popup, Press, Problem, Screen, T, black } from "./ui";

/** Set a new assignment, or with `id` change one. */
export function AssignmentForm({ id }: { id?: number }) {
  const { t } = useTranslation();
  const places = usePlaces();
  const one = useAssignment(id ?? 0, !!id);
  const calendar = useQuery({ queryKey: ["calendar", "whole"], queryFn: () => get(api.GET("/api/v1/calendar")), enabled: uses(useMe(), "CALENDAR") });
  const error = places.error ?? one.error;
  // Without the calendar it works too, only no day has a note
  const ready = places.data && (!id || one.data) && !calendar.isLoading;
  return (
    <Screen row={<TopBar />} title={t(id ? "homework.change" : "homework.new")}>
      {ready ? <Form places={places.data} row={one.data} calendar={calendar.data} />
        : error ? <Problem error={error} retry={() => { void places.refetch(); if (id) void one.refetch(); }} /> : <Loading />}
    </Screen>
  );
}

function Form({ places, row, calendar }: { places: Schema["HomeworkPlaces"]; row?: Schema["HomeworkRow"]; calendar?: SchoolCalendar }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const notSaved = useNotSaved();
  const [subjectId, setSubject] = useState<number>();
  const [chosen, setChosen] = useState<number[]>([]);
  const [title, setTitle] = useState(row?.title ?? "");
  const [body, setBody] = useState(row?.body ?? "");
  const [picked, setPicked] = useState(row?.due_on);
  const [tell, setTell] = useState(false);
  const [missing, setMissing] = useState(false);
  // What the fields began with, and the newest that this person was shown
  const [began] = useState(row?.version);
  const seen = useRef(began);

  // Where there is only one, nobody has to choose
  const subject = places.subjects.length === 1 ? places.subjects[0] : places.subjects.find((x) => x.id === subjectId);
  const here = places.sections.filter((x) => subject && x.subject_ids.includes(subject.id));
  const sections = here.length === 1 ? here : here.filter((x) => chosen.includes(x.section_id));
  const due_on = picked ?? nextSchoolDay(places.today, places.year_ends_on, calendar?.closed);
  const ready = !!title.trim() && (!!row || sections.length > 0);

  const m = useMutation({
    mutationFn: async () => {
      const said = { title, body, due_on };
      if (row) return void (await get(api.PUT("/api/v1/homework/{id}", { params: { path: { id: row.id } }, body: { ...said, version: seen.current ?? "" } })));
      return get(api.POST("/api/v1/homework", { body: { ...said, subject_id: subject!.id, sections: sections.map((x) => x.section_id), tell } }));
    },
    onError: async (e) => {
      if (!row || codeOf(e) !== "homework_changed") return;
      await client.refetchQueries({ queryKey: oneKey(row.id) });
      seen.current = client.getQueryData<Schema["HomeworkDetail"]>(oneKey(row.id))?.version;
    },
    onSettled: () => void client.invalidateQueries({ queryKey: ["homework"] }),
  });
  // It is there already when only the first answer was lost
  const saved = m.isSuccess || codeOf(m.error) === "homework_exists";
  const entered = title !== (row?.title ?? "") || body !== (row?.body ?? "") || picked !== row?.due_on || chosen.length > 0 || subjectId !== undefined || tell;
  const { question, free } = useAsk(!saved && entered, m.isPending);
  // Given here and not above: they are not called once this page is gone, and the answer must not close another one
  const send = () => m.mutate(undefined, {
    onSuccess: () => {
      // How many got a message is said first
      if (tell) return;
      free();
      router.back();
    },
  });
  /** A change after an answer: what the answer said does not hold any more */
  const edit = <V,>(set: (v: V) => void) => (v: V) => { if (m.isPending) return; if (m.isError) m.reset(); setMissing(false); set(v); };
  const toggle = edit((id: number) => setChosen((all) => (all.includes(id) ? all.filter((x) => x !== id) : [...all, id])));

  if (!row && places.today > places.year_ends_on) return <Box><T>{t("homework.yearOver", { day: dayText(places.year_ends_on) })}</T></Box>;
  return (
    <>
      {row && row.version !== began && (
        <Box>
          <T kind="strong">{t("homework.nowIs")}</T>
          <T>{row.title}</T>
          {row.body && <Body text={row.body} fold />}
          <LastDay on={row.due_on} />
        </Box>
      )}
      <Box>
        {row ? <T kind="strong">{t("attendance.of", { label: `${row.class_name}-${row.section_name}` })}, {localName({ name: row.subject, name_hi: row.subject_hi })}</T> : (
          <>
            <T kind="small" style={s.strong}>{t("homework.subject")}</T>
            <View style={s.choices} accessibilityRole="radiogroup">
              {places.subjects.map((x) => <Choice key={x.id} text={localName(x)} on={x === subject} onPress={() => edit(setSubject)(x.id)} />)}
            </View>
            {!places.subjects.length && <T>{t("homework.noPlace")}</T>}
            {here.length > 0 && <T kind="small" style={s.strong}>{t("homework.classes")}</T>}
            <View style={s.choices}>
              {here.map((x) => <Choice key={x.section_id} many text={`${x.class_name}-${x.section_name}`} on={sections.includes(x)} onPress={() => toggle(x.section_id)} />)}
            </View>
          </>
        )}
      </Box>
      <Box>
        <Field label={t("homework.title")} value={title} onChangeText={edit(setTitle)} maxLength={150} autoCapitalize="sentences" autoCorrect />
        <Field label={t("homework.text")} help={t("homework.textHelp")} value={body} onChangeText={edit(setBody)} maxLength={2000} autoCapitalize="sentences" autoCorrect multiline style={s.long} />
        <Due on={due_on} places={places} calendar={calendar} choose={edit(setPicked)} />
      </Box>
      {!row && <Tell on={tell} onPress={() => edit(setTell)(!tell)} />}
      <ErrorLine error={missing ? t("homework.missing") : notSaved(m.error)} />
      <Button icon={Check} text={t(row ? "app.save" : tell ? "homework.setTell" : "homework.set")} busy={m.isPending} onPress={() => (ready ? send() : setMissing(true))} />
      <Popup open={m.isSuccess && tell} title={t("homework.isSet")} onClose={() => router.back()}>
        <T>{t("homework.told", { n: number(m.data?.told ?? 0) })}</T>
        <Button text={t("app.done")} onPress={() => router.back()} />
      </Popup>
      {question}
    </>
  );
}

/** Off by default: with eight assignments a day the message about an absent child would be lost among them. */
function Tell({ on, onPress }: { on: boolean; onPress: () => void }) {
  const { t } = useTranslation();
  return (
    <Press accessibilityRole="checkbox" accessibilityState={{ checked: on }} onPress={onPress} style={s.tell}>
      <View style={[s.tick, on && s.ticked]}>{on && <Check size={20} strokeWidth={3} color={c.white} />}</View>
      <View style={s.fill}>
        <T kind="strong">{t("homework.tell")}</T>
        <T kind="small" color={c.muted}>{t("homework.tellText")}</T>
      </View>
    </Press>
  );
}

/** The last day. Pressed, it opens a month to choose from. */
function Due({ on, places, calendar, choose }: { on: string; places: Schema["HomeworkPlaces"]; calendar?: SchoolCalendar; choose: (on: string) => void }) {
  const { t } = useTranslation();
  const [month, setMonth] = useState<string>();
  const { today, year_ends_on: last } = places;
  const [first, end] = [today.slice(0, 7), last.slice(0, 7)];
  const note = calendar && noSchool(calendar, on);
  // The day that stands there can be over
  const open = () => setMonth(on < today ? first : on.slice(0, 7));
  return (
    <View style={s.due}>
      <T kind="small" style={s.strong}>{t("homework.lastDay")}</T>
      <Press accessibilityLabel={`${t("homework.lastDay")}: ${dueText(on, today)}`} onPress={open} style={s.date}>
        <T kind="strong" style={s.fill}>{dueText(on, today)}</T>
        <CalendarDays size={22} color={c.ink} />
      </Press>
      {note && <T kind="small" style={s.strong}>{note}</T>}
      <Popup open={!!month} title={t("homework.lastDay")} onClose={() => setMonth(undefined)}>
        {month && (
          <>
            <MonthStepper month={month} first={first} last={end} go={setMonth} />
            <MonthGrid
              month={month}
              day={(day) => {
                const can = day >= today && day <= last;
                return {
                  look: <Day on={day} can={can} chosen={day === on} today={day === today} off={!!calendar && ["HOLIDAY", "DAY_OFF"].includes(calendarDay(calendar, day).look ?? "")} />,
                  says: [day === today && t("homework.today"), calendar ? noSchool(calendar, day) : null],
                  on: day === on,
                  pick: can ? () => { choose(day); setMonth(undefined); } : undefined,
                };
              }}
            />
          </>
        )}
      </Popup>
    </View>
  );
}

/** Dashed without school, as in the calendar. The chosen one is black. */
const Day = ({ on, can, chosen, today, off }: { on: string; can: boolean; chosen: boolean; today: boolean; off: boolean }) => (
  // A new key: Android keeps square corners when a view only gets its gradient later
  <View key={String(chosen)} style={[s.day, off && s.off, chosen && black]}>
    <T color={chosen ? c.white : can ? c.ink : c.field} style={[s.number, today && s.today, today && chosen && { borderColor: c.white }]}>{number(Number(on.slice(8)))}</T>
  </View>
);

const s = StyleSheet.create({
  fill: { flex: 1 },
  strong: { fontWeight: "600" },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  long: { minHeight: 130, textAlignVertical: "top" },
  tell: { flexDirection: "row", gap: 14, paddingHorizontal: 6 },
  tick: { width: 32, height: 32, borderRadius: 10, borderCurve: "continuous", borderWidth: 2, borderColor: c.field, alignItems: "center", justifyContent: "center" },
  ticked: { backgroundColor: c.ink, borderColor: c.ink },
  due: { gap: 7 },
  // As a field
  date: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 58, borderRadius: 20, borderCurve: "continuous", borderWidth: 1.5, borderColor: c.field, paddingHorizontal: 18, paddingVertical: 12 },
  day: { width: "92%", maxWidth: 42, minHeight: 44, borderRadius: 14, borderCurve: "continuous", alignItems: "center", justifyContent: "center" },
  off: { borderWidth: 1.5, borderStyle: "dashed", borderColor: c.field },
  number: { lineHeight: 24, minWidth: 24, textAlign: "center", fontWeight: "500" },
  today: { fontWeight: "700", borderBottomWidth: 2.5, borderColor: c.ink },
});
