import { get } from "@vidya/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, login } from "./api";
import { logout } from "./session";
import { c } from "./colors";
import { TopBar } from "./TopBar";
import { Box, Button, ErrorLine, Field, Popup, Rise, Screen, T } from "./ui";

/** `first`: the password from the school must be replaced before anything else opens. */
export function PasswordScreen({ first }: { first?: boolean }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [old, setOld] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const m = useMutation({
    mutationFn: async () => {
      const body = { old_password: old, new_password: next };
      await login.start(await get(api.POST("/api/v1/auth/change-password", { body })));
    },
  });
  const done = useMutation({
    mutationFn: async () => (first ? client.refetchQueries({ queryKey: ["me"] }) : router.back()),
  });
  const different = !!again && again !== next;
  return (
    <Screen
      row={!first && <TopBar />}
      title={first ? t("password.title") : t("account.password")}
    >
      {first && <T color={c.muted}>{t("password.first")}</T>}
      <Rise at={1}>
        <Box>
          <Field secret label={t("password.old")} value={old} onChangeText={setOld} maxLength={128} autoComplete="current-password" />
          <Field secret label={t("password.new")} help={t("password.rule")} value={next} onChangeText={setNext} maxLength={128} autoComplete="new-password" />
          <Field secret label={t("password.again")} value={again} onChangeText={setAgain} maxLength={128} autoComplete="new-password" />
          <ErrorLine error={different ? t("password.mismatch") : m.error} />
          <Button text={t("password.button")} busy={m.isPending} onPress={() => old && next && next === again && m.mutate()} />
        </Box>
      </Rise>
      {first && <Button kind="link" text={t("app.logout")} onPress={() => void logout()} />}
      <Popup open={m.isSuccess && !done.isSuccess} title={t("account.password")} onClose={() => done.mutate()}>
        <T>{t("password.saved")}</T>
        <Button text={t("app.done")} busy={done.isPending} onPress={() => done.mutate()} />
      </Popup>
    </Screen>
  );
}
