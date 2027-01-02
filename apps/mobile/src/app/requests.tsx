import { get, keepClientId, localName, number, when, type Schema } from "@vidya/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { uuid } from "expo";
import { router, useLocalSearchParams } from "expo-router";
import Plus from "lucide-react-native/icons/plus";
import Send from "lucide-react-native/icons/send";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { api, type Me } from "@/api";
import { c } from "@/colors";
import { useAsk } from "@/homework";
import { may, seesOwnRequests, seesParentRequests, useMe } from "@/session";
import { TopBar } from "@/TopBar";
import { Box, Button, Choice, ErrorLine, Field, Heading, Loading, Popup, Problem, Screen, T, usePull } from "@/ui";

// "Write to the school": parents write a complaint, a request or a suggestion and read the answer here. With `view=staff` the
// requests of all parents that wait, for whoever answers them. Plan and rules: docs/REQUESTS.md

type Mine = Schema["MyRequest"];
type Kind = Schema["RequestKind"];
type Row = Schema["ParentRequestRow"];

const KINDS: Kind[] = ["COMPLAINT", "REQUEST", "SUGGESTION"];
const MESSAGE_MAX = 1000;

const loadMine = () => get(api.GET("/api/v1/me/requests", { params: { query: { size: 100 } } }));
const loadWaiting = () => get(api.GET("/api/v1/requests", { params: { query: { status: "WAITING", size: 100 } } }));

export default function RequestsPage() {
  const { t } = useTranslation();
  const me = useMe();
  const { view, form, about } = useLocalSearchParams<{ view?: string; form?: string; about?: string }>();
  const family = seesOwnRequests(me);
  const office = seesParentRequests(me);
  const waiting = useQuery({ queryKey: ["requests", "waiting"], queryFn: loadWaiting, enabled: office });
  if (family && form) return <WriteForm key={about ?? ""} about={about} />;
  const staff = office && (!family || view === "staff");
  const n = waiting.data?.waiting ?? 0;
  const top = office && family && (
    <View style={s.choices} accessibilityRole="radiogroup">
      <Choice text={t("home.writeSchool")} on={!staff} onPress={() => router.setParams({ view: "mine" })} />
      <Choice text={n ? `${t("desk.staffTitle")} (${number(n)})` : t("desk.staffTitle")} on={staff} onPress={() => router.setParams({ view: "staff" })} />
    </View>
  );
  return staff ? <Waiting top={top} /> : <MyRequests top={top} />;
}

// ── A parent ────────────────────────────────────────────────────────────────

function MyRequests({ top }: { top: React.ReactNode }) {
  const { t } = useTranslation();
  const me = useMe();
  const q = useQuery({ queryKey: ["requests", "mine"], queryFn: loadMine });
  const [again, setAgain] = useState<Mine | null>(null);
  const [closing, setClosing] = useState<Mine | null>(null);
  const d = q.data;
  return (
    <Screen row={<TopBar />} title={t("desk.title")} refreshControl={usePull(q.refetch)}>
      {top}
      <T color={c.muted}>{t("desk.intro")}</T>
      {me.modules.includes("REQUESTS") && <Button icon={Plus} text={t("desk.write")} onPress={() => router.push({ pathname: "/requests", params: { form: "new" } })} />}
      {q.isPending ? <Loading /> : !d ? <Problem error={q.error} retry={() => void q.refetch()} /> : (
        <>
          <ErrorLine error={q.error} />
          {!d.rows.length && <Box><T>{t("desk.nothingYet")}</T></Box>}
          {d.rows.map((r) => <Written key={r.id} r={r} me={me} onAgain={() => setAgain(r)} onClose={() => setClosing(r)} />)}
        </>
      )}
      {again && <WriteAgain key={again.id} r={again} onClose={() => setAgain(null)} />}
      {closing && <CloseMine key={closing.id} r={closing} onClose={() => setClosing(null)} />}
    </Screen>
  );
}

function Written({ r, me, onAgain, onClose }: { r: Mine; me: Me; onAgain: () => void; onClose: () => void }) {
  const { t } = useTranslation();
  const child = me.students.find((x) => x.id === r.student_id);
  const on = me.modules.includes("REQUESTS");
  return (
    <Box>
      <T kind="small" color={c.muted}>{t(`desk.kind.${r.kind}`)} · {child ? localName(child) : t("desk.noChild")}</T>
      <T kind="strong">{t(`desk.status.${r.status}`)}</T>
      <Said who={t("desk.youWrote")} at={r.created_at} text={r.message} />
      {r.replies.map((x, i) => <Said key={i} who={x.from_school ? t("desk.fromSchool") : t("desk.youWrote")} at={x.created_at} text={x.message} school={x.from_school} />)}
      {on && <Button kind="quiet" text={t("desk.writeAgain")} onPress={onAgain} />}
      {on && r.status !== "CLOSED" && <Button kind="quiet" text={t("desk.closeMine")} onPress={onClose} />}
    </Box>
  );
}

function Said({ who, at, text, school }: { who: string; at: string; text: string; school?: boolean }) {
  return (
    <View style={[s.said, school && s.school]} accessible>
      <T kind="small" color={c.muted}>{who}, {when(at)}</T>
      <T>{text}</T>
    </View>
  );
}

/** `about`: a first text, such as the photo of an event that a parent wants removed. */
function WriteForm({ about }: { about?: string }) {
  const { t } = useTranslation();
  const me = useMe();
  const client = useQueryClient();
  const [kind, setKind] = useState<Kind>(about ? "REQUEST" : "COMPLAINT");
  const [child, setChild] = useState<number | null>(me.students.length === 1 ? me.students[0]!.id : null);
  const [message, setMessage] = useState(about ?? "");
  const [missing, setMissing] = useState(false);
  const sent = useRef<{ kind: Kind; student_id: number | null; message: string; client_id: string }>(undefined);
  const m = useMutation({
    mutationFn: () => {
      // A lost answer and a second press are one request on the server
      sent.current = keepClientId(sent.current, { kind, student_id: child, message: message.trim() }, uuid.v4);
      return get(api.POST("/api/v1/me/requests", { body: sent.current }));
    },
    onSettled: () => void client.invalidateQueries({ queryKey: ["requests"] }),
  });
  const { question, free } = useAsk(!m.isSuccess && !!message.trim(), m.isPending);
  const send = () => m.mutate(undefined, { onSuccess: () => { free(); router.back(); } });
  const edit = <V,>(set: (v: V) => void) => (v: V) => { if (m.isPending) return; if (m.isError) m.reset(); setMissing(false); set(v); };
  return (
    <Screen row={<TopBar />} title={t("desk.new")}>
      <Box>
        <T kind="small" style={s.strong}>{t("desk.kindLabel")}</T>
        <View style={s.choices} accessibilityRole="radiogroup">
          {KINDS.map((k) => <Choice key={k} text={t(`desk.kind.${k}`)} on={kind === k} onPress={() => edit(setKind)(k)} />)}
        </View>
      </Box>
      <Box>
        <T kind="small" style={s.strong}>{t("desk.child")}</T>
        <View style={s.choices} accessibilityRole="radiogroup">
          {me.students.map((x) => <Choice key={x.id} text={localName(x)} on={child === x.id} onPress={() => edit(setChild)(x.id)} />)}
          <Choice text={t("desk.noChild")} on={child === null} onPress={() => edit(setChild)(null)} />
        </View>
      </Box>
      <Box>
        <Field label={t("desk.message")} help={t("desk.messageHelp")} value={message} onChangeText={edit(setMessage)} maxLength={MESSAGE_MAX} autoCapitalize="sentences" autoCorrect multiline style={s.long} />
      </Box>
      <ErrorLine error={missing ? t("error.empty_message") : m.error} />
      {m.isError && <T kind="small" color={c.muted}>{t("desk.lostAnswer")}</T>}
      <Button icon={Send} text={t("desk.sendToSchool")} busy={m.isPending} onPress={() => (message.trim() ? send() : setMissing(true))} />
      {question}
    </Screen>
  );
}

function WriteAgain({ r, onClose }: { r: Mine; onClose: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [text, setText] = useState("");
  const m = useMutation({
    mutationFn: () => get(api.POST("/api/v1/me/requests/{id}/replies", { params: { path: { id: r.id } }, body: { message: text.trim() } })),
    onSettled: () => void client.invalidateQueries({ queryKey: ["requests"] }),
  });
  return (
    <Popup open title={t("desk.writeAgain")} onClose={() => !m.isPending && onClose()}>
      <Field label={t("desk.message")} help={t("desk.messageHelp")} value={text} onChangeText={setText} maxLength={MESSAGE_MAX} autoCapitalize="sentences" autoCorrect multiline style={s.long} />
      <ErrorLine error={m.error} />
      <Button icon={Send} text={t("desk.sendToSchool")} busy={m.isPending} onPress={() => text.trim() && m.mutate(undefined, { onSuccess: onClose })} />
    </Popup>
  );
}

function CloseMine({ r, onClose }: { r: Mine; onClose: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const m = useMutation({
    mutationFn: () => get(api.PUT("/api/v1/me/requests/{id}/close", { params: { path: { id: r.id } } })),
    onSettled: () => void client.invalidateQueries({ queryKey: ["requests"] }),
  });
  return (
    <Popup open title={t("desk.closeMine")} onClose={() => !m.isPending && onClose()}>
      <T>{t("desk.closeText")}</T>
      <ErrorLine error={m.error} />
      <Button text={t("desk.close")} busy={m.isPending} onPress={() => m.mutate(undefined, { onSuccess: onClose })} />
    </Popup>
  );
}

// ── Whoever answers ─────────────────────────────────────────────────────────

function Waiting({ top }: { top: React.ReactNode }) {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["requests", "waiting"], queryFn: loadWaiting });
  const [open, setOpen] = useState<Row | null>(null);
  const d = q.data;
  return (
    <Screen row={<TopBar />} title={t("desk.staffTitle")} refreshControl={usePull(q.refetch)}>
      {top}
      {q.isPending ? <Loading /> : !d ? <Problem error={q.error} retry={() => void q.refetch()} /> : (
        <>
          <ErrorLine error={q.error} />
          {!d.rows.length && <Box><T>{t("desk.noneWaiting")}</T></Box>}
          {d.rows.map((r) => (
            <Box key={r.id}>
              <T kind="small" color={c.muted}>{t(`desk.kind.${r.kind}`)} · {r.student ? localName(r.student) : t("desk.aboutNobody")}{r.student?.class_name ? `, ${r.student.class_name}-${r.student.section_name}` : ""}</T>
              <T kind="strong">{r.written_by}</T>
              <T numberOfLines={3}>{r.message}</T>
              <T kind="small" color={c.muted}>{when(r.updated_at)}</T>
              <Button kind="quiet" text={t("desk.answer")} onPress={() => setOpen(r)} />
            </Box>
          ))}
        </>
      )}
      {open && <AnswerOne key={open.id} id={open.id} onClose={() => setOpen(null)} />}
    </Screen>
  );
}

function AnswerOne({ id, onClose }: { id: number; onClose: () => void }) {
  const { t } = useTranslation();
  const me = useMe();
  const client = useQueryClient();
  const [text, setText] = useState("");
  const q = useQuery({ queryKey: ["requests", "one", id], queryFn: () => get(api.GET("/api/v1/requests/{id}", { params: { path: { id } } })) });
  const m = useMutation({
    mutationFn: () => get(api.POST("/api/v1/requests/{id}/replies", { params: { path: { id } }, body: { message: text.trim(), internal: false } })),
    onSettled: () => void client.invalidateQueries({ queryKey: ["requests"] }),
  });
  const r = q.data;
  return (
    <Popup open title={r ? `${t(`desk.kind.${r.kind}`)}: ${r.written_by}` : t("desk.staffTitle")} onClose={() => !m.isPending && onClose()}>
      {!r ? (q.isError ? <ErrorLine error={q.error} /> : <Loading />) : (
        <>
          <Said who={r.written_by} at={r.created_at} text={r.message} />
          {r.replies.map((x, i) => <Said key={i} who={x.internal ? `${x.by} · ${t("desk.note")}` : x.from_family ? r.written_by : x.by} at={x.created_at} text={x.message} school={!x.from_family} />)}
          {may(me, "ANSWER_REQUESTS") && (
            <>
              <Heading>{t("desk.answer")}</Heading>
              <Field label={t("desk.answer")} help={t("desk.answerHelp")} value={text} onChangeText={setText} maxLength={MESSAGE_MAX} autoCapitalize="sentences" autoCorrect multiline style={s.long} />
              <ErrorLine error={m.error} />
              <Button icon={Send} text={t("desk.send")} busy={m.isPending} onPress={() => text.trim() && m.mutate(undefined, { onSuccess: onClose })} />
            </>
          )}
        </>
      )}
    </Popup>
  );
}

const s = StyleSheet.create({
  strong: { fontWeight: "600" },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  long: { minHeight: 110, textAlignVertical: "top" },
  said: { gap: 2, borderLeftWidth: 3, borderColor: c.line, paddingLeft: 12 },
  school: { borderColor: c.ink },
});
