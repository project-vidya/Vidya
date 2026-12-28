import { get, localName } from "@vidya/shared";
import { useMutation } from "@tanstack/react-query";
import Constants from "expo-constants";
import { router } from "expo-router";
import KeyRound from "lucide-react-native/icons/key-round";
import LogOut from "lucide-react-native/icons/log-out";
import MonitorSmartphone from "lucide-react-native/icons/monitor-smartphone";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { api, login } from "@/api";
import { c } from "@/colors";
import { hasPassword, logout, useMe } from "@/session";
import { TopBar } from "@/TopBar";
import { Box, Button, ErrorLine, LanguageButton, Popup, Rise, Row, Rows, Screen, T } from "@/ui";

export default function Account() {
  const { t } = useTranslation();
  const me = useMe();
  const out = useMutation({ mutationFn: logout });
  const everywhere = useMutation({
    mutationFn: async () => {
      await get(api.POST("/api/v1/auth/logout-all"));
      await login.end();
    },
  });
  const [ask, setAsk] = useState(false);
  return (
    <Screen row={<TopBar />} title={t("nav.account")}>
      <Rise at={1}><Box>
        <View>
          <T kind="heading">{me.name}</T>
          <T kind="small" color={c.muted}>{me.roles.map((r) => t(`role.${r}`)).join(", ")}</T>
        </View>
        <View>
          <T kind="small" color={c.muted}>{t(hasPassword(me) ? "account.loginId" : "people.studentId")}</T>
          <T kind="strong">{me.login_id}</T>
        </View>
        <View>
          <T kind="small" color={c.muted}>{t("account.school")}</T>
          <T kind="strong">{localName(me.school)}</T>
        </View>
      </Box></Rise>
      <Rise at={2}><Rows>
        <LanguageButton row />
        {hasPassword(me) && <Row icon={KeyRound} text={t("account.password")} onPress={() => router.push("/password")} />}
      </Rows></Rise>
      <Rise at={3}><Rows>
        <Row icon={LogOut} text={t("app.logout")} busy={out.isPending} onPress={() => out.mutate()} />
        <Row danger icon={MonitorSmartphone} text={t("account.everywhere")} onPress={() => setAsk(true)} />
      </Rows></Rise>
      <T kind="small" color={c.muted} style={{ textAlign: "center" }}>{t("home.version", { v: Constants.expoConfig?.version })}</T>
      <Popup open={ask} title={t("home.logoutAll")} onClose={() => setAsk(false)}>
        <T>{t("account.everywhereText")}</T>
        <ErrorLine error={everywhere.error} />
        <Button kind="danger" text={t("app.logout")} busy={everywhere.isPending} onPress={() => everywhere.mutate()} />
        <Button kind="quiet" text={t("app.cancel")} onPress={() => setAsk(false)} />
      </Popup>
    </Screen>
  );
}
