import type { RecordItem, TypeDef } from "@scrapbook/contract";
import { Alert, AlertDescription, AlertTitle } from "@scrapbook/ui/components/alert";
import { Button } from "@scrapbook/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@scrapbook/ui/components/collapsible";
import { Label } from "@scrapbook/ui/components/label";
import { type FieldDef, isEmptyValue } from "@scrapbook/fields/defs";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { FieldWidget } from "@/fields/registry";
import { asStringArray } from "@/fields/shared";
import { errorMessage } from "@/lib/errors";
import { client, orpc } from "@/utils/orpc";

import { DeleteButton } from "./confirm-dialog";

type Issue = RecordItem["issues"][number];

function initialValues(type: TypeDef, record?: RecordItem): Record<string, unknown> {
  return Object.fromEntries(
    type.fields.map((f) => {
      if (f.kind === "relation") {
        const refs = record?.relations[f.key];
        return [f.key, refs ? refs.map((r) => r.id) : asStringArray(record?.data[f.key])];
      }
      return [f.key, record?.data[f.key] ?? null];
    }),
  );
}

/**
 * Generated form for a record of `type`. Saving is lenient: invalid data saves with
 * `valid=false` and comes back with issues, shown inline and in a banner.
 */
export function RecordForm({ type, record }: { type: TypeDef; record?: RecordItem }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [values, setValues] = useState(() => initialValues(type, record));
  const [issues, setIssues] = useState<Issue[]>(record?.issues ?? []);
  const [serverError, setServerError] = useState<string | null>(null);

  const fieldKeys = new Set(type.fields.map((f) => f.key));
  const issuesFor = (key: string) => issues.filter((i) => i.field === key);
  const otherData = record ? Object.entries(record.data).filter(([k]) => !fieldKeys.has(k)) : [];

  const payload = (dropEmpty: boolean) =>
    Object.fromEntries(
      type.fields
        .map((f) => [f.key, isEmptyValue(values[f.key]) ? null : values[f.key]] as const)
        .filter(([, v]) => !dropEmpty || v !== null),
    );

  const invalidate = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: orpc.records.key() }),
      queryClient.invalidateQueries({ queryKey: orpc.types.key() }),
    ]);

  const save = useMutation({
    mutationFn: () =>
      record
        ? client.records.update({ id: record.id, data: payload(false) })
        : client.records.create({ typeId: type.id, data: payload(true) }),
    onMutate: () => setServerError(null),
    onSuccess: async (saved) => {
      setIssues(saved.issues);
      queryClient.setQueryData(orpc.records.get.queryKey({ input: { id: saved.id } }), saved);
      await invalidate();
      if (saved.valid) toast.success(record ? "Saved" : "Created");
      else
        toast.warning("Saved, but it needs fixing", {
          description: `${saved.issues.length} issue(s)`,
        });
      if (!record) {
        await (saved.valid
          ? navigate({ to: "/types/$typeId", params: { typeId: type.id } })
          : navigate({ to: "/records/$recordId", params: { recordId: saved.id } }));
      }
    },
    onError: (e) => setServerError(errorMessage(e)),
  });

  const remove = useMutation({
    mutationFn: () => client.records.delete({ id: record!.id }),
    onSuccess: async () => {
      toast.success("Deleted");
      await invalidate();
      await navigate({ to: "/types/$typeId", params: { typeId: type.id } });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const missingRequired = type.fields.filter((f) => f.required && isEmptyValue(values[f.key]));

  const renderField = (field: FieldDef) => {
    const id = `field-${field.id}`;
    const fieldIssues = issuesFor(field.key);
    const missing = field.required && isEmptyValue(values[field.key]);
    return (
      <div key={field.id} className="grid gap-1.5">
        <Label htmlFor={id}>
          {field.name}
          {field.required && <span className="text-destructive">*</span>}
        </Label>
        {field.description && <p className="text-muted-foreground text-xs">{field.description}</p>}
        <FieldWidget
          id={id}
          field={field}
          value={values[field.key]}
          invalid={fieldIssues.length > 0}
          refs={record?.relations[field.key]}
          onChange={(v) => setValues((prev) => ({ ...prev, [field.key]: v }))}
        />
        {fieldIssues.map((issue, i) => (
          <p key={i} className="text-destructive text-xs">
            {issue.message}
          </p>
        ))}
        {missing && fieldIssues.length === 0 && (
          <p className="text-xs text-amber-500">Required (you can still save)</p>
        )}
      </div>
    );
  };

  const visible = type.fields.filter((f) => !f.hidden);
  const hidden = type.fields.filter((f) => f.hidden);

  return (
    <form
      className="grid gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      {serverError && (
        <Alert variant="destructive">
          <AlertTitle>Not saved</AlertTitle>
          <AlertDescription>{serverError}</AlertDescription>
        </Alert>
      )}
      {issues.length > 0 && (
        <Alert variant="destructive">
          <AlertTitle>Needs fixing ({issues.length})</AlertTitle>
          <AlertDescription>
            <ul className="list-disc pl-4">
              {issues.map((i, n) => (
                <li key={n}>
                  {i.field && <code>{i.field}</code>} {i.message}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}

      {visible.map(renderField)}

      {hidden.length > 0 && (
        <Collapsible className="grid gap-4">
          <CollapsibleTrigger className="text-muted-foreground flex items-center gap-1 text-sm [&[data-panel-open]>svg]:rotate-90">
            <ChevronRight className="size-4 transition-transform" /> Hidden fields ({hidden.length})
          </CollapsibleTrigger>
          <CollapsibleContent className="grid gap-5">{hidden.map(renderField)}</CollapsibleContent>
        </Collapsible>
      )}

      {otherData.length > 0 && (
        <Collapsible className="grid gap-2">
          <CollapsibleTrigger className="text-muted-foreground flex items-center gap-1 text-sm [&[data-panel-open]>svg]:rotate-90">
            <ChevronRight className="size-4 transition-transform" /> Other data ({otherData.length})
          </CollapsibleTrigger>
          <CollapsibleContent>
            <pre className="bg-muted overflow-auto p-2 text-xs">
              {JSON.stringify(Object.fromEntries(otherData), null, 2)}
            </pre>
          </CollapsibleContent>
        </Collapsible>
      )}

      <div className="flex items-center gap-2">
        <Button type="submit" disabled={save.isPending}>
          {save.isPending ? "Saving…" : record ? "Save" : "Create"}
        </Button>
        {missingRequired.length > 0 && (
          <span className="text-xs text-amber-500">
            {missingRequired.length} required field(s) empty;{" "}
            {type.settings.strict
              ? "this type is strict, so saving will fail."
              : 'it will save as "needs fixing".'}
          </span>
        )}
        {record && (
          <span className="ml-auto">
            <DeleteButton
              title="Delete this record?"
              pending={remove.isPending}
              onConfirm={() => remove.mutate()}
            />
          </span>
        )}
      </div>
    </form>
  );
}
