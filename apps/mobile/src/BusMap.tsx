import { Camera, Map, Marker, type CameraRef } from "@maplibre/maplibre-react-native";
import Constants from "expo-constants";
import { useImage } from "expo-image";
import { GoogleMaps } from "expo-maps";
import LocateFixed from "lucide-react-native/icons/locate-fixed";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Image, StyleSheet, View } from "react-native";
import { c } from "./colors";
import marker from "./icons/marker.png";
import { IconButton, T } from "./ui";

type Place = { lat: number; lng: number };
/** Before the bus is on its way: Haryana */
const HOME = { lat: 29.2, lng: 76.3 };
/** So long the map glides to a new place, about as long as until the next one comes */
const GLIDE = 5000;
const google = !!Constants.expoConfig?.extra?.google;

/** For a map that stands still: the bus moves on in small steps instead of jumping. A far place, or the first, is taken at once. */
function useSteps(to: Place | undefined, on: boolean) {
  const [now, setNow] = useState(to);
  const last = useRef(to);
  const lat = to?.lat, lng = to?.lng;
  useEffect(() => {
    const put = (p: Place | undefined) => { last.current = p; setNow(p); };
    const from = last.current;
    if (lat === undefined || lng === undefined) return put(undefined);
    if (!on || !from || Math.abs(lat - from.lat) + Math.abs(lng - from.lng) > 0.03) return put({ lat, lng });
    const start = Date.now();
    const id = setInterval(() => {
      const p = Math.min(1, (Date.now() - start) / GLIDE);
      put({ lat: from.lat + (lat - from.lat) * p, lng: from.lng + (lng - from.lng) * p });
      if (p === 1) clearInterval(id);
    }, 200);
    return () => clearInterval(id);
  }, [lat, lng, on]);
  return now;
}

/**
 * The map behind the whole page. It follows the bus until somebody touches the map; a button brings it back.
 * While it follows, the bus stands still in the middle and the map glides under it: that is smooth, and the phone does it by itself.
 * With a key it is Google Maps, without one the free map of OpenFreeMap. `top` and `bottom` are covered by other things.
 */
export function BusMap({ at, top, bottom }: { at?: Place; top: number; bottom: number }) {
  const { t } = useTranslation();
  const [follow, setFollow] = useState(true);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  // Google says nothing when it refuses the key: then the map just never comes
  useEffect(() => {
    if (ready) return;
    const id = setTimeout(() => setFailed(true), 15_000);
    return () => clearTimeout(id);
  }, [ready]);
  const bus = useSteps(at, !follow);
  const inside = { at, bus, follow, ready, setReady, top, bottom };
  return (
    <View style={StyleSheet.absoluteFill}>
      <View style={StyleSheet.absoluteFill} onTouchStart={() => setFollow(false)}>
        {google ? <Google {...inside} /> : <Free {...inside} />}
      </View>
      {failed && !ready && <View style={[s.failed, { paddingTop: top, paddingBottom: bottom }]} pointerEvents="none"><T kind="strong">{t("bus.mapFailed")}</T></View>}
      {at && follow && ready && <View style={[s.middle, { top, bottom }]} pointerEvents="none"><Image source={marker} style={s.bus} /></View>}
      {at && !follow && (
        <View style={[s.back, { bottom: bottom + 16 }]}><IconButton look="black" icon={LocateFixed} label={t("bus.center")} onPress={() => setFollow(true)} /></View>
      )}
    </View>
  );
}

type Inside = { at?: Place; bus?: Place; follow: boolean; ready: boolean; setReady: (yes: boolean) => void; top: number; bottom: number };

/** Calls `move` for every new place: at once the first time and after looking around, else as slowly as the next place takes to come. */
function useFollow(at: Place | undefined, on: boolean, move: (to: Place, duration: number) => void) {
  const going = useRef(false);
  const lat = at?.lat, lng = at?.lng;
  const go = useEffectEvent(move);
  useEffect(() => {
    if (on && lat !== undefined && lng !== undefined) go({ lat, lng }, going.current ? GLIDE : 0);
    going.current = on;
  }, [on, lat, lng]);
}

function Google({ at, bus, follow, ready, setReady, top, bottom }: Inside) {
  const map = useRef<GoogleMaps.MapView>(null);
  const icon = useImage(marker as number);
  useFollow(at, ready && follow, ({ lat, lng }, duration) => {
    map.current?.setCameraPosition({ coordinates: { latitude: lat, longitude: lng }, zoom: 16, duration }).catch(() => undefined);
  });
  return (
    <GoogleMaps.View
      ref={map} style={StyleSheet.absoluteFill} onMapLoaded={() => setReady(true)}
      cameraPosition={{ coordinates: { latitude: HOME.lat, longitude: HOME.lng }, zoom: 7 }}
      contentPadding={{ top, bottom }}
      uiSettings={{ zoomControlsEnabled: false, compassEnabled: false, mapToolbarEnabled: false, myLocationButtonEnabled: false, tiltGesturesEnabled: false }}
      markers={bus && icon && !follow ? [{ id: "bus", coordinates: { latitude: bus.lat, longitude: bus.lng }, icon, anchor: { x: 0.5, y: 0.5 }, showCallout: false }] : []}
    />
  );
}

function Free({ at, bus, follow, ready, setReady, top, bottom }: Inside) {
  const camera = useRef<CameraRef>(null);
  useFollow(at, ready && follow, ({ lat, lng }, duration) => camera.current?.easeTo({ center: [lng, lat], zoom: 15.5, duration, easing: "linear" }));
  return (
    <Map
      // "surface" costs less, but on a Realme phone it wiped out the bar in front of it
      style={StyleSheet.absoluteFill} androidView="texture" preferredFramesPerSecond={30} mapStyle="https://tiles.openfreemap.org/styles/liberty" contentInset={{ top, bottom }}
      // Its name must stay visible
      attribution attributionPosition={{ left: 12, bottom: bottom + 8 }} logo={false} compass={false} touchPitch={false} touchRotate={false}
      onDidFinishLoadingMap={() => setReady(true)}
    >
      <Camera ref={camera} initialViewState={{ center: [HOME.lng, HOME.lat], zoom: 6.5 }} />
      {/* Always there and only unseen while the other one stands in the middle: a new one takes seconds to come */}
      {bus && <Marker lngLat={[bus.lng, bus.lat]}><Image source={marker} style={[s.bus, follow && s.unseen]} /></Marker>}
    </Map>
  );
}

const s = StyleSheet.create({
  bus: { width: 56, height: 56 },
  unseen: { opacity: 0 },
  middle: { position: "absolute", left: 0, right: 0, alignItems: "center", justifyContent: "center" },
  back: { position: "absolute", right: 16 },
  failed: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center", backgroundColor: c.line },
});
