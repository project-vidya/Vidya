import { useMutation, useQuery } from "@tanstack/react-query";
import { ImageUp, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Failure, get, school } from "@/api";
import { AskDialog, type Ask } from "@/common/AskDialog";
import { FormError } from "@/common/states";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

// Photos of students and staff (`files.rs`). The server keeps the middle square and serves it only with
// the login, so the picture is fetched with it and shown from memory.

export type Whose = { kind: "student"; id: number } | { kind: "staff"; id: number };

const SIDE = 1600;

/** A photo from a phone is often over 5 MB: made smaller here first, the right way up. */
export async function smaller(file: File): Promise<Blob> {
  const picture = await createImageBitmap(file, { imageOrientation: "from-image" }).catch(() => { throw new Failure("picture_wrong"); });
  const scale = Math.min(1, SIDE / Math.max(picture.width, picture.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(picture.width * scale));
  canvas.height = Math.max(1, Math.round(picture.height * scale));
  const pen = canvas.getContext("2d");
  if (!pen) throw new Failure("picture_wrong");
  pen.imageSmoothingQuality = "high";
  // JPEG cannot be seen through: what is clear becomes white, not black
  pen.fillStyle = "#FFFFFF";
  pen.fillRect(0, 0, canvas.width, canvas.height);
  pen.drawImage(picture, 0, 0, canvas.width, canvas.height);
  const jpeg = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.9));
  if (!jpeg) throw new Failure("picture_wrong");
  return jpeg;
}

function fetchPhoto(whose: Whose, photo: number, small: boolean) {
  const query = { size: small ? ("small" as const) : undefined, v: photo };
  const call = whose.kind === "student"
    ? school.GET("/api/v1/students/{id}/photo", { params: { path: { id: whose.id }, query }, parseAs: "blob" })
    : school.GET("/api/v1/staff/{user_id}/photo", { params: { path: { user_id: whose.id }, query }, parseAs: "blob" });
  return get(call as Promise<{ data?: Blob; error?: unknown; response: Response }>);
}

/** Kept as text in memory only, so nothing is left to free. */
export const asDataUrl = (blob: Blob) => new Promise<string>((done, fail) => {
  const reader = new FileReader();
  reader.onload = () => done(String(reader.result));
  reader.onerror = () => fail(new Failure("picture_wrong"));
  reader.readAsDataURL(blob);
});

/** The photo, or the first letter of the name. `photo`: the person's `photo`, so that a new one is fetched. */
export function Avatar({ whose, photo, name, small, className }: { whose: Whose; photo?: number | null; name: string; small?: boolean; className?: string }) {
  const q = useQuery({
    queryKey: ["admin", "photo", whose.kind, whose.id, photo, small],
    queryFn: async () => asDataUrl(await fetchPhoto(whose, photo!, !!small)),
    enabled: photo != null,
    staleTime: Infinity,
  });
  const url = photo != null ? q.data : undefined;
  return (
    <span className={cn("grid shrink-0 place-items-center overflow-hidden rounded-full bg-black font-semibold text-white", small ? "size-10" : "size-28 text-4xl", className)} aria-hidden>
      {url ? <img src={url} alt="" className="size-full object-cover" /> : [...name.trim()][0]?.toUpperCase()}
    </span>
  );
}

/** The photo on the page of a person, with Add, New and Remove for whoever may change the person. */
export function PhotoPart({ whose, photo, name, canEdit, onDone }: { whose: Whose; photo?: number | null; name: string; canEdit: boolean; onDone: () => void }) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const put = useMutation({
    mutationFn: async (file: File) => {
      const form = new FormData();
      form.set("file", await smaller(file));
      const serializer = { body: { file: "" }, bodySerializer: () => form };
      return get(whose.kind === "student"
        ? school.PUT("/api/v1/students/{id}/photo", { params: { path: { id: whose.id } }, ...serializer })
        : school.PUT("/api/v1/staff/{user_id}/photo", { params: { path: { user_id: whose.id } }, ...serializer }));
    },
    onSuccess: () => { toast.success(t("app.saved")); onDone(); },
  });
  const remove = () => setAsk({
    title: t("photos.removeAsk", { name }), text: t("photos.removeText"), yes: t("photos.remove"), danger: true, said: t("photos.removed"),
    run: () => get(whose.kind === "student"
      ? school.DELETE("/api/v1/students/{id}/photo", { params: { path: { id: whose.id } } })
      : school.DELETE("/api/v1/staff/{user_id}/photo", { params: { path: { user_id: whose.id } } })),
    done: onDone,
  });
  if (!canEdit && photo == null) return null;
  return (
    <section className="flex flex-wrap items-center gap-4" aria-label={t("photos.title")}>
      <Avatar whose={whose} photo={photo} name={name} />
      {canEdit && (
        <div className="grid min-w-0 flex-1 gap-2">
          <p className="text-sm text-muted-foreground">{t("photos.help")}</p>
          <input
            ref={input} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" aria-label={t("photos.title")}
            onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file) put.mutate(file); }}
          />
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" className="h-11" disabled={put.isPending} onClick={() => input.current?.click()}>
              <ImageUp aria-hidden /> {t(put.isPending ? "app.loading" : photo != null ? "photos.change" : "photos.add")}
            </Button>
            {photo != null && <Button variant="outline" className="h-11" onClick={remove}><Trash2 aria-hidden /> {t("photos.remove")}</Button>}
          </div>
          <FormError error={put.error} />
        </div>
      )}
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </section>
  );
}
