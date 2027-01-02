import { dayText, localTitle, number } from "@vidya/shared";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ChevronLeft, ChevronRight, ImagePlus, Images, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { toast } from "sonner";
import { Failure, get, school, type Schema } from "@/api";
import { AskDialog, type Ask } from "@/common/AskDialog";
import { Heading, PAGE_SIZE, Pager } from "@/common/DataTable";
import { Empty, FormError, Load, Problem, Spinner } from "@/common/states";
import { YearChoice } from "@/common/YearChoice";
import { Button, buttonVariants } from "@/components/ui/button";
import { asDataUrl, smaller } from "./Photo";
import { may, useMe, uses } from "./session";

// Events of the calendar and their photos (`events.rs`). Photos are pictures of children: they come only
// with the login, so each is fetched with it and shown from memory, never from a public address.

type Row = Schema["EventRow"];
type Album = Schema["Album"];
const key = ["admin", "events"];
const MAX_BYTES = 5 * 1024 * 1024;
const ACCEPT = "image/jpeg,image/png,image/webp";

const dates = (e: Pick<Row, "from_date" | "to_date">) =>
  e.from_date === e.to_date ? dayText(e.from_date) : `${dayText(e.from_date)} – ${dayText(e.to_date)}`;

function useForWhom() {
  const { t } = useTranslation();
  return (e: Row) => e.classes.map((c) => c.name).join(", ") || t("calendarPanel.wholeSchool");
}

export function EventsPage() {
  const { t } = useTranslation();
  const me = useMe();
  const [year, setYear] = useState<number>();
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<number>();
  const on = uses(me, "EVENTS");
  const q = useQuery({
    queryKey: [...key, "list", year, page],
    queryFn: () => get(school.GET("/api/v1/events", { params: { query: { year, page, size: PAGE_SIZE } } })),
    placeholderData: keepPreviousData,
  });
  if (open != null) return <AlbumPage id={open} onBack={() => setOpen(undefined)} />;
  const addsEvents = may(me, "CHANGE_CALENDAR") && uses(me, "CALENDAR");
  return (
    <div className="grid gap-6">
      <Heading title={t("events.title")} text={t("events.panelText")}>
        {addsEvents && <Link to="/admin/calendar" className={buttonVariants({ className: "h-11" })}>{t("events.addInCalendar")}</Link>}
      </Heading>
      {!on && <p className="text-muted-foreground">{t("moduleOff.look")}</p>}
      <Load q={q}>
        {(d) => (
          <>
            {d.years.length > 1 && (
              <YearChoice
                years={d.years.map((y) => ({ id: y.id, name: y.name, current: y.is_current, closed: y.ends_on < d.today }))}
                value={d.year.id}
                onChange={(y) => { setYear(y); setPage(1); }}
              />
            )}
            {d.rows.length === 0
              ? <Empty title={t("events.none")} text={addsEvents ? t("events.noneText") : undefined} />
              : <EventList rows={d.rows} today={d.today} onOpen={setOpen} />}
            <Pager page={page} total={d.total} onPage={setPage} />
          </>
        )}
      </Load>
    </div>
  );
}

function EventList({ rows, today, onOpen }: { rows: Row[]; today: string; onOpen: (id: number) => void }) {
  const { t } = useTranslation();
  const forWhom = useForWhom();
  const coming = rows.filter((e) => e.to_date >= today);
  const past = rows.filter((e) => e.to_date < today);
  const part = (title: string, list: Row[]) => list.length > 0 && (
    <section className="grid gap-3" aria-label={title}>
      <h2 className="text-lg font-semibold">{title}</h2>
      <ul className="grid gap-3 md:grid-cols-2">
        {list.map((e) => (
          <li key={e.id}>
            <button type="button" onClick={() => onOpen(e.id)} className="flex w-full items-center gap-4 rounded-xl border p-4 text-left hover:border-primary focus-visible:outline-2 focus-visible:outline-primary">
              <Cover event={e} />
              <span className="grid min-w-0 gap-1">
                <span className="font-semibold break-words">{localTitle(e)}</span>
                <span className="text-sm text-muted-foreground">{dates(e)} · {forWhom(e)}</span>
                <span className="text-sm">{e.photos ? t("events.photosN", { n: number(e.photos) }) : t("events.noPhotos")}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
  return <>{part(t("events.coming"), coming)}{part(t("events.past"), past)}</>;
}

/** A photo, fetched with the login and kept as text in memory only, so nothing is left to free. */
function usePhoto(event: number, photo: number, small: boolean) {
  const q = useQuery({
    queryKey: [...key, "photo", event, photo, small],
    queryFn: async ({ signal }) => asDataUrl(await get(school.GET("/api/v1/events/{id}/photos/{photo_id}", {
      params: { path: { id: event, photo_id: photo }, query: { size: small ? "small" : undefined } }, parseAs: "blob", signal,
    }) as Promise<{ data?: Blob; error?: unknown; response: Response }>)),
    staleTime: Infinity,
    gcTime: 60_000,
  });
  return { url: q.data, error: q.error, retry: () => void q.refetch() };
}

function Cover({ event }: { event: Row }) {
  if (event.cover == null) return <span className="grid size-16 shrink-0 place-items-center rounded-lg border"><Images className="size-7 text-muted-foreground" aria-hidden /></span>;
  return <CoverPhoto event={event.id} photo={event.cover} />;
}

function CoverPhoto({ event, photo }: { event: number; photo: number }) {
  const p = usePhoto(event, photo, true);
  return (
    <span className="size-16 shrink-0 overflow-hidden rounded-lg border bg-muted" aria-hidden>
      {p.url && <img src={p.url} alt="" className="size-full object-cover" />}
    </span>
  );
}

function AlbumPage({ id, onBack }: { id: number; onBack: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const q = useQuery({ queryKey: [...key, "album", id], queryFn: () => get(school.GET("/api/v1/events/{id}", { params: { path: { id } } })) });
  const reload = () => client.invalidateQueries({ queryKey: [...key] });
  return (
    <div className="grid gap-6">
      <div>
        <Button variant="outline" className="h-11" onClick={onBack}><ArrowLeft aria-hidden /> {t("events.back")}</Button>
      </div>
      <Load q={q}>{(d) => <AlbumView d={d} reload={reload} />}</Load>
    </div>
  );
}

function AlbumView({ d, reload }: { d: Album; reload: () => Promise<unknown> }) {
  const { t } = useTranslation();
  const forWhom = useForWhom();
  const e = d.event;
  const [ask, setAsk] = useState<Ask | null>(null);
  const [big, setBig] = useState<number>();
  const order = useMutation({
    mutationFn: (photos: number[]) => get(school.PUT("/api/v1/events/{id}/photos", { params: { path: { id: e.id } }, body: { version: d.version, photos } })),
    onSettled: reload,
  });
  const move = (index: number, by: -1 | 1) => {
    const ids = d.photos.map((p) => p.id);
    const to = index + by;
    if (to < 0 || to >= ids.length || order.isPending) return;
    [ids[index], ids[to]] = [ids[to]!, ids[index]!];
    order.mutate(ids);
  };
  const remove = (photo: number, n: number) => setAsk({
    title: t("events.removeAsk", { n }),
    text: t("events.removeText"),
    yes: t("events.remove"),
    danger: true,
    said: t("events.removed"),
    run: () => get(school.DELETE("/api/v1/events/{id}/photos/{photo_id}", { params: { path: { id: e.id, photo_id: photo } } })),
    done: () => void reload(),
  });
  return (
    <>
      <Heading title={localTitle(e)} text={`${dates(e)} · ${forWhom(e)}`} />
      {d.may_change && <Upload event={e.id} have={d.photos.length} max={d.photos_max} reload={reload} />}
      {!d.may_change && d.may_remove && <p className="text-muted-foreground">{t("events.oldYear")}</p>}
      {order.isError && <FormError error={order.error} />}
      {d.photos.length === 0 ? <Empty title={t("events.noPhotos")} text={d.may_change ? t("events.noPhotosText") : undefined} /> : (
        <ol className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5" aria-label={t("events.photosN", { n: number(d.photos.length) })}>
          {d.photos.map((p, i) => (
            <li key={p.id} className="grid gap-2">
              <Thumb event={e.id} photo={p.id} n={i + 1} onOpen={() => setBig(p.id)} />
              <p className="text-sm text-muted-foreground">{t("events.photoNo", { id: p.id })}</p>
              {(d.may_change || d.may_remove) && (
                <div className="flex justify-between gap-1">
                  {d.may_change && <>
                    <Button variant="outline" size="icon" disabled={i === 0 || order.isPending} aria-label={t("events.earlier", { n: i + 1 })} onClick={() => move(i, -1)}><ChevronLeft aria-hidden /></Button>
                    <Button variant="outline" size="icon" disabled={i === d.photos.length - 1 || order.isPending} aria-label={t("events.later", { n: i + 1 })} onClick={() => move(i, 1)}><ChevronRight aria-hidden /></Button>
                  </>}
                  {d.may_remove && <Button variant="outline" size="icon" aria-label={t("events.removeN", { n: i + 1 })} onClick={() => remove(p.id, i + 1)}><Trash2 aria-hidden /></Button>}
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
      {big != null && <BigPhoto event={e.id} photo={big} n={d.photos.findIndex((p) => p.id === big) + 1} onClose={() => setBig(undefined)} />}
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </>
  );
}

function Thumb({ event, photo, n, onOpen }: { event: number; photo: number; n: number; onOpen: () => void }) {
  const { t } = useTranslation();
  const p = usePhoto(event, photo, true);
  return (
    <button type="button" onClick={onOpen} className="aspect-square overflow-hidden rounded-xl border bg-muted focus-visible:outline-2 focus-visible:outline-primary" aria-label={t("events.photoN", { n })}>
      {p.url ? <img src={p.url} alt="" className="size-full object-cover" /> : p.error ? <Problem error={p.error} retry={p.retry} /> : <Spinner text="" />}
    </button>
  );
}

function BigPhoto({ event, photo, n, onClose }: { event: number; photo: number; n: number; onClose: () => void }) {
  const { t } = useTranslation();
  const p = usePhoto(event, photo, false);
  return (
    <div role="dialog" aria-modal="true" aria-label={t("events.photoN", { n })} className="fixed inset-0 z-50 grid place-items-center bg-black/90 p-4" onClick={onClose} onKeyDown={(e) => e.key === "Escape" && onClose()}>
      {p.url ? <img src={p.url} alt={t("events.photoN", { n })} className="max-h-full max-w-full object-contain" /> : p.error ? <div className="rounded-xl bg-white"><Problem error={p.error} retry={p.retry} /></div> : <Spinner />}
      <Button autoFocus variant="outline" className="fixed top-4 right-4 h-11 bg-white" onClick={onClose}>{t("app.close")}</Button>
    </div>
  );
}

/** Many photos, sent one after the other, each made smaller first. What could not be sent is named at the end. */
function Upload({ event, have, max, reload }: { event: number; have: number; max: number; reload: () => Promise<unknown> }) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<{ done: number; of: number }>();
  const [error, setError] = useState<unknown>();
  const send = async (list: FileList | null) => {
    const files = list ? Array.from(list) : [];
    if (input.current) input.current.value = "";
    if (!files.length) return;
    setError(undefined);
    if (have + files.length > max) {
      setError(new Failure("event_photo_limit"));
      return;
    }
    let failed = 0;
    let last: unknown;
    for (const [i, file] of files.entries()) {
      setBusy({ done: i, of: files.length });
      try {
        const picture = await smaller(file);
        if (picture.size > MAX_BYTES) throw new Failure("file_too_big");
        const form = new FormData();
        form.set("file", picture);
        await get(school.POST("/api/v1/events/{id}/photos", { params: { path: { id: event } }, body: { file: "" }, bodySerializer: () => form }));
      } catch (e) {
        failed += 1;
        last = e;
        // Full, gone or offline: the rest would fail the same way
        if (e instanceof Failure && ["event_photo_limit", "not_found", "offline", "old_year", "module_off", "forbidden"].includes(e.code)) {
          failed += files.length - i - 1;
          break;
        }
      }
    }
    setBusy(undefined);
    await reload();
    if (failed) setError(last);
    else toast.success(t("events.uploaded", { n: number(files.length) }));
    if (failed && failed < files.length) toast.warning(t("events.someFailed", { n: number(failed), of: number(files.length) }));
  };
  return (
    <section className="grid gap-2 rounded-xl border p-4" aria-label={t("events.add")}>
      <p className="text-sm text-muted-foreground">{t("events.addHelp", { n: number(max) })}</p>
      <input ref={input} type="file" accept={ACCEPT} multiple hidden onChange={(e) => void send(e.target.files)} />
      <div className="flex flex-wrap items-center gap-3">
        <Button className="h-11" disabled={!!busy || have >= max} onClick={() => input.current?.click()}><ImagePlus aria-hidden /> {t("events.add")}</Button>
        {busy && <span role="status" className="text-sm">{t("events.uploading", { n: number(busy.done + 1), of: number(busy.of) })}</span>}
        <span className="text-sm text-muted-foreground">{t("events.countOf", { n: number(have), of: number(max) })}</span>
      </div>
      {error != null && <FormError error={error} />}
    </section>
  );
}
