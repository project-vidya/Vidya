import icon from "@school/icon.png";
import school from "@school/school.json";
import { Failure, get, localName } from "@vidya/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import * as SecureStore from "expo-secure-store";
import Circle from "lucide-react-native/icons/circle";
import CircleCheck from "lucide-react-native/icons/circle-check";
import KeyRound from "lucide-react-native/icons/key-round";
import LockKeyhole from "lucide-react-native/icons/lock-keyhole";
import UserRound from "lucide-react-native/icons/user-round";
import { useEffect, useRef, useState, type ComponentRef } from "react";
import { useTranslation } from "react-i18next";
import { Image, Keyboard, KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, View, useWindowDimensions, type TextInput } from "react-native";
import Animated, { useReducedMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api, login, studentLogin } from "@/api";
import { Sky } from "@/Sky";
import { Button, ErrorLine, Field, LanguageButton, Popup, Rise, T, glass } from "@/ui";
import { c } from "@/colors";

/** Who logged in on this phone the last time: "student" or "other". */
const WHO = "login_as";

export default function LoginScreen() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [student, setStudent] = useState(() => SecureStore.getItem(WHO) !== "other");
  const [code, setCode] = useState("");
  const [studentId, setStudentId] = useState("");
  const [idNeeded, setIdNeeded] = useState(false);
  const [id, setId] = useState("");
  const [password, setPassword] = useState("");
  const [digits, setDigits] = useState("");
  const [step, setStep] = useState<"password" | "digits">("password");
  const [help, setHelp] = useState(false);
  const first = useRef<ComponentRef<typeof TextInput>>(null);
  const second = useRef<ComponentRef<typeof TextInput>>(null);
  const page = useRef<ComponentRef<typeof ScrollView>>(null);
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  /** Where the keyboard begins, 0 without one. */
  const [keyboard, setKeyboard] = useState(0);
  // Makes room for the drawer, which goes up with the keyboard
  useEffect(() => {
    const on = Keyboard.addListener("keyboardDidShow", (e) => setKeyboard(e.endCoordinates.screenY));
    const off = Keyboard.addListener("keyboardDidHide", () => setKeyboard(0));
    return () => { on.remove(); off.remove(); };
  }, []);
  const typing = keyboard > 0;
  // A small phone has room for the drawer only
  const tight = typing && keyboard - insets.top < 440;
  const gap = tight ? 8 : 14;
  // If even that is too little, the button is what stays above the keyboard
  const showButton = () => { if (typing) page.current?.scrollToEnd({ animated: false }); };

  const m = useMutation({
    mutationFn: async () => {
      if (student) await studentLogin(school.code, code, idNeeded ? studentId : undefined);
      else {
        const body = { school_code: school.code, login_id: id, password, code: digits || undefined };
        const r = await get(api.POST("/api/v1/auth/login", { body }));
        if (r.status !== "ok") return setStep("digits");
        await login.start(r);
      }
      await client.refetchQueries({ queryKey: ["me"] });
    },
    onError: (e) => { if (asksForId(e)) setIdNeeded(true); },
  });
  // With both fields filled in, nobody can say which of them is wrong
  const error = asksForId(m.error) ? null : idNeeded && isCode(m.error, "bad_student_code") ? t("login.codeOrIdWrong") : m.error;
  const submit = () => {
    if (m.isPending) return;
    if (!student && step === "digits") return /^\d{6}$/.test(digits) && m.mutate();
    if (!(student ? code : id).trim()) return first.current?.focus();
    if (student ? idNeeded && !studentId.trim() : !password) return second.current?.focus();
    m.mutate();
  };
  const passwordStep = () => { setStep("password"); setDigits(""); m.reset(); };
  const choose = (next: boolean) => {
    // The first field is the same one for both. While it has the focus, the keyboard stays where it is
    if (typing) first.current?.focus();
    SecureStore.setItem(WHO, next ? "student" : "other");
    setStudent(next);
    setIdNeeded(false);
    setStudentId("");
    setPassword("");
    passwordStep();
  };

  const small = height < 700 && s.iconSmall;
  return (
    <View style={s.fill}>
      <Sky height={height} spot={insets.top + 46} />
      <KeyboardAvoidingView style={s.fill} behavior="padding">
        <ScrollView
          ref={page} onLayout={showButton} onContentSizeChange={showButton}
          keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} contentContainerStyle={[s.page, { paddingTop: insets.top + (tight ? 4 : 10) }]}
        >
          <View style={[s.hero, tight && s.heroTight]}>
            {!typing && <View style={s.language}><LanguageButton /></View>}
            {!typing && <Rise style={[s.halo, small]}><Image source={icon} style={[s.icon, small]} accessibilityIgnoresInvertColors /></Rise>}
            {!tight && <T kind="title" accessibilityRole="header" color={c.white} style={s.name}>{localName(school)}</T>}
          </View>
          <Rise at={1} style={[glass, s.drawer, { gap, paddingTop: tight ? 10 : 24, paddingBottom: tight ? 10 : (typing ? 0 : insets.bottom) + 22 }]}>
            <Who student={student} busy={m.isPending} onChange={choose} />
            {/* Both choices are equally high, so nothing moves away under the thumb */}
            <View style={{ gap, minHeight: error || step === "digits" ? undefined : 2 * FIELD + gap }}>
              {!student && step === "digits" ? (
                <Field key="digits" glass={LockKeyhole} label={t("login.code")} value={digits} onChangeText={setDigits} maxLength={6} keyboardType="number-pad" autoFocus onSubmitEditing={submit} />
              ) : (
                <>
                  <Field
                    key="first" ref={first} submitBehavior="submit"
                    {...(student ? {
                      // Not changed into capitals here: some keyboards then double the letters. The server takes small ones too
                      glass: KeyRound, label: t("login.studentCode"), value: code, onChangeText: setCode, maxLength: 20,
                      autoCapitalize: "characters", autoComplete: "off", spellCheck: false, style: code ? s.signs : undefined,
                      returnKeyType: idNeeded ? "next" : "go", onSubmitEditing: idNeeded ? () => second.current?.focus() : submit,
                    } : {
                      glass: UserRound, label: t("login.id"), help: t("login.idHelp"), value: id, onChangeText: setId, maxLength: 40,
                      autoComplete: "username", returnKeyType: "next", onSubmitEditing: () => second.current?.focus(),
                    })}
                  />
                  {student && !error && (
                    <T kind="small" color={c.white} style={s.help} accessibilityLiveRegion="polite">{t(idNeeded ? "error.student_id_needed" : "login.studentCodeHelp")}</T>
                  )}
                  {student && idNeeded && (
                    <Field
                      key="id" ref={second} glass={UserRound} label={t("people.studentId")} value={studentId} onChangeText={setStudentId} maxLength={40}
                      autoComplete="off" autoFocus returnKeyType="go" submitBehavior="submit" onSubmitEditing={submit}
                    />
                  )}
                  {!student && (
                    <Field
                      key="password" ref={second} glass={LockKeyhole} secret label={t("login.password")} value={password} onChangeText={setPassword} maxLength={128}
                      autoComplete="current-password" returnKeyType="go" onSubmitEditing={submit}
                    />
                  )}
                </>
              )}
            </View>
            {error && <View style={s.error}><ErrorLine error={error} /></View>}
            <Button kind="quiet" text={t("login.button")} busy={m.isPending} onPress={submit} />
            {!student && step === "digits"
              ? <Link text={t("app.back")} onPress={passwordStep} />
              : !typing && <Link text={t(student ? "login.lostCode" : "login.forgot")} onPress={() => setHelp(true)} />}
          </Rise>
        </ScrollView>
      </KeyboardAvoidingView>
      <Popup open={help} title={t(student ? "login.lostCodeTitle" : "login.forgotTitle")} onClose={() => setHelp(false)}>
        {student ? (
          <>
            <T>{t("login.lostCodeText")}</T>
            <Button text={t("app.done")} onPress={() => setHelp(false)} />
          </>
        ) : <Forgot id={id} onClose={() => setHelp(false)} />}
      </Popup>
    </View>
  );
}

const isCode = (e: unknown, code: string) => e instanceof Failure && e.code === code;
const asksForId = (e: unknown) => isCode(e, "student_id_needed");

/** Two halves in dark glass. The white one with the tick is chosen. */
function Who({ student, busy, onChange }: { student: boolean; busy: boolean; onChange: (student: boolean) => void }) {
  const { t } = useTranslation();
  const still = useReducedMotion();
  return (
    <View style={s.who}>
      <View style={s.halves} accessibilityRole="radiogroup">
        <Animated.View style={[s.chosen, student ? s.left : s.right, { transitionProperty: ["left", "width"], transitionDuration: still ? 0 : 200 }]} />
        {([[true, "login.asStudent"], [false, "login.asOther"]] as const).map(([value, text]) => {
          const on = value === student;
          const Icon = on ? CircleCheck : Circle;
          const color = on ? c.ink : c.white;
          return (
            <Pressable
              key={text} accessibilityRole="radio" accessibilityState={{ checked: on, disabled: busy }} disabled={busy}
              onPress={() => { if (!on) onChange(value); }} style={[s.half, { width: value ? "40%" : "60%" }]}
            >
              <Icon size={18} color={color} />
              <T kind="strong" color={color} style={s.halfText}>{t(text)}</T>
            </Pressable>
          );
        })}
      </View>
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

/** Height of a `Field`. */
const FIELD = 58;
const shadow = { textShadowColor: "rgba(0,16,56,0.45)", textShadowRadius: 12, textShadowOffset: { width: 0, height: 2 } };
const s = StyleSheet.create({
  fill: { flex: 1 },
  page: { flexGrow: 1 },
  hero: { flexGrow: 1, alignItems: "center", justifyContent: "center", gap: 18, paddingHorizontal: 20, paddingVertical: 16 },
  language: { position: "absolute", left: 20, top: 0, zIndex: 1 },
  center: { textAlign: "center" },
  heroTight: { paddingVertical: 0 },
  name: { textAlign: "center", ...shadow },
  halo: { borderRadius: 30, borderCurve: "continuous", boxShadow: "0px 14px 40px rgba(0,0,0,0.35), 0px 0px 0px 2px rgba(255,255,255,0.55)" },
  icon: { width: 104, height: 104, borderRadius: 30, borderCurve: "continuous" },
  iconSmall: { width: 76, height: 76, borderRadius: 24 },
  who: { borderRadius: 28, borderCurve: "continuous", padding: 4, backgroundColor: "rgba(10,12,17,0.42)", borderWidth: 1, borderColor: "rgba(255,255,255,0.3)" },
  halves: { flexDirection: "row" },
  chosen: { position: "absolute", top: 0, bottom: 0, borderRadius: 24, borderCurve: "continuous", backgroundColor: c.white },
  left: { left: "0%", width: "40%" },
  right: { left: "40%", width: "60%" },
  half: { minHeight: 48, paddingHorizontal: 8, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7 },
  halfText: { fontSize: 15, lineHeight: 23, flexShrink: 1 },
  // Big and apart, to compare sign by sign with the paper
  signs: { fontSize: 24, fontWeight: "600", letterSpacing: 5, paddingVertical: 6 },
  help: { paddingHorizontal: 8, fontWeight: "500", ...shadow },
  drawer: { paddingHorizontal: 20, borderTopLeftRadius: 38, borderTopRightRadius: 38, borderBottomWidth: 0 },
  error: { borderRadius: 20, borderCurve: "continuous", padding: 12, backgroundColor: c.white },
  link: { minHeight: 48, justifyContent: "center" },
});
