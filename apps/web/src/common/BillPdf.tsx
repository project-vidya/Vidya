import { useMutation } from "@tanstack/react-query";
import { FileDown } from "lucide-react";
import { useTranslation } from "react-i18next";
import { saveFile } from "@/api";
import { FormError } from "@/common/states";
import { Button } from "@/components/ui/button";

/** A bill of Vidya as a PDF that the server makes, in English or Hindi. `no`: its number, for the file name. */
export function BillPdf({ no, load }: { no: string; load: (lang: "en" | "hi") => Promise<Blob> }) {
  const { t } = useTranslation();
  const m = useMutation({
    mutationFn: async (lang: "en" | "hi") => saveFile(await load(lang), `${no.replace(/[^A-Za-z0-9-]+/g, "_")}-${lang}.pdf`),
  });
  return (
    <span className="grid justify-items-start gap-1">
      <span className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={m.isPending} onClick={() => m.mutate("en")}><FileDown aria-hidden /> {t("app.pdfEnglish")}<span className="sr-only">: {no}</span></Button>
        <Button variant="outline" disabled={m.isPending} onClick={() => m.mutate("hi")}><FileDown aria-hidden /> {t("app.pdfHindi")}<span className="sr-only">: {no}</span></Button>
      </span>
      <FormError error={m.error} />
    </span>
  );
}
