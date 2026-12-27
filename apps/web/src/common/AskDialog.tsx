import { useMutation } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FormError } from "./states";

export type Ask = {
  title: string;
  text?: string;
  /** Inputs, read by `run` from the form. None: a plain question. */
  fields?: ReactNode;
  yes?: string;
  danger?: boolean;
  run: (form: FormData) => Promise<unknown>;
  /** The message after success */
  said?: string;
  done?: () => void;
};

/** A question or a small form in a box. Open while `ask` is there. */
export function AskDialog({ ask, onClose }: { ask: Ask | null; onClose: () => void }) {
  return (
    <Dialog open={!!ask} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>{ask && <AskForm ask={ask} onClose={onClose} />}</DialogContent>
    </Dialog>
  );
}

function AskForm({ ask, onClose }: { ask: Ask; onClose: () => void }) {
  const { t } = useTranslation();
  const m = useMutation({
    mutationFn: ask.run,
    onSuccess: () => {
      toast.success(ask.said ?? t("app.saved"));
      ask.done?.();
      onClose();
    },
  });
  return (
    <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); m.mutate(new FormData(e.currentTarget)); }}>
      <DialogHeader>
        <DialogTitle>{ask.title}</DialogTitle>
        {ask.text && <DialogDescription>{ask.text}</DialogDescription>}
      </DialogHeader>
      {ask.fields}
      <FormError error={m.error} />
      <DialogFooter>
        <Button type="button" variant="outline" className="h-11" onClick={onClose}>{t("app.cancel")}</Button>
        <Button type="submit" variant={ask.danger ? "destructive" : "default"} className="h-11" disabled={m.isPending}>
          {m.isPending ? t("app.loading") : (ask.yes ?? t("app.save"))}
        </Button>
      </DialogFooter>
    </form>
  );
}
