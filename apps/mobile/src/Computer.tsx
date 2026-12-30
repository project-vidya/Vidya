import { localName } from "@vidya/shared";
import { useMutation } from "@tanstack/react-query";
import Monitor from "lucide-react-native/icons/monitor";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Front, shadow } from "./Front";
import { c } from "./colors";
import { app } from "./school";
import { lastComputer, tryComputer } from "./server";
import { Button, ErrorLine, Field, T } from "./ui";

/** Only in the test app: on which computer does Vidya run? */
export function Computer() {
  const { t } = useTranslation();
  const [address, setAddress] = useState(lastComputer);
  const m = useMutation({ mutationFn: () => tryComputer(address) });
  const submit = () => { if (address.trim() && !m.isPending) m.mutate(); };
  const nobody = m.isError || m.data === false;
  return (
    <Front school={null} name={localName(app)}>
      {() => (
        <>
          <Field
            glass={Monitor} label={t("testApp.address")} value={address} onChangeText={(x) => { setAddress(x); m.reset(); }} maxLength={60}
            autoCapitalize="none" autoComplete="off" spellCheck={false} keyboardType="url" returnKeyType="go" submitBehavior="submit" onSubmitEditing={submit}
          />
          {nobody
            ? <View style={s.error}><ErrorLine error={t("testApp.nobody")} /></View>
            : <T kind="small" color={c.white} style={s.help}>{t("testApp.help")}</T>}
          <Button kind="quiet" text={t("app.next")} busy={m.isPending} onPress={submit} />
        </>
      )}
    </Front>
  );
}

const s = StyleSheet.create({
  help: { paddingHorizontal: 8, fontWeight: "500", ...shadow },
  error: { borderRadius: 20, borderCurve: "continuous", padding: 12, backgroundColor: c.white },
});
