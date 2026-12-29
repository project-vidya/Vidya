import type { LeaveBalance } from "@vidya/shared";
import { Pencil } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { get, school } from "@/api";
import { AskDialog, type Ask } from "@/common/AskDialog";
import { Field } from "@/common/fields";
import { Load } from "@/common/states";
import { Button } from "@/components/ui/button";
import { localName, number } from "@/i18n";
import { useLeaveDays } from "./leaves";
import { may, useMe, useReload, uses } from "./session";

/** What one person has of each kind of leave in this school year, and another number of days for this one person. */
export function LeaveDays({ userId, name }: { userId: number; name: string }) {
  const { t } = useTranslation();
  const me = useMe();
  const reload = useReload();
  const off = !uses(me, "STAFF_LEAVE");
  const changes = !off && may(me, "DECIDE_STAFF_LEAVE");
  const [ask, setAsk] = useState<Ask | null>(null);
  const q = useLeaveDays(userId);
  // A part that is off and left nothing behind has nothing to say here
  if (off && !q.data?.some((b) => b.used || b.waiting)) return null;
  const askDays = (b: LeaveBalance) => setAsk({
    title: t("leavePanel.daysAsk", { name: localName(b) }), text: t("leavePanel.daysAskText", { name }),
    fields: (
      <Field
        label={t("leavePanel.daysThisYear")} help={t("leavePanel.daysAskHelp")} name="days" type="number" step={0.5} max={366}
        // The server takes no less than what is approved already
        min={b.used} defaultValue={b.own ? (b.has ?? "") : ""}
      />
    ),
    run: (f) => get(school.PUT("/api/v1/staff/{user_id}/leave-days", {
      params: { path: { user_id: userId } }, body: { type_id: b.type_id, days: f.get("days") ? Number(f.get("days")) : null },
    })),
    done: () => void reload(),
  });
  return (
    <section className="grid min-w-0 gap-2 rounded-xl border p-4">
      <h3 className="font-semibold">{t("leavePanel.ofPerson")}</h3>
      <Load q={q}>
        {(all) => all.length ? (
          <ul className="divide-y">
            {all.map((b) => (
              <li key={b.type_id} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0 break-words tabular-nums">
                  <p><b>{localName(b)}</b>: {b.left == null ? t("leave.noLimit") : t("leave.leftN", { n: number(b.left) })}</p>
                  <p className="text-sm text-muted-foreground">
                    {[b.has != null && t("leave.hasN", { n: number(b.has) }), t("leave.usedN", { n: number(b.used) }), b.waiting > 0 && t("leave.waitingN", { n: number(b.waiting) })].filter(Boolean).join(", ")}
                  </p>
                  {b.own && <p className="text-sm font-semibold">{t("leavePanel.ownDays")}</p>}
                </div>
                {changes && <Button variant="outline" size="icon" className="size-11" aria-label={`${t("app.change")}: ${localName(b)}`} onClick={() => askDays(b)}><Pencil aria-hidden /></Button>}
              </li>
            ))}
          </ul>
        ) : <p className="text-muted-foreground">{t("leavePanel.noTypesYet")}</p>}
      </Load>
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </section>
  );
}
