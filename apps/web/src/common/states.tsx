import type { UseQueryResult } from "@tanstack/react-query";
import { CircleAlert, Inbox, LoaderCircle, WifiOff } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Failure } from "@/api";
import { Button } from "@/components/ui/button";
import { errorText } from "@/i18n";

export function Spinner({ text }: { text?: string }) {
  const { t } = useTranslation();
  return (
    <div role="status" className="flex items-center justify-center gap-3 p-10 text-muted-foreground">
      <LoaderCircle className="size-6 animate-spin text-primary" aria-hidden />
      {text ?? t("app.loading")}
    </div>
  );
}

export function Empty({ title, text, children }: { title: string; text?: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-14 text-center">
      <Inbox className="size-10 text-primary" aria-hidden />
      <p className="text-lg font-semibold">{title}</p>
      {text && <p className="max-w-md text-muted-foreground">{text}</p>}
      {children}
    </div>
  );
}

export function Problem({ error, retry }: { error: unknown; retry?: () => void }) {
  const { t } = useTranslation();
  const Icon = error instanceof Failure && error.code === "offline" ? WifiOff : CircleAlert;
  return (
    <div role="alert" className="flex flex-col items-center gap-3 px-6 py-14 text-center">
      <Icon className="size-10 text-destructive" aria-hidden />
      <p className="text-lg font-semibold">{errorText(error)}</p>
      {retry && (
        <Button variant="outline" onClick={retry}>
          {t("app.retry")}
        </Button>
      )}
    </div>
  );
}

/** Loading, error and offline in one place. Old data stays on screen while new data loads. */
export function Load<T>({ q, children }: { q: UseQueryResult<T>; children: (data: T) => ReactNode }) {
  if (q.data !== undefined) return children(q.data);
  if (q.isError) return <Problem error={q.error} retry={() => void q.refetch()} />;
  return <Spinner />;
}

export function OfflineBar() {
  const { t } = useTranslation();
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  if (online) return null;
  return (
    <p role="alert" className="flex items-center justify-center gap-2 bg-black px-4 py-2 text-white">
      <WifiOff className="size-4" aria-hidden /> {t("error.offline")}
    </p>
  );
}

export function FormError({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <p role="alert" className="flex items-start gap-2 font-medium text-destructive">
      <CircleAlert className="mt-0.5 size-5 shrink-0" aria-hidden /> {errorText(error)}
    </p>
  );
}
