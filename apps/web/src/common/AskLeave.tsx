import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useBlocker } from "react-router";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

type Go = () => void;
let question: ((go: Go) => void) | undefined;

/** For what leaves a page without a new address, such as logging out: asks first when something is not saved. */
export const leave = (go: Go) => (question ? question(go) : go());

/** While `unsaved`: asks before a link, a step back, `leave`, or closing the tab. One on a page. */
export function AskLeave({ unsaved }: { unsaved: boolean }) {
  const { t } = useTranslation();
  const [waiting, setWaiting] = useState<Go | null>(null);
  const blocker = useBlocker(({ currentLocation: a, nextLocation: b }) => unsaved && a.pathname + a.search !== b.pathname + b.search);
  useEffect(() => {
    if (!unsaved) return;
    const stop = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", stop);
    question = (go) => setWaiting(() => go);
    return () => {
      window.removeEventListener("beforeunload", stop);
      question = undefined;
    };
  }, [unsaved]);
  const stay = () => {
    setWaiting(null);
    blocker.reset?.();
  };
  const go = () => {
    setWaiting(null);
    if (waiting) waiting();
    else blocker.proceed?.();
  };
  return (
    <Dialog open={!!waiting || blocker.state === "blocked"} onOpenChange={(o) => !o && stay()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("attendancePanel.leaveAsk")}</DialogTitle>
          <DialogDescription>{t("attendancePanel.leaveText")}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" className="h-11" onClick={stay}>{t("attendancePanel.stay")}</Button>
          <Button variant="destructive" className="h-11" onClick={go}>{t("attendancePanel.leave")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
