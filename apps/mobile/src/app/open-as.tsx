import { get, localName } from "@vidya/shared";
import { useQuery } from "@tanstack/react-query";
import { useFocusEffect } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { api, login } from "@/api";
import { c } from "@/colors";
import { openView } from "@/openAs";
import { OpenPages } from "@/OpenPages";
import { server } from "@/server";
import { may, useMe } from "@/session";
import { TopBar } from "@/TopBar";
import { Box, Button, Choice, ErrorLine, Field, Loading, Problem, Screen, T } from "@/ui";

type Person = { id: number; name: string };
type Open = Person & { view: ReturnType<typeof openView>; owner: number };
const stop = (id: number) => get(api.DELETE("/api/v1/open-as/{id}", { params: { path: { id } } }));

/** Leaving this screen closes the temporary view. The login used for alerts and offline work never changes. */
export default function OpenAs() {
  const { t } = useTranslation();
  const me = useMe();
  const [opened, setOpened] = useState<Open>();
  const [notice, setNotice] = useState("");
  const current = useRef<Open | undefined>(undefined);
  const [focus, setFocus] = useState(0);
  const generation = useRef(0);
  const end = useCallback((expired = false) => {
    const item = current.current;
    if (!item) return;
    current.current = undefined;
    item.view.close();
    setOpened(undefined);
    setNotice("openAs.ended");
    if (!expired && login.ended === item.owner) {
      void stop(item.id).catch(() => setNotice("openAs.stopFailed"));
    }
  }, []);
  useFocusEffect(useCallback(() => {
    setFocus(++generation.current);
    return () => {
      generation.current++;
      setFocus(0);
      end();
    };
  }, [end]));

  const start = async (id: number, reason: string, password: string) => {
    const owner = login.ended;
    const result = await get(api.POST("/api/v1/people/{id}/open-as", { params: { path: { id } }, body: { reason, password } }));
    if (owner !== login.ended) return;
    if (focus !== generation.current) {
      // A notification or Back closed the form while the answer was on its way.
      await stop(result.id);
      return;
    }
    const view = openView(server, result.access_token, result.expires_at, () => end(true));
    current.current = { id: result.id, name: result.name, view, owner };
    setOpened(current.current);
    setNotice("");
  };
  if (opened) return <OpenPages view={opened.view} name={opened.name} end={end} />;
  return (
    <Screen row={<TopBar />} title={t("openAs.title")}>
      {notice && <T kind="strong" accessibilityRole="alert">{t(notice)}</T>}
      <T color={c.muted}>{t("openAs.info")}</T>
      {!me.two_step ? <T kind="strong">{t("openAs.twoStep")}</T> : !!focus && <Picker key={focus} start={start} />}
    </Screen>
  );
}

function Picker({ start }: { start: (id: number, reason: string, password: string) => Promise<void> }) {
  const { t } = useTranslation();
  const me = useMe();
  const children = may(me, "SEE_STUDENTS");
  const office = me.roles.includes("SCHOOL_ADMIN") || !me.roles.includes("TEACHER");
  const parents = office && me.rights.some((r) => r.permission === "SEE_STUDENTS" && r.reach === "SCHOOL");
  const staff = office && may(me, "SEE_STAFF");
  const [colleagues, setColleagues] = useState(!children);
  const [text, setText] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [person, choose] = useState<Person>();
  const [password, setPassword] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const size = 10;
  const results = useQuery({
    queryKey: ["openAs", colleagues, search, page],
    enabled: !!search && !person,
    gcTime: 0,
    queryFn: async () => {
      const params = { query: { search, page, size } };
      if (colleagues) {
        const data = await get(api.GET("/api/v1/staff", { params }));
        const list = data.rows.filter((x) => x.user_id !== me.id && x.is_active && x.has_logged_in && !x.roles.includes("SCHOOL_ADMIN") && !x.roles.includes("PRINCIPAL"))
          .map((x) => ({ id: x.user_id, label: x.login_id, people: [{ id: x.user_id, name: x.name }] }));
        return { total: data.total, list };
      }
      const data = await get(api.GET("/api/v1/students", { params }));
      const list = data.rows.map((x) => {
        const people: Person[] = [];
        if (x.user_id && x.is_active) people.push({ id: x.user_id, name: localName(x) });
        if (parents) for (const p of x.parents) {
          if (p.user_id && p.user_id !== me.id && p.is_active && p.has_logged_in) people.push({ id: p.user_id, name: p.name + " · " + t("people.parent") });
        }
        return { id: x.id, label: [x.student_id, localName(x), x.class_name && x.class_name + "-" + x.section_name].filter(Boolean).join(" · "), people };
      });
      return { total: data.total, list: list.filter((x) => x.people.length) };
    },
  });
  const begin = async () => {
    if (!person || busy) return;
    setBusy(true);
    setError(undefined);
    setPassword("");
    try {
      await start(person.id, reason.trim(), password);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  if (person) return (
    <Box>
      <T kind="heading">{person.name}</T>
      <Field label={t("openAs.reason")} value={reason} maxLength={500} onChangeText={setReason} editable={!busy} />
      <Field label={t("openAs.password")} secret autoComplete="current-password" maxLength={128} value={password} onChangeText={setPassword} editable={!busy} />
      <ErrorLine error={error} />
      {(busy || (!!reason.trim() && !!password)) && <Button text={t("openAs.start", { name: person.name })} busy={busy} onPress={() => void begin()} />}
      {!busy && <Button kind="link" text={t("app.cancel")} onPress={() => { choose(undefined); setReason(""); setPassword(""); setError(undefined); }} />}
    </Box>
  );
  if (!children && !staff) return <T>{t("openAs.empty")}</T>;
  const find = () => { setPage(1); setSearch(text.trim()); };
  return (
    <>
      {children && staff && <View style={s.choices}>{[false, true].map((x) => (
        <Choice key={String(x)} text={t(x ? "nav.staff" : "nav.students")} on={colleagues === x} onPress={() => { setColleagues(x); setText(""); setSearch(""); setPage(1); }} />
      ))}</View>}
      <Field label={t(colleagues ? "people.searchStaff" : "openAs.search")} maxLength={60} value={text} onChangeText={(value) => { setText(value); setSearch(""); }} onSubmitEditing={find} returnKeyType="search" />
      <Button text={t("app.search")} onPress={find} />
      {!!search && (results.isPending ? <Loading /> : results.isError ? <Problem error={results.error} retry={() => void results.refetch()} /> : (
        <>
          {!results.data.list.length && <T>{t("people.none")}</T>}
          {results.data.list.map((row) => (
            <Box key={row.id}>
              <T kind="strong">{row.label}</T>
              {row.people.map((p) => <Button key={p.id} kind="quiet" text={p.name} onPress={() => choose(p)} />)}
            </Box>
          ))}
          {page > 1 && <Button kind="quiet" text={t("app.previous")} onPress={() => setPage(page - 1)} />}
          {results.data.total > page * size && <Button kind="quiet" text={t("app.next")} onPress={() => setPage(page + 1)} />}
        </>
      ))}
    </>
  );
}

const s = StyleSheet.create({ choices: { flexWrap: "wrap", flexDirection: "row", gap: 10 } });
