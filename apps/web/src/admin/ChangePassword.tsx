import { useMutation } from "@tanstack/react-query";
import type { FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { get, logins, school } from "@/api";
import { PasswordField } from "@/common/fields";
import { Front } from "@/common/Shell";
import { FormError } from "@/common/states";
import { localName } from "@/i18n";
import { Button } from "@/components/ui/button";
import { logout, type Me } from "./session";

export function PasswordForm({ me, onSaved }: { me: Me; onSaved: () => void }) {
  const { t } = useTranslation();
  const m = useMutation({
    mutationFn: async (f: FormData) => {
      const body = { old_password: String(f.get("old")), new_password: String(f.get("new")) };
      await logins.admin.start(await get(school.POST("/api/v1/auth/change-password", { body })));
    },
    onSuccess: () => {
      toast.success(t("password.saved"));
      onSaved();
    },
  });
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const again = form.elements.namedItem("again") as HTMLInputElement;
    const same = again.value === (form.elements.namedItem("new") as HTMLInputElement).value;
    again.setCustomValidity(same ? "" : t("password.mismatch"));
    if (form.reportValidity()) m.mutate(new FormData(form), { onSuccess: () => form.reset() });
  };
  return (
    <form onSubmit={submit} className="grid max-w-md gap-5">
      {/* Lets a password manager save the new password under the right name */}
      <input type="text" name="username" autoComplete="username" value={me.login_number ?? ""} readOnly hidden />
      <PasswordField label={t("password.old")} name="old" autoComplete="current-password" maxLength={128} required />
      <PasswordField label={t("password.new")} help={t("password.rule")} name="new" autoComplete="new-password" minLength={8} maxLength={128} required />
      <PasswordField
        label={t("password.again")}
        name="again"
        autoComplete="new-password"
        maxLength={128}
        required
        onInput={(e) => e.currentTarget.setCustomValidity("")}
      />
      <FormError error={m.error} />
      <Button type="submit" size="lg" disabled={m.isPending}>{t("password.button")}</Button>
    </form>
  );
}

export function ChangePassword({ me, onSaved }: { me: Me; onSaved: () => void }) {
  const { t } = useTranslation();
  return (
    <Front headline={localName(me.school)} sub={me.name}>
      <div>
        <h2 className="text-3xl font-bold tracking-tight">{t("password.title")}</h2>
        <p className="mt-2 text-muted-foreground">{t("password.first")}</p>
      </div>
      <PasswordForm me={me} onSaved={onSaved} />
      <Button variant="link" onClick={() => void logout()}>{t("app.logout")}</Button>
    </Front>
  );
}
