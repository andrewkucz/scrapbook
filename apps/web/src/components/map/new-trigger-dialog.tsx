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
import { Switch } from "@scrapbook/ui/components/switch";
import { Textarea } from "@scrapbook/ui/components/textarea";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { CONDITION_PLACEHOLDER, TRIGGER_CONTEXT_FIELDS } from "@/lib/automation";
import { errorMessage } from "@/lib/errors";
import { client, orpc } from "@/utils/orpc";

import { suggestCondition, suggestTriggerName } from "./model";
import { useInvalidateMap } from "./use-map-actions";

/**
 * Drawn from a type to a destination: a new trigger with a prefilled name and condition
 * (the end of the type's status field, else every new record). The trigger page has the full
 * editor with a test panel.
 */
export function NewTriggerDialog({
  typeId,
  destinationId,
  typeName,
  destinationName,
  onClose,
}: {
  typeId: string;
  destinationId: string;
  typeName: string;
  destinationName: string;
  onClose: () => void;
}) {
  const type = useQuery(orpc.types.get.queryOptions({ input: { id: typeId } }));
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            Send {typeName} records to {destinationName}
          </DialogTitle>
          <DialogDescription>
            A trigger sends a record when its condition <strong>becomes</strong> true: when it's
            created that way, or when an edit turns it true.
          </DialogDescription>
        </DialogHeader>
        {type.isPending ? (
          <p className="text-muted-foreground text-sm">Loading the type…</p>
        ) : (
          <TriggerForm
            typeId={typeId}
            destinationId={destinationId}
            initialName={suggestTriggerName(typeName, destinationName)}
            initialCondition={suggestCondition(type.data?.fields ?? [])}
            onClose={onClose}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function TriggerForm({
  typeId,
  destinationId,
  initialName,
  initialCondition,
  onClose,
}: {
  typeId: string;
  destinationId: string;
  initialName: string;
  initialCondition: string;
  onClose: () => void;
}) {
  const invalidate = useInvalidateMap();
  const [name, setName] = useState(initialName);
  const [condition, setCondition] = useState(initialCondition);
  const [enabled, setEnabled] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const canSave = !!name.trim() && !!condition.trim() && !pending;

  const save = async () => {
    setPending(true);
    setError(null);
    try {
      await client.triggers.create({
        name: name.trim(),
        typeId,
        destinationId,
        condition: condition.trim(),
        enabled,
      });
      await invalidate();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setPending(false);
    }
  };

  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (canSave) void save();
      }}
    >
      {error && (
        <Alert variant="destructive">
          <AlertDescription className="whitespace-pre-line">{error}</AlertDescription>
        </Alert>
      )}
      <div className="grid gap-1">
        <Label htmlFor="map-trigger-name">Name</Label>
        <Input
          id="map-trigger-name"
          value={name}
          maxLength={200}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <div className="grid gap-1">
        <Label htmlFor="map-trigger-condition">Condition</Label>
        <Textarea
          id="map-trigger-condition"
          className="h-20 font-mono text-xs"
          spellCheck={false}
          value={condition}
          placeholder={CONDITION_PLACEHOLDER}
          onChange={(e) => setCondition(e.target.value)}
        />
        <p className="text-muted-foreground text-xs">
          JSONata. <code>true</code> sends every new record.
        </p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
          {TRIGGER_CONTEXT_FIELDS.map((f) => (
            <div key={f.key} className="contents">
              <dt>
                <code>{f.key}</code>
              </dt>
              <dd className="text-muted-foreground">{f.help}</dd>
            </div>
          ))}
        </dl>
      </div>
      <Label className="flex items-center gap-2 text-sm font-normal">
        <Switch checked={enabled} onCheckedChange={setEnabled} />
        Enabled
      </Label>
      <DialogFooter className="items-center sm:justify-between">
        <Link
          to="/triggers/new"
          search={{ typeId }}
          className="text-muted-foreground text-xs underline"
        >
          Open the full editor (with a test panel)
        </Link>
        <div className="flex gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!canSave}>
            Add trigger
          </Button>
        </div>
      </DialogFooter>
    </form>
  );
}
