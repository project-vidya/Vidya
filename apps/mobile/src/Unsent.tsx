import { Failure, dayText, errorText, isOpen, localName, notPresent, number, unsent, type Entry, type Mark, type RegisterRow } from "@vidya/shared";
import { useMutation } from "@tanstack/react-query";
import { router } from "expo-router";
import CircleAlert from "lucide-react-native/icons/circle-alert";
import CloudUpload from "lucide-react-native/icons/cloud-upload";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { keptNames, removeEntry, useAttendance } from "./attendance";
import { c } from "./colors";
import { Sign } from "./marks";
import { may, seesAttendance, useMe, uses } from "./session";
import { Box, Button, ErrorLine, Row, Rows, T } from "./ui";

const open = (e: Entry) => router.push({ pathname: "/attendance", params: { section: e.section_id, on: e.on } });

/** On the home page: something of the attendance has not reached the school. */
export function Unsent() {
  const { t } = useTranslation();
  const me = useMe();
  const { entries } = useAttendance();
  const waits = entries.filter(isOpen).length;
  const others = entries.length - waits;
  if (!entries.length) return null;
  // The part is switched off, so there is no page to look at it
  if (!seesAttendance(me)) return <Notes />;
  const go = () => router.push("/attendance");
  return (
    <Rows>
      {waits > 0 && <Row icon={CloudUpload} text={t("attendance.notSent", { n: number(waits) })} onPress={go} />}
      {others > 0 && <Row danger icon={CircleAlert} text={t("attendance.toLook", { n: number(others) })} onPress={go} />}
    </Rows>
  );
}

/** What waits, what was refused, and whose mark was not taken as sent. `except`: the section and day that the page shows itself. */
export function Notes({ except }: { except?: { section_id: number; on: string } }) {
  const { t } = useTranslation();
  const { entries } = useAttendance();
  const others = entries.filter((e) => e.state === "left_out" || e.section_id !== except?.section_id || e.on !== except.on);
  const waits = others.filter(isOpen);
  return (
    <>
      {others.map((e) => (e.state === "refused" ? <Refused key={e.client_id} entry={e} /> : e.state === "left_out" && <LeftOut key={e.client_id} entry={e} />))}
      {waits.length > 0 && (
        <Box>
          <View style={s.head}>
            <CloudUpload size={22} color={c.ink} />
            <T kind="strong" style={s.fill}>{t("attendance.kept")}</T>
          </View>
          {waits.map((e) => <T key={e.client_id}>{t("attendance.of", { label: e.label })}, {dayText(e.on)}</T>)}
        </Box>
      )}
    </>
  );
}

/** Codes with a text that says what to do. The others get the text of the error. */
const KNOWN = ["attendance_changed", "attendance_closed", "forbidden", "not_found", "module_off", "day_too_old", "day_ahead", "day_outside_year", "school_closed"];

/** Refused because the school has something else for this day: the two can be compared. */
export const canCompare = (e?: Entry) => e?.code === "attendance_changed" || e?.code === "attendance_closed";

/** `lost`: the class can not be opened any more, so there is nothing to compare with. */
export function Refused({ entry: e, lost }: { entry: Entry; lost?: boolean }) {
  const { t } = useTranslation();
  const me = useMe();
  const code = e.code ?? "unknown";
  const compare = !lost && canCompare(e) && uses(me, "ATTENDANCE") && may(me, "SEE_ATTENDANCE");
  return (
    <Box style={s.refused}>
      <View style={s.head} accessibilityRole="alert">
        <CircleAlert size={22} color={c.red} />
        <T kind="strong" style={s.fill}>{t("attendance.refused", { label: e.label, day: dayText(e.on) })}</T>
      </View>
      <RefusedText code={code} />
      {!compare && <MyMarks entry={e} />}
      {compare ? <Button text={t("attendance.compare")} onPress={() => open(e)} /> : <Remove entry={e} text={t("attendance.remove")} />}
    </Box>
  );
}

export function RefusedText({ code }: { code: string }) {
  const { t } = useTranslation();
  return <T>{KNOWN.includes(code) ? t(`attendance.why.${code}`) : `${errorText(new Failure(code))} ${t("attendance.tellOffice")}`}</T>;
}

/** Whom this person did not mark present, to tell the school office. `rows`: the names that the page has itself. */
export function MyMarks({ entry: e, rows = [] }: { entry: Entry; rows?: RegisterRow[] }) {
  const { t } = useTranslation();
  const { named, counted } = notPresent(e.marks, [...keptNames(e.section_id, e.marks.map((x) => x.id)), ...rows]);
  if (!named.length && !counted.length) return <T kind="strong">{t("attendance.allWerePresent")}</T>;
  return (
    <>
      <T>{t("attendance.notPresent")}</T>
      {named.map(({ row, mark }) => <Marked key={row.id} mark={mark} text={`${row.roll_no ?? ""} ${localName(row)}`.trim()} />)}
      {counted.map(({ mark, n }) => <Marked key={mark ?? ""} mark={mark} text={t(named.length ? "attendance.moreChildren" : "attendance.children", { n: number(n) })} />)}
    </>
  );
}

const Marked = ({ mark, text }: { mark: Mark | null; text: string }) => {
  const { t } = useTranslation();
  return (
    <View style={s.head} accessible>
      <Sign mark={mark} size={34} />
      <View style={s.fill}><T kind="strong">{text}</T><T kind="small">{t(`attendance.mark.${mark ?? "NONE"}`)}</T></View>
    </View>
  );
};

/** Taken, but not as sent */
function LeftOut({ entry: e }: { entry: Entry }) {
  const { t } = useTranslation();
  const of = { label: e.label, day: dayText(e.on) };
  const part = (ids: number[] = [], title: string, text: string) => {
    if (!ids.length) return null;
    const names = keptNames(e.section_id, ids).map((x) => localName(x));
    return (
      <>
        <View style={s.head}>
          <CircleAlert size={22} color={c.ink} />
          <T kind="strong" style={s.fill}>{t(title, of)}</T>
        </View>
        <T>{t(text)}</T>
        {names.map((x, i) => <T key={i} kind="strong">{x}</T>)}
        {names.length < ids.length && <T kind="strong">{t(names.length ? "attendance.moreChildren" : "attendance.children", { n: number(ids.length - names.length) })}</T>}
      </>
    );
  };
  return (
    <Box style={s.refused}>
      {part(e.left_out, "attendance.leftOut", "attendance.leftOutText")}
      {part(e.leave_instead, "studentLeave.instead", "studentLeave.insteadText")}
      <Remove entry={e} text={t("app.done")} />
    </Box>
  );
}

function Remove({ entry, text }: { entry: Entry; text: string }) {
  const m = useMutation({ mutationFn: () => removeEntry(entry.client_id) });
  return (
    <>
      <ErrorLine error={m.error} />
      <Button kind="quiet" text={text} busy={m.isPending} onPress={() => m.mutate()} />
    </>
  );
}

/** Before logging out: how much has not reached the school */
export const useUnsent = () => unsent(useAttendance().entries).length;

const s = StyleSheet.create({
  fill: { flex: 1 },
  head: { flexDirection: "row", alignItems: "center", gap: 10 },
  refused: { borderWidth: 2, borderColor: c.ink },
});
