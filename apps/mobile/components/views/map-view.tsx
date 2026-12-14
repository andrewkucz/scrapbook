import type { GeoPoint } from "@scrapbook/fields/defs";
import { AppleMaps, type CameraPosition } from "expo-maps";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useRef } from "react";
import { Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { geoPoint } from "@/fields/geo";

import { ViewFrame, boundField, limitNote, useViewRecords, type ViewProps } from "./shared";

/** A camera that shows every point: centred on their bounds, zoomed to the wider span. */
export function cameraFor(points: GeoPoint[]): CameraPosition {
  if (points.length === 0) return { coordinates: { latitude: 20, longitude: 0 }, zoom: 1 };
  const lats = points.map((p) => p.lat);
  const lngs = points.map((p) => p.lng);
  const [minLat, maxLat] = [Math.min(...lats), Math.max(...lats)];
  const [minLng, maxLng] = [Math.min(...lngs), Math.max(...lngs)];
  // Degrees across the screen at zoom z are about 360 / 2^z; leave a margin around the pins.
  const span = Math.max(maxLat - minLat, maxLng - minLng) * 1.6;
  const zoom = span > 0 ? Math.log2(360 / span) : 13;
  return {
    coordinates: { latitude: (minLat + maxLat) / 2, longitude: (minLng + maxLng) / 2 },
    zoom: Math.max(1, Math.min(15, zoom)),
  };
}

/** Map: a pin per record with a location (Apple Maps); tapping a pin opens the record. */
export function MapView(props: ViewProps) {
  const { type, view } = props;
  const { query, items, total } = useViewRecords(props);
  const map = useRef<AppleMaps.MapView>(null);
  const field = boundField(type, view.config.geo);

  // Coming back from a record, clear the selection so the same pin can be tapped again. On
  // first focus the native view may not exist yet, which is fine to ignore.
  useFocusEffect(
    useCallback(() => {
      // Typed as void, but the native call returns a promise that rejects before mount.
      Promise.resolve(map.current?.selectMarker(undefined, { moveCamera: false })).catch(() => {});
    }, []),
  );
  const insets = useSafeAreaInsets();

  if (!field) return null;
  const pins = items.flatMap((r) => {
    const point = geoPoint(r.data[field.key]);
    return point ? [{ record: r, point }] : [];
  });
  const missing = items.length - pins.length;
  const notes = [
    missing > 0 && `${missing} without ${field.name}`,
    limitNote(items.length, total),
  ].filter(Boolean);

  return (
    <ViewFrame query={query}>
      <View className="flex-1">
        <AppleMaps.View
          ref={map}
          style={{ flex: 1 }}
          // Keyed by the pins so the camera refits when the set of records changes.
          key={pins.map((p) => p.record.id).join(",")}
          cameraPosition={cameraFor(pins.map((p) => p.point))}
          markers={pins.map(({ record, point }) => ({
            id: record.id,
            title: record.title ?? point.label ?? "Untitled",
            coordinates: { latitude: point.lat, longitude: point.lng },
          }))}
          uiSettings={{ compassEnabled: true, scaleBarEnabled: true }}
          onMarkerClick={(marker) => {
            if (marker.id) router.push(`/record/${marker.id}`);
          }}
        />
        {notes.length ? (
          <View
            pointerEvents="none"
            // Above the toolbar search field, which floats over the map.
            style={{ bottom: insets.bottom + 72 }}
            className="absolute self-center rounded-full bg-white/90 px-4 py-2 dark:bg-neutral-900/90"
          >
            <Text className="text-[13px] text-neutral-600 dark:text-neutral-300">
              {notes.join(" · ")}
            </Text>
          </View>
        ) : null}
      </View>
    </ViewFrame>
  );
}
