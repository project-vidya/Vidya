import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ImageUp, Trash2 } from "lucide-react";
import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Failure, get, school } from "@/api";
import { AskDialog, type Ask } from "@/common/AskDialog";
import { FormError } from "@/common/states";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { localName } from "@/i18n";
import { useMe } from "./session";

const LOGO_MAX = 400 * 1024;

/** Any picture the browser can open, as a PNG inside 512 by 512 pixels. A photo that stays too big becomes 256. */
async function smallPng(file: File): Promise<Blob> {
  const picture = await createImageBitmap(file).catch(() => { throw new Failure("not_a_logo"); });
  if (Math.min(picture.width, picture.height) < 64) throw new Failure("not_a_logo");
  for (const side of [512, 256]) {
    const scale = Math.min(1, side / Math.max(picture.width, picture.height));
    const [width, height] = [picture.width * scale, picture.height * scale];
    const canvas = document.createElement("canvas");
    // A long, flat logo keeps its shape and gets empty room above and below
    canvas.width = Math.max(64, Math.round(width));
    canvas.height = Math.max(64, Math.round(height));
    const pen = canvas.getContext("2d");
    if (!pen) break;
    pen.imageSmoothingQuality = "high";
    pen.drawImage(picture, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
    const png = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
    if (png && png.size <= LOGO_MAX) return png;
  }
  throw new Failure("file_too_big");
}

/** What the shared app shows of this school. */
export function LookPart() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const brand = useMe().school;
  const [color, setColor] = useState(brand.primary_color);
  const [ask, setAsk] = useState<Ask | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  // The logo and the colour come with the own account
  const done = () => client.invalidateQueries({ queryKey: ["admin", "me"] });
  const saved = async () => { await done(); toast.success(t("app.saved")); };

  const logo = useMutation({
    mutationFn: async (file: File) => {
      const form = new FormData();
      form.set("file", await smallPng(file));
      return get(school.PUT("/api/v1/school/logo", { body: { file: "" }, bodySerializer: () => form }));
    },
    onSuccess: saved,
  });
  const paint = useMutation({ mutationFn: () => get(school.PUT("/api/v1/school/color", { body: { color } })), onSuccess: saved });
  const remove = () => setAsk({
    title: t("setup.logoRemoveAsk"), text: t("setup.logoRemoveText"), yes: t("setup.logoRemove"), danger: true, said: t("setup.logoGone"),
    run: () => get(school.DELETE("/api/v1/school/logo")),
    done: () => void done(),
  });

  return (
    <>
      <p className="max-w-prose text-muted-foreground">{t("setup.lookText")}</p>
      <div className="grid gap-6 rounded-xl border p-5 md:grid-cols-[auto_1fr] md:gap-10">
        <figure className="grid w-48 content-start justify-items-center gap-3">
          <figcaption className="text-sm text-muted-foreground">{t("setup.preview")}</figcaption>
          <div className="grid size-28 place-items-center overflow-hidden rounded-[28px]" style={{ backgroundColor: color }}>
            {brand.logo
              ? <img src={brand.logo} alt="" className="size-20 rounded-lg object-contain" />
              : <span className="text-6xl font-bold text-white">{[...localName(brand)][0]}</span>}
          </div>
          <p className="text-center font-semibold break-words">{localName(brand)}</p>
        </figure>
        <div className="grid min-w-0 content-start gap-6">
          <section className="grid gap-2">
            <h2 className="text-lg font-semibold">{t("setup.logo")}</h2>
            <p className="text-muted-foreground">{t("setup.logoHelp")}</p>
            <input
              ref={input} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" aria-label={t("setup.logo")}
              onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file) logo.mutate(file); }}
            />
            <div className="flex flex-wrap gap-2">
              <Button className="h-11" disabled={logo.isPending} onClick={() => input.current?.click()}>
                <ImageUp aria-hidden /> {t(logo.isPending ? "app.loading" : brand.logo ? "setup.logoNew" : "setup.logoPick")}
              </Button>
              {brand.logo && <Button variant="outline" className="h-11" onClick={remove}><Trash2 aria-hidden /> {t("setup.logoRemove")}</Button>}
            </div>
            <FormError error={logo.error} />
          </section>
          <form className="grid gap-2" onSubmit={(e) => { e.preventDefault(); paint.mutate(); }}>
            <Label htmlFor={id} className="text-lg font-semibold">{t("setup.color")}</Label>
            <p id={`${id}-help`} className="text-muted-foreground">{t("setup.colorHelp")}</p>
            <div className="flex flex-wrap items-center gap-2">
              <input
                id={id} type="color" value={color} aria-describedby={`${id}-help`} className="h-11 w-20 cursor-pointer rounded-lg border border-input bg-background p-1"
                onChange={(e) => { setColor(e.target.value.toUpperCase()); paint.reset(); }}
              />
              <Button type="submit" className="h-11" disabled={paint.isPending || color === brand.primary_color}>{t("app.save")}</Button>
            </div>
            <FormError error={paint.error} />
          </form>
        </div>
      </div>
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </>
  );
}
