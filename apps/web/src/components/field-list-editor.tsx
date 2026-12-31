import { Badge } from "@scrapbook/ui/components/badge";
import { Button } from "@scrapbook/ui/components/button";
import { Checkbox } from "@scrapbook/ui/components/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@scrapbook/ui/components/dropdown-menu";
import { Input } from "@scrapbook/ui/components/input";
import { Label } from "@scrapbook/ui/components/label";
import { NativeSelect, NativeSelectOption } from "@scrapbook/ui/components/native-select";
import {
  FIELD_KIND_INFO,
  FIELD_KINDS,
  type FieldDef,
  type FieldKindName,
  KEY_PATTERN,
  isIndexable,
  newFieldId,
  toKey,
} from "@scrapbook/fields/defs";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";

import { FieldOptionsEditor, uiFor, withKind } from "@/fields/registry";

type Props = {
  fields: FieldDef[];
  onChange: (fields: FieldDef[]) => void;
  /** Saved fields when editing; matched by id to spot renames and kind changes. */
  original?: FieldDef[];
  /** Traits can't hold relation fields. */
  allowRelation?: boolean;
  /** Trait id → name, for "from <trait>" badges. */
  traitNames?: Record<string, string>;
  /** Keys already taken outside this list (e.g. by trait fields being copied in). */
  reservedKeys?: string[];
};

function uniqueKey(base: string, taken: Set<string>): string {
  let key = base;
  for (let i = 2; taken.has(key); i++) key = `${base.slice(0, 36)}_${i}`;
  return key;
}

/** Problems that make the field list unsavable (shown inline, and block saving). */
export function fieldProblems(
  fields: FieldDef[],
  reservedKeys: string[] = [],
): Record<string, string> {
  const problems: Record<string, string> = {};
  const seen = new Set(reservedKeys);
  for (const f of fields) {
    if (!f.name.trim()) problems[f.id] = "Name is required";
    else if (!KEY_PATTERN.test(f.key))
      problems[f.id] = "Key: lowercase letters, digits and _, starting with a letter (max 40)";
    else if (seen.has(f.key)) problems[f.id] = `Duplicate key "${f.key}"`;
    else if (f.kind === "relation" && !f.options.targetTypeId)
      problems[f.id] = "Pick the type to link to";
    seen.add(f.key);
  }
  return problems;
}

export function FieldListEditor({
  fields,
  onChange,
  original = [],
  allowRelation = true,
  traitNames = {},
  reservedKeys = [],
}: Props) {
  const saved = new Map(original.map((f) => [f.id, f]));
  const problems = fieldProblems(fields, reservedKeys);
  const kinds = FIELD_KINDS.filter((k) => allowRelation || k !== "relation");

  const update = (i: number, next: FieldDef) =>
    onChange(fields.map((f, j) => (j === i ? next : f)));
  const move = (i: number, by: number) => {
    const next = [...fields];
    const [item] = next.splice(i, 1);
    next.splice(i + by, 0, item!);
    onChange(next);
  };
  const add = (kind: FieldKindName) => {
    const taken = new Set([...reservedKeys, ...fields.map((f) => f.key)]);
    const name = FIELD_KIND_INFO[kind].label;
    const key = uniqueKey(toKey(name), taken);
    const field = withKind({ id: newFieldId(), key, name, kind: "text", options: {} }, kind);
    onChange([...fields, field]);
  };

  return (
    <div className="grid gap-3">
      {fields.length === 0 && <p className="text-muted-foreground text-sm">No fields yet.</p>}
      {fields.map((field, i) => {
        const before = saved.get(field.id);
        const renamed = before && before.key !== field.key;
        const kindChanged = before && before.kind !== field.kind;
        const isNew = !before;
        const problem = problems[field.id];
        return (
          <div key={field.id} className="border-border grid gap-3 border p-3">
            <div className="flex flex-wrap items-center gap-2">
              <Input
                aria-label="Field name"
                className="max-w-64 font-medium"
                value={field.name}
                placeholder="Field name"
                onChange={(e) => {
                  const name = e.target.value;
                  // New fields keep deriving their key from the name until the key is edited.
                  const auto = isNew && field.key === toKey(field.name);
                  update(i, { ...field, name, key: auto ? toKey(name) : field.key });
                }}
              />
              <NativeSelect
                aria-label="Field kind"
                value={field.kind}
                onChange={(e) => update(i, withKind(field, e.target.value as FieldKindName))}
              >
                {kinds.map((k) => (
                  <NativeSelectOption key={k} value={k}>
                    {FIELD_KIND_INFO[k].label}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              {field.trait && (
                <Badge variant="outline">from {traitNames[field.trait.id] ?? "trait"}</Badge>
              )}
              {isNew && original.length > 0 && <Badge variant="secondary">new</Badge>}
              {kindChanged && (
                <Badge variant="destructive">
                  {FIELD_KIND_INFO[before.kind].label} → {FIELD_KIND_INFO[field.kind].label}
                </Badge>
              )}
              <span className="ml-auto flex gap-1">
                <Button
                  size="icon-sm"
                  variant="ghost"
                  disabled={i === 0}
                  onClick={() => move(i, -1)}
                  aria-label="Move up"
                >
                  <ArrowUp />
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  disabled={i === fields.length - 1}
                  onClick={() => move(i, 1)}
                  aria-label="Move down"
                >
                  <ArrowDown />
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  onClick={() => onChange(fields.filter((_, j) => j !== i))}
                  aria-label="Remove field"
                >
                  <Trash2 />
                </Button>
              </span>
            </div>

            <div className="grid gap-3 sm:grid-cols-[minmax(0,14rem)_1fr]">
              <div className="grid gap-1">
                <Label className="text-muted-foreground text-xs" htmlFor={`key-${field.id}`}>
                  Key
                </Label>
                <Input
                  id={`key-${field.id}`}
                  className="font-mono"
                  value={field.key}
                  aria-invalid={!!problem || undefined}
                  onChange={(e) => update(i, { ...field, key: e.target.value })}
                />
              </div>
              <div className="grid gap-1">
                <Label className="text-muted-foreground text-xs" htmlFor={`desc-${field.id}`}>
                  Description
                </Label>
                <Input
                  id={`desc-${field.id}`}
                  value={field.description ?? ""}
                  placeholder="Optional help text"
                  onChange={(e) =>
                    update(i, { ...field, description: e.target.value || undefined })
                  }
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-4">
              <Label className="flex items-center gap-2 text-xs">
                <Checkbox
                  checked={!!field.required}
                  onCheckedChange={(v) => update(i, { ...field, required: v || undefined })}
                />
                Required
              </Label>
              <Label className="flex items-center gap-2 text-xs">
                <Checkbox
                  checked={!!field.hidden}
                  onCheckedChange={(v) => update(i, { ...field, hidden: v || undefined })}
                />
                Hidden
              </Label>
              {isIndexable(field.kind) && (
                <Label
                  className="flex items-center gap-2 text-xs"
                  title="Filters on this field stay fast with many thousands of records. Not needed for fewer."
                >
                  <Checkbox
                    checked={!!field.indexed}
                    onCheckedChange={(v) => update(i, { ...field, indexed: v || undefined })}
                  />
                  Index for filters
                </Label>
              )}
            </div>

            {uiFor(field.kind).OptionsEditor && (
              <FieldOptionsEditor
                field={field}
                original={before?.kind === field.kind ? before : undefined}
                onChange={(options) => update(i, { ...field, options } as FieldDef)}
              />
            )}

            {problem && <p className="text-destructive text-xs">{problem}</p>}
            {renamed && (
              <p className="text-xs text-amber-500">
                Key renamed from <code>{before.key}</code>: existing data is migrated in the
                background on save.
              </p>
            )}
            {kindChanged && (
              <p className="text-xs text-amber-500">
                Kind change: existing values are converted on save (you'll see a preview first).
                Values that don't convert are flagged, not dropped.
              </p>
            )}
          </div>
        );
      })}

      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="outline" className="w-fit" />}>
          <Plus /> Add field
        </DropdownMenuTrigger>
        <DropdownMenuContent className="bg-card w-72">
          {kinds.map((k) => (
            <DropdownMenuItem key={k} onClick={() => add(k)} className="grid gap-0">
              <span>{FIELD_KIND_INFO[k].label}</span>
              <span className="text-muted-foreground text-xs">
                {FIELD_KIND_INFO[k].description}
              </span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
