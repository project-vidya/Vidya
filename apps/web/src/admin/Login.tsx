import { useMutation } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Failure, get, logins, school } from "@/api";
import { CodeField, Field, PasswordField } from "@/common/fields";
import { Front } from "@/common/Shell";
import { FormError } from "@/common/states";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export function LoginPage({ onLogin }: { onLogin: () => void }) {
  const { t } = useTranslation();
  const [number, setNumber] = useState("");
  const [password, setPassword] = useState("");
  const [step, setStep] = useState<"password" | "code">("password");
  const [digits, setDigits] = useState("");
  const [forgot, setForgot] = useState(false);

  const m = useMutation({
    mutationFn: async () => {
      const body = { number, password, code: digits || undefined };
      const r = await get(school.POST("/api/v1/auth/login", { body }));
      if (r.status === "ok") {
        await logins.admin.start(r);
        onLogin();
      } else setStep("code");
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    m.mutate();
  };

  return (
    <Front headline={t("login.headline")} sub={t("login.sub")}>
      <h2 className="text-3xl font-bold tracking-tight">{t("login.title")}</h2>
      <form onSubmit={submit} className="grid gap-5">
        {step === "password" ? (
          <>
            <Field
              label={t("login.id")}
              help={t("codes.loginHelp")}
              name="username"
              value={number}
              onChange={(e) => setNumber(e.target.value)}
              inputMode="numeric"
              autoComplete="username"
              maxLength={20}
              required
              autoFocus
            />
            <PasswordField
              label={t("login.password")}
              name="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              maxLength={128}
              required
            />
          </>
        ) : (
          <CodeField value={digits} onChange={(e) => setDigits(e.target.value)} />
        )}
        <FormError error={m.error} />
        <Button type="submit" size="lg" disabled={m.isPending}>
          {m.isPending ? t("app.loading") : t("login.button")}
        </Button>
        {step === "code" ? (
          <Button variant="outline" size="lg" onClick={() => { setStep("password"); setDigits(""); m.reset(); }}>
            {t("app.back")}
          </Button>
        ) : (
          <Button variant="link" onClick={() => setForgot(true)}>{t("login.forgot")}</Button>
        )}
      </form>
      <Dialog open={forgot} onOpenChange={setForgot}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("login.forgotTitle")}</DialogTitle>
            <DialogDescription>{t("login.forgotText")} {t("codes.forgotHelp")}</DialogDescription>
          </DialogHeader>
          <Forgot number={number} onClose={() => setForgot(false)} />
        </DialogContent>
      </Dialog>
    </Front>
  );
}

function Forgot({ number, onClose }: { number: string; onClose: () => void }) {
  const { t } = useTranslation();
  const m = useMutation({
    mutationFn: async (f: FormData) => {
      const { response } = await school.POST("/api/v1/auth/forgot", { body: { number: String(f.get("number")) } });
      if (!response.ok) throw new Failure(response.status === 429 ? "too_many_tries" : response.status === 422 ? "number_needed" : "unknown");
    },
  });
  if (m.isSuccess) {
    return (
      <>
        <p role="status" className="font-medium">{t("login.forgotDone")}</p>
        <Button onClick={onClose}>{t("app.done")}</Button>
      </>
    );
  }
  return (
    <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); m.mutate(new FormData(e.currentTarget)); }}>
      <Field label={t("login.id")} help={t("login.idHelp")} name="number" defaultValue={number} inputMode="numeric" maxLength={20} required />
      <FormError error={m.error} />
      <Button type="submit" size="lg" disabled={m.isPending}>{t("login.forgotButton")}</Button>
    </form>
  );
}
