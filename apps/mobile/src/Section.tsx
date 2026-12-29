import {
  addDays, clock, dayText, differences, errorText, indiaDay, localName, messages, number, openEntry, refusedEntry, startMark, weekdayText, when, whyClosed, withMarks, allMarks, Failure,
  type Entry, type Mark, type OneMark, type RegisterRow,
} from "@vidya/shared";
import { useMutation } from "@tanstack/react-query";
import { usePreventRemove } from "expo-router";
import Check from "lucide-react-native/icons/check";
import CloudUpload from "lucide-react-native/icons/cloud-upload";
import Ellipsis from "lucide-react-native/icons/ellipsis";
import Send from "lucide-react-native/icons/send";
import WifiOff from "lucide-react-native/icons/wifi-off";
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import { isAway, place, removeEntry, saveRegister, sendWaiting, today as todayNow, useAttendance, useDay, useRegister, useToday, type ShownRegister } from "./attendance";
import { c } from "./colors";
import { Sign, Stepper } from "./marks";
import { marksClasses, useMe } from "./session";
import { TopBar } from "./TopBar";
import { MyMarks, Notes, Refused, RefusedText, canCompare } from "./Unsent";
import { Box, Button, ErrorLine, Loading, Popup, Problem, Screen, T, black } from "./ui";

type Draft = Record<number, Mark | null>;
/** Does something that would lose marks that are not saved: asks first when there are any. */
type Leave = (go: () => void) => void;
/** A teacher can mark a day so many days later. The server decides, this only picks the right words */
const DAYS_LATE = 7;

/** The time alone for something of today, otherwise with its date */
const at = (iso: string) => (indiaDay(Date.parse(iso)) === todayNow() ? clock(iso) : when(iso));

/** One section on one day. `start`: the day to open with, otherwise today. `top` stands above it, such as the choice between class and children. */
export function Section({ id, start, top }: { id: number; start?: string; top?: (leave: Leave) => ReactNode }) {
  const { t } = useTranslation();
  const me = useMe();
  const today = useToday();
  /** An earlier day that somebody has chosen. Empty: today, whatever day that is */
  const [picked, setPicked] = useState(start && start !== today ? start : null);
  /** What "today" was when these marks were made. A phone left open over midnight must not mark the day before */
  const [shown, setShown] = useState(today);
  const [draft, setDraft] = useState<Draft>({});
  const [asked, setAsked] = useState<{ go: () => void }>();
  const [sheet, setSheet] = useState(false);
  const [more, setMore] = useState<RegisterRow>();
  const on = picked ?? shown;

  const { entries, sent } = useAttendance();
  const q = useRegister(id, on);
  const day = useDay(today);
  const reg = q.data;
  const entry = openEntry(entries, { section_id: id, on });
  const refused = refusedEntry(entries, { section_id: id, on });
  // Saved, here or there: then a child without a mark has none. Before that everybody stands on present
  const saved = !!reg?.saved || !!entry;
  const rows = useMemo(() => (reg ? (entry ? withMarks(reg.students, entry.marks) : reg.students) : []), [reg, entry]);
  const edits = reg?.may === "SAVE" && !refused;
  const dirty = edits && Object.keys(draft).length > 0;
  const markOf = (x: RegisterRow) => (edits && x.id in draft ? draft[x.id]! : startMark(x, saved));
  const marks: OneMark[] = rows.map((x) => ({ id: x.id, mark: markOf(x) }));
  const absent = marks.filter((x) => x.mark === "ABSENT").length;

  const turned = picked === null && today !== shown;
  if (turned && !dirty) {
    setShown(today);
    setDraft({});
    setSheet(false);
  }
  useEffect(() => void sendWaiting(), []);

  const leave: Leave = (go) => (dirty ? setAsked({ go }) : go());
  usePreventRemove(dirty, ({ repeat }) => setAsked({ go: repeat }));
  const open = (next: string) => leave(() => {
    setDraft({});
    setShown(today);
    setPicked(next === today ? null : next);
  });
  const stay = () => { setSheet(false); setPicked(shown); };
  const put = useCallback((child: number, base: Mark | null, mark: Mark | null) => setDraft((d) => {
    const next = { ...d };
    if (mark === base) delete next[child];
    else next[child] = mark;
    return next;
  }), []);

  const label = reg ? `${reg.class_name}-${reg.section_name}` : day.data?.sections.filter((s) => s.section_id === id).map((s) => `${s.class_name}-${s.section_name}`)[0];
  const first = day.data?.year_starts_on;
  // A refused one stands in the list itself, except when there is no list because this class is not theirs any more
  const inPage = reg || canCompare(refused);
  const sentAt = sent[place(id, on)];
  const save = async (based_on: number | null, all: OneMark[]) => {
    // Midnight has come while the question was open. The page then asks what to do
    if (picked === null && todayNow() !== on) return;
    await saveRegister({ section_id: id, label: label ?? "", on, based_on, marks: all });
    setDraft({});
  };

  return (
    <Screen
      row={<TopBar />}
      title={label ? t("attendance.of", { label }) : t("home.attendance")}
      bar={reg && !refused && (edits || entry) && (
        <Bar absent={absent} onSend={edits && (dirty || !saved) ? () => setSheet(true) : undefined}>
          {entry ? <Status icon={CloudUpload} text={t("attendance.kept")} /> : sentAt ? <Status icon={Check} text={t("attendance.sent", { at: at(sentAt) })} />
            : reg.saved && <Status icon={Check} text={t("attendance.markedBy", { at: at(reg.saved.at), by: reg.saved.by })} />}
        </Bar>
      )}
    >
      {top?.(leave)}
      <Stepper
        before={t("attendance.dayBefore")} after={t("attendance.dayAfter")}
        onBefore={first && on > first ? () => open(addDays(on, -1)) : undefined}
        onAfter={on < today ? () => open(addDays(on, 1)) : undefined}
      >
        <DayTitle on={on} today={on === today} />
      </Stepper>
      <Notes except={inPage ? { section_id: id, on } : undefined} />
      {q.isPending ? <Loading /> : !reg ? (
        <>
          <NoRegister error={q.error} past={on !== today} retry={() => void q.refetch()} />
          {canCompare(refused) && !isAway(q.error) && <Refused entry={refused!} lost />}
        </>
      ) : (
        <>
          {reg.kept && !q.isPlaceholderData && (
            <View style={s.line}><WifiOff size={20} color={c.ink} /><T kind="small" style={s.fill}>{t("attendance.keptList")}</T></View>
          )}
          <ErrorLine error={q.error} />
          {refused ? <Compare key={refused.client_id} mine={refused} reg={reg} settled={!q.isPlaceholderData && !q.isFetching} send={(all) => save(reg.version ?? null, all)} /> : (
            <>
              {!edits && !entry && <Reason reg={reg} marks={marksClasses(me)} today={today} />}
              {edits && <T>{t(saved ? "attendance.change" : "attendance.allPresent")}</T>}
              {/* Nobody is present on a day without school */}
              {(!reg.closed || entry) && (
                <Children key={on}>
                  {rows.map((x) => <Child key={x.id} row={x} base={startMark(x, saved)} mark={markOf(x)} put={edits ? put : undefined} onMore={setMore} />)}
                </Children>
              )}
            </>
          )}
          <Confirm open={sheet && !turned} on={on} label={label ?? ""} marks={marks} there={reg} onClose={() => setSheet(false)} save={() => save(entry ? entry.based_on : reg.version ?? null, marks)} />
        </>
      )}
      <Popup open={!!more} title={more ? localName(more) : ""} onClose={() => setMore(undefined)}>
        <View style={s.picks} accessibilityRole="radiogroup">
          {more && [...allMarks, null].map((mark) => (
            <Pick key={mark ?? ""} mark={mark} on={markOf(more) === mark} onPress={() => { put(more.id, startMark(more, saved), mark); setMore(undefined); }} />
          ))}
        </View>
      </Popup>
      <Popup open={!!asked && dirty} title={t("attendance.leaveTitle")} onClose={() => setAsked(undefined)}>
        <T>{t("attendance.leaveText", { day: dayText(on) })}</T>
        <Button text={t("attendance.leaveStay")} onPress={() => setAsked(undefined)} />
        <Button kind="quiet" text={t("attendance.leaveGo")} onPress={() => { setDraft({}); setAsked(undefined); asked?.go(); }} />
      </Popup>
      <Popup open={turned && dirty && !asked} title={t("attendance.newDay")} onClose={stay}>
        <T>{t("attendance.newDayText", { today: dayText(today), day: dayText(shown) })}</T>
        <Button text={t("attendance.newDayStay", { day: dayText(shown) })} onPress={stay} />
        <Button kind="quiet" text={t("attendance.newDayGo")} onPress={() => setDraft({})} />
      </Popup>
    </Screen>
  );
}

/** Monday, large, and its date */
export function DayTitle({ on, today }: { on: string; today: boolean }) {
  const { t } = useTranslation();
  return (
    <>
      <T kind="heading" style={s.weekday} numberOfLines={1} adjustsFontSizeToFit>{weekdayText(on)}</T>
      <View style={s.date}>
        <T kind="number">{dayText(on)}</T>
        {today && <View style={s.today}><T kind="small" color={c.white} style={s.todayText}>{t("attendance.today")}</T></View>}
      </View>
    </>
  );
}

/** The first ones at once, the others right after, so that a big class opens without a wait. */
function Children({ children }: { children: ReactNode[] }) {
  const count = useDeferredValue(children.length, 12);
  return <View style={s.list}>{children.slice(0, count)}</View>;
}

/** The whole line can be pressed: present or absent. The dots have the other marks. No light or shadow here, there can be 80 of them. */
const Child = memo(function Child({ row, base, mark, put, onMore }: {
  row: RegisterRow; base: Mark | null; mark: Mark | null; put?: (id: number, base: Mark | null, mark: Mark | null) => void; onMore: (row: RegisterRow) => void;
}) {
  const { t } = useTranslation();
  const dark = mark === "ABSENT";
  const color = dark ? c.white : c.ink;
  const word = t(`attendance.mark.${mark ?? "NONE"}`);
  const name = localName(row);
  return (
    <View style={[s.child, dark && s.dark]}>
      <Pressable
        style={s.press} disabled={!put} onPress={() => put?.(row.id, base, mark === "PRESENT" ? "ABSENT" : "PRESENT")}
        accessibilityRole={put && "button"} accessibilityLabel={`${row.roll_no ?? ""} ${name}, ${word}`}
      >
        <T kind="strong" color={color} style={s.roll}>{row.roll_no ?? ""}</T>
        <T kind="strong" color={color} numberOfLines={2} style={s.fill}>{name}</T>
        <View style={s.mark}>
          <Sign mark={mark} size={36} turned={dark} />
          <T kind="small" color={color} numberOfLines={1} adjustsFontSizeToFit style={s.word}>{word}</T>
        </View>
      </Pressable>
      {put && (
        <Pressable style={s.dots} accessibilityRole="button" accessibilityLabel={t("attendance.other", { name })} onPress={() => onMore(row)}>
          <Ellipsis size={26} color={color} />
        </Pressable>
      )}
    </View>
  );
});

function Pick({ mark, on, onPress }: { mark: Mark | null; on: boolean; onPress: () => void }) {
  const { t } = useTranslation();
  return (
    <Pressable accessibilityRole="radio" accessibilityState={{ checked: on }} onPress={onPress} style={[s.pick, on && s.picked]}>
      <Sign mark={mark} size={38} />
      <T kind="strong" style={s.fill}>{t(`attendance.mark.${mark ?? "NONE"}`)}</T>
      {on && <Check size={24} color={c.ink} />}
    </Pressable>
  );
}

/** Always in sight: how many are absent, and what can be done or was done. */
function Bar({ absent, onSend, children }: { absent: number; onSend?: () => void; children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <View style={[black, s.bar]}>
      <View accessible accessibilityLiveRegion="polite" style={s.absent}>
        <T kind="number" color={c.white} style={s.big}>{number(absent)}</T>
        <T kind="small" color={c.white}>{t("attendance.mark.ABSENT")}</T>
      </View>
      <View style={s.fill}>{onSend ? <Button kind="quiet" icon={Send} text={t("attendance.send")} onPress={onSend} /> : children}</View>
    </View>
  );
}

const Status = ({ icon: Icon, text }: { icon: typeof Check; text: string }) => (
  <View style={s.status} accessibilityLiveRegion="polite"><Icon size={22} color={c.white} /><T kind="small" color={c.white} style={s.fill}>{text}</T></View>
);

/** The names once more before they go out: a message to parents cannot be taken back. */
function Confirm({ open, on, label, marks, there, onClose, save }: { open: boolean; on: string; label: string; marks: OneMark[]; there: ShownRegister; onClose: () => void; save: () => Promise<void> }) {
  const { t } = useTranslation();
  const { height } = useWindowDimensions();
  const m = useMutation({ mutationFn: save, onSuccess: onClose });
  const { absent, notAnyMore } = messages(marks, there.students);
  const change = !!there.saved;
  const nothing = marks.every((x) => !x.mark);
  const close = () => { m.reset(); onClose(); };
  return (
    <Popup open={open} title={t(change ? "attendance.sureChange" : "attendance.sure")} onClose={close}>
      <T kind="strong">{t("attendance.of", { label })}, {weekdayText(on)} {dayText(on)}</T>
      <ScrollView style={{ maxHeight: height * 0.42, flexGrow: 0 }} contentContainerStyle={s.names}>
        {absent.length > 0 ? <Names text={t(change ? "attendance.newlyAbsent" : "attendance.areAbsent", { n: number(absent.length) })} rows={absent} />
          : <T>{t(change ? "attendance.noneNew" : "attendance.noneAbsent")}</T>}
        {notAnyMore.length > 0 && <Names text={t("attendance.notAnyMore", { n: number(notAnyMore.length) })} rows={notAnyMore} />}
      </ScrollView>
      <ErrorLine error={nothing ? errorText(new Failure("nothing_marked")) : m.error} />
      {!nothing && <Button icon={Send} text={t("attendance.send")} busy={m.isPending} onPress={() => m.mutate()} />}
      <Button kind="quiet" text={t("app.back")} onPress={close} />
    </Popup>
  );
}

const Names = ({ text, rows }: { text: string; rows: RegisterRow[] }) => (
  <>
    <T>{text}</T>
    {rows.map((x) => <View key={x.id} style={s.name}><T kind="strong" style={s.rollSmall}>{x.roll_no ?? ""}</T><T kind="strong" style={s.fill}>{localName(x)}</T></View>)}
  </>
);

/** Why this day can only be looked at */
function Reason({ reg, marks, today }: { reg: ShownRegister; marks: boolean; today: string }) {
  const { t } = useTranslation();
  const tooOld = addDays(reg.on, DAYS_LATE) < today;
  const text = reg.closed ? t(reg.may === "WITH_REASON" ? "attendance.closedReason" : "error.school_closed")
    : reg.may === "WITH_REASON" ? t("attendance.withReason")
    : reg.saved?.corrected ? t("attendance.corrected")
    : !marks ? t("attendance.onlyLook")
    : reg.saved ? t("error.attendance_closed")
    : tooOld ? t("error.day_too_old") : t("attendance.onlyLook");
  return (
    <Box>
      {reg.saved && <T kind="strong">{t("attendance.markedBy", { at: at(reg.saved.at), by: reg.saved.by })}</T>}
      {!reg.saved && <T kind="strong">{reg.closed ? `${t("attendance.noSchool")}: ${whyClosed(reg.closed)}` : t("attendance.notMarked")}</T>}
      <T>{text}</T>
    </Box>
  );
}

function NoRegister({ error, past, retry }: { error: unknown; past: boolean; retry: () => void }) {
  const { t } = useTranslation();
  return (
    <>
      <Problem error={error} retry={retry} />
      {isAway(error) && <T color={c.muted} style={s.center}>{t(past ? "attendance.onlyToday" : "attendance.openOnce")}</T>}
    </>
  );
}

/** Somebody else was faster, or the office was. Shows whose mark differs; the teacher decides. */
function Compare({ mine, reg, settled, send }: { mine: Entry; reg: ShownRegister; settled: boolean; send: (marks: OneMark[]) => Promise<void> }) {
  const { t } = useTranslation();
  const [sheet, setSheet] = useState(false);
  const drop = useMutation({ mutationFn: () => removeEntry(mine.client_id) });
  // Only the server can say what is there now
  const known = settled && !reg.kept;
  const compares = canCompare(mine);
  const other = compares && known ? differences(mine.marks, reg.students) : [];
  const same = compares && known && !other.length;
  const mayOwn = mine.code === "attendance_changed" && known && reg.may === "SAVE" && !same;
  const here = new Set(reg.students.map((x) => x.id));
  const marks = mine.marks.filter((x) => here.has(x.id));
  return (
    <Box style={s.refused}>
      <RefusedText code={mine.code ?? "unknown"} />
      {!compares && <MyMarks entry={mine} rows={reg.students} />}
      {known && reg.saved && <T kind="strong">{t("attendance.markedBy", { at: at(reg.saved.at), by: reg.saved.by })}</T>}
      {compares && !settled && <Loading />}
      {compares && settled && !known && <T kind="strong">{t("attendance.compareOnline")}</T>}
      {same && <T kind="strong">{t("attendance.same")}</T>}
      {other.map((x) => (
        <View key={x.row.id} style={s.other}>
          <T kind="strong">{x.row.roll_no ?? ""} {localName(x.row)}</T>
          <View style={s.sides}>
            <Side text={t("attendance.there")} mark={x.there} />
            <Side text={t("attendance.mine")} mark={x.mine} />
          </View>
        </View>
      ))}
      {mine.code === "attendance_changed" && other.length > 0 && !mayOwn && <T>{t("attendance.tellOffice")}</T>}
      <ErrorLine error={drop.error} />
      {(known || !compares) && <Button text={t(same ? "app.done" : compares ? "attendance.keepThere" : "attendance.remove")} busy={drop.isPending} onPress={() => drop.mutate()} />}
      {mayOwn && <Button kind="quiet" icon={Send} text={t("attendance.sendMine")} onPress={() => setSheet(true)} />}
      <Confirm open={sheet} on={mine.on} label={mine.label} marks={marks} there={reg} onClose={() => setSheet(false)} save={() => send(marks)} />
    </Box>
  );
}

const Side = ({ text, mark }: { text: string; mark: Mark | null }) => {
  const { t } = useTranslation();
  return (
    <View style={s.half} accessible>
      <Sign mark={mark} size={34} />
      <View style={s.fill}><T kind="small" color={c.muted}>{text}</T><T kind="small" style={s.strong}>{t(`attendance.mark.${mark ?? "NONE"}`)}</T></View>
    </View>
  );
};

const s = StyleSheet.create({
  fill: { flex: 1 },
  center: { textAlign: "center" },
  strong: { fontWeight: "600" },
  weekday: { fontSize: 28, lineHeight: 42 },
  date: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", alignItems: "center", columnGap: 10 },
  today: { backgroundColor: c.ink, borderRadius: 13, paddingHorizontal: 12 },
  todayText: { lineHeight: 26, fontWeight: "600" },
  line: { flexDirection: "row", alignItems: "center", gap: 10 },
  list: { gap: 8 },
  child: { flexDirection: "row", borderRadius: 22, borderCurve: "continuous", borderWidth: 1.5, borderColor: c.line, backgroundColor: c.white, minHeight: 66 },
  dark: { backgroundColor: c.ink, borderColor: c.ink },
  press: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 12, paddingVertical: 6 },
  roll: { minWidth: 28, textAlign: "center" },
  mark: { width: 76, alignItems: "center", paddingRight: 2 },
  word: { fontSize: 12, lineHeight: 18, fontWeight: "600" },
  dots: { width: 52, alignItems: "center", justifyContent: "center" },
  picks: { gap: 8 },
  pick: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 56, paddingHorizontal: 14, borderRadius: 22, borderCurve: "continuous", borderWidth: 1.5, borderColor: c.line },
  picked: { borderWidth: 3, borderColor: c.ink },
  bar: { borderRadius: 34, padding: 12, paddingLeft: 22, flexDirection: "row", alignItems: "center", gap: 18 },
  absent: { alignItems: "center" },
  big: { fontSize: 28, lineHeight: 36 },
  status: { minHeight: 56, flexDirection: "row", alignItems: "center", gap: 10 },
  names: { gap: 8 },
  name: { flexDirection: "row", gap: 10 },
  rollSmall: { minWidth: 30 },
  refused: { borderWidth: 2, borderColor: c.ink },
  other: { gap: 8, borderTopWidth: 1, borderColor: c.line, paddingTop: 12 },
  sides: { flexDirection: "row", gap: 10 },
  half: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8 },
});
