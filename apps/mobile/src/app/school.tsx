import { Failure, localName } from "@vidya/shared";
import { useMutation } from "@tanstack/react-query";
import SchoolIcon from "lucide-react-native/icons/school";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Front, shadow } from "@/Front";
import { c } from "@/colors";
import { app, findSchool, keepSchool } from "@/school";
import { Button, ErrorLine, Field, T } from "@/ui";

/** Only in the shared app, once: which school? The phone keeps the answer, then comes the login. */
export default function SchoolScreen() {
  const { t } = useTranslation();
  const [code, setCode] = useState("");
  const m = useMutation({ mutationFn: () => findSchool(code.trim()), onSuccess: keepSchool });
  const submit = () => { if (code.trim() && !m.isPending) m.mutate(); };
  const error = m.error instanceof Failure && m.error.code === "not_found" ? t("login.noSchool") : m.error;
  return (
    <Front school={null} name={localName(app)}>
      {() => (
        <>
          <Field
            glass={SchoolIcon} label={t("login.schoolCode")} value={code} onChangeText={(x) => { setCode(x); m.reset(); }} maxLength={20}
            autoCapitalize="characters" autoComplete="off" spellCheck={false} returnKeyType="go" submitBehavior="submit" onSubmitEditing={submit}
          />
          {error
            ? <View style={s.error}><ErrorLine error={error} /></View>
            : <T kind="small" color={c.white} style={s.help}>{t("login.schoolCodeHelp")}</T>}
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
