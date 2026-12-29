import { useMutation, useQuery } from "@tanstack/react-query";
import { School } from "lucide-react";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Failure, get, logins, school } from "@/api";
import { CodeField, Field, PasswordField } from "@/common/fields";
import { Front } from "@/common/Shell";
import { FormError } from "@/common/states";
import { localName } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

const KEY = "school_code";

export function LoginPage({ onLogin }: { onLogin: () => void }) {
  const { t } = useTranslation();
  const [code, setCode] = useState(localStorage.getItem(KEY) ?? "");
  const [checked, setChecked] = useState(code);
  const [id, setId] = useState("");
  const [password, setPassword] = useState("");
  const [step, setStep] = useState<"password" | "code">("password");
  const [digits, setDigits] = useState("");
  const [forgot, setForgot] = useState(false);

  const brand = useQuery({
    queryKey: ["brand", checked],
    enabled: checked.length > 1,
    retry: false,
    queryFn: () => get(school.GET("/api/v1/schools/{code}/branding", { params: { path: { code: checked } } })),
  });
  const m = useMutation({
    mutationFn: async () => {
      const body = { school_code: code, login_id: id, password, code: digits || undefined };
      const r = await get(school.POST("/api/v1/auth/login", { body }));
      if (r.status === "ok") {
        await logins.admin.start(r);
        localStorage.setItem(KEY, code.trim().toUpperCase());
        onLogin();
      } else setStep("code");
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    m.mutate();
  };
  const name = brand.data && localName(brand.data);

  return (
    <Front headline={t("login.headline")} sub={t("login.sub")}>
      <h2 className="text-3xl font-bold tracking-tight">{t("login.title")}</h2>
      <form onSubmit={submit} className="grid gap-5">
        {step === "password" ? (
          <>
            <div className="grid gap-2">
              <Field
                label={t("login.schoolCode")}
                name="school"
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                onBlur={() => setChecked(code.trim())}
                autoCapitalize="characters"
                autoComplete="organization"
                maxLength={20}
                required
                autoFocus={!code}
              />
              {name && (
                <p className="flex items-center gap-2 font-semibold">
                  <School className="size-5 text-primary" aria-hidden /> {name}
                </p>
              )}
            </div>
            <Field
              label={t("login.id")}
              help={t("codes.loginHelp")}
              name="username"
              value={id}
              onChange={(e) => setId(e.target.value)}
              autoCapitalize="characters"
              autoComplete="username"
              spellCheck={false}
              maxLength={40}
              required
              autoFocus={!!code}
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
          <Forgot code={code} id={id} onClose={() => setForgot(false)} />
        </DialogContent>
      </Dialog>
    </Front>
  );
}

function Forgot({ code, id, onClose }: { code: string; id: string; onClose: () => void }) {
  const { t } = useTranslation();
  const m = useMutation({
    mutationFn: async (f: FormData) => {
      const body = { school_code: String(f.get("school")), login_id: String(f.get("id")) };
      const { response } = await school.POST("/api/v1/auth/forgot", { body });
      if (!response.ok) throw new Failure(response.status === 429 ? "too_many_tries" : "unknown");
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
      <Field label={t("login.schoolCode")} name="school" defaultValue={code} maxLength={20} required />
      <Field label={t("login.id")} help={t("codes.loginHelp")} name="id" defaultValue={id} maxLength={40} required />
      <FormError error={m.error} />
      <Button type="submit" size="lg" disabled={m.isPending}>{t("login.forgotButton")}</Button>
    </form>
  );
}
