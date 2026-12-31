import type { FieldDef } from "@scrapbook/fields/defs";
import {
  type Filter,
  type FilterOp,
  SYSTEM_FILTER_FIELDS,
  filterField,
  filterOpLabel,
  filterOpsFor,
  filterTakesValue,
  relativeDay,
  relativeDays,
  resolveFilter,
} from "@scrapbook/fields/filters";
import { parseGeoText } from "@scrapbook/fields/kinds";
import { Button } from "@scrapbook/ui/components/button";
import { Checkbox } from "@scrapbook/ui/components/checkbox";
import { Input } from "@scrapbook/ui/components/input";
import { Label } from "@scrapbook/ui/components/label";
import { NativeSelect, NativeSelectOption } from "@scrapbook/ui/components/native-select";
import { useQueries } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useState } from "react";

import { geoText } from "@/fields/kinds/geo";
import { FieldWidget } from "@/fields/registry";
import { asStringArray } from "@/fields/shared";
import { browserTimeZone } from "@/lib/digests";
import { orpc } from "@/utils/orpc";

/** A new filter on a field: its kind's first operator, no value yet. */
function newFilter(field: FieldDef): Filter {
  return {
    field: field.id,
    op: filterOpsFor(field.kind)[0]!,
    // Days are the viewer's days, wherever the view is opened later.
    ...(field.kind === "date" || field.kind === "datetime" ? { timeZone: browserTimeZone() } : {}),
  };
}

/** A list value and a single value don't carry over to each other. */
const valueShape = (op: FilterOp) =>
  !filterTakesValue(op)
    ? "none"
    : op === "in" || op === "all" || op === "notIn"
      ? "list"
      : op === "near"
        ? "near"
        : "one";

/** The view's filters, one row each; a record must match all of them. */
export function ViewFilters({
  fields,
  value,
  onChange,
}: {
  fields: FieldDef[];
  value: Filter[];
  onChange: (filters: Filter[]) => void;
}) {
  // Rows keep their identity while others are removed, so half-typed values stay put.
  const [keys, setKeys] = useState(() => value.map((_, i) => i));
  const [nextKey, setNextKey] = useState(value.length);
  const replace = (i: number, filter: Filter) =>
    onChange(value.map((f, at) => (at === i ? filter : f)));

  return (
    <fieldset className="grid gap-1">
      <legend className="mb-1 text-sm font-medium">Filters</legend>
      <p className="text-muted-foreground text-xs">
        {value.length ? "Shows records that match all of these." : "None: shows every record."}
      </p>
      <ul className="grid gap-2">
        {value.map((filter, i) => {
          const field = filterField(fields, filter.field, "id");
          if (!field) return null;
          return (
            <FilterRow
              key={keys[i]}
              field={field}
              filter={filter}
              onChange={(f) => replace(i, f)}
              onRemove={() => {
                setKeys(keys.filter((_, at) => at !== i));
                onChange(value.filter((_, at) => at !== i));
              }}
            />
          );
        })}
      </ul>
      {value.length < 20 && (
        <NativeSelect
          aria-label="Add a filter"
          className="w-full"
          value=""
          onChange={(e) => {
            const field = filterField(fields, e.target.value, "id");
            if (!field) return;
            setKeys([...keys, nextKey]);
            setNextKey(nextKey + 1);
            onChange([...value, newFilter(field)]);
          }}
        >
          <NativeSelectOption value="">Add a filter…</NativeSelectOption>
          {[...fields, ...SYSTEM_FILTER_FIELDS].map((f) => (
            <NativeSelectOption key={f.id} value={f.id}>
              {f.name}
              {f.hidden ? " (hidden)" : ""}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      )}
    </fieldset>
  );
}

function FilterRow({
  field,
  filter,
  onChange,
  onRemove,
}: {
  field: FieldDef;
  filter: Filter;
  onChange: (filter: Filter) => void;
  onRemove: () => void;
}) {
  const resolved = resolveFilter(filter, field);
  const setOp = (op: FilterOp) => {
    const { value, ...rest } = filter;
    onChange({ ...rest, op, ...(valueShape(op) === valueShape(filter.op) ? { value } : {}) });
  };
  return (
    <li className="grid gap-2 border p-2">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm">{field.name}</span>
        <NativeSelect
          aria-label={`How to match ${field.name}`}
          value={filter.op}
          onChange={(e) => setOp(e.target.value as FilterOp)}
        >
          {filterOpsFor(field.kind).map((op) => (
            <NativeSelectOption key={op} value={op}>
              {filterOpLabel(field.kind, op)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <Button
          size="icon-sm"
          variant="ghost"
          type="button"
          onClick={onRemove}
          aria-label={`Remove the filter on ${field.name}`}
        >
          <X />
        </Button>
      </div>
      {filterTakesValue(filter.op) && (
        <FilterValue
          field={field}
          filter={filter}
          onChange={(value) => onChange({ ...filter, value })}
        />
      )}
      {!resolved.ok && filter.value !== undefined && (
        <p className="text-destructive text-xs">{resolved.error}</p>
      )}
    </li>
  );
}

type ValueProps = {
  field: FieldDef;
  filter: Filter;
  onChange: (value: Filter["value"]) => void;
};

/** Picks the input by field kind; the record form's own widget where one value is typed. */
function FilterValue(props: ValueProps) {
  const { field, filter, onChange } = props;
  switch (field.kind) {
    case "number":
    case "money":
    case "duration":
    case "rating":
    case "rank":
      return (
        <FieldWidget
          id={`filter-${field.id}`}
          field={field}
          value={filter.value}
          onChange={(v) => onChange((v as Filter["value"] | null) ?? undefined)}
        />
      );
    case "date":
    case "datetime":
      return <DayValue {...props} />;
    case "select":
    case "status":
    case "multiSelect":
      if (field.options.choices.length) {
        return (
          <ChoicesValue choices={field.options.choices} value={filter.value} onChange={onChange} />
        );
      }
      break;
    case "relation":
      return <RelationValue {...props} />;
    case "geo":
      return <NearValue {...props} />;
  }
  const text = Array.isArray(filter.value) ? filter.value[0] : filter.value;
  return (
    <Input
      aria-label={`${field.name} value`}
      value={typeof text === "string" || typeof text === "number" ? text : ""}
      onChange={(e) => onChange(e.target.value || undefined)}
    />
  );
}

function ChoicesValue({
  choices,
  value,
  onChange,
}: {
  choices: { key: string; label: string }[];
  value: Filter["value"];
  onChange: (value: string[] | undefined) => void;
}) {
  const picked = asStringArray(value);
  // Choices deleted since stay listed, so they can be unticked.
  const gone = picked.filter((k) => !choices.some((c) => c.key === k));
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-2">
      {[...choices, ...gone.map((key) => ({ key, label: `${key} (deleted)` }))].map((c) => (
        <Label key={c.key} className="flex items-center gap-2 text-sm font-normal">
          <Checkbox
            checked={picked.includes(c.key)}
            onCheckedChange={(on) => {
              const next = on ? [...picked, c.key] : picked.filter((k) => k !== c.key);
              onChange(next.length ? next : undefined);
            }}
          />
          {c.label}
        </Label>
      ))}
    </div>
  );
}

/** A fixed day, or one that moves with today. */
function DayValue({ field, filter, onChange }: ValueProps) {
  const text = typeof filter.value === "string" ? filter.value : "";
  const days = relativeDays(text);
  const mode = days === null ? "day" : days === 0 ? "today" : days < 0 ? "ago" : "ahead";
  return (
    <div className="flex flex-wrap items-center gap-2">
      <NativeSelect
        aria-label={`${field.name}: which day`}
        value={mode}
        onChange={(e) => {
          const next = e.target.value;
          const n = Math.abs(days ?? 0) || 7;
          if (next === "day") onChange(undefined);
          else onChange(relativeDay(next === "today" ? 0 : next === "ago" ? -n : n));
        }}
      >
        <NativeSelectOption value="day">A date</NativeSelectOption>
        <NativeSelectOption value="today">Today</NativeSelectOption>
        <NativeSelectOption value="ago">Days ago</NativeSelectOption>
        <NativeSelectOption value="ahead">Days from today</NativeSelectOption>
      </NativeSelect>
      {mode === "day" && (
        <Input
          // The API also takes exact moments; those are edited as text.
          type={text.length > 10 ? "text" : "date"}
          aria-label={`${field.name} date`}
          className="max-w-64"
          value={text}
          onChange={(e) => onChange(e.target.value || undefined)}
        />
      )}
      {(mode === "ago" || mode === "ahead") && (
        <Input
          type="number"
          min={1}
          max={9999}
          aria-label={`${field.name}: number of days`}
          className="max-w-24"
          value={Math.abs(days!)}
          onChange={(e) => {
            const n = Math.min(9999, Math.trunc(Number(e.target.value)));
            if (n >= 1) onChange(relativeDay(mode === "ago" ? -n : n));
          }}
        />
      )}
    </div>
  );
}

/** Records to match, with the relation field's own picker. */
function RelationValue({ field, filter, onChange }: ValueProps) {
  // Titles of the records picked before; ones picked now are named by the picker.
  const [saved] = useState(() => asStringArray(filter.value));
  const records = useQueries({
    queries: saved.map((id) => ({
      ...orpc.records.get.queryOptions({ input: { id } }),
      retry: false,
    })),
  });
  if (field.kind !== "relation" || records.some((r) => r.isPending)) return null;
  return (
    <FieldWidget
      id={`filter-${field.id}`}
      field={{ ...field, options: { ...field.options, multiple: true } }}
      value={filter.value}
      refs={saved.map((id, i) => ({
        id,
        title: records[i]?.data?.title ?? "Deleted record",
        typeId: field.options.targetTypeId,
      }))}
      onChange={(v) => onChange(v == null ? undefined : asStringArray(v))}
    />
  );
}

function NearValue({ field, filter, onChange }: ValueProps) {
  const near =
    filter.value && typeof filter.value === "object" && !Array.isArray(filter.value)
      ? filter.value
      : null;
  const [place, setPlace] = useState(near ? geoText(near) : "");
  const [km, setKm] = useState(String(near?.km ?? 5));
  const update = (nextPlace: string, nextKm: string) => {
    setPlace(nextPlace);
    setKm(nextKm);
    const point = parseGeoText(nextPlace);
    onChange(point && Number(nextKm) > 0 ? { ...point, km: Number(nextKm) } : undefined);
  };
  return (
    <div className="flex items-center gap-2 text-sm">
      <Input
        type="number"
        min={0}
        step="any"
        aria-label={`${field.name}: distance in km`}
        className="max-w-24"
        value={km}
        onChange={(e) => update(place, e.target.value)}
      />
      km of
      <Input
        aria-label={`${field.name}: place`}
        placeholder="51.5074, -0.1278 or a map link"
        value={place}
        aria-invalid={(!!place.trim() && !parseGeoText(place)) || undefined}
        onChange={(e) => update(e.target.value, km)}
      />
    </div>
  );
}
