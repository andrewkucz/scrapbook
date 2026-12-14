import type { OutdatedTrait, TraitChange, TraitDiff } from "@scrapbook/contract";
import { Alert, AlertDescription, AlertTitle } from "@scrapbook/ui/components/alert";
import { Badge } from "@scrapbook/ui/components/badge";
import { Button } from "@scrapbook/ui/components/button";
import { Checkbox } from "@scrapbook/ui/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@scrapbook/ui/components/dialog";
import { Label } from "@scrapbook/ui/components/label";
import { NativeSelect, NativeSelectOption } from "@scrapbook/ui/components/native-select";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { errorMessage, isConflict } from "@/lib/errors";
import {
  TRAIT_CHANGE_LABELS,
  TRAIT_PROP_LABELS,
  defaultSelected,
  propText,
} from "@/lib/trait-diffs";
import { client, orpc } from "@/utils/orpc";

/**
 * Review what pulling a trait's current fields into a type would change, pick the changes to
 * apply, and apply them (ADR 0025). Also attaches a trait to a type that doesn't have it yet.
 */
export function TraitDiffDialog({
  traitId,
  typeId,
  open,
  onOpenChange,
}: {
  traitId: string | null;
  typeId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  // Lives here, not in the form: the form remounts when the reloaded diff arrives.
  const [stale, setStale] = useState(false);
  const diff = useQuery({
    ...orpc.traits.diff.queryOptions({ input: { traitId: traitId ?? "", typeId } }),
    enabled: open && !!traitId,
    staleTime: 0,
    meta: { inlineError: true },
  });
  const title = diff.data
    ? diff.data.copiedVersion === null
      ? `Add ${diff.data.trait.name} to ${diff.data.type.name}`
      : `${diff.data.trait.name} updates for ${diff.data.type.name}`
    : "Trait changes";

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setStale(false);
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {diff.data && diff.data.copiedVersion !== null
              ? `This type has version ${diff.data.copiedVersion}; the trait is at version ${diff.data.trait.version}. `
              : ""}
            Pick the changes to apply. Changes you leave unchecked stop showing as updates, but you
            can review them again here at any time.
          </DialogDescription>
        </DialogHeader>
        {diff.isPending && open && <p className="text-muted-foreground text-sm">Loading…</p>}
        {diff.error && (
          <Alert variant="destructive">
            <AlertDescription>{errorMessage(diff.error)}</AlertDescription>
          </Alert>
        )}
        {diff.data && (
          <DiffForm
            // Fresh selection whenever the diff itself changes (e.g. after a 409 reload).
            key={`${diff.data.trait.version}:${diff.data.changes.map((c) => c.id).join(",")}`}
            diff={diff.data}
            reloading={diff.isFetching}
            stale={stale}
            onStale={() => {
              setStale(true);
              void diff.refetch();
            }}
            onApplied={() => {
              setStale(false);
              onOpenChange(false);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function DiffForm({
  diff,
  reloading,
  stale,
  onStale,
  onApplied,
}: {
  diff: TraitDiff;
  reloading: boolean;
  stale: boolean;
  onStale: () => void;
  onApplied: () => void;
}) {
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<string[]>(() => defaultSelected(diff.changes));

  const apply = useMutation({
    mutationFn: () =>
      client.traits.applyDiff({
        traitId: diff.trait.id,
        typeId: diff.type.id,
        version: diff.trait.version,
        changeIds: selected,
      }),
    onSuccess: async ({ type, jobId }) => {
      toast.success(`Updated ${type.name}`, {
        description: jobId
          ? "Records are being migrated in the background."
          : selected.length === 0
            ? "Marked as reviewed."
            : undefined,
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: orpc.types.key() }),
        queryClient.invalidateQueries({ queryKey: orpc.traits.key() }),
        queryClient.invalidateQueries({ queryKey: orpc.records.key() }),
      ]);
      onApplied();
    },
    onError: (e) => {
      if (isConflict(e)) onStale();
      else toast.error(errorMessage(e));
    },
  });

  const toggle = (id: string, on: boolean) =>
    setSelected((ids) => (on ? [...ids, id] : ids.filter((x) => x !== id)));

  return (
    <div className="grid gap-3">
      {stale && (
        <Alert>
          <RefreshCw />
          <AlertTitle>The trait changed</AlertTitle>
          <AlertDescription>
            Someone edited {diff.trait.name} while you were reviewing. The list below is the latest
            diff; check it and apply again.
          </AlertDescription>
        </Alert>
      )}
      {diff.changes.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          {diff.type.name} already matches {diff.trait.name}. Nothing to apply.
        </p>
      ) : (
        <ul className="divide-border grid divide-y border">
          {diff.changes.map((c) => (
            <ChangeRow
              key={c.id}
              change={c}
              checked={selected.includes(c.id)}
              onCheckedChange={(on) => toggle(c.id, on)}
            />
          ))}
        </ul>
      )}
      <DialogFooter>
        <Button
          onClick={() => apply.mutate()}
          disabled={apply.isPending || reloading || (diff.changes.length === 0 && stale)}
        >
          {apply.isPending
            ? "Applying…"
            : selected.length === 0
              ? "Mark as reviewed"
              : `Apply selected (${selected.length})`}
        </Button>
      </DialogFooter>
    </div>
  );
}

function ChangeRow({
  change: c,
  checked,
  onCheckedChange,
}: {
  change: TraitChange;
  checked: boolean;
  onCheckedChange: (on: boolean) => void;
}) {
  const id = `trait-change-${c.id}`;
  const field = c.after ?? c.before;
  return (
    <li className="grid gap-1.5 px-3 py-2 text-sm">
      <Label htmlFor={id} className="flex items-center gap-2 font-normal">
        <Checkbox
          id={id}
          checked={checked}
          onCheckedChange={(on) => onCheckedChange(on === true)}
        />
        <Badge variant={c.change === "remove" ? "destructive" : "outline"}>
          {TRAIT_CHANGE_LABELS[c.change]}
        </Badge>
        <span className="font-medium">{field?.name ?? c.fieldKey}</span>
        <code className="text-muted-foreground text-xs">{c.fieldKey}</code>
        {c.change === "add" && c.after && (
          <span className="text-muted-foreground text-xs">{propText(c.after, "kind")}</span>
        )}
      </Label>
      {(c.change === "update" || c.change === "adopt") && c.props.length > 0 && (
        <dl className="text-muted-foreground grid grid-cols-[6rem_1fr] gap-x-3 gap-y-0.5 pl-6 text-xs">
          {c.props.map((p) => (
            <div key={p} className="contents">
              <dt>{TRAIT_PROP_LABELS[p]}</dt>
              <dd className="break-words">
                <span className="line-through decoration-1">{propText(c.before, p)}</span>
                {" → "}
                <span className="text-foreground">{propText(c.after, p)}</span>
              </dd>
            </div>
          ))}
        </dl>
      )}
      {c.change === "adopt" && c.props.length === 0 && (
        <p className="text-muted-foreground pl-6 text-xs">
          Already matches; applying links it to the trait.
        </p>
      )}
      {c.change === "remove" && (
        <p className="text-muted-foreground pl-6 text-xs">
          The trait no longer has this field. Applying deletes it and its values from this type.
        </p>
      )}
      {c.warning && (
        <p className="text-destructive flex items-start gap-1 pl-6 text-xs">
          <TriangleAlert className="mt-px size-3.5 shrink-0" /> {c.warning}
        </p>
      )}
    </li>
  );
}

/** "Trait X has updates" for one type, each opening the review dialog. */
export function TraitUpdatesNotice({ typeId }: { typeId: string }) {
  const outdated = useQuery(orpc.traits.outdated.queryOptions());
  const [reviewing, setReviewing] = useState<string | null>(null);
  const rows = (outdated.data ?? []).filter((r) => r.typeId === typeId);
  if (rows.length === 0 && !reviewing) return null;
  return (
    <>
      {rows.map((r) => (
        <Alert key={r.traitId}>
          <RefreshCw />
          <AlertTitle>Trait {r.traitName} has updates</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>
              This type has version {r.copiedVersion}; the trait is at version {r.version}.
            </span>
            <Button size="sm" variant="outline" onClick={() => setReviewing(r.traitId)}>
              Review changes
            </Button>
          </AlertDescription>
        </Alert>
      ))}
      <TraitDiffDialog
        traitId={reviewing}
        typeId={typeId}
        open={!!reviewing}
        onOpenChange={(open) => !open && setReviewing(null)}
      />
    </>
  );
}

/** Pick a trait and review attaching it (or pulling its updates) into an existing type. */
export function AddTraitButton({ typeId }: { typeId: string }) {
  const traits = useQuery(orpc.traits.list.queryOptions());
  const [picking, setPicking] = useState(false);
  const [traitId, setTraitId] = useState("");
  const [reviewing, setReviewing] = useState<string | null>(null);

  return (
    <>
      <Button variant="outline" onClick={() => setPicking(true)}>
        Add trait…
      </Button>
      <Dialog open={picking} onOpenChange={setPicking}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Add a trait</DialogTitle>
            <DialogDescription>
              Pick a trait to review its fields against this type. Fields the type lacks are added;
              fields with the same key are linked to the trait.
            </DialogDescription>
          </DialogHeader>
          {traits.data?.length === 0 ? (
            <p className="text-muted-foreground text-sm">No traits yet.</p>
          ) : (
            <form
              className="grid gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (!traitId) return;
                setPicking(false);
                setReviewing(traitId);
              }}
            >
              <div className="grid gap-1">
                <Label htmlFor="add-trait">Trait</Label>
                <NativeSelect
                  id="add-trait"
                  className="w-full"
                  value={traitId}
                  onChange={(e) => setTraitId(e.target.value)}
                >
                  <NativeSelectOption value="">Pick a trait…</NativeSelectOption>
                  {traits.data?.map((t) => (
                    <NativeSelectOption key={t.id} value={t.id}>
                      {t.name} (v{t.version}, {t.fields.length} fields)
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </div>
              <DialogFooter>
                <Button type="submit" disabled={!traitId}>
                  Review fields
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
      <TraitDiffDialog
        traitId={reviewing}
        typeId={typeId}
        open={!!reviewing}
        onOpenChange={(open) => !open && setReviewing(null)}
      />
    </>
  );
}

/** For the traits list: which types are behind, each opening the review dialog. */
export function OutdatedTypesList({ rows }: { rows: OutdatedTrait[] }) {
  const [reviewing, setReviewing] = useState<OutdatedTrait | null>(null);
  return (
    <>
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <span className="text-muted-foreground">Review:</span>
        {rows.map((r) => (
          <Button
            key={r.typeId}
            size="xs"
            variant="outline"
            onClick={() => setReviewing(r)}
            title={`${r.typeName} has version ${r.copiedVersion}`}
          >
            {r.typeName} (v{r.copiedVersion})
          </Button>
        ))}
      </span>
      <TraitDiffDialog
        traitId={reviewing?.traitId ?? null}
        typeId={reviewing?.typeId ?? ""}
        open={!!reviewing}
        onOpenChange={(open) => !open && setReviewing(null)}
      />
    </>
  );
}
