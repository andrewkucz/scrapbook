/**
 * Field definitions: the shape of `type_defs.fields` and trait fields (ADR 0004).
 *
 * Pure zod + TypeScript so web, mobile and the contract can import it. Validation
 * (Ajv), converters and SQL projection live in the other modules of this package.
 */
import { z } from "zod";

import { isTimeZone } from "./datetime";
import { DURATION_UNITS } from "./duration";
import type { FileValue } from "./file";

/** Keys become JSONB keys and SQL view column names, so they stay boring. */
export const KEY_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;
export const keySchema = z
  .string()
  .regex(KEY_PATTERN, "Use lowercase letters, digits and _, starting with a letter (max 40)");

/** "Want to go!" → "want_to_go". Falls back to `fallback` if nothing usable is left. */
export function toKey(label: string, fallback = "field"): string {
  const key = label
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/^(\d)/, "_$1")
    .replace(/^_/, "f_")
    .slice(0, 40);
  return KEY_PATTERN.test(key) ? key : fallback;
}

export const choiceSchema = z.object({
  key: keySchema,
  label: z.string().min(1),
  color: z.string().optional(),
});
export type Choice = z.infer<typeof choiceSchema>;

const choicesOptions = z.object({ choices: z.array(choiceSchema).default([]) });

/** Options per field kind. */
export const fieldOptionSchemas = {
  text: z.object({ maxLength: z.number().int().positive().optional() }),
  longText: z.object({}),
  number: z.object({
    min: z.number().optional(),
    max: z.number().optional(),
    integer: z.boolean().optional(),
    unit: z.string().optional(),
  }),
  /** An amount in one currency; a second currency is a second field. */
  money: z.object({
    /** ISO 4217 code. */
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/, "Use a three-letter currency code, e.g. USD")
      .default("USD"),
  }),
  /** An instant, stored in UTC. */
  datetime: z.object({
    /** IANA zone for text that doesn't say its own, and for which day a time falls on. */
    timeZone: z.string().refine(isTimeZone, "Unknown time zone").default("UTC"),
  }),
  /** A length of time, as a number of `unit`s. */
  duration: z.object({ unit: z.enum(DURATION_UNITS).default("minutes") }),
  /** One uploaded file. */
  file: z.object({}),
  rating: z.object({ max: z.number().int().min(1).max(10).default(5) }),
  date: z.object({}),
  url: z.object({}),
  select: choicesOptions,
  multiSelect: choicesOptions,
  /** An ordered lifecycle: choices are in order (e.g. want → in progress → done). */
  status: choicesOptions,
  relation: z.object({
    /** Type whose records this field links to. */
    targetTypeId: z.uuid(),
    multiple: z.boolean().default(false),
  }),
  externalRef: z.object({
    /** Fixed provider (e.g. "tmdb"); free-form when unset. */
    provider: z.string().optional(),
    /** Builds a link from the id, e.g. "https://example.org/item/{id}". */
    urlTemplate: z.string().optional(),
  }),
  image: z.object({}),
  /** A point on a map: `{lat, lng, label?}`. */
  geo: z.object({}),
  /** A manual order: lower comes first. Ranked views rewrite it when you drag. */
  rank: z.object({}),
} as const;

export type FieldKindName = keyof typeof fieldOptionSchemas;
export const FIELD_KINDS = Object.keys(fieldOptionSchemas) as FieldKindName[];
export const fieldKindSchema = z.enum(FIELD_KINDS as [FieldKindName, ...FieldKindName[]]);

export type FieldOptions<K extends FieldKindName> = z.output<(typeof fieldOptionSchemas)[K]>;

/** Human-facing metadata for pickers and docs. */
export const FIELD_KIND_INFO: Record<FieldKindName, { label: string; description: string }> = {
  text: { label: "Text", description: "A single line of text" },
  longText: { label: "Long text", description: "Paragraphs, notes" },
  number: { label: "Number", description: "A number, optionally with a unit" },
  money: { label: "Money", description: "An amount in a currency" },
  datetime: { label: "Date and time", description: "A moment in time" },
  duration: { label: "Duration", description: "A length of time (e.g. 1h 30m)" },
  file: { label: "File", description: "An uploaded file (PDF, photo…)" },
  rating: { label: "Rating", description: "Stars from 0 to a maximum" },
  date: { label: "Date", description: "A calendar date" },
  url: { label: "URL", description: "A web link" },
  select: { label: "Select", description: "One choice from a list" },
  multiSelect: { label: "Multi-select", description: "Several choices from a list (tags)" },
  status: { label: "Status", description: "An ordered lifecycle (e.g. want → doing → done)" },
  relation: { label: "Relation", description: "Links to records of another type" },
  externalRef: { label: "External ref", description: "An id in another system (provider + id)" },
  image: { label: "Image", description: "An image URL" },
  geo: { label: "Location", description: "A point on a map (latitude, longitude, label)" },
  rank: { label: "Rank", description: "A manual order you set by dragging (1 is first)" },
};

/** Kinds with one comparable value, or a point. Multi-selects and relations always have an index. */
export const INDEXABLE_KINDS: readonly FieldKindName[] = [
  "number",
  "money",
  "duration",
  "rating",
  "rank",
  "date",
  "datetime",
  "select",
  "status",
  "geo",
];
export const isIndexable = (kind: FieldKindName) => INDEXABLE_KINDS.includes(kind);

const fieldIdSchema = z.string().min(1).max(40);

/** `fieldId` is the trait's own field id, so trait-side key renames still match (ADR 0025). */
export const traitRefSchema = z.object({
  id: z.uuid(),
  version: z.number().int(),
  fieldId: fieldIdSchema.optional(),
});

const baseFieldRest = {
  key: keySchema,
  name: z.string().min(1).max(100),
  description: z.string().max(500).optional(),
  required: z.boolean().optional(),
  hidden: z.boolean().optional(),
  /** Keep a database index on this field, for kinds in `INDEXABLE_KINDS` (ADR 0042). */
  indexed: z.boolean().optional(),
  /** Provenance when copied from a trait (copy-on-create). */
  trait: traitRefSchema.optional(),
};

function fieldUnion<I extends z.ZodType<string | undefined>>(id: I) {
  const baseField = {
    /** Stable id: survives key renames, so edits can be told apart from remove + add. */
    id,
    ...baseFieldRest,
  };
  return z.discriminatedUnion("kind", [
    z.object({
      ...baseField,
      kind: z.literal("text"),
      options: fieldOptionSchemas.text.prefault({}),
    }),
    z.object({
      ...baseField,
      kind: z.literal("longText"),
      options: fieldOptionSchemas.longText.prefault({}),
    }),
    z.object({
      ...baseField,
      kind: z.literal("number"),
      options: fieldOptionSchemas.number.prefault({}),
    }),
    z.object({
      ...baseField,
      kind: z.literal("money"),
      options: fieldOptionSchemas.money.prefault({}),
    }),
    z.object({
      ...baseField,
      kind: z.literal("datetime"),
      options: fieldOptionSchemas.datetime.prefault({}),
    }),
    z.object({
      ...baseField,
      kind: z.literal("duration"),
      options: fieldOptionSchemas.duration.prefault({}),
    }),
    z.object({
      ...baseField,
      kind: z.literal("file"),
      options: fieldOptionSchemas.file.prefault({}),
    }),
    z.object({
      ...baseField,
      kind: z.literal("rating"),
      options: fieldOptionSchemas.rating.prefault({}),
    }),
    z.object({
      ...baseField,
      kind: z.literal("date"),
      options: fieldOptionSchemas.date.prefault({}),
    }),
    z.object({
      ...baseField,
      kind: z.literal("url"),
      options: fieldOptionSchemas.url.prefault({}),
    }),
    z.object({
      ...baseField,
      kind: z.literal("select"),
      options: fieldOptionSchemas.select.prefault({}),
    }),
    z.object({
      ...baseField,
      kind: z.literal("multiSelect"),
      options: fieldOptionSchemas.multiSelect.prefault({}),
    }),
    z.object({
      ...baseField,
      kind: z.literal("status"),
      options: fieldOptionSchemas.status.prefault({}),
    }),
    z.object({ ...baseField, kind: z.literal("relation"), options: fieldOptionSchemas.relation }),
    z.object({
      ...baseField,
      kind: z.literal("externalRef"),
      options: fieldOptionSchemas.externalRef.prefault({}),
    }),
    z.object({
      ...baseField,
      kind: z.literal("image"),
      options: fieldOptionSchemas.image.prefault({}),
    }),
    z.object({
      ...baseField,
      kind: z.literal("geo"),
      options: fieldOptionSchemas.geo.prefault({}),
    }),
    z.object({
      ...baseField,
      kind: z.literal("rank"),
      options: fieldOptionSchemas.rank.prefault({}),
    }),
  ]);
}

export const fieldDefSchema = fieldUnion(fieldIdSchema);
/** Field as sent by clients: `id` may be omitted for new fields and is filled in by the server. */
export const fieldDefInputSchema = fieldUnion(fieldIdSchema.optional());

/** A field as stored in `type_defs.fields` / `traits.fields`. */
export type FieldDef = z.output<typeof fieldDefSchema>;
/** Input shape (options may be omitted and get defaults). */
export type FieldDefInput = z.input<typeof fieldDefSchema>;
export type FieldDefOfKind<K extends FieldKindName> = Extract<FieldDef, { kind: K }>;

export const fieldListSchema = z
  .array(fieldDefSchema)
  .max(200)
  .superRefine((fields, ctx) => {
    const keys = new Set<string>();
    const ids = new Set<string>();
    fields.forEach((f, i) => {
      if (keys.has(f.key))
        ctx.addIssue({ code: "custom", path: [i, "key"], message: `Duplicate key "${f.key}"` });
      if (ids.has(f.id))
        ctx.addIssue({ code: "custom", path: [i, "id"], message: `Duplicate id "${f.id}"` });
      keys.add(f.key);
      ids.add(f.id);
    });
  });

/** Field list as sent by clients (ids optional); see `withFieldIds`. */
export const fieldListInputSchema = z.array(fieldDefInputSchema).max(200);
export type FieldListInput = z.output<typeof fieldListInputSchema>;

/** Gives every field without an id a new one. */
export function withFieldIds(fields: FieldListInput): FieldDef[] {
  return fields.map((f) => ({ ...f, id: f.id ?? newFieldId() }) as FieldDef);
}

/** Short random id for new fields (not cryptographic). */
export function newFieldId(): string {
  return Math.random().toString(36).slice(2, 10);
}

// ---------- Values ----------

/** Value shapes per kind, as stored in `records.data` (relations: as returned by the API). */
export type FieldValue<K extends FieldKindName> = {
  text: string;
  longText: string;
  number: number;
  money: number;
  /** UTC instant, YYYY-MM-DDTHH:mm:ss.sssZ */
  datetime: string;
  duration: number;
  file: FileValue;
  rating: number;
  /** ISO date, YYYY-MM-DD */
  date: string;
  url: string;
  select: string;
  multiSelect: string[];
  status: string;
  /** Record ids. Stored in `links`, never in JSONB. */
  relation: string[];
  externalRef: { provider: string; id: string; url?: string };
  image: string;
  geo: GeoPoint;
  rank: number;
}[K];

export interface GeoPoint {
  lat: number;
  lng: number;
  label?: string;
}

export type RecordData = Record<string, unknown>;

/** A value is empty when a form would show nothing (used for `required`). */
export function isEmptyValue(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    value === "" ||
    (Array.isArray(value) && value.length === 0)
  );
}

/** Builds an external-ref link from the field's `urlTemplate`. */
export function externalRefUrl(
  field: FieldDefOfKind<"externalRef">,
  id: string,
): string | undefined {
  return field.options.urlTemplate?.replaceAll("{id}", encodeURIComponent(id));
}

/** Choice label for select / multiSelect / status values. */
export function choiceLabel(field: FieldDef, key: string): string {
  if (field.kind === "select" || field.kind === "multiSelect" || field.kind === "status") {
    return field.options.choices.find((c) => c.key === key)?.label ?? key;
  }
  return key;
}

// ---------- Type settings ----------

export const typeSettingsSchema = z.object({
  /**
   * The display field: its value is the record's title, what a list shows for the record, and
   * what a new list item's text goes into. Defaults to the first text field.
   */
  titleField: z.string().optional(),
  /** Kept as a list (ADR 0043): opens as an editable list of its display field. */
  list: z.boolean().optional(),
  /** Reject invalid records instead of saving them with `valid=false`. */
  strict: z.boolean().optional(),
  description: z.string().max(500).optional(),
});
export type TypeSettings = z.infer<typeof typeSettingsSchema>;

/** The display field: it provides a record's title and its text in a list. */
export function titleFieldOf(fields: FieldDef[], settings: TypeSettings): FieldDef | undefined {
  return (
    fields.find((f) => f.key === settings.titleField) ??
    fields.find((f) => f.kind === "text") ??
    fields.find((f) => f.kind === "url" || f.kind === "longText")
  );
}

// ---------- Lists (ADR 0043) ----------

/** The one field a new list starts with. */
export const LIST_FIELD = { key: "text", name: "Text", kind: "text", options: {} } as const;

/** Whether the type is a list nobody has added fields to: the UI then doesn't mention fields. */
export function isPlainList(type: { fields: FieldDef[]; settings: TypeSettings }): boolean {
  return !!type.settings.list && type.fields.length <= 1;
}

/** The display field, if its values can be typed as text (a link to a record or a file can't). */
export function itemFieldOf(fields: FieldDef[], settings: TypeSettings): FieldDef | undefined {
  const field = titleFieldOf(fields, settings);
  return field && field.kind !== "relation" && field.kind !== "file" ? field : undefined;
}

const STORED_AS_TEXT: readonly FieldKindName[] = ["text", "longText", "url", "image"];

/** A record as list text: the stored text where there is one, else its title ("To do", "12"). */
export function itemText(
  record: { title: string | null; data: Record<string, unknown> },
  field: FieldDef | undefined,
): string {
  const value = field && STORED_AS_TEXT.includes(field.kind) ? record.data[field.key] : undefined;
  return typeof value === "string" ? value : (record.title ?? "");
}
