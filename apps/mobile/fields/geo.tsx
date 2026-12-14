import {
  Button,
  HStack,
  Image,
  LabeledContent,
  TextField,
  useNativeState,
} from "@expo/ui/swift-ui";
import {
  accessibilityHidden,
  accessibilityLabel,
  autocorrectionDisabled,
  buttonStyle,
  disabled,
  frame,
  keyboardType,
  multilineTextAlignment,
  opacity,
  textInputAutocapitalization,
} from "@expo/ui/swift-ui/modifiers";
import type { GeoPoint } from "@scrapbook/fields/defs";
import { parseGeoText } from "@scrapbook/fields/kinds";
import { Linking } from "react-native";

import { FieldLabel, asText } from "./label";
import type { WidgetProps } from "./types";

/** The value as a point, if it is one (invalid records can hold anything). */
export function geoPoint(value: unknown): GeoPoint | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.lat !== "number" || typeof v.lng !== "number") return null;
  if (!Number.isFinite(v.lat) || !Number.isFinite(v.lng)) return null;
  return typeof v.label === "string" && v.label.trim()
    ? { lat: v.lat, lng: v.lng, label: v.label }
    : { lat: v.lat, lng: v.lng };
}

/** "lat, lng" with at most 6 decimals (about 10 cm). */
export function geoText(point: GeoPoint): string {
  const round = (n: number) => String(Math.round(n * 1e6) / 1e6);
  return `${round(point.lat)}, ${round(point.lng)}`;
}

/** The point in Apple Maps: a pin at the coordinates, titled with the label. */
export function mapsUrl(point: GeoPoint): string {
  const q = encodeURIComponent(point.label ?? geoText(point));
  return `https://maps.apple.com/?ll=${point.lat},${point.lng}&q=${q}`;
}

export function openInMaps(point: GeoPoint): void {
  void Linking.openURL(mapsUrl(point));
}

const plain = [textInputAutocapitalization("never"), autocorrectionDisabled()];
const fill = [
  frame({ minWidth: 60, maxWidth: 10000, alignment: "trailing" as const }),
  multilineTextAlignment("trailing"),
];

/**
 * A location: "lat, lng" or a pasted map link (anything `parseGeoText` understands), plus an
 * optional label. Text that doesn't parse is kept as typed so the server can flag it.
 */
export function GeoWidget({ field, value, onChange }: WidgetProps<"geo">) {
  const point = geoPoint(value);
  const coords = useNativeState(point ? geoText(point) : asText(value));
  const label = useNativeState(point?.label ?? "");

  function changeCoords(text: string) {
    const trimmed = text.trim();
    if (trimmed === "") return onChange(null);
    const parsed = parseGeoText(trimmed);
    if (!parsed) return onChange(trimmed);
    const name = point?.label;
    onChange(name ? { ...parsed, label: name } : parsed);
  }

  function changeLabel(text: string) {
    if (!point) return;
    const name = text.trim();
    onChange(
      name ? { lat: point.lat, lng: point.lng, label: name } : { lat: point.lat, lng: point.lng },
    );
  }

  return (
    <>
      <LabeledContent label={<FieldLabel field={field} />}>
        <HStack spacing={6}>
          <TextField
            text={coords}
            placeholder={field.required ? "Required" : "lat, lng or map link"}
            onTextChange={changeCoords}
            modifiers={[...fill, keyboardType("url"), ...plain]}
          />
          {/* Always rendered (see OpenLink): a view appearing next to a focused field drops keystrokes. */}
          <OpenInMaps point={point} />
        </HStack>
      </LabeledContent>
      <LabeledContent label="Place name">
        <TextField
          text={label}
          placeholder={point ? "Optional" : "Add a location first"}
          onTextChange={changeLabel}
          modifiers={[...fill, disabled(!point)]}
        />
      </LabeledContent>
    </>
  );
}

/** A map button that opens the point in Apple Maps; invisible when there's no point. */
export function OpenInMaps({ point }: { point: GeoPoint | null }) {
  return (
    <Button
      onPress={() => {
        if (point) openInMaps(point);
      }}
      modifiers={[
        buttonStyle("borderless"),
        opacity(point ? 1 : 0),
        disabled(!point),
        accessibilityHidden(!point),
        accessibilityLabel("Open in Maps"),
      ]}
    >
      <Image systemName="map" />
    </Button>
  );
}
