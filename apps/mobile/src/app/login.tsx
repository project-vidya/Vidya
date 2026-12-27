import icon from "@school/icon.png";
import school from "@school/school.json";
import { Failure, get, localName } from "@vidya/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import LockKeyhole from "lucide-react-native/icons/lock-keyhole";
import UserRound from "lucide-react-native/icons/user-round";
import { useEffect, useRef, useState, type ComponentRef } from "react";
import { useTranslation } from "react-i18next";
import { Image, Keyboard, KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, View, useWindowDimensions, type TextInput } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api, login } from "@/api";
import { Sky } from "@/Sky";
import { Button, ErrorLine, Field, LanguageButton, Popup, Rise, T, glass } from "@/ui";
import { c } from "@/colors";

export default function LoginScreen() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [id, setId] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"password" | "code">("password");
  const [forgot, setForgot] = useState(false);
  const second = useRef<ComponentRef<typeof TextInput>>(null);
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const [typing, setTyping] = useState(false);
  // Makes room for the drawer, which goes up with the keyboard
  useEffect(() => {
    const on = Keyboard.addListener("keyboardDidShow", () => setTyping(true));
    const off = Keyboard.addListener("keyboardDidHide", () => setTyping(false));
    return () => { on.remove(); off.remove(); };
  }, []);

  const m = useMutation({
    mutationFn: async () => {
      const body = { school_code: school.code, login_id: id, password, code: code || undefined };
      const r = await get(api.POST("/api/v1/auth/login", { body }));
      if (r.status !== "ok") return setStep("code");
      await login.start(r);
      await client.refetchQueries({ queryKey: ["me"] });
    },
  });
  const ready = step === "password" ? id.trim() && password : /^\d{6}$/.test(code);
  const submit = () => ready && !m.isPending && m.mutate();

  return (
    <View style={s.fill}>
      <Sky height={height} spot={insets.top + 46} />
      <KeyboardAvoidingView style={s.fill} behavior="padding">
        <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} contentContainerStyle={[s.page, { paddingTop: insets.top + 10 }]}>
          <View style={s.hero}>
            {!typing && <View style={s.language}><LanguageButton /></View>}
            {!typing && <Rise style={s.halo}><Image source={icon} style={s.icon} accessibilityIgnoresInvertColors /></Rise>}
            <T kind="title" accessibilityRole="header" color={c.white} style={s.name}>{localName(school)}</T>
          </View>
          <Rise at={1} style={[glass, s.drawer, { paddingBottom: (typing ? 0 : insets.bottom) + 22 }]}>
            {step === "password" ? (
              <>
                <Field
                  glass={UserRound} label={t("login.id")} help={t("login.idHelp")} value={id} onChangeText={setId} maxLength={40}
                  autoComplete="username" returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => second.current?.focus()}
                />
                <Field
                  ref={second} glass={LockKeyhole} secret label={t("login.password")} value={password} onChangeText={setPassword} maxLength={128}
                  autoComplete="current-password" returnKeyType="go" onSubmitEditing={submit}
                />
              </>
            ) : (
              <Field glass={LockKeyhole} label={t("login.code")} value={code} onChangeText={setCode} maxLength={6} keyboardType="number-pad" autoFocus onSubmitEditing={submit} />
            )}
            {m.error && <View style={s.error}><ErrorLine error={m.error} /></View>}
            <Button kind="quiet" text={t("login.button")} busy={m.isPending} onPress={submit} />
            {step === "code"
              ? <Link text={t("app.back")} onPress={() => { setStep("password"); setCode(""); m.reset(); }} />
              : !typing && <Link text={t("login.forgot")} onPress={() => setForgot(true)} />}
          </Rise>
        </ScrollView>
      </KeyboardAvoidingView>
      <Popup open={forgot} title={t("login.forgotTitle")} onClose={() => setForgot(false)}>
        <Forgot id={id} onClose={() => setForgot(false)} />
      </Popup>
    </View>
  );
}

/** Small and white, for the glass. */
const Link = ({ text, onPress }: { text: string; onPress: () => void }) => (
  <Pressable accessibilityRole="button" onPress={onPress} style={s.link}><T color={c.white} style={s.center}>{text}</T></Pressable>
);

function Forgot({ id: typed, onClose }: { id: string; onClose: () => void }) {
  const { t } = useTranslation();
  const [id, setId] = useState(typed);
  const m = useMutation({
    mutationFn: async () => {
      const { response } = await api.POST("/api/v1/auth/forgot", { body: { school_code: school.code, login_id: id } });
      if (!response.ok) throw new Failure(response.status === 429 ? "too_many_tries" : "unknown");
    },
  });
  return m.isSuccess ? (
    <>
      <T accessibilityLiveRegion="polite">{t("login.forgotDone")}</T>
      <Button text={t("app.done")} onPress={onClose} />
    </>
  ) : (
    <>
      <T color={c.muted}>{t("login.forgotText")}</T>
      <Field label={t("login.id")} help={t("login.idHelp")} value={id} onChangeText={setId} maxLength={40} />
      <ErrorLine error={m.error} />
      <Button text={t("login.forgotButton")} busy={m.isPending} onPress={() => id.trim() && m.mutate()} />
      <Button kind="quiet" text={t("app.cancel")} onPress={onClose} />
    </>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  page: { flexGrow: 1 },
  hero: { flexGrow: 1, alignItems: "center", justifyContent: "center", gap: 18, paddingHorizontal: 20, paddingVertical: 16 },
  language: { position: "absolute", left: 20, top: 0, zIndex: 1 },
  center: { textAlign: "center" },
  name: { textAlign: "center", textShadowColor: "rgba(0,16,56,0.45)", textShadowRadius: 12, textShadowOffset: { width: 0, height: 2 } },
  halo: { borderRadius: 30, borderCurve: "continuous", boxShadow: "0px 14px 40px rgba(0,0,0,0.35), 0px 0px 0px 2px rgba(255,255,255,0.55)" },
  icon: { width: 104, height: 104, borderRadius: 30, borderCurve: "continuous" },
  drawer: { gap: 14, paddingHorizontal: 20, paddingTop: 24, borderTopLeftRadius: 38, borderTopRightRadius: 38, borderBottomWidth: 0 },
  error: { borderRadius: 20, borderCurve: "continuous", padding: 12, backgroundColor: c.white },
  link: { minHeight: 48, justifyContent: "center" },
});
