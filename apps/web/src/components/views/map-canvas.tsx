/**
 * MapLibre GL with OpenFreeMap's "liberty" style (no key; tiles load in the browser only).
 * Browser-only: loaded lazily by `map-view.tsx`, so WebGL code never runs during SSR.
 */
import type { GeoPoint } from "@scrapbook/fields/defs";
import { Map as MapLibre, Marker, NavigationControl, Popup, setWorkerUrl } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef } from "react";

import { pointBounds } from "@/lib/views";

const STYLE = "https://tiles.openfreemap.org/styles/liberty";

// MapLibre finds its worker next to its own module, which Vite's dependency bundling moves;
// point it at the worker file explicitly so dev and build both load it.
setWorkerUrl(workerUrl);

export type MapPin = { id: string; title: string; point: GeoPoint };

export default function MapCanvas({
  pins,
  onOpen,
}: {
  pins: MapPin[];
  onOpen: (id: string) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<MapLibre | null>(null);
  const openRef = useRef(onOpen);
  openRef.current = onOpen;

  useEffect(() => {
    if (!container.current) return;
    const m = new MapLibre({
      container: container.current,
      style: STYLE,
      center: [0, 20],
      zoom: 1,
    });
    m.addControl(new NavigationControl({ showCompass: false }), "top-right");
    map.current = m;
    return () => {
      m.remove();
      map.current = null;
    };
  }, []);

  // Markers follow the pins; the view fits them whenever the set of pins changes.
  const pinKey = pins.map((p) => `${p.id}:${p.point.lat},${p.point.lng}`).join("|");
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const markers = pins.map((pin) => {
      const el = document.createElement("div");
      el.className = "grid gap-1 text-sm text-neutral-900";
      const title = document.createElement("a");
      title.href = `/records/${pin.id}`;
      title.textContent = pin.title;
      title.className = "font-medium underline";
      title.addEventListener("click", (e) => {
        e.preventDefault();
        openRef.current(pin.id);
      });
      el.append(title);
      if (pin.point.label) {
        const label = document.createElement("span");
        label.textContent = pin.point.label;
        label.className = "text-neutral-600 text-xs";
        el.append(label);
      }
      return new Marker()
        .setLngLat([pin.point.lng, pin.point.lat])
        .setPopup(new Popup({ offset: 24, closeButton: false }).setDOMContent(el))
        .addTo(m);
    });
    const bounds = pointBounds(pins.map((p) => p.point));
    if (bounds) m.fitBounds(bounds, { padding: 48, maxZoom: 13, duration: 0 });
    return () => {
      for (const marker of markers) marker.remove();
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- pinKey stands for pins
  }, [pinKey]);

  return <div ref={container} className="h-[32rem] w-full border" />;
}
