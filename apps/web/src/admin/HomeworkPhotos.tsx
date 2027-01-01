import { ImagePlus, RotateCcw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { get, school } from "@/api";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Problem, Spinner } from "@/common/states";

const MAX_PHOTOS = 3;
const MAX_BYTES = 5 * 1024 * 1024;
const ACCEPT = "image/jpeg,image/png,image/webp";

/** Object URLs belong to this mounted view and are released on close or logout. */
function useHomeworkPhoto(homework: number, file: number) {
  const [data, setData] = useState<string>();
  const [error, setError] = useState<unknown>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void get(school.GET("/api/v1/homework/{id}/photos/{file_id}", {
      params: { path: { id: homework, file_id: file } }, parseAs: "blob", signal: controller.signal,
    })).then((blob) => {
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setData(objectUrl);
    }).catch((err: unknown) => {
      if (!controller.signal.aborted) setError(err);
    });
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [homework, file, attempt]);
  return { data, error, retry: () => { setData(undefined); setError(undefined); setAttempt((value) => value + 1); } };
}

function Photo({ id, homework, removed, onRemove, onRestore }: {
  id: number; homework: number; removed: boolean; onRemove?: () => void; onRestore?: () => void;
}) {
  const { t } = useTranslation();
  const q = useHomeworkPhoto(homework, id);
  return (
    <li className="grid min-w-0 gap-2">
      <div className={cn("relative overflow-hidden rounded-xl border", removed && "opacity-40")}>
        {!q.data && (q.error ? <Problem error={q.error} retry={q.retry} /> : <Spinner />)}
        {q.data && <img src={q.data} alt={t("homework.photoAlt", { n: id })} className="max-h-[70vh] w-full object-contain" />}
        {onRemove && !removed && (
          <Button type="button" variant="outline" size="icon" className="absolute right-2 top-2 size-10 rounded-full bg-white" aria-label={t("homework.removePhoto", { n: id })} onClick={onRemove}>
            <X aria-hidden />
          </Button>
        )}
        {onRestore && removed && (
          <Button type="button" variant="outline" size="icon" className="absolute right-2 top-2 size-10 rounded-full bg-white" aria-label={t("homework.keepPhoto", { n: id })} onClick={onRestore}>
            <RotateCcw aria-hidden />
          </Button>
        )}
      </div>
      {removed && <p className="text-sm font-semibold">{t("homework.photoWillBeRemoved")}</p>}
    </li>
  );
}

function NewPhoto({ file, index, onRemove }: { file: File; index: number; onRemove: () => void }) {
  const { t } = useTranslation();
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const next = URL.createObjectURL(file);
    if (image.current) image.current.src = next;
    return () => URL.revokeObjectURL(next);
  }, [file]);
  return (
    <li className="grid min-w-0 gap-2">
      <div className="relative overflow-hidden rounded-xl border">
        <img ref={image} alt={t("homework.photoAlt", { n: index + 1 })} className="max-h-[70vh] w-full object-contain" />
        <Button type="button" variant="outline" size="icon" className="absolute right-2 top-2 size-10 rounded-full bg-white" aria-label={t("homework.removePhoto", { n: index + 1 })} onClick={onRemove}><X aria-hidden /></Button>
      </div>
      <p className="truncate text-sm" title={file.name}>{file.name}</p>
    </li>
  );
}

/** Photo previews and add/remove controls for the existing homework form or edit dialog. */
export function HomeworkPhotos({ homework, photoIds, canEdit }: { homework?: number; photoIds: number[]; canEdit: boolean }) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [removed, setRemoved] = useState<number[]>([]);
  const [badFiles, setBadFiles] = useState(false);
  const remaining = photoIds.length - removed.length;
  const invalid = (next: File[]) => next.length + remaining > MAX_PHOTOS || next.reduce((n, x) => n + x.size, 0) > MAX_BYTES;
  const choose = (list: FileList | null) => {
    const next = list ? [...files, ...Array.from(list)] : files;
    if (invalid(next)) {
      setBadFiles(true);
      if (input.current) input.current.value = "";
      setFiles([]);
      return;
    }
    setBadFiles(false);
    setFiles(next);
    if (input.current) {
      const transfer = new DataTransfer();
      next.forEach((file) => transfer.items.add(file));
      input.current.files = transfer.files;
    }
  };
  const removeSelected = (index: number) => {
    const next = files.filter((_, i) => i !== index);
    setFiles(next);
    // Keep the multipart form's repeated `file` fields in sync with the preview.
    if (input.current) {
      const transfer = new DataTransfer();
      next.forEach((file) => transfer.items.add(file));
      input.current.files = transfer.files;
    }
  };
  const canAdd = canEdit && remaining + files.length < MAX_PHOTOS;
  const toggleRemove = (id: number) => {
    const next = removed.includes(id) ? removed.filter((x) => x !== id) : [...removed, id];
    if (files.length + photoIds.length - next.length > MAX_PHOTOS) {
      setBadFiles(true);
      return;
    }
    setBadFiles(false);
    setRemoved(next);
  };

  if (!photoIds.length && !canEdit) return null;
  return (
    <section className="grid max-w-3xl gap-3" aria-label={t("homework.photos")}>
      <h3 className="font-semibold">{t("homework.photos")}</h3>
      <p className="text-sm text-muted-foreground">{t("homework.photoHelp")}</p>
      <ul className="grid gap-3">
        {photoIds.map((id) => (
          <Photo key={id} id={id} homework={homework ?? 0} removed={removed.includes(id)}
            onRemove={canEdit ? () => toggleRemove(id) : undefined}
            onRestore={canEdit && removed.includes(id) ? () => toggleRemove(id) : undefined} />
        ))}
        {files.map((file, i) => <NewPhoto key={`${file.name}-${file.size}-${i}`} file={file} index={i + photoIds.length} onRemove={() => removeSelected(i)} />)}
      </ul>
      {canEdit && (
        <>
          <input ref={input} className="hidden" type="file" accept={ACCEPT} multiple name="file" onChange={(e) => choose(e.currentTarget.files)} />
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" variant="outline" className="h-11" disabled={!canAdd} onClick={() => input.current?.click()}>
              <ImagePlus aria-hidden /> {t("homework.addPhotos")}
            </Button>
            <span className="text-sm tabular-nums">{t("homework.photoCount", { n: remaining + files.length, max: MAX_PHOTOS })}</span>
          </div>
          {removed.map((id) => <input key={id} type="hidden" name="remove_photos" value={id} />)}
          {badFiles && <p role="alert" className="font-semibold text-primary">{t("error.homework_photo_limit")}</p>}
        </>
      )}
    </section>
  );
}
