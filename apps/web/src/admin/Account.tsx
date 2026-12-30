import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { get, logins, school, type Schema } from "@/api";
import { Heading } from "@/common/DataTable";
import { CodeField } from "@/common/fields";
import { FormError } from "@/common/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { localName } from "@/i18n";
import { PasswordForm } from "./ChangePassword";
import { useMe } from "./session";

export function QrCode({ setup }: { setup: Schema["CodeSetup"] }) {
  const { t } = useTranslation();
  return (
    <div className="grid justify-items-center gap-3 text-center">
      <img src={`data:image/png;base64,${setup.qr_png}`} alt={t("login.setUp")} className="size-56 rounded-xl border [image-rendering:pixelated]" />
      <p className="text-sm text-muted-foreground">
        {t("login.setUpKey")} <code className="font-bold break-all text-foreground">{setup.secret}</code>
      </p>
    </div>
  );
}

/** `onlyPage`: this person has no other page here. */
export function AccountPage({ onlyPage }: { onlyPage: boolean }) {
  const { t } = useTranslation();
  const me = useMe();
  const client = useQueryClient();
  const reload = () => client.invalidateQueries({ queryKey: ["admin", "me"] });
  const everywhere = useMutation({
    mutationFn: () => get(school.POST("/api/v1/auth/logout-all")),
    onSuccess: () => logins.admin.end(),
  });
  const box = "grid content-start gap-4 rounded-xl border p-5";
  return (
    <>
      <Heading title={me.name} text={me.roles.map((r) => t(`role.${r}`)).join(", ")} />
      {onlyPage && <p className="rounded-xl bg-black p-5 text-white">{t("account.appOnly")}</p>}
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <div className="grid gap-5">
          <dl className={box}>
            {[[t("account.loginId"), me.login_number ?? me.login_id], [t("account.school"), `${localName(me.school)} (${me.school.code})`]].map(([k, v]) => (
              <div key={k}><dt className="text-sm text-muted-foreground">{k}</dt><dd className="font-semibold">{v}</dd></div>
            ))}
            {me.students.length > 0 && (
              <div>
                <dt className="text-sm text-muted-foreground">{me.roles.includes("STUDENT") ? t("account.me") : t("account.children")}</dt>
                {me.students.map((s) => (
                  <dd key={s.id} className="font-semibold">
                    {s.name} <span className="font-normal text-muted-foreground">{s.class_name}-{s.section_name}, {s.student_id}</span>
                  </dd>
                ))}
              </div>
            )}
          </dl>
          <TwoStep on={me.two_step} onDone={reload} />
          <section className={box}>
            <p className="text-muted-foreground">{t("account.everywhereText")}</p>
            <FormError error={everywhere.error} />
            <Button variant="destructive" className="w-fit" disabled={everywhere.isPending} onClick={() => everywhere.mutate()}>
              {t("account.everywhere")}
            </Button>
          </section>
        </div>
        <section className={box}>
          <h2 className="text-lg font-bold">{t("account.password")}</h2>
          <PasswordForm me={me} onSaved={reload} />
        </section>
      </div>
    </>
  );
}

function TwoStep({ on, onDone }: { on: boolean; onDone: () => void }) {
  const { t } = useTranslation();
  const [turningOff, setTurningOff] = useState(false);
  const setup = useMutation({ mutationFn: () => get(school.POST("/api/v1/me/two-step/setup")) });
  const save = useMutation({
    mutationFn: (code: string) => get(school.PUT("/api/v1/me/two-step", { body: { enabled: !on, code } })),
    onSuccess: () => {
      toast.success(on ? t("account.turnedOff") : t("account.turnedOn"));
      setup.reset();
      setTurningOff(false);
      onDone();
    },
  });
  return (
    <section className="grid gap-4 rounded-xl border p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-bold">{t("account.twoStep")}</h2>
        <Badge variant={on ? "success" : "outline"}>{on ? t("account.on") : t("account.off")}</Badge>
      </div>
      <p className="text-muted-foreground">{setup.data ? t("login.setUpText") : t("account.twoStepText")}</p>
      {setup.data && <QrCode setup={setup.data} />}
      {setup.data || turningOff ? (
        <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); save.mutate(String(new FormData(e.currentTarget).get("code"))); }}>
          <CodeField />
          <FormError error={save.error} />
          <Button type="submit" className="w-fit" disabled={save.isPending}>{on ? t("account.turnOff") : t("account.turnOn")}</Button>
        </form>
      ) : (
        <>
          <FormError error={setup.error} />
          <Button variant="outline" className="w-fit" disabled={setup.isPending} onClick={() => (on ? setTurningOff(true) : setup.mutate())}>
            {on ? t("account.turnOff") : t("account.turnOn")}
          </Button>
        </>
      )}
    </section>
  );
}
