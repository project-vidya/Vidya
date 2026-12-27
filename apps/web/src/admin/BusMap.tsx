import { LngLatBounds, Map as Chart, Marker, NavigationControl, setWorkerUrl } from "maplibre-gl";
import worker from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

// Vite moves files, so the map cannot find its helper by itself
setWorkerUrl(worker);

/** Free map of OpenFreeMap, made from OpenStreetMap. Its name must stay visible on the map. */
export default function BusMap({ buses }: { buses: { id: number; name: string; lat: number; lng: number }[] }) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const [chart, setChart] = useState<Chart>();
  const [failed, setFailed] = useState(false);
  const markers = useRef(new Map<number, Marker>());
  useEffect(() => {
    const m = new Chart({ container: box.current!, style: "https://tiles.openfreemap.org/styles/liberty", center: [76.3, 29.2], zoom: 7 });
    const all = markers.current;
    m.addControl(new NavigationControl({ showCompass: false }));
    // One missing tile is no reason to say that there is no map
    m.on("error", () => { if (!m.isStyleLoaded()) setFailed(true); });
    m.on("load", () => setFailed(false));
    setChart(m);
    return () => { m.remove(); all.clear(); };
  }, []);
  useEffect(() => {
    if (!chart) return;
    const all = markers.current;
    let fresh = false;
    for (const b of buses) {
      const old = all.get(b.id);
      if (old) { old.setLngLat([b.lng, b.lat]); continue; }
      const el = document.createElement("div");
      el.className = "rounded-full border-2 border-white bg-black px-3 py-1 text-sm font-bold text-white shadow-lg";
      el.textContent = b.name;
      all.set(b.id, new Marker({ element: el }).setLngLat([b.lng, b.lat]).addTo(chart));
      fresh = true;
    }
    for (const [id, m] of all) if (!buses.some((b) => b.id === id)) { m.remove(); all.delete(id); }
    // Only when a bus appears: moving the map every time would fight with the person looking at it
    if (fresh) chart.fitBounds(buses.reduce((a, b) => a.extend([b.lng, b.lat]), new LngLatBounds()), { padding: 80, maxZoom: 15 });
  }, [chart, buses]);
  return (
    <div className="relative h-96 overflow-hidden rounded-xl border">
      <div ref={box} className="size-full" />
      {failed && <p role="alert" className="absolute inset-0 grid place-items-center bg-white font-semibold">{t("bus.mapFailed")}</p>}
    </div>
  );
}
