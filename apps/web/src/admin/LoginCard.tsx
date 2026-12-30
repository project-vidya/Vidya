import { useMutation } from "@tanstack/react-query";
import { Ban, Check, KeyRound } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { get, school } from "@/api";
import { NewPasswords } from "@/common/NewPasswords";
import { FormError } from "@/common/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

export const give = (ids: number[]) => () => get(school.POST("/api/v1/users/reset-passwords", { body: { user_ids: ids } }));

/** `unused`: what to say about a login that nobody has used */
export function LoginState({ active, used, unused }: { active: boolean; used: boolean; unused?: string }) {
  const { t } = useTranslation();
  if (!active) return <Badge variant="destructive">{t("people.blocked")}</Badge>;
  return used ? <Badge variant="success">{t("people.active")}</Badge> : <Badge variant="outline">{unused ?? t("people.firstPassword")}</Badge>;
}

/** `coded`: a student, with a code in `children` and no password to give. `state`: in place of the usual badge. `more` stands under the buttons. */
export function LoginCard({ title, name, loginId, phone, userId, active, used, state, canEdit, onDone, coded, children, more }: {
  title: string; name: string; loginId?: string | null; phone?: string | null; userId?: number | null;
  active: boolean; used: boolean; state?: ReactNode; canEdit: boolean; onDone: () => void; coded?: boolean; children?: ReactNode; more?: ReactNode;
}) {
  const { t } = useTranslation();
  const block = useMutation({
    mutationFn: (is_active: boolean) =>
      get(school.PUT("/api/v1/users/{user_id}/active", { params: { path: { user_id: userId! } }, body: { is_active } })),
    onSuccess: (_, on) => { toast.success(on ? t("people.allowedNow") : t("people.blockedNow")); onDone(); },
  });
  return (
    <section className="grid min-w-0 gap-3 rounded-xl border p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 break-words">
          <p className="text-sm text-muted-foreground">{title}</p>
          <p className="font-semibold">{name}</p>
          {phone && <a href={`tel:+91${phone}`} className="tabular-nums underline underline-offset-4">{phone}</a>}
        </div>
        {state ?? <LoginState active={active} used={used} unused={coded ? t("dashboard.neverLoggedIn") : undefined} />}
      </div>
      {loginId && <p>{t(coded ? "people.studentId" : "people.loginId")}: <b className="tabular-nums">{loginId}</b></p>}
      {children}
      <FormError error={block.error} />
      {canEdit && userId && (
        <div className="flex flex-wrap gap-2">
          {!coded && (
            <NewPasswords count={1} give={give([userId])} onDone={onDone}>
              {(start) => <Button onClick={start}><KeyRound aria-hidden /> {t("people.newPassword")}</Button>}
            </NewPasswords>
          )}
          <Button variant="outline" disabled={block.isPending} onClick={() => block.mutate(!active)}>
            {active ? <Ban aria-hidden /> : <Check aria-hidden />} {active ? t("people.block") : t("people.allow")}
          </Button>
        </div>
      )}
      {more}
    </section>
  );
}
