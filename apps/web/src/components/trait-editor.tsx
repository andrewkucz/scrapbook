import type { Trait } from "@scrapbook/contract";
import { Button } from "@scrapbook/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@scrapbook/ui/components/card";
import { Input } from "@scrapbook/ui/components/input";
import { Label } from "@scrapbook/ui/components/label";
import { type FieldDef, KEY_PATTERN, toKey } from "@scrapbook/fields/defs";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "@/lib/errors";
import { client, orpc } from "@/utils/orpc";

import { DeleteButton } from "./confirm-dialog";
import { FieldListEditor, fieldProblems } from "./field-list-editor";

/** Create (no `trait`) or edit a trait. Editing makes a new version; types keep their copy. */
export function TraitEditor({ trait }: { trait?: Trait }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [name, setName] = useState(trait?.name ?? "");
  const [key, setKey] = useState("");
  const [keyTouched, setKeyTouched] = useState(false);
  const [description, setDescription] = useState(trait?.description ?? "");
  const [fields, setFields] = useState<FieldDef[]>(trait?.fields ?? []);

  const effectiveKey = trait ? trait.key : keyTouched ? key : toKey(name, "trait");
  const keyInvalid = !trait && !KEY_PATTERN.test(effectiveKey);
  const problems = Object.values(fieldProblems(fields));
  const canSave = name.trim() && !keyInvalid && problems.length === 0;

  const done = async (saved: Trait, verb: string) => {
    toast.success(`${verb} ${saved.name} (v${saved.version})`);
    await queryClient.invalidateQueries({ queryKey: orpc.traits.key() });
    await navigate({ to: "/traits" });
  };
  const save = useMutation({
    mutationFn: () => {
      const input = { name: name.trim(), description: description.trim() || null, fields };
      return trait
        ? client.traits.update({ id: trait.id, ...input })
        : client.traits.create({ ...input, key: effectiveKey });
    },
    onSuccess: (saved) => done(saved, trait ? "Saved" : "Created"),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: () => client.traits.delete({ id: trait!.id }),
    onSuccess: async () => {
      toast.success(`Deleted ${trait!.name}`);
      await queryClient.invalidateQueries({ queryKey: orpc.traits.key() });
      await navigate({ to: "/traits" });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <div className="mx-auto grid w-full max-w-3xl gap-4 p-4">
      <h1 className="text-2xl font-semibold">{trait ? `Edit ${trait.name}` : "New trait"}</h1>
      <Card>
        <CardHeader>
          <CardTitle>Basics</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3">
          <div className="grid gap-3 sm:grid-cols-[1fr_14rem]">
            <div className="grid gap-1">
              <Label htmlFor="trait-name">Name</Label>
              <Input id="trait-name" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="trait-key">Key</Label>
              <Input
                id="trait-key"
                className="font-mono"
                value={effectiveKey}
                disabled={!!trait}
                aria-invalid={keyInvalid || undefined}
                onChange={(e) => {
                  setKeyTouched(true);
                  setKey(e.target.value);
                }}
              />
            </div>
          </div>
          <div className="grid gap-1">
            <Label htmlFor="trait-desc">Description</Label>
            <Input
              id="trait-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
          {trait && (
            <p className="text-muted-foreground text-xs">
              Version {trait.version}. Saving creates version {trait.version + 1}; types that
              already copied this trait keep their copy.
            </p>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Fields</CardTitle>
        </CardHeader>
        <CardContent>
          <FieldListEditor fields={fields} onChange={setFields} allowRelation={false} />
        </CardContent>
      </Card>
      <div className="flex items-center gap-2">
        <Button onClick={() => save.mutate()} disabled={!canSave || save.isPending}>
          {save.isPending ? "Saving…" : trait ? "Save trait" : "Create trait"}
        </Button>
        {trait && (
          <span className="ml-auto">
            <DeleteButton
              title={`Delete ${trait.name}?`}
              pending={remove.isPending}
              onConfirm={() => remove.mutate()}
            >
              Types that copied its fields keep them.
            </DeleteButton>
          </span>
        )}
      </div>
    </div>
  );
}
