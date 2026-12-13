import type { GeoPoint } from "@scrapbook/fields/defs";
import { parseGeoText } from "@scrapbook/fields/kinds";
import { Input } from "@scrapbook/ui/components/input";
import { MapPin } from "lucide-react";
import { useState } from "react";

import { RawValue } from "../shared";
import type { FieldKindUi, WidgetProps } from "../types";

export function asGeo(value: unknown): GeoPoint | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { lat, lng, label } = value as Record<string, unknown>;
  if (typeof lat !== "number" || typeof lng !== "number") return null;
  return { lat, lng, ...(typeof label === "string" && label ? { label } : {}) };
}

export function geoText(p: GeoPoint): string {
  return `${Number(p.lat.toFixed(6))}, ${Number(p.lng.toFixed(6))}`;
}

/** Opens the point in OpenStreetMap (no key, works everywhere). */
export function geoHref(p: GeoPoint): string {
  return `https://www.openstreetmap.org/?mlat=${p.lat}&mlon=${p.lng}#map=16/${p.lat}/${p.lng}`;
}

function GeoWidget({ id, value, onChange, invalid }: WidgetProps<"geo">) {
  const point = asGeo(value);
  // Keep the typed text so a half-typed coordinate isn't rewritten.
  const [text, setText] = useState(point ? geoText(point) : typeof value === "string" ? value : "");
  const parsed = text.trim() ? parseGeoText(text) : null;
  return (
    <div className="grid gap-2 sm:grid-cols-[1fr_1fr]">
      <div className="grid gap-1">
        <Input
          id={id}
          value={text}
          placeholder="51.5074, -0.1278 or a map link"
          aria-invalid={invalid || (!!text.trim() && !parsed) || undefined}
          onChange={(e) => {
            const t = e.target.value;
            setText(t);
            if (!t.trim()) return onChange(null);
            const p = parseGeoText(t);
            // Unparseable text is kept as-is so validation flags it rather than losing it.
            onChange(p ? { ...p, ...(point?.label ? { label: point.label } : {}) } : t);
          }}
        />
        {text.trim() && !parsed && (
          <p className="text-destructive text-xs">Expected "lat, lng" or a link with coordinates</p>
        )}
      </div>
      <Input
        aria-label="Place label"
        placeholder="Label (optional)"
        value={point?.label ?? ""}
        disabled={!point}
        onChange={(e) =>
          point &&
          onChange({
            lat: point.lat,
            lng: point.lng,
            ...(e.target.value ? { label: e.target.value } : {}),
          })
        }
      />
    </div>
  );
}

export const geo: FieldKindUi<"geo"> = {
  defaultOptions: () => ({}),
  sortable: false,
  Widget: GeoWidget,
  Cell: ({ value }) => {
    if (value == null) return null;
    const p = asGeo(value);
    if (!p) return <RawValue value={value} />;
    return (
      <a
        href={geoHref(p)}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1 hover:underline"
        onClick={(e) => e.stopPropagation()}
      >
        <MapPin className="text-muted-foreground size-3.5" />
        {p.label ?? geoText(p)}
      </a>
    );
  },
};
