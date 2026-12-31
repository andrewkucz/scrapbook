import type { TypeDef } from "@scrapbook/contract";
import { Alert, AlertDescription, AlertTitle } from "@scrapbook/ui/components/alert";
import { Badge } from "@scrapbook/ui/components/badge";
import { Button } from "@scrapbook/ui/components/button";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "@scrapbook/ui/components/card";
import { Checkbox } from "@scrapbook/ui/components/checkbox";
import { Input } from "@scrapbook/ui/components/input";
import { Label } from "@scrapbook/ui/components/label";
import { NativeSelect, NativeSelectOption } from "@scrapbook/ui/components/native-select";
import { Switch } from "@scrapbook/ui/components/switch";
import { FIELD_KIND_INFO, type FieldDef, KEY_PATTERN, toKey } from "@scrapbook/fields/defs";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { TriangleAlert } from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "@/lib/errors";
import { traitKeyCollisions } from "@/lib/key-collisions";
import { client, orpc } from "@/utils/orpc";

import { ConfirmDialog, DeleteButton } from "./confirm-dialog";
import { FieldListEditor, fieldProblems } from "./field-list-editor";

type FieldChange = Awaited<ReturnType<typeof client.types.update>>["changes"][number];
type KindPreview = { field: FieldDef; from: FieldDef } & Awaited<
  ReturnType<typeof client.types.previewKindChange>
>;

function describeChange(c: FieldChange): string {
  switch (c.change) {
    case "added":
      return `added ${c.fieldKey}`;
    case "removed":
      return `removed ${c.fieldKey}`;
    case "renamed":
      return `renamed ${c.from} → ${c.to}`;
    case "kindChanged":
      return `${c.fieldKey}: ${c.from} → ${c.to}`;
    case "optionsChanged":
      return `${c.fieldKey} options`;
  }
}

/**
 * Create (no `type`) or edit a type: name, icon, key, traits, fields and settings.
 * `notices` show under the heading; `actions` sit next to the Fields title.
 */
export function TypeEditor({
  type,
  notices,
  actions,
}: {
  type?: TypeDef;
  notices?: ReactNode;
  actions?: ReactNode;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const traits = useQuery(orpc.traits.list.queryOptions());

  const [name, setName] = useState(type?.name ?? "");
  const [icon, setIcon] = useState(type?.icon ?? "");
  const [key, setKey] = useState(type?.key ?? "");
  const [keyTouched, setKeyTouched] = useState(false);
  const [description, setDescription] = useState(type?.settings.description ?? "");
  const [strict, setStrict] = useState(!!type?.settings.strict);
  const [list, setList] = useState(!!type?.settings.list);
  const [titleField, setTitleField] = useState(type?.settings.titleField ?? "");
  const [fields, setFields] = useState<FieldDef[]>(type?.fields ?? []);
  const [traitIds, setTraitIds] = useState<string[]>([]);
  const [previews, setPreviews] = useState<KindPreview[] | null>(null);

  const effectiveKey = type ? type.key : keyTouched ? key : toKey(name, "type");
  const traitNames = Object.fromEntries((traits.data ?? []).map((t) => [t.id, t.name]));
  // In the order picked, which is the order the server copies them in.
  const pickedTraits = traitIds.flatMap((id) => traits.data?.find((t) => t.id === id) ?? []);
  const traitFields = pickedTraits.flatMap((t) =>
    t.fields.map((f) => ({ ...f, trait: { id: t.id, version: t.version } })),
  );
  const collisions = traitKeyCollisions(pickedTraits, fields);
  const allFields = [...traitFields, ...fields];
  const problems = Object.values(
    fieldProblems(
      fields,
      traitFields.map((f) => f.key),
    ),
  );
  const keyInvalid = !type && !KEY_PATTERN.test(effectiveKey);
  const canSave = name.trim() && !keyInvalid && problems.length === 0 && collisions.length === 0;

  /** Keeps the display field pointing at the same field when its key is renamed. */
  const changeFields = (next: FieldDef[]) => {
    const current = fields.find((f) => f.key === titleField);
    const moved = current && next.find((f) => f.id === current.id);
    if (moved && moved.key !== titleField) setTitleField(moved.key);
    setFields(next);
  };

  const settings = {
    ...type?.settings,
    titleField: titleField || undefined,
    strict: strict || undefined,
    list: list || undefined,
    description: description.trim() || undefined,
  };

  const invalidate = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: orpc.types.key() }),
      queryClient.invalidateQueries({ queryKey: orpc.records.key() }),
    ]);

  const create = useMutation({
    mutationFn: () =>
      client.types.create({
        name: name.trim(),
        key: effectiveKey,
        icon: icon.trim() || null,
        settings,
        traitIds,
        fields,
      }),
    onSuccess: async (created) => {
      toast.success(`Created ${created.name}`);
      await invalidate();
      await navigate({ to: "/types/$typeId", params: { typeId: created.id } });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const update = useMutation({
    mutationFn: () =>
      client.types.update({
        id: type!.id,
        name: name.trim(),
        icon: icon.trim() || null,
        settings,
        fields,
      }),
    onSuccess: async ({ type: saved, changes, jobId }) => {
      setPreviews(null);
      toast.success(`Saved ${saved.name}`, {
        description:
          changes.length === 0
            ? "No field changes."
            : `${changes.map(describeChange).join("; ")}${jobId ? ". Renames and kind changes run in the background." : "."}`,
      });
      await invalidate();
      await navigate({ to: "/types/$typeId", params: { typeId: saved.id } });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const preview = useMutation({
    mutationFn: async () => {
      const saved = new Map(type!.fields.map((f) => [f.id, f]));
      const changed = fields.filter((f) => saved.has(f.id) && saved.get(f.id)!.kind !== f.kind);
      return Promise.all(
        changed.map(async (field) => ({
          field,
          from: saved.get(field.id)!,
          ...(await client.types.previewKindChange({
            id: type!.id,
            fieldId: field.id,
            toField: field,
          })),
        })),
      );
    },
    onSuccess: (results) => {
      if (results.every((r) => r.total === 0)) update.mutate();
      else setPreviews(results);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const remove = useMutation({
    // A list is deleted with its items; other types only once they're empty.
    mutationFn: () => client.types.delete({ id: type!.id, withRecords: !!type!.settings.list }),
    onSuccess: async () => {
      toast.success(`Deleted ${type!.name}`);
      // Leave first: this page would refetch the type that's gone.
      await navigate({ to: type!.settings.list ? "/lists" : "/types" });
      await invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const save = () => {
    if (!type) return create.mutate();
    const kindChanged = fields.some((f) => {
      const before = type.fields.find((o) => o.id === f.id);
      return before && before.kind !== f.kind;
    });
    if (kindChanged) preview.mutate();
    else update.mutate();
  };
  const busy = create.isPending || update.isPending || preview.isPending;

  return (
    <div className="mx-auto grid w-full max-w-3xl gap-4 p-4">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">{type ? `Edit ${type.name}` : "New type"}</h1>
        {type && (
          <Link
            to="/types/$typeId"
            params={{ typeId: type.id }}
            className="text-muted-foreground text-sm"
          >
            {type.settings.list ? "Back to list" : "Back to records"}
          </Link>
        )}
      </div>
      {notices}

      <Card>
        <CardHeader>
          <CardTitle>Basics</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3">
          <div className="grid gap-3 sm:grid-cols-[5rem_1fr_14rem]">
            <div className="grid gap-1">
              <Label htmlFor="type-icon">Icon</Label>
              <Input
                id="type-icon"
                value={icon}
                maxLength={32}
                placeholder="🙂"
                onChange={(e) => setIcon(e.target.value)}
              />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="type-name">Name</Label>
              <Input id="type-name" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="type-key">Key</Label>
              <Input
                id="type-key"
                className="font-mono"
                value={effectiveKey}
                readOnly={!!type}
                disabled={!!type}
                aria-invalid={keyInvalid || undefined}
                onChange={(e) => {
                  setKeyTouched(true);
                  setKey(e.target.value);
                }}
              />
            </div>
          </div>
          <div className="grid gap-1">
            <Label htmlFor="type-desc">Description</Label>
            <Input
              id="type-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
          <p className="text-muted-foreground text-xs">
            {type ? (
              <>
                Key is fixed after creation. Query it in SQL as{" "}
                <code className="text-foreground">{type.sqlView}</code>.
              </>
            ) : (
              "The key is fixed once the type exists; it names the type's SQL view."
            )}
          </p>
        </CardContent>
      </Card>

      {!type && (
        <Card>
          <CardHeader>
            <CardTitle>Traits</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-2 text-sm">
            <p className="text-muted-foreground text-xs">
              A trait's fields are copied into the new type. Later edits to the trait don't change
              this type.
            </p>
            {traits.data?.length === 0 && (
              <p className="text-muted-foreground">
                No traits yet. <Link to="/traits/new">Create one</Link>.
              </p>
            )}
            {traits.data?.map((t) => (
              <Label key={t.id} className="flex items-start gap-2 font-normal">
                <Checkbox
                  className="mt-0.5"
                  checked={traitIds.includes(t.id)}
                  onCheckedChange={(on) =>
                    setTraitIds((ids) => (on ? [...ids, t.id] : ids.filter((id) => id !== t.id)))
                  }
                />
                <span className="grid gap-1">
                  <span className="font-medium">{t.name}</span>
                  <span className="flex flex-wrap gap-1">
                    {t.fields.map((f) => (
                      <Badge key={f.id} variant="outline">
                        {f.name} · {FIELD_KIND_INFO[f.kind].label}
                      </Badge>
                    ))}
                  </span>
                </span>
              </Label>
            ))}
            {collisions.length > 0 && (
              <Alert variant="destructive" className="mt-2">
                <TriangleAlert />
                <AlertTitle>Field keys clash</AlertTitle>
                <AlertDescription>
                  <ul className="list-disc pl-4">
                    {collisions.map((c) => (
                      <li key={c}>{c}</li>
                    ))}
                  </ul>
                  <p>
                    A type can't have two fields with the same key. Untick a trait, or rename your
                    field's key.
                  </p>
                </AlertDescription>
              </Alert>
            )}
          </CardContent>
        </Card>
      )}

      <Card id="fields" className="scroll-mt-16">
        <CardHeader>
          <CardTitle>Fields</CardTitle>
          {actions && <CardAction>{actions}</CardAction>}
        </CardHeader>
        <CardContent className="grid gap-3">
          {traitFields.length > 0 && (
            <div className="grid gap-1 text-sm">
              <span className="text-muted-foreground text-xs">
                Copied from traits (editable after creating):
              </span>
              {traitFields.map((f) => (
                <span key={`${f.trait.id}-${f.id}`} className="flex items-center gap-2">
                  {f.name} <code className="text-muted-foreground text-xs">{f.key}</code>
                  <Badge variant="outline">from {traitNames[f.trait.id]}</Badge>
                </span>
              ))}
            </div>
          )}
          <FieldListEditor
            fields={fields}
            onChange={changeFields}
            original={type?.fields}
            traitNames={traitNames}
            reservedKeys={traitFields.map((f) => f.key)}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Settings</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3">
          <div className="grid gap-1">
            <Label htmlFor="title-field">Display field</Label>
            <NativeSelect
              id="title-field"
              value={titleField}
              onChange={(e) => setTitleField(e.target.value)}
            >
              <NativeSelectOption value="">Default (first text field)</NativeSelectOption>
              {allFields.map((f) => (
                <NativeSelectOption key={`${f.trait?.id ?? ""}-${f.id}`} value={f.key}>
                  {f.name} ({f.key})
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <p className="text-muted-foreground text-xs">
              Its value is the record's title and what a list shows. Text typed into a list goes
              into it.
            </p>
          </div>
          <Label className="flex items-center gap-2">
            <Switch checked={list} onCheckedChange={setList} />
            Keep as a list
            <span className="text-muted-foreground text-xs font-normal">
              Opens as lines of text you can type into, and is found under Lists.
            </span>
          </Label>
          <Label className="flex items-center gap-2">
            <Switch checked={strict} onCheckedChange={setStrict} />
            Strict validation
            <span className="text-muted-foreground text-xs font-normal">
              Reject invalid records instead of saving them as "needs fixing".
            </span>
          </Label>
        </CardContent>
      </Card>

      {collisions.length > 0 ? (
        <p className="text-destructive text-sm">Resolve the field key clashes above to save.</p>
      ) : (
        problems.length > 0 && (
          <p className="text-destructive text-sm">Fix the field errors above to save.</p>
        )
      )}
      <div className="flex items-center gap-2">
        <Button onClick={save} disabled={!canSave || busy}>
          {busy
            ? "Saving…"
            : type?.settings.list
              ? "Save list"
              : type
                ? "Save type"
                : "Create type"}
        </Button>
        {type && (
          <span className="ml-auto">
            <DeleteButton
              title={`Delete ${type.name}?`}
              pending={remove.isPending}
              onConfirm={() => remove.mutate()}
            >
              {type.settings.list && type.recordCount > 0
                ? `Its ${type.recordCount} item${type.recordCount === 1 ? "" : "s"} will be deleted too. This can't be undone.`
                : type.recordCount > 0
                  ? `It has ${type.recordCount} record(s); only types without records can be deleted.`
                  : "This can't be undone."}
            </DeleteButton>
          </span>
        )}
      </div>

      <ConfirmDialog
        open={!!previews}
        onOpenChange={(open) => !open && setPreviews(null)}
        title="Convert existing values?"
        confirmLabel="Save and convert"
        pending={update.isPending}
        onConfirm={() => update.mutate()}
      >
        <div className="grid gap-2">
          {previews?.map((p) => (
            <div key={p.field.id} className="grid gap-1">
              <span className="text-foreground">
                {p.field.name}: {FIELD_KIND_INFO[p.from.kind].label} →{" "}
                {FIELD_KIND_INFO[p.field.kind].label}
              </span>
              <span>
                {p.converted} of {p.total} values convert; {p.failed} will be flagged.
              </span>
              {p.samples.slice(0, 3).map((s) => (
                <code key={s.recordId} className={s.ok ? "" : "text-destructive"}>
                  {JSON.stringify(s.from)} → {s.ok ? JSON.stringify(s.to) : "flagged"}
                </code>
              ))}
            </div>
          ))}
        </div>
      </ConfirmDialog>
    </div>
  );
}
