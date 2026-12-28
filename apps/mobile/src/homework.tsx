import { addDays, dueText, errorText, get, isLost, textParts, Failure, type HomeworkCheck } from "@vidya/shared";
import { useQuery } from "@tanstack/react-query";
import { usePreventRemove } from "expo-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Linking, StyleSheet, View } from "react-native";
import { api } from "./api";
import { useToday } from "./attendance";
import { c } from "./colors";
import { CheckSign } from "./marks";
import { may, useMe } from "./session";
import { Button, Popup, T } from "./ui";

// What the pages for assignments share. All their queries begin with "homework"

export const oneKey = (id: number) => ["homework", "one", id];
export const useAssignment = (id: number, enabled = true) =>
  useQuery({ queryKey: oneKey(id), queryFn: () => get(api.GET("/api/v1/homework/{id}", { params: { path: { id } } })), enabled });

/** Where somebody may set work, and in which subjects */
export function usePlaces() {
  const enabled = may(useMe(), "SET_HOMEWORK");
  return useQuery({ queryKey: ["homework", "places"], queryFn: () => get(api.GET("/api/v1/homework/places")), enabled });
}

type Page<R> = { rows: R[]; total: number };
export const nextPage = (last: Page<unknown>, all: Page<unknown>[]) =>
  last.rows.length && all.reduce((n, p) => n + p.rows.length, 0) < last.total ? all.length + 1 : undefined;
/** A new one pushes others on to the next page, where they come a second time. */
export const rowsOf = <R extends { id: number }>(pages: Page<R>[] = []) => [...new Map(pages.flatMap((p) => p.rows).map((r) => [r.id, r])).values()];

export const codeOf = (e: unknown) => (e instanceof Failure ? e.code : null);
/** Says first that nothing was saved, or that nobody knows: there is no list of things to send later, as attendance has one. */
export function useNotSaved() {
  const { t } = useTranslation();
  return (e: unknown) => {
    const code = codeOf(e);
    return !e ? null : isLost(e) ? t("homework.lost") : code === "homework_exists" || code === "homework_changed" ? errorText(e) : `${t("homework.notSaved")} ${code === "not_found" ? t("homework.again") : errorText(e)}`;
  };
}

/** Asks before something is lost that is not saved. While it is being saved (`busy`) nobody leaves: it could be saved all the same. `free` lets the page close without the question. */
export function useAsk(dirty: boolean, busy: boolean) {
  const { t } = useTranslation();
  const [asked, setAsked] = useState<{ go: () => void }>();
  const free = usePreventRemove(dirty || busy, ({ repeat }) => setAsked({ go: repeat }));
  const question = (
    <Popup open={!!asked && (dirty || busy)} title={t("homework.leaveTitle")} onClose={() => setAsked(undefined)}>
      <T>{t(busy ? "homework.saving" : "homework.leaveText")}</T>
      <Button text={t("attendance.leaveStay")} onPress={() => setAsked(undefined)} />
      {!busy && <Button kind="quiet" text={t("attendance.leaveGo")} onPress={() => { setAsked(undefined); asked?.go(); }} />}
    </Popup>
  );
  return { question, free };
}

/** From here on a text is folded */
const LONG = 220;
const LINES = 5;
/** The text of an assignment. What starts with https:// can be pressed. */
export function Body({ text, fold }: { text: string; fold?: boolean }) {
  const { t } = useTranslation();
  const [all, setAll] = useState(!fold || (text.length <= LONG && text.split("\n").length <= LINES));
  return (
    <>
      <T numberOfLines={all ? undefined : LINES}>
        {textParts(text).map(({ text: part, link }, i) => (link ? <T key={i} style={s.link} accessibilityRole="link" onPress={() => void Linking.openURL(link).catch(() => undefined)}>{part}</T> : part))}
      </T>
      {!all && <Button kind="link" text={t("homework.showAll")} onPress={() => setAll(true)} />}
    </>
  );
}

/** Black when it is today, with an edge while there is time, plain when it is over */
export function LastDay({ on }: { on: string }) {
  const { t } = useTranslation();
  const today = useToday();
  const now = on === today;
  return (
    <View style={[s.last, on >= today && s.open, now && s.now]}>
      <T kind="small" color={now ? c.white : on < today ? c.muted : c.ink} style={on <= addDays(today, 1) && on >= today && s.strong}>{t("homework.due", { day: dueText(on, today) })}</T>
    </View>
  );
}

/** What the teacher has noted about the child, for its family */
export function Noted({ check, remarks }: { check: HomeworkCheck; remarks?: string | null }) {
  const { t } = useTranslation();
  return (
    <View style={s.noted} accessible>
      <CheckSign check={check} size={36} />
      <View style={s.fill}>
        <T kind="strong">{t(`homework.check.${check}`)}</T>
        {!!remarks && <T>{remarks}</T>}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  strong: { fontWeight: "600" },
  link: { fontWeight: "600", textDecorationLine: "underline" },
  last: { alignSelf: "flex-start", borderRadius: 14, paddingVertical: 2 },
  open: { borderWidth: 1.5, borderColor: c.field, paddingHorizontal: 12 },
  now: { backgroundColor: c.ink, borderColor: c.ink },
  noted: { flexDirection: "row", alignItems: "center", gap: 12, borderTopWidth: 1, borderColor: c.line, paddingTop: 14 },
});
