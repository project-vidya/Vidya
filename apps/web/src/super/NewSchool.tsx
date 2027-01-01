import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router";
import { toast } from "sonner";
import { get, owner } from "@/api";
import { Heading } from "@/common/DataTable";
import { Field, SelectField } from "@/common/fields";
import { Note } from "@/common/modules";
import { PasswordList } from "@/common/NewPasswords";
import { FormError, Load } from "@/common/states";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { NativeSelectOption } from "@/components/ui/native-select";

/** Add a school with its office head. The first password shows once, here: nothing is sent by SMS. */
export function NewSchoolPage() {
  const { t } = useTranslation();
  const go = useNavigate();
  const client = useQueryClient();
  const plans = useQuery({ queryKey: ["super", "plans"], queryFn: () => get(owner.GET("/api/v1/super/plans")) });
  const m = useMutation({
    mutationFn: (f: FormData) => {
      const text = (k: string) => String(f.get(k) ?? "").trim();
      const plan = Number(text("plan_id"));
      return get(owner.POST("/api/v1/super/schools", {
        body: {
          name: text("name"), name_hi: text("name_hi") || undefined, code: text("code"), slug: text("slug"), board: text("board"),
          district: text("district") || undefined, admin_name: text("admin_name"), admin_login_id: text("admin_login_id"),
          admin_phone: text("admin_phone") || undefined, plan_id: plan || undefined,
        },
      }));
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["super", "schools"] });
      void client.invalidateQueries({ queryKey: ["super", "billing"] });
    },
  });
  const made = m.data;
  const copy = async () => {
    await navigator.clipboard.writeText(`${made!.admin.name}\t${made!.admin.login_number}\t${made!.admin.password}`);
    toast.success(t("app.copied"));
  };
  return (
    <>
      <Link to="/super" className={buttonVariants({ variant: "outline", className: "w-fit" })}><ArrowLeft aria-hidden /> {t("schools.back")}</Link>
      <Heading title={t("schools.add")} text={t("schools.afterNote")} />
      <Load q={plans}>
        {(d) => {
          const offered = d.plans.filter((p) => p.is_active);
          const all = offered.find((p) => p.includes_all);
          return (
            <form className="grid max-w-3xl gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); m.mutate(new FormData(e.currentTarget)); }}>
              <Field label={t("schools.name")} name="name" maxLength={150} required />
              <Field label={t("schools.nameHi")} name="name_hi" maxLength={150} />
              <Field label={t("schools.code")} help={t("schools.codeHelp")} name="code" maxLength={20} required />
              <Field label={t("schools.slug")} help={t("schools.slugHelp")} name="slug" maxLength={40} required />
              <SelectField label={t("schools.board")} name="board">
                <NativeSelectOption value="HBSE">HBSE</NativeSelectOption>
                <NativeSelectOption value="CBSE">CBSE</NativeSelectOption>
                <NativeSelectOption value="OTHER">{t("schools.OTHER")}</NativeSelectOption>
              </SelectField>
              <Field label={t("schools.district")} name="district" maxLength={60} />
              <Field label={t("schools.adminName")} name="admin_name" maxLength={100} required />
              <Field label={t("schools.adminPhone")} help={t("schools.adminPhoneHelp")} name="admin_phone" type="tel" autoComplete="off" maxLength={20} />
              <Field label={t("schools.adminId")} name="admin_login_id" maxLength={30} defaultValue="ADMIN1" required />
              <SelectField label={t("schools.plan")} name="plan_id" defaultValue={all?.id ?? offered[0]?.id}>
                {offered.map((p) => <NativeSelectOption key={p.id} value={p.id}>{p.name}</NativeSelectOption>)}
              </SelectField>
              <div className="sm:col-span-2"><Note>{t("schools.planHelp")}</Note></div>
              <div className="sm:col-span-2"><FormError error={m.error} /></div>
              <div className="flex flex-wrap gap-3 sm:col-span-2">
                <Button type="submit" size="lg" disabled={m.isPending}>{m.isPending ? t("app.loading") : t("schools.create")}</Button>
                <Button type="button" size="lg" variant="outline" onClick={() => void go("/super")}>{t("app.cancel")}</Button>
              </div>
            </form>
          );
        }}
      </Load>
      <Dialog open={!!made} onOpenChange={(o) => !o && void go("/super")} disablePointerDismissal>
        <DialogContent data-print="" className="sm:max-w-2xl" showCloseButton={false}>
          {made && <PasswordList list={[made.admin]} note={t("schools.madeText")} onCopy={() => void copy()} onClose={() => void go("/super")} />}
        </DialogContent>
      </Dialog>
    </>
  );
}
