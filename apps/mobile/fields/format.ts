import type { RecordItem } from "@scrapbook/contract";
import {
  choiceLabel,
  isEmptyValue,
  titleFieldOf,
  type FieldDef,
  type TypeSettings,
} from "@scrapbook/fields/defs";
import { formatDateTime } from "@scrapbook/fields/datetime";
import { durationText } from "@scrapbook/fields/duration";
import { asFileValue } from "@scrapbook/fields/file";
import { formatMoney } from "@scrapbook/fields/money";

import { parseInstant } from "./datetime";
import { geoPoint, geoText } from "./geo";
import { asText } from "./label";

/** A value as one short line of text, for list rows. */
export function formatValue(field: FieldDef, value: unknown, record?: RecordItem): string {
  if (isEmptyValue(value)) return "";
  switch (field.kind) {
    case "select":
    case "status":
      return typeof value === "string" ? choiceLabel(field, value) : asText(value);
    case "multiSelect":
      return Array.isArray(value)
        ? value.map((v) => choiceLabel(field, String(v))).join(", ")
        : asText(value);
    case "rating": {
      if (typeof value !== "number") return asText(value);
      const n = Math.max(0, Math.min(field.options.max, Math.round(value)));
      return "★".repeat(n) + "☆".repeat(field.options.max - n);
    }
    case "number":
      return field.options.unit ? `${asText(value)} ${field.options.unit}` : asText(value);
    case "datetime":
      return parseInstant(value) ? formatDateTime(String(value)) : asText(value);
    case "duration":
      return typeof value === "number" ? durationText(value, field.options.unit) : asText(value);
    case "money":
      return typeof value === "number" ? formatMoney(value, field.options.currency) : asText(value);
    case "relation": {
      const refs = record?.relations[field.key];
      if (refs?.length) return refs.map((r) => r.title ?? "Untitled").join(", ");
      return Array.isArray(value) ? `${value.length} linked` : asText(value);
    }
    case "externalRef": {
      if (value && typeof value === "object" && "id" in value) {
        const v = value as { provider?: unknown; id?: unknown };
        return [v.provider, v.id].filter(Boolean).map(String).join(": ");
      }
      return asText(value);
    }
    case "file":
      return asFileValue(value)?.name ?? asText(value);
    case "geo": {
      const point = geoPoint(value);
      return point ? (point.label ?? geoText(point)) : asText(value);
    }
    case "rank":
      return typeof value === "number" ? `#${value}` : asText(value);
    default:
      return asText(value);
  }
}

const SUMMARY_KINDS = new Set<FieldDef["kind"]>([
  "status",
  "select",
  "rating",
  "date",
  "datetime",
  "number",
  "money",
  "duration",
]);

/** Up to two fields worth showing under a record's title in a list. */
export function summaryFields(fields: FieldDef[], settings: TypeSettings): FieldDef[] {
  const title = titleFieldOf(fields, settings);
  return fields.filter((f) => !f.hidden && f !== title && SUMMARY_KINDS.has(f.kind)).slice(0, 2);
}

/** The secondary line for a record row. */
export function summaryLine(record: RecordItem, fields: FieldDef[]): string {
  return fields
    .map((f) => formatValue(f, record.data[f.key], record))
    .filter(Boolean)
    .join(" · ");
}
