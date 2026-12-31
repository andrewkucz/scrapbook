import type { TypeDef, View } from "@scrapbook/contract";
import type { FieldDef } from "@scrapbook/fields/defs";
import {
  SYSTEM_SORT_FIELDS,
  VIEW_KIND_INFO,
  VIEW_KINDS,
  type ViewBinding,
  type ViewConfig,
  type ViewKind,
  defaultViewConfig,
  fieldsForBinding,
} from "@scrapbook/fields/views";
import { filterField, resolveFilter } from "@scrapbook/fields/filters";
import { Alert, AlertDescription } from "@scrapbook/ui/components/alert";
import { Button } from "@scrapbook/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@scrapbook/ui/components/dialog";
import { Input } from "@scrapbook/ui/components/input";
import { Label } from "@scrapbook/ui/components/label";
import { NativeSelect, NativeSelectOption } from "@scrapbook/ui/components/native-select";
import { Switch } from "@scrapbook/ui/components/switch";
import { cn } from "@scrapbook/ui/lib/utils";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, X } from "lucide-react";
import { useState } from "react";

import { uiFor } from "@/fields/registry";
import { errorMessage } from "@/lib/errors";
import { kindUnavailableReason, sanitizeConfig } from "@/lib/views";
import { client, orpc } from "@/utils/orpc";

import { ViewFilters } from "./view-filters";

/** Kinds whose renderer shows field values (columns, card lines). */
const SHOWS_FIELDS: ViewKind[] = ["table", "list", "gallery", "board", "ranked"];

const SYSTEM_SORT_LABELS: Record<(typeof SYSTEM_SORT_FIELDS)[number], string> = {
  _position: "Manual order",
  _title: "Title",
  _createdAt: "Created",
  _updatedAt: "Last updated",
};

/** Add or edit a saved view: name, kind, the fields it binds, shown fields, filters and sort. */
export function ViewEditorDialog({
  type,
  view,
  open,
  onOpenChange,
  onSaved,
}: {
  type: TypeDef;
  /** The view to edit; absent to add one. */
  view?: View;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: (view: View) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{view ? `Edit ${view.name}` : "Add a view"}</DialogTitle>
          <DialogDescription>
            A view is a way of showing this type's records. It's bound to fields by kind, so
            renaming a field keeps it working.
          </DialogDescription>
        </DialogHeader>
        {open && (
          <ViewForm
            key={view?.id ?? "new"}
            type={type}
            view={view}
            onSaved={(v) => {
              onOpenChange(false);
              onSaved(v);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function firstAvailableKind(fields: FieldDef[]): ViewKind {
  return VIEW_KINDS.find((k) => k !== "table" && !kindUnavailableReason(k, fields)) ?? "table";
}

function ViewForm({
  type,
  view,
  onSaved,
}: {
  type: TypeDef;
  view?: View;
  onSaved: (view: View) => void;
}) {
  const fields = type.fields;
  const initialKind = view?.kind ?? firstAvailableKind(fields);
  const [kind, setKind] = useState<ViewKind>(initialKind);
  const [name, setName] = useState(view?.name ?? VIEW_KIND_INFO[initialKind].label);
  const [config, setConfig] = useState<ViewConfig>(() =>
    view ? sanitizeConfig(view.kind, view.config, fields) : defaultViewConfig(initialKind, fields),
  );
  const queryClient = useQueryClient();

  const save = useMutation({
    mutationFn: () => {
      const input = { name: name.trim(), kind, config };
      return view
        ? client.views.update({ id: view.id, ...input })
        : client.views.create({ typeId: type.id, ...input });
    },
    onSuccess: async (saved) => {
      await queryClient.invalidateQueries({
        queryKey: orpc.views.list.key({ input: { typeId: type.id } }),
      });
      onSaved(saved);
    },
  });

  const pickKind = (next: ViewKind) => {
    if (next === kind) return;
    setKind(next);
    // A name that was just the old kind's label follows the kind.
    if (!name.trim() || name === VIEW_KIND_INFO[kind].label) setName(VIEW_KIND_INFO[next].label);
    const defaults = defaultViewConfig(next, fields);
    setConfig({
      ...defaults,
      ...(config.fields?.length ? { fields: config.fields } : {}),
      ...(config.filters?.length ? { filters: config.filters } : {}),
      ...(defaults.sort ? {} : config.sort ? { sort: config.sort } : {}),
    });
    save.reset();
  };

  const set = (patch: Partial<ViewConfig>) => {
    const next = { ...config, ...patch };
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) delete next[k as keyof ViewConfig];
    }
    setConfig(next);
  };

  const bindings = VIEW_KIND_INFO[kind].bindings;
  const missingRequired = bindings.some((b) => b.required && !config[b.key]);
  const unfinishedFilter = (config.filters ?? []).some((filter) => {
    const field = filterField(fields, filter.field, "id");
    return !field || !resolveFilter(filter, field).ok;
  });
  const incomplete = !name.trim() || missingRequired || unfinishedFilter;

  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!incomplete) save.mutate();
      }}
    >
      {save.error && (
        <Alert variant="destructive">
          <AlertDescription>{errorMessage(save.error)}</AlertDescription>
        </Alert>
      )}

      <div className="grid gap-1">
        <Label htmlFor="view-name">Name</Label>
        <Input
          id="view-name"
          value={name}
          maxLength={100}
          onChange={(e) => setName(e.target.value)}
          autoFocus
        />
      </div>

      <fieldset className="grid gap-1">
        <legend className="mb-1 text-sm font-medium">Kind</legend>
        <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Kind">
          {VIEW_KINDS.map((k) => {
            const reason = kindUnavailableReason(k, fields);
            const on = k === kind;
            return (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={on}
                disabled={!!reason}
                onClick={() => pickKind(k)}
                className={cn(
                  "grid gap-0.5 border p-2 text-left text-sm transition-colors",
                  on ? "border-foreground bg-muted" : "hover:bg-muted/50",
                  reason && "cursor-not-allowed opacity-50",
                )}
              >
                <span className="font-medium">{VIEW_KIND_INFO[k].label}</span>
                <span className="text-muted-foreground text-xs">
                  {reason ? `Unavailable: ${reason}` : VIEW_KIND_INFO[k].description}
                </span>
              </button>
            );
          })}
        </div>
      </fieldset>

      {bindings.map((b) => (
        <BindingSelect
          key={b.key}
          binding={b}
          fields={fields}
          value={config[b.key]}
          onChange={(id) => set({ [b.key]: id })}
        />
      ))}

      {kind === "board" && (
        <Label className="flex items-center gap-2 text-sm">
          <Switch
            checked={!!config.hideEmptyGroups}
            onCheckedChange={(on) => set({ hideEmptyGroups: on || undefined })}
          />
          Hide empty columns
        </Label>
      )}

      {SHOWS_FIELDS.includes(kind) && (
        <ShownFields
          fields={fields}
          value={config.fields ?? []}
          onChange={(ids) => set({ fields: ids.length ? ids : undefined })}
          defaultLabel={kind === "table" ? "All visible fields" : "The first few visible fields"}
        />
      )}

      <ViewFilters
        fields={fields}
        value={config.filters ?? []}
        onChange={(filters) => set({ filters: filters.length ? filters : undefined })}
      />

      <SortPicker fields={fields} value={config.sort} onChange={(sort) => set({ sort })} />

      <DialogFooter>
        <Button type="submit" disabled={incomplete || save.isPending}>
          {view ? "Save" : "Add view"}
        </Button>
      </DialogFooter>
    </form>
  );
}

function BindingSelect({
  binding,
  fields,
  value,
  onChange,
}: {
  binding: ViewBinding;
  fields: FieldDef[];
  value: string | undefined;
  onChange: (id: string | undefined) => void;
}) {
  const candidates = fieldsForBinding(binding, fields);
  const id = `view-binding-${binding.key}`;
  return (
    <div className="grid gap-1">
      <Label htmlFor={id}>
        {binding.label}
        {!binding.required && (
          <span className="text-muted-foreground font-normal"> (optional)</span>
        )}
      </Label>
      <NativeSelect
        id={id}
        className="w-full"
        value={value && candidates.some((f) => f.id === value) ? value : ""}
        aria-invalid={(binding.required && !value) || undefined}
        onChange={(e) => onChange(e.target.value || undefined)}
      >
        <NativeSelectOption value="">
          {binding.required ? "Pick a field…" : "None"}
        </NativeSelectOption>
        {candidates.map((f) => (
          <NativeSelectOption key={f.id} value={f.id}>
            {f.name}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </div>
  );
}

/** An ordered pick of fields: the chosen ones in order, plus an "Add a field" select. */
function ShownFields({
  fields,
  value,
  onChange,
  defaultLabel,
}: {
  fields: FieldDef[];
  value: string[];
  onChange: (ids: string[]) => void;
  defaultLabel: string;
}) {
  const chosen = value.flatMap((id) => fields.find((f) => f.id === id) ?? []);
  const rest = fields.filter((f) => !value.includes(f.id));
  const move = (i: number, by: number) => {
    const next = [...value];
    const [id] = next.splice(i, 1);
    next.splice(i + by, 0, id!);
    onChange(next);
  };
  return (
    <div className="grid gap-1">
      <Label htmlFor="view-add-field">Shown fields</Label>
      {chosen.length === 0 && <p className="text-muted-foreground text-xs">{defaultLabel}.</p>}
      <ol className="grid gap-1">
        {chosen.map((f, i) => (
          <li key={f.id} className="flex items-center gap-2 border px-2 py-1 text-sm">
            <span className="flex-1 truncate">{f.name}</span>
            <Button
              size="icon-sm"
              variant="ghost"
              type="button"
              disabled={i === 0}
              onClick={() => move(i, -1)}
              aria-label={`Move ${f.name} up`}
            >
              <ArrowUp />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              type="button"
              disabled={i === chosen.length - 1}
              onClick={() => move(i, 1)}
              aria-label={`Move ${f.name} down`}
            >
              <ArrowDown />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              type="button"
              onClick={() => onChange(value.filter((id) => id !== f.id))}
              aria-label={`Remove ${f.name}`}
            >
              <X />
            </Button>
          </li>
        ))}
      </ol>
      {rest.length > 0 && (
        <NativeSelect
          id="view-add-field"
          className="w-full"
          value=""
          onChange={(e) => e.target.value && onChange([...value, e.target.value])}
        >
          <NativeSelectOption value="">Add a field…</NativeSelectOption>
          {rest.map((f) => (
            <NativeSelectOption key={f.id} value={f.id}>
              {f.name}
              {f.hidden ? " (hidden)" : ""}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      )}
    </div>
  );
}

function SortPicker({
  fields,
  value,
  onChange,
}: {
  fields: FieldDef[];
  value: ViewConfig["sort"];
  onChange: (sort: ViewConfig["sort"]) => void;
}) {
  const sortable = fields.filter((f) => uiFor(f.kind).sortable);
  return (
    <div className="grid gap-1">
      <Label htmlFor="view-sort">Sort</Label>
      <div className="flex gap-2">
        <NativeSelect
          id="view-sort"
          className="w-full"
          value={value?.field ?? ""}
          onChange={(e) =>
            onChange(
              e.target.value ? { field: e.target.value, dir: value?.dir ?? "asc" } : undefined,
            )
          }
        >
          <NativeSelectOption value="">Default (last updated first)</NativeSelectOption>
          {SYSTEM_SORT_FIELDS.map((k) => (
            <NativeSelectOption key={k} value={k}>
              {SYSTEM_SORT_LABELS[k]}
            </NativeSelectOption>
          ))}
          {sortable.map((f) => (
            <NativeSelectOption key={f.id} value={f.id}>
              {f.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <NativeSelect
          aria-label="Sort direction"
          value={value?.dir ?? "asc"}
          disabled={!value}
          onChange={(e) =>
            value && onChange({ field: value.field, dir: e.target.value as "asc" | "desc" })
          }
        >
          <NativeSelectOption value="asc">Ascending</NativeSelectOption>
          <NativeSelectOption value="desc">Descending</NativeSelectOption>
        </NativeSelect>
      </div>
    </div>
  );
}
