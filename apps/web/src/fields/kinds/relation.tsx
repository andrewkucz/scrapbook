import { Badge } from "@scrapbook/ui/components/badge";
import { Checkbox } from "@scrapbook/ui/components/checkbox";
import { Input } from "@scrapbook/ui/components/input";
import { Label } from "@scrapbook/ui/components/label";
import { NativeSelect, NativeSelectOption } from "@scrapbook/ui/components/native-select";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { X } from "lucide-react";
import { useState } from "react";

import { useDebounced } from "@/lib/use-debounced";
import { orpc } from "@/utils/orpc";

import { asStringArray, OptionRow } from "../shared";
import type { FieldKindUi, OptionsEditorProps, WidgetProps } from "../types";

function RelationWidget({ id, field, value, onChange, refs }: WidgetProps<"relation">) {
  const { targetTypeId, multiple } = field.options;
  const selected = asStringArray(value);
  const [titles, setTitles] = useState<Record<string, string>>(() =>
    Object.fromEntries((refs ?? []).map((r) => [r.id, r.title ?? "Untitled"])),
  );
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);
  const debounced = useDebounced(search, 250);
  const results = useQuery({
    ...orpc.records.list.queryOptions({
      input: {
        typeId: targetTypeId,
        search: debounced || undefined,
        limit: 8,
        sort: "_title",
        dir: "asc",
      },
    }),
    enabled: open && !!targetTypeId,
    placeholderData: keepPreviousData,
  });

  const add = (recordId: string, title: string | null) => {
    setTitles((t) => ({ ...t, [recordId]: title ?? "Untitled" }));
    onChange(multiple ? [...selected.filter((s) => s !== recordId), recordId] : [recordId]);
    setSearch("");
    if (!multiple) setOpen(false);
  };
  const remove = (recordId: string) => {
    const next = selected.filter((s) => s !== recordId);
    onChange(next.length ? next : null);
  };

  if (!targetTypeId) return <p className="text-destructive text-xs">No target type configured.</p>;

  return (
    <div className="grid gap-2">
      {selected.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {selected.map((rid) => (
            <Badge key={rid} variant="secondary" className="gap-1">
              {titles[rid] ?? rid.slice(0, 8)}
              <button type="button" onClick={() => remove(rid)} aria-label="Remove link">
                <X />
              </button>
            </Badge>
          ))}
        </div>
      )}
      {(multiple || selected.length === 0 || open) && (
        <div className="relative">
          <Input
            id={id}
            placeholder={multiple ? "Search to add…" : "Search…"}
            value={search}
            onFocus={() => setOpen(true)}
            onBlur={() => setTimeout(() => setOpen(false), 150)}
            onChange={(e) => {
              setSearch(e.target.value);
              setOpen(true);
            }}
          />
          {open && (
            <div className="bg-popover ring-foreground/10 absolute z-20 mt-1 grid w-full ring-1">
              {results.data?.items
                .filter((r) => !selected.includes(r.id))
                .map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    className="hover:bg-muted px-2 py-1.5 text-left text-xs"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => add(r.id, r.title)}
                  >
                    {r.title ?? "Untitled"}
                  </button>
                ))}
              {results.data?.items.length === 0 && (
                <span className="text-muted-foreground px-2 py-1.5 text-xs">No matches.</span>
              )}
              {results.isLoading && (
                <span className="text-muted-foreground px-2 py-1.5 text-xs">Searching…</span>
              )}
            </div>
          )}
        </div>
      )}
      {!multiple && selected.length > 0 && !open && (
        <button
          type="button"
          className="text-muted-foreground w-fit text-xs underline"
          onClick={() => setOpen(true)}
        >
          Change
        </button>
      )}
    </div>
  );
}

function RelationOptions({ field, onChange }: OptionsEditorProps<"relation">) {
  const types = useQuery(orpc.types.list.queryOptions());
  return (
    <div className="flex flex-wrap items-end gap-4">
      <OptionRow label="Links to type">
        <NativeSelect
          value={field.options.targetTypeId}
          aria-invalid={!field.options.targetTypeId || undefined}
          onChange={(e) => onChange({ ...field.options, targetTypeId: e.target.value })}
        >
          <NativeSelectOption value="">Pick a type…</NativeSelectOption>
          {types.data?.map((t) => (
            <NativeSelectOption key={t.id} value={t.id}>
              {t.icon ? `${t.icon} ` : ""}
              {t.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </OptionRow>
      <Label className="flex items-center gap-2 pb-2 text-xs">
        <Checkbox
          checked={field.options.multiple}
          onCheckedChange={(v) => onChange({ ...field.options, multiple: v })}
        />
        Multiple
      </Label>
    </div>
  );
}

export const relation: FieldKindUi<"relation"> = {
  defaultOptions: () => ({ targetTypeId: "", multiple: false }),
  sortable: false,
  Widget: RelationWidget,
  Cell: ({ field, record }) => {
    const refs = record.relations[field.key] ?? [];
    return (
      <span className="flex flex-wrap gap-1">
        {refs.map((r) => (
          <Link
            key={r.id}
            to="/records/$recordId"
            params={{ recordId: r.id }}
            onClick={(e) => e.stopPropagation()}
            className="underline-offset-2 hover:underline"
          >
            <Badge variant="outline">{r.title ?? "Untitled"}</Badge>
          </Link>
        ))}
      </span>
    );
  },
  OptionsEditor: RelationOptions,
};
