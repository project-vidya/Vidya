import { byStop, localName, placeOf } from "@vidya/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { MapPin, Plus, Trash2 } from "lucide-react";
import { LngLatBounds, Map as Chart, Marker, NavigationControl, setWorkerUrl } from "maplibre-gl";
import worker from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useId, useMemo, useRef, useState, type SyntheticEvent } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { get, school, type Schema } from "@/api";
import { Field } from "@/common/fields";
import { FormError } from "@/common/states";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";

setWorkerUrl(worker);

type Trip = Schema["BusTrip"];
type Row = { key: string; id: number | null; name: string; due: string; lat: string; lng: string };

let next = 0;
const rowOf = (s?: Schema["BusStop"]): Row => ({
  key: `s${next++}`, id: s?.id ?? null, name: s?.name ?? "", due: s?.due_at ?? "", lat: s ? String(s.lat) : "", lng: s ? String(s.lng) : "",
});

/** The stops of a trip, each with its time and place, then the stop of each child. Saved together. */
export default function StopsForm({ trip, onDone }: { trip: Trip; onDone: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const id = useId();
  const [rows, setRows] = useState<Row[]>(() => byStop(trip.stops, []).at.map((x) => rowOf(x.stop)));
  // Child (admission no.) to the key of a row
  const [at, setAt] = useState<Record<string, string>>(() => {
    const keyOf = new Map(rows.map((r) => [r.id, r.key]));
    return Object.fromEntries(trip.students.flatMap((c) => (c.stop_id != null && keyOf.has(c.stop_id) ? [[c.student_id, keyOf.get(c.stop_id)!]] : [])));
  });
  const [picking, setPicking] = useState<string>();
  const [wrong, setWrong] = useState<string>();
  const change = (key: string, part: Partial<Row>) => setRows((all) => all.map((r) => (r.key === key ? { ...r, ...part } : r)));
  const m = useMutation({
    mutationFn: (body: Schema["SaveStops"]) => get(school.PUT("/api/v1/bus-trips/{id}/stops", { params: { path: { id: trip.id } }, body })),
    onSuccess: (r) => {
      if (r.unknown.length) return;
      toast.success(t("busStops.saved"));
      void client.invalidateQueries({ queryKey: ["admin", "buses"] });
      onDone();
    },
  });
  const submit = (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    setWrong(undefined);
    const stops: Schema["StopIn"][] = [];
    for (const r of rows) {
      const place = placeOf(r.lat, r.lng);
      if (!place) return setWrong(t("busStops.placeWrong", { name: r.name || t("busStops.unnamed") }));
      if (r.due < trip.track_from || r.due >= trip.track_to) return setWrong(t("busStops.outside", { from: trip.track_from, to: trip.track_to }));
      const student_ids = Object.entries(at).filter(([, key]) => key === r.key).map(([child]) => child);
      stops.push({ id: r.id, name: r.name, lat: place.lat, lng: place.lng, due_at: r.due, student_ids });
    }
    m.mutate({ stops });
  };
  const placed = useMemo(() => rows.flatMap((r) => {
    const p = placeOf(r.lat, r.lng);
    return p ? [{ key: r.key, name: r.name || "?", ...p }] : [];
  }), [rows]);
  const unknown = m.data?.unknown ?? [];
  return (
    <form onSubmit={submit} className="grid gap-4">
      <DialogHeader>
        <DialogTitle>{t("busStops.title", { bus: trip.bus_name, way: t(`bus.${trip.direction}`) })}</DialogTitle>
        <DialogDescription>{t("busStops.help")}</DialogDescription>
      </DialogHeader>
      <StopMap stops={placed} picking={picking} onPick={(lat, lng) => {
        if (!picking) return;
        change(picking, { lat: lat.toFixed(6), lng: lng.toFixed(6) });
        setPicking(undefined);
      }} />
      {picking && <p role="status" className="rounded-lg bg-black p-3 font-semibold text-white">{t("busStops.picking")}</p>}
      {rows.length === 0 && <p className="text-muted-foreground">{t("busStops.none")}</p>}
      <ol className="grid gap-3">
        {rows.map((r, i) => (
          <li key={r.key} className="grid gap-3 rounded-xl border p-4">
            <div className="flex items-center justify-between gap-2">
              <b>{t("busStops.number", { n: i + 1 })}</b>
              <Button type="button" variant="outline" onClick={() => {
                setRows((all) => all.filter((x) => x.key !== r.key));
                setAt((all) => Object.fromEntries(Object.entries(all).filter(([, key]) => key !== r.key)));
              }}><Trash2 aria-hidden /> {t("busStops.remove")}</Button>
            </div>
            <div className="grid gap-3 sm:grid-cols-[1fr_8rem]">
              <Field label={t("busStops.name")} help={t("busStops.nameHelp")} value={r.name} maxLength={100} required onChange={(e) => change(r.key, { name: e.target.value })} />
              <Field label={t("busStops.time")} type="time" value={r.due} min={trip.track_from} max={trip.track_to} required onChange={(e) => change(r.key, { due: e.target.value })} />
            </div>
            <div className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_auto]">
              <Field label={t("busStops.lat")} inputMode="decimal" value={r.lat} onChange={(e) => change(r.key, { lat: e.target.value })} />
              <Field label={t("busStops.lng")} inputMode="decimal" value={r.lng} onChange={(e) => change(r.key, { lng: e.target.value })} />
              <Button type="button" variant={picking === r.key ? "default" : "outline"} onClick={() => setPicking(picking === r.key ? undefined : r.key)}>
                <MapPin aria-hidden /> {t("busStops.pick")}
              </Button>
            </div>
          </li>
        ))}
      </ol>
      <Button type="button" variant="outline" className="justify-self-start" disabled={rows.length >= 60} onClick={() => setRows((all) => [...all, rowOf()])}>
        <Plus aria-hidden /> {t("busStops.add")}
      </Button>
      <fieldset className="grid gap-2">
        <legend className="mb-1.5 text-[15px] font-semibold">{t("busStops.children")}</legend>
        {trip.students.length === 0 && <p className="text-muted-foreground">{t("busStops.noChildren")}</p>}
        {trip.students.map((c) => (
          <div key={c.student_id} className="grid items-center gap-2 sm:grid-cols-[1fr_14rem]">
            <label htmlFor={`${id}-${c.student_id}`}>{localName(c)} <span className="text-muted-foreground">({c.student_id})</span></label>
            <NativeSelect id={`${id}-${c.student_id}`} value={at[c.student_id] ?? ""} onChange={(e) => setAt((all) => ({ ...all, [c.student_id]: e.target.value }))}>
              <NativeSelectOption value="">{t("busStops.noStop")}</NativeSelectOption>
              {rows.map((r, i) => <NativeSelectOption key={r.key} value={r.key}>{r.due ? `${r.due} ` : ""}{r.name || t("busStops.number", { n: i + 1 })}</NativeSelectOption>)}
            </NativeSelect>
          </div>
        ))}
      </fieldset>
      {wrong && <p role="alert" className="font-semibold text-destructive">{wrong}</p>}
      {unknown.length > 0 && <p role="alert" className="font-semibold text-destructive">{t("busStops.unknown", { ids: unknown.join(", ") })}</p>}
      <FormError error={m.error} />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>{t("app.cancel")}</Button>
        <Button type="submit" disabled={m.isPending}>{m.isPending ? t("app.loading") : t("busStops.save")}</Button>
      </DialogFooter>
    </form>
  );
}

/** The stops on the free map of OpenFreeMap, whose name stays visible. A click places the stop being picked. */
function StopMap({ stops, picking, onPick }: { stops: { key: string; name: string; lat: number; lng: number }[]; picking?: string; onPick: (lat: number, lng: number) => void }) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const [chart, setChart] = useState<Chart>();
  const [failed, setFailed] = useState(false);
  const pick = useRef(onPick);
  useEffect(() => { pick.current = onPick; });
  useEffect(() => {
    const m = new Chart({ container: box.current!, style: "https://tiles.openfreemap.org/styles/liberty", center: [76.3, 29.2], zoom: 7 });
    m.addControl(new NavigationControl({ showCompass: false }));
    m.on("error", () => { if (!m.isStyleLoaded()) setFailed(true); });
    m.on("load", () => setFailed(false));
    m.on("click", (e) => pick.current(e.lngLat.lat, e.lngLat.lng));
    setChart(m);
    return () => m.remove();
  }, []);
  // Fitted once to the stops there were when the page opened: later it would fight with the person picking
  const first = useRef(stops.length > 0);
  useEffect(() => {
    if (!chart) return;
    const markers = stops.map((s, i) => {
      const el = document.createElement("div");
      el.className = "rounded-full border-2 border-white bg-black px-2.5 py-0.5 text-sm font-bold text-white shadow-lg";
      el.textContent = `${i + 1}. ${s.name}`;
      return new Marker({ element: el }).setLngLat([s.lng, s.lat]).addTo(chart);
    });
    if (first.current && stops.length) {
      first.current = false;
      chart.fitBounds(stops.reduce((a, s) => a.extend([s.lng, s.lat]), new LngLatBounds()), { padding: 60, maxZoom: 15 });
    }
    return () => markers.forEach((x) => x.remove());
  }, [chart, stops]);
  return (
    <div className={`relative h-72 overflow-hidden rounded-xl border ${picking ? "cursor-crosshair ring-3 ring-black" : ""}`}>
      <div ref={box} className="size-full" />
      {failed && <p role="alert" className="absolute inset-0 grid place-items-center bg-white p-4 text-center font-semibold">{t("busStops.mapFailed")}</p>}
    </div>
  );
}
