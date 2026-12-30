import { Failure, get, localName } from "@vidya/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import * as SecureStore from "expo-secure-store";
import Circle from "lucide-react-native/icons/circle";
import CircleCheck from "lucide-react-native/icons/circle-check";
import KeyRound from "lucide-react-native/icons/key-round";
import LockKeyhole from "lucide-react-native/icons/lock-keyhole";
import UserRound from "lucide-react-native/icons/user-round";
import { useRef, useState, type ComponentRef } from "react";
import { useTranslation } from "react-i18next";
import { Keyboard, Pressable, StyleSheet, View, type TextInput } from "react-native";
import Animated, { useReducedMotion } from "react-native-reanimated";
import { api, login, studentLogin, type Schema } from "@/api";
import { Front, shadow } from "@/Front";
import { c } from "@/colors";
import { app, onlySchool } from "@/school";
import { Button, ErrorLine, Field, Popup, T } from "@/ui";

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
  const [logins, setLogins] = useState<OneLogin[]>();
  const [help, setHelp] = useState(false);
  const first = useRef<ComponentRef<typeof TextInput>>(null);
  const second = useRef<ComponentRef<typeof TextInput>>(null);

  const m = useMutation({
    /** `number`: of the login that was chosen, when the mobile number has several. */
    mutationFn: async (number: string | void) => {
      if (student) await studentLogin(code, idNeeded ? studentId : undefined);
      else {
        const body = { number: number || id, school_code: onlySchool, password, code: digits || undefined };
        const r = await get(api.POST("/api/v1/auth/login", { body }));
        if (r.status === "choose") return setLogins(r.logins);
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
  const open = (number: string) => { setLogins(undefined); setId(number); m.mutate(number); };
  const passwordStep = () => { setStep("password"); setDigits(""); m.reset(); };
  const choose = (next: boolean) => {
    // The first field is the same one for both. While it has the focus, the keyboard stays where it is
    if (Keyboard.isVisible()) first.current?.focus();
    SecureStore.setItem(WHO, next ? "student" : "other");
    setStudent(next);
    setIdNeeded(false);
    setStudentId("");
    setPassword("");
    passwordStep();
  };

  return (
    <>
      <Front name={localName(app)}>
        {({ typing, gap }) => (
          <>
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
                      glass: UserRound, label: t("login.id"), help: t("login.idHelp"), value: id, onChangeText: setId, maxLength: 20,
                      keyboardType: "number-pad", autoComplete: "username", returnKeyType: "next", onSubmitEditing: () => second.current?.focus(),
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
          </>
        )}
      </Front>
      <Popup open={help} title={t(student ? "login.lostCodeTitle" : "login.forgotTitle")} onClose={() => setHelp(false)}>
        {student ? (
          <>
            <T>{t("login.lostCodeText")}</T>
            <Button text={t("app.done")} onPress={() => setHelp(false)} />
          </>
        ) : <Forgot id={id} onClose={() => setHelp(false)} />}
      </Popup>
      <Popup open={!!logins} title={t("login.choose")} onClose={() => setLogins(undefined)}>
        <T>{t("login.chooseText")}</T>
        {logins?.map((l) => <Button key={l.number} kind="quiet" text={`${l.name}, ${schoolName(l)}`} onPress={() => open(l.number)} />)}
      </Popup>
    </>
  );
}

type OneLogin = Schema["OneLogin"];
const schoolName = (l: OneLogin) => localName({ name: l.school, name_hi: l.school_hi });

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
      const { response } = await api.POST("/api/v1/auth/forgot", { body: { number: id, school_code: onlySchool } });
      if (!response.ok) throw new Failure(response.status === 429 ? "too_many_tries" : response.status === 422 ? "number_needed" : "unknown");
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
      <Field label={t("login.id")} help={t("login.idHelp")} value={id} onChangeText={setId} maxLength={20} keyboardType="number-pad" />
      <ErrorLine error={m.error} />
      <Button text={t("login.forgotButton")} busy={m.isPending} onPress={() => id.trim() && m.mutate()} />
      <Button kind="quiet" text={t("app.cancel")} onPress={onClose} />
    </>
  );
}

/** Height of a `Field`. */
const FIELD = 58;
const s = StyleSheet.create({
  center: { textAlign: "center" },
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
  error: { borderRadius: 20, borderCurve: "continuous", padding: 12, backgroundColor: c.white },
  link: { minHeight: 48, justifyContent: "center" },
});
