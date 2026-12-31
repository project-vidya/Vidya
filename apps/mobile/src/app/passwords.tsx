import { get, when, type Schema } from "@vidya/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import KeyRound from "lucide-react-native/icons/key-round";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { api } from "@/api";
import { c } from "@/colors";
import { TopBar } from "@/TopBar";
import { Box, Button, ErrorLine, Halo, Loading, Popup, Problem, Screen, T, usePull } from "@/ui";

type Request = Schema["RequestRow"];
const load = () => get(api.GET("/api/v1/password-requests", { params: { query: { size: 100 } } }));

/** People waiting for a new password, for the office on the phone. The same requests and rules as in the panel: whoever gives a password reads it. */
export default function Passwords() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const q = useQuery({ queryKey: ["passwords", "list"], queryFn: load, refetchOnMount: "always" });
  const [asked, setAsked] = useState<Request | null>(null);
  /** Those given here: the server takes their request away */
  const [given, setGiven] = useState<number[]>([]);
  const m = useMutation({ mutationFn: (r: Request) => get(api.POST("/api/v1/users/reset-passwords", { body: { user_ids: [r.user_id] } })) });
  const shown = m.data?.[0];
  const close = () => {
    if (asked && m.isSuccess) setGiven((x) => [...x, asked.id]);
    setAsked(null);
    m.reset();
    void client.invalidateQueries({ queryKey: ["passwords"] });
    void client.invalidateQueries({ queryKey: ["dashboard"] });
  };
  const rows = q.data?.rows ?? [];
  return (
    <Screen row={<TopBar />} title={t("homes.passwords")} refreshControl={usePull(q.refetch)}>
      {q.isPending ? <Loading /> : !q.data ? <Problem error={q.error} retry={() => void q.refetch()} /> : !rows.length ? (
        <View style={s.empty}>
          <Halo icon={KeyRound} size={64} />
          <T kind="heading" style={s.center}>{t("homes.noRequests")}</T>
        </View>
      ) : (
        <View style={s.list}>
          <ErrorLine error={q.error} />
          {rows.map((r) => (
            <Box key={r.id} style={s.row}>
              <T kind="strong">{r.name}</T>
              <T kind="small" color={c.muted}>{[r.login_number ?? r.login_id, t("homes.asked", { when: when(r.created_at) })].join(", ")}</T>
              {given.includes(r.id) ? <T kind="strong">{t("homes.given")}</T> : <Button icon={KeyRound} text={t("people.newPassword")} onPress={() => setAsked(r)} />}
            </Box>
          ))}
        </View>
      )}
      {/* A tap beside it must not lose a password that is shown only once */}
      <Popup open={!!asked} title={shown ? t("homes.newFor", { name: shown.name }) : t("homes.giveSure", { name: asked?.name ?? "" })} onClose={shown ? () => undefined : close}>
        {shown ? (
          <>
            <T kind="number" selectable style={s.password}>{shown.password}</T>
            <T>{t("homes.newText")}</T>
            <Button text={t("app.done")} onPress={close} />
          </>
        ) : (
          <>
            <T color={c.muted}>{t("people.confirmNewText")}</T>
            <ErrorLine error={m.error} />
            <Button icon={KeyRound} text={t("people.newPassword")} busy={m.isPending} onPress={() => asked && m.mutate(asked)} />
            <Button kind="quiet" text={t("app.cancel")} onPress={close} />
          </>
        )}
      </Popup>
    </Screen>
  );
}

const s = StyleSheet.create({
  center: { textAlign: "center" },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", gap: 14, padding: 20 },
  list: { gap: 14 },
  row: { gap: 8 },
  password: { fontSize: 30, lineHeight: 42, letterSpacing: 1 },
});
