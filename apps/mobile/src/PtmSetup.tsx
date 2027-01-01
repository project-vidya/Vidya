import { PTM_CLOCK, SLOT_MINUTES, classLabel, dayText, get, keepClientId, localName, number, slotCount, type Schema } from "@vidya/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { uuid } from "expo";
import Send from "lucide-react-native/icons/send";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { api } from "./api";
import { c } from "./colors";
import { DayField } from "./DayField";
import { useAsk } from "./homework";
import { Stepper } from "./marks";
import { TopBar } from "./TopBar";
import { Box, Button, Choice, ErrorLine, Field, Heading, Loading, Popup, Press, Problem, Screen, T, usePull } from "./ui";

// The class teacher's page "Set up PTM", from the page of the class: a day and times for the parents of the section, sent as a
// circular and put in the calendar, and the times they booked. While the office sets one day for the whole school it only says
// so. Plan and rules: docs/PTM.md

type Overview = Schema["PtmOverview"];
type Row = Schema["PtmRow"];

const ROOM_MAX = 60;
/** The first day a PTM can be on: today, or the first day of a year that has not started. */
const first = (o: Overview) => (o.year_starts > o.today ? o.year_starts : o.today);
const NOTE_MAX = 300;

export function PtmSetup({ section }: { section: number }) {
  const { t } = useTranslation();
  const q = useQuery({
    queryKey: ["ptm", "class", section],
    queryFn: () => get(api.GET("/api/v1/ptm", { params: { query: { section_id: section } } })),
  });
  const [form, setForm] = useState(false);
  const [open, setOpen] = useState<Row | null>(null);
  const d = q.data;
  const here = d?.classes.find((x) => x.section.section_id === section);
  const label = here ? classLabel(here.section) : "";
  return (
    <Screen row={<TopBar />} title={label ? t("ptm.newClass", { label }) : t("ptm.title")} refreshControl={usePull(q.refetch)}>
      {q.isPending ? <Loading /> : !d ? <Problem error={q.error} retry={() => void q.refetch()} /> : (
        <>
          <ErrorLine error={q.error} />
          {d.mode === "SCHOOL" ? <Box><T>{t("ptm.officeSets")}</T></Box> : !here?.may_set_up ? <Box><T>{t("ptm.noRight")}</T></Box> : form ? (
            <Form o={d} section={here.section} done={() => { setForm(false); void q.refetch(); }} />
          ) : (
            <Button icon={Send} text={t("ptm.newClass", { label })} onPress={() => setForm(true)} />
          )}
          {!form && (
            <View style={s.part}>
              <Heading>{t("ptm.list")}</Heading>
              {d.ptms.length ? d.ptms.map((p) => <PtmLine key={p.id} p={p} onPress={() => setOpen(p)} />) : <T>{t("ptm.none")}</T>}
            </View>
          )}
        </>
      )}
      {open && <Booked key={open.id} row={open} onClose={() => setOpen(null)} done={() => { setOpen(null); void q.refetch(); }} />}
    </Screen>
  );
}

function PtmLine({ p, onPress }: { p: Row; onPress: () => void }) {
  const { t } = useTranslation();
  const state = p.state === "CANCELLED" ? t("ptm.cancelled") : p.over ? t("ptm.over") : null;
  return (
    <Press onPress={onPress} accessibilityRole="button">
      <Box>
        <T kind="strong">{dayText(p.on_date)} · {t("ptm.times", { from: p.starts_at, to: p.ends_at })}</T>
        <T color={c.muted}>{p.section ? classLabel(p.section) : t("ptm.wholeSchool")}</T>
        <T>{p.slot_minutes == null ? t("ptm.noBooking") : t("ptm.bookedN", { n: number(p.booked) })}</T>
        {state && <T kind="strong">{state}</T>}
      </Box>
    </Press>
  );
}

/** The times booked in this PTM, as far as this person sees them, and Cancel. */
function Booked({ row, onClose, done }: { row: Row; onClose: () => void; done: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const q = useQuery({ queryKey: ["ptm", "one", row.id], queryFn: () => get(api.GET("/api/v1/ptm/{id}", { params: { path: { id: row.id } } })) });
  const [sure, setSure] = useState(false);
  const m = useMutation({
    mutationFn: () => get(api.PUT("/api/v1/ptm/{id}/cancel", { params: { path: { id: row.id } } })),
    onSettled: () => void client.invalidateQueries({ queryKey: ["ptm"] }),
  });
  const p = q.data;
  return (
    <Popup open title={`${dayText(row.on_date)} · ${t("ptm.booked")}`} onClose={() => !m.isPending && onClose()}>
      {q.isPending ? <Loading /> : !p ? <Problem error={q.error} retry={() => void q.refetch()} /> : (
        <>
          {p.bookings.length ? p.bookings.map((b) => (
            <View key={b.student_id} style={s.booking}>
              <T kind="strong" style={s.time}>{b.slot_at}</T>
              <View style={s.fill}>
                <T>{localName({ name: b.student, name_hi: b.student_hi })}</T>
                <T kind="small" color={c.muted}>{b.parent}</T>
              </View>
            </View>
          )) : <T>{p.slot_minutes == null ? t("ptm.noBooking") : t("ptm.noBooked")}</T>}
          <ErrorLine error={m.error} />
          {p.may_cancel && (sure ? (
            <>
              <T kind="strong">{t("ptm.cancelText")}</T>
              <Button kind="danger" text={t("ptm.cancel")} busy={m.isPending} onPress={() => m.mutate(undefined, { onSuccess: done })} />
            </>
          ) : <Button kind="quiet" text={t("ptm.cancel")} onPress={() => setSure(true)} />)}
        </>
      )}
    </Popup>
  );
}

/** A time of day with an arrow on each side, a quarter of an hour at a time. */
function Clock({ label, value, set }: { label: string; value: string; set: (v: string) => void }) {
  const { t } = useTranslation();
  const at = PTM_CLOCK.indexOf(value);
  return (
    <View style={s.field}>
      <T kind="small" style={s.strong}>{label}</T>
      <Stepper
        before={`${label}: ${t("ptm.earlier")}`} after={`${label}: ${t("ptm.later")}`}
        onBefore={at > 0 ? () => set(PTM_CLOCK[at - 1]!) : undefined}
        onAfter={at < PTM_CLOCK.length - 1 ? () => set(PTM_CLOCK[at + 1]!) : undefined}
      >
        <T kind="heading" style={s.center}>{value}</T>
      </Stepper>
    </View>
  );
}

function Form({ o, section, done }: { o: Overview; section: Schema["SectionName"]; done: () => void }) {
  const { t } = useTranslation();
  const [on, setOn] = useState(first(o));
  const [from, setFrom] = useState("10:00");
  const [to, setTo] = useState("13:00");
  const [book, setBook] = useState(true);
  const [minutes, setMinutes] = useState<number>(10);
  const [room, setRoom] = useState("");
  const [note, setNote] = useState("");
  const [sure, setSure] = useState(false);
  const [told, setTold] = useState<number | null>(null);
  const sent = useRef<Schema["NewPtm"]>(undefined);
  const label = classLabel(section);
  const m = useMutation({
    mutationFn: () => {
      const body: Omit<Schema["NewPtm"], "client_id"> = { section_id: section.section_id, on_date: on, starts_at: from, ends_at: to, slot_minutes: book ? minutes : null, room: room.trim() || null, note: note.trim() || null };
      // A lost answer and a second press are one PTM on the server
      sent.current = keepClientId(sent.current, body, uuid.v4);
      return get(api.POST("/api/v1/ptm", { body: sent.current }));
    },
  });
  const { question, free } = useAsk(!m.isSuccess && (!!room.trim() || !!note.trim()), m.isPending);
  const edit = <V,>(set: (v: V) => void) => (v: V) => { if (m.isPending) return; if (m.isError) m.reset(); set(v); };
  const slots = book ? slotCount(from, to, minutes) : 0;
  if (told != null) {
    return (
      <Box>
        <T kind="strong">{t("ptm.told", { n: number(told) })}</T>
        <Button text={t("app.close")} onPress={done} />
      </Box>
    );
  }
  return (
    <>
      <Box>
        <DayField label={t("ptm.day")} on={on} today={o.today} first={first(o)} last={o.year_ends} choose={edit(setOn)} />
        <Clock label={t("ptm.from")} value={from} set={edit(setFrom)} />
        <Clock label={t("ptm.to")} value={to} set={edit(setTo)} />
      </Box>
      <Box>
        <Choice many text={t("ptm.book")} on={book} onPress={() => edit(setBook)(!book)} />
        {book && (
          <>
            <T kind="small" style={s.strong}>{t("ptm.minutes")}</T>
            <View style={s.choices} accessibilityRole="radiogroup">
              {SLOT_MINUTES.map((x) => <Choice key={x} text={t("ptm.minutesN", { n: number(x) })} on={minutes === x} onPress={() => edit(setMinutes)(x)} />)}
            </View>
            {slots > 0 && <T color={c.muted}>{t("ptm.slotsForm", { minutes: number(minutes), of: number(slots) })}</T>}
          </>
        )}
      </Box>
      <Box>
        <Field label={t("ptm.room")} help={t("ptm.roomHelp")} value={room} onChangeText={edit(setRoom)} maxLength={ROOM_MAX} />
        <Field label={t("ptm.note")} help={t("ptm.noteHelp")} value={note} onChangeText={edit(setNote)} maxLength={NOTE_MAX} multiline style={s.long} />
      </Box>
      <ErrorLine error={m.error} />
      <Button icon={Send} text={t("ptm.sendClass", { label })} busy={m.isPending} onPress={() => setSure(true)} />
      <Button kind="quiet" text={t("app.cancel")} onPress={() => !m.isPending && done()} />
      <Popup open={sure} title={t("ptm.sendAsk")} onClose={() => !m.isPending && setSure(false)}>
        <T>{t("ptm.sendAskText")}</T>
        <Button
          icon={Send} text={t("ptm.sendClass", { label })} busy={m.isPending}
          onPress={() => m.mutate(undefined, { onSuccess: (made) => { free(); setTold(made.told); }, onSettled: () => setSure(false) })}
        />
        <Button kind="quiet" text={t("ptm.keep")} onPress={() => !m.isPending && setSure(false)} />
      </Popup>
      {question}
    </>
  );
}

const s = StyleSheet.create({
  part: { gap: 14 },
  fill: { flex: 1 },
  center: { textAlign: "center" },
  strong: { fontWeight: "600" },
  field: { gap: 7 },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  long: { minHeight: 90, textAlignVertical: "top" },
  booking: { flexDirection: "row", alignItems: "center", gap: 14, paddingVertical: 6 },
  time: { minWidth: 56 },
});
