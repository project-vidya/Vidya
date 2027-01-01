import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { History, IndianRupee, Layers, Percent, School } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Navigate, Route, Routes } from "react-router";
import { get, logins, owner, type Schema } from "@/api";
import { QrCode } from "@/admin/Account";
import { Audit } from "@/common/Audit";
import { CodeField, Field, PasswordField } from "@/common/fields";
import { Front, Shell } from "@/common/Shell";
import { FormError, Problem, Spinner } from "@/common/states";
import { Button } from "@/components/ui/button";
import { BillingPage } from "./Billing";
import { NewSchoolPage } from "./NewSchool";
import { PayrollRulesPage } from "./PayrollRules";
import { PlansPage } from "./Plans";
import { SchoolsPage } from "./Schools";

const loadAudit = (before_id?: number) => get(owner.GET("/api/v1/super/audit-logs", { params: { query: { before_id } } }));

export default function Super() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const q = useQuery({
    queryKey: ["super", "login"],
    staleTime: Infinity,
    retry: false,
    queryFn: async () => !!logins.super.token || logins.super.refresh(),
  });
  useEffect(() => {
    logins.super.onEnd = () => {
      client.removeQueries({ queryKey: ["super"], predicate: (x) => x.queryKey[1] !== "login" });
      client.setQueryData(["super", "login"], false);
    };
  }, [client]);
  const logout = async () => {
    await owner.POST("/api/v1/super/auth/logout");
    await logins.super.end();
  };
  if (q.isPending) return <Spinner />;
  if (q.isError) return <Problem error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <OwnerLogin onLogin={() => void q.refetch()} />;
  return (
    <Shell
      title={t("app.super")}
      subtitle={t("login.ownerSub")}
      onLogout={() => void logout()}
      items={[
        { to: "/super", text: t("nav.schools"), icon: School },
        { to: "/super/plans", text: t("nav.plans"), icon: Layers },
        { to: "/super/billing", text: t("nav.billing"), icon: IndianRupee },
        { to: "/super/payroll-rules", text: t("nav.payrollRules"), icon: Percent },
        { to: "/super/audit", text: t("nav.audit"), icon: History },
      ]}
    >
      <Routes>
        <Route path="" element={<SchoolsPage />} />
        <Route path="new-school" element={<NewSchoolPage />} />
        <Route path="plans" element={<PlansPage />} />
        <Route path="billing" element={<BillingPage />} />
        <Route path="payroll-rules" element={<PayrollRulesPage />} />
        <Route path="audit" element={<Audit area="super" load={loadAudit} />} />
        <Route path="*" element={<Navigate to="/super" replace />} />
      </Routes>
    </Shell>
  );
}

function OwnerLogin({ onLogin }: { onLogin: () => void }) {
  const { t } = useTranslation();
  const [form, setForm] = useState({ email: "", password: "", code: "" });
  const [setup, setSetup] = useState<Schema["CodeSetup"] | null>(null);
  const [step, setStep] = useState<"password" | "code">("password");
  const m = useMutation({
    mutationFn: async () => {
      const body = { ...form, code: form.code || undefined };
      const r = await get(owner.POST("/api/v1/super/auth/login", { body }));
      if (r.status === "ok") {
        await logins.super.start(r);
        onLogin();
        return;
      }
      if (r.status === "set_up_code") setSetup(r);
      setStep("code");
    },
  });
  const change = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  return (
    <Front headline={t("login.ownerHeadline")} sub={t("login.ownerSub")}>
      <div>
        <h2 className="text-3xl font-bold tracking-tight">{setup ? t("login.setUp") : t("login.title")}</h2>
        {setup && <p className="mt-2 text-muted-foreground">{t("login.setUpText")}</p>}
      </div>
      {setup && <QrCode setup={setup} />}
      <form className="grid gap-5" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        {step === "password" ? (
          <>
            <Field label={t("login.email")} type="email" name="email" autoComplete="username" value={form.email} onChange={change("email")} required autoFocus />
            <PasswordField label={t("login.password")} name="password" autoComplete="current-password" value={form.password} onChange={change("password")} required />
          </>
        ) : (
          <CodeField value={form.code} onChange={change("code")} />
        )}
        <FormError error={m.error} />
        <Button type="submit" size="lg" disabled={m.isPending}>{m.isPending ? t("app.loading") : t("login.button")}</Button>
      </form>
    </Front>
  );
}
