import { busState, splitIds, weekdays } from "@vidya/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MapPin, Pencil, Plus } from "lucide-react";
import { Suspense, lazy, useId, useMemo, useState, type SyntheticEvent } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { get, school, type Schema } from "@/api";
import { DataTable, Heading, type Columns } from "@/common/DataTable";
import { Field } from "@/common/fields";
import { Empty, FormError, Load, Spinner } from "@/common/states";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { number } from "@/i18n";
import { may, orNothing, useMe, uses } from "./session";

// The map is big, so it loads only on this page
const BusMap = lazy(() => import("./BusMap"));
const StopsForm = lazy(() => import("./BusStops"));
type Trip = Schema["BusTrip"];

export function BusesPage() {
  const { t } = useTranslation();
  const me = useMe();
  const off = !uses(me, "BUSES");
  const changes = !off && may(me, "CHANGE_BUSES");
  const stops = changes && uses(me, "BUS_STOPS");
  const [open, setOpen] = useState<Trip | "new" | null>(null);
  const [stopsOf, setStopsOf] = useState<Trip | null>(null);
  const q = useQuery({
    queryKey: ["admin", "buses", off],
    queryFn: () => get(school.GET("/api/v1/bus-trips")).catch(orNothing<Trip[]>(off, [])),
    refetchInterval: off ? false : 10_000,
  });
  const onMap = useMemo(
    () => (q.data ?? []).flatMap((x) => (x.live?.lat != null && x.live.lng != null ? [{ id: x.id, name: x.bus_name, lat: x.live.lat, lng: x.live.lng }] : [])),
    [q.data],
  );
  const days = weekdays();
  const columns: Columns<Trip> = [
    { id: "bus", header: t("nav.buses"), cell: ({ row: { original: r } }) => <><b>{r.bus_name}</b><p className="text-muted-foreground">{r.registration_no}</p></> },
    { id: "way", header: t("bus.direction"), cell: ({ row: { original: r } }) => t(`bus.${r.direction}`) },
    {
      id: "hours", header: t("bus.days"),
      cell: ({ row: { original: r } }) => <>{t("bus.hours", { from: r.track_from, to: r.track_to })}<p className="text-muted-foreground">{days.filter((d) => r.weekdays & d.bit).map((d) => d.name).join(", ")}</p></>,
    },
    { id: "driver", header: t("bus.driver"), cell: ({ row }) => row.original.driver_name },
    {
      id: "children", header: t("account.children"),
      cell: ({ row: { original: r } }) => <>
        {number(r.students.length)}
        {r.stops.length > 0 && <p className="text-muted-foreground">{t("busStops.count", { n: number(r.stops.length) })}</p>}
        {r.stops.some((x) => x.due_at < r.track_from || x.due_at >= r.track_to) && <p className="font-semibold text-destructive">{t("busStops.outsideHours")}</p>}
      </>,
    },
    {
      id: "now", header: "",
      cell: ({ row: { original: r } }) => {
        const s = busState(r.live);
        return r.is_active ? <span className={r.live ? "font-semibold" : "text-muted-foreground"}>{t(s.key, { at: s.at })}</span> : t("bus.off");
      },
    },
    ...(changes ? [{ id: "edit", header: "", cell: ({ row }) => <Button variant="outline" onClick={() => setOpen(row.original)}><Pencil aria-hidden /> {t("bus.change")}</Button> } satisfies Columns<Trip>[number]] : []),
    ...(stops ? [{ id: "stops", header: "", cell: ({ row }) => <Button variant="outline" onClick={() => setStopsOf(row.original)}><MapPin aria-hidden /> {t("busStops.button")}</Button> } satisfies Columns<Trip>[number]] : []),
  ];
  return (
    <>
      <Heading title={t("bus.title")}>{changes && <Button onClick={() => setOpen("new")}><Plus aria-hidden /> {t("bus.add")}</Button>}</Heading>
      {off && <p className="rounded-xl bg-black p-5 text-white">{t("moduleOff.look")}</p>}
      <Load q={q}>
        {(rows) => rows.length ? (
          <>
            {onMap.length > 0 && <Suspense fallback={<Spinner />}><BusMap buses={onMap} /></Suspense>}
            <DataTable columns={columns} rows={rows} id={(r) => r.id} />
          </>
        ) : <div className="rounded-xl border"><Empty title={t("bus.none")} text={off ? undefined : t("bus.noneText")} /></div>}
      </Load>
      <Dialog open={!!open} onOpenChange={(x) => !x && setOpen(null)}>
        <DialogContent className="max-h-[92dvh] overflow-y-auto">
          {open && <TripForm trip={open === "new" ? undefined : open} onDone={() => setOpen(null)} />}
        </DialogContent>
      </Dialog>
      <Dialog open={!!stopsOf} onOpenChange={(x) => !x && setStopsOf(null)}>
        <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl">
          {stopsOf && <Suspense fallback={<Spinner />}><StopsForm trip={stopsOf} onDone={() => setStopsOf(null)} /></Suspense>}
        </DialogContent>
      </Dialog>
    </>
  );
}

function TripForm({ trip, onDone }: { trip?: Trip; onDone: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const id = useId();
  const [days, setDays] = useState(trip?.weekdays ?? 63);
  const query = { role: "DRIVER" as const, size: 100 };
  const drivers = useQuery({ queryKey: ["admin", "staff", query], queryFn: () => get(school.GET("/api/v1/staff", { params: { query } })) });
  const m = useMutation({
    mutationFn: (body: Schema["SaveTrip"]) => get(trip
      ? school.PUT("/api/v1/bus-trips/{id}", { params: { path: { id: trip.id } }, body })
      : school.POST("/api/v1/bus-trips", { body })),
    onSuccess: (r) => {
      if (r.unknown.length) return;
      toast.success(t("bus.saved"));
      void client.invalidateQueries({ queryKey: ["admin", "buses"] });
      onDone();
    },
  });
  const submit = (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const s = (k: string) => f.get(k) as string;
    m.mutate({
      bus_name: s("bus_name"), registration_no: s("registration_no"), direction: s("direction") as Schema["Direction"], driver_login_id: s("driver"),
      weekdays: days, track_from: s("from"), track_to: s("to"), is_active: f.has("active"), student_ids: splitIds(s("students")),
    });
  };
  const unknown = m.data?.unknown ?? [];
  return (
    <form onSubmit={submit} className="grid gap-4">
      <DialogHeader>
        <DialogTitle>{trip ? trip.bus_name : t("bus.add")}</DialogTitle>
        <DialogDescription>{t("bus.hoursHelp")}</DialogDescription>
      </DialogHeader>
      <Load q={drivers}>
        {(d) => d.rows.length === 0 ? <p className="font-semibold">{t("bus.noDrivers")}</p> : (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t("bus.name")} help={t("bus.nameHelp")} name="bus_name" defaultValue={trip?.bus_name} maxLength={40} required />
              <Field label={t("bus.plate")} help="HR 39 A 1234" name="registration_no" defaultValue={trip?.registration_no} maxLength={24} required />
              <div className="grid content-start gap-1.5">
                <Label htmlFor={`${id}-driver`} className="text-[15px] font-semibold">{t("bus.driver")}</Label>
                <NativeSelect id={`${id}-driver`} name="driver" defaultValue={trip?.driver_login_id}>
                  {d.rows.map((x) => <NativeSelectOption key={x.login_id} value={x.login_id}>{x.name} ({x.login_id})</NativeSelectOption>)}
                </NativeSelect>
              </div>
              <div className="grid content-start gap-1.5">
                <Label htmlFor={`${id}-way`} className="text-[15px] font-semibold">{t("bus.direction")}</Label>
                <NativeSelect id={`${id}-way`} name="direction" defaultValue={trip?.direction}>
                  {["PICKUP", "DROP"].map((x) => <NativeSelectOption key={x} value={x}>{t(`bus.${x}`)}</NativeSelectOption>)}
                </NativeSelect>
              </div>
              <Field label={t("bus.from")} name="from" type="time" defaultValue={trip?.track_from ?? "06:00"} required />
              <Field label={t("bus.to")} name="to" type="time" defaultValue={trip?.track_to ?? "10:00"} required />
            </div>
            <fieldset>
              <legend className="mb-1.5 text-[15px] font-semibold">{t("bus.days")}</legend>
              <div className="flex flex-wrap gap-2">
                {weekdays().map(({ bit, name }) => (
                  <label key={bit} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3 has-checked:border-black has-checked:bg-black has-checked:text-white">
                    <input type="checkbox" className="accent-primary" checked={!!(days & bit)} onChange={() => setDays(days ^ bit)} /> {name}
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-ids`} className="text-[15px] font-semibold">{t("bus.students")}</Label>
              <textarea
                id={`${id}-ids`} name="students" rows={3} aria-describedby={`${id}-help`} className="w-full rounded-lg border border-input bg-background px-3 py-2 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                defaultValue={trip?.students.map((x) => x.student_id).join(", ")}
              />
              <p id={`${id}-help`} className="text-sm text-muted-foreground">{t("bus.studentsHelp")}</p>
            </div>
            <label className="flex min-h-11 items-center gap-3 font-semibold"><input type="checkbox" name="active" className="size-5 accent-primary" defaultChecked={trip?.is_active ?? true} /> {t("bus.active")}</label>
            {unknown.length > 0 && <p role="alert" className="font-semibold text-destructive">{t("bus.unknown", { ids: unknown.join(", ") })}</p>}
            <FormError error={m.error} />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onDone}>{t("app.cancel")}</Button>
              <Button type="submit" disabled={m.isPending}>{m.isPending ? t("app.loading") : t("bus.save")}</Button>
            </DialogFooter>
          </>
        )}
      </Load>
    </form>
  );
}
