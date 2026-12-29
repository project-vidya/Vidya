import { useMutation } from "@tanstack/react-query";
import { Copy, KeyRound, Printer, TriangleAlert } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import type { Schema } from "@/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CodeSigns } from "./CodeSigns";
import { FormError } from "./states";

type NewPassword = Schema["NewPassword"];
/** `children`: the names of those whom the login shows, where two parents can have the same name */
export type ShownPassword = NewPassword & { children?: string };
type Shown = {
  list: ShownPassword[];
  /** The code of a new student */
  student?: Schema["StudentCode"] | null;
  /** Logins that have another ID now */
  renamed?: Schema["Renamed"][];
  /** Those who cannot log in with the ID of a child any more */
  instead?: Schema["Instead"][];
  /** What can be done next. Not on paper */
  note?: string;
  onClose: () => void;
};

/** Asks first, then shows the new passwords once. */
export function NewPasswords({ count, give, onDone, children }: {
  count: number;
  give: () => Promise<NewPassword[]>;
  onDone: () => void;
  children: (start: () => void) => ReactNode;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const m = useMutation({ mutationFn: give });
  const list = m.data;
  const close = () => {
    setOpen(false);
    if (list) onDone();
    m.reset();
  };
  return (
    <>
      {children(() => setOpen(true))}
      {/* A click beside the box must not lose passwords that are shown only once */}
      <Dialog open={open} onOpenChange={(o) => !o && close()} disablePointerDismissal={!!list}>
        <DialogContent data-print={list ? "" : undefined} showCloseButton={!list}>
          {list ? (
            <Passwords list={list} onClose={close} />
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>{t("people.confirmNew", { n: count })}</DialogTitle>
                <DialogDescription>{t("people.confirmNewText")}</DialogDescription>
              </DialogHeader>
              <FormError error={m.error} />
              <DialogFooter>
                <Button variant="outline" onClick={close}>{t("app.cancel")}</Button>
                <Button disabled={m.isPending} onClick={() => m.mutate()}>
                  <KeyRound aria-hidden /> {m.isPending ? t("app.loading") : t("people.newPassword")}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

/** New passwords with Copy and Print, the code of a new student, and changed login IDs. The DialogContent around it needs `data-print`. */
export function Passwords({ list, student, renamed, instead, ...rest }: Shown) {
  const { t } = useTranslation();
  const tell = [...(renamed ?? []).map((r) => t("parents.renamed", r)), ...(instead ?? []).map((r) => t("parents.instead", r))];
  const copy = async () => {
    const lines = list.map((p) => [p.name, p.login_id, p.password, ...(p.children ? [p.children] : [])].join("\t"));
    if (student?.code) lines.unshift(`${student.student.name}\t${student.student.student_id}\t${student.code}`);
    await navigator.clipboard.writeText([...lines, ...tell].join("\n"));
    toast.success(t("app.copied"));
  };
  return <PasswordList list={list} student={student} tell={tell} onCopy={copy} {...rest} />;
}

export function PasswordList({ list, student, tell = [], note, onCopy, onClose }: Omit<Shown, "renamed" | "instead"> & {
  /** Who has to hear of a changed login ID */
  tell?: string[]; onCopy: () => void;
}) {
  const { t } = useTranslation();
  const row = "flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border bg-secondary px-4 py-3";
  return (
    <>
      <DialogHeader>
        <DialogTitle>{student ? t("codes.savedTitle", { name: student.student.name }) : t(list.length ? "people.newTitle" : "parents.renamedTitle")}</DialogTitle>
        {/* The code can be looked up later, the password cannot */}
        <DialogDescription>{t(!student ? (list.length ? "people.newText" : "parents.renamedText") : list.length ? "codes.savedText" : "codes.savedKnown")}</DialogDescription>
      </DialogHeader>
      {tell.map((text) => (
        <p key={text} className="flex items-start gap-3 rounded-lg border-2 border-primary px-4 py-3 text-base font-semibold">
          <TriangleAlert className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden /> <span className="min-w-0 break-words">{text}</span>
        </p>
      ))}
      <ul className="grid max-h-[50dvh] gap-2 overflow-y-auto print:max-h-none">
        {student && (
          <li className={row}>
            <span>
              <b className="block">{student.student.name}</b>
              <span className="text-muted-foreground">{t("codes.ofStudent")}</span>
            </span>
            {student.code ? <CodeSigns code={student.code} /> : t("codes.none")}
          </li>
        )}
        {list.map((p) => (
          <li key={p.user_id} className={row}>
            <span className="min-w-0 break-words">
              <b className="block">{p.name}</b>
              {student && <span className="block text-muted-foreground">{t("codes.ofParent")}</span>}
              <span className="text-muted-foreground">{p.login_id}</span>
              {p.children && <span className="block">{t("parents.of", { children: p.children })}</span>}
            </span>
            <code className="text-xl font-bold tracking-wider">{p.password}</code>
          </li>
        ))}
      </ul>
      {note && <p data-noprint>{note}</p>}
      <DialogFooter data-noprint>
        <Button variant="outline" onClick={onCopy}><Copy aria-hidden /> {t("app.copy")}</Button>
        <Button variant="outline" onClick={() => window.print()}><Printer aria-hidden /> {t("app.print")}</Button>
        <Button onClick={onClose}>{t("app.done")}</Button>
      </DialogFooter>
    </>
  );
}
