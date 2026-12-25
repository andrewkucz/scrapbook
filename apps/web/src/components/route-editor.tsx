import type { Route } from "@scrapbook/contract";
import { Alert, AlertDescription, AlertTitle } from "@scrapbook/ui/components/alert";
import { Button } from "@scrapbook/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@scrapbook/ui/components/card";
import { Input } from "@scrapbook/ui/components/input";
import { Label } from "@scrapbook/ui/components/label";
import { NativeSelect, NativeSelectOption } from "@scrapbook/ui/components/native-select";
import { Textarea } from "@scrapbook/ui/components/textarea";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Sparkles } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "@/lib/errors";
import {
  buildRouteTree,
  flattenRouteTree,
  parseExamples,
  parseThreshold,
  routeSubtreeIds,
} from "@/lib/inbox";
import { client, orpc } from "@/utils/orpc";

/**
 * Create (no `route`) or edit a route: its label and description (what the classifier reads),
 * where it sits in the tree, and its target: a type to create a record of and/or a destination.
 */
export function RouteEditor({
  route,
  initialParentId,
}: {
  route?: Route;
  initialParentId?: string;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const routes = useQuery(orpc.routes.list.queryOptions());
  const types = useQuery(orpc.types.list.queryOptions());
  const destinations = useQuery(orpc.destinations.list.queryOptions({ input: {} }));

  const [label, setLabel] = useState(route?.label ?? "");
  const [description, setDescription] = useState(route?.description ?? "");
  const [examples, setExamples] = useState((route?.examples ?? []).join("\n"));
  const [parentId, setParentId] = useState(route?.parentId ?? initialParentId ?? "");
  const [position, setPosition] = useState(String(route?.position ?? ""));
  const [typeId, setTypeId] = useState(route?.typeId ?? "");
  const [destinationId, setDestinationId] = useState(route?.destinationId ?? "");
  const [recordMap, setRecordMap] = useState(route?.recordMap ?? "");
  const [threshold, setThreshold] = useState(
    route?.autoApplyThreshold === null || route?.autoApplyThreshold === undefined
      ? ""
      : String(route.autoApplyThreshold),
  );
  const [error, setError] = useState<string | null>(null);

  // A route can't move under itself or its own children.
  const excluded = route ? routeSubtreeIds(routes.data ?? [], route.id) : new Set<string>();
  const parentOptions = flattenRouteTree(buildRouteTree(routes.data ?? [])).filter(
    (n) => !excluded.has(n.route.id),
  );
  const isGroup = !!route?.isGroup;
  const thresholdValue = parseThreshold(threshold);
  const positionValue = position.trim() === "" ? undefined : Number(position);
  const positionOk = positionValue === undefined || Number.isInteger(positionValue);

  const suggest = useMutation({
    mutationFn: () => client.routes.suggestRecordMap({ typeId }),
    onSuccess: (r) => setRecordMap(r.mapping),
    onError: (e) => toast.error(errorMessage(e)),
  });

  const save = useMutation({
    mutationFn: () => {
      const input = {
        label: label.trim(),
        description: description.trim() || null,
        examples: parseExamples(examples),
        parentId: parentId || null,
        typeId: typeId || null,
        destinationId: destinationId || null,
        recordMap: recordMap.trim() || null,
        autoApplyThreshold: thresholdValue ?? null,
        position: positionValue,
      };
      return route ? client.routes.update({ id: route.id, ...input }) : client.routes.create(input);
    },
    onMutate: () => setError(null),
    onSuccess: async (saved) => {
      await queryClient.invalidateQueries({ queryKey: orpc.routes.key() });
      toast.success(route ? "Category saved" : `Added ${saved.label}`);
      await navigate({ to: "/routes" });
    },
    onError: (e) => setError(errorMessage(e)),
  });

  const canSave = !!label.trim() && thresholdValue !== undefined && positionOk && !save.isPending;

  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (canSave) save.mutate();
      }}
    >
      {error && (
        <Alert variant="destructive">
          <AlertTitle>Not saved</AlertTitle>
          <AlertDescription className="whitespace-pre-line">{error}</AlertDescription>
        </Alert>
      )}

      <div className="grid gap-3 sm:grid-cols-[1fr_14rem]">
        <div className="grid gap-1">
          <Label htmlFor="route-label">Label</Label>
          <Input
            id="route-label"
            value={label}
            maxLength={100}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="e.g. Article"
          />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="route-parent">Parent</Label>
          <NativeSelect
            id="route-parent"
            className="w-full"
            value={parentId}
            onChange={(e) => setParentId(e.target.value)}
          >
            <NativeSelectOption value="">None (top level)</NativeSelectOption>
            {parentOptions.map(({ route: r, depth }) => (
              <NativeSelectOption key={r.id} value={r.id}>
                {"  ".repeat(depth)}
                {r.path.join(" › ")}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      </div>

      <div className="grid gap-1">
        <Label htmlFor="route-description">Description</Label>
        <Textarea
          id="route-description"
          className="min-h-12"
          value={description}
          maxLength={1000}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="One line on what belongs here. The classifier reads it."
        />
      </div>

      <div className="grid gap-1">
        <Label htmlFor="route-examples">Examples</Label>
        <Textarea
          id="route-examples"
          className="min-h-16 font-mono"
          spellCheck={false}
          value={examples}
          onChange={(e) => setExamples(e.target.value)}
          placeholder={"https://example.com/some/page\nA phrase that belongs here"}
        />
        <p className="text-muted-foreground text-xs">
          One per line (up to 20): URLs or phrases that belong here, shown to the classifier.
        </p>
      </div>

      <Card size="sm">
        <CardHeader>
          <CardTitle>Target</CardTitle>
          <CardDescription>
            What filing an item here does. A <strong>type</strong> creates a record of it. A{" "}
            <strong>destination</strong> sends: the new record if one was created, else the URL.
            With neither, an untyped record with the URL and title is saved.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          {isGroup && (
            <p className="text-muted-foreground text-xs">
              This category is a group. Items are always filed under one of its leaves, so a group's
              target isn't used.
            </p>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid content-start gap-1">
              <Label htmlFor="route-type">Create a record of type</Label>
              <NativeSelect
                id="route-type"
                className="w-full"
                value={typeId}
                onChange={(e) => setTypeId(e.target.value)}
              >
                <NativeSelectOption value="">No type</NativeSelectOption>
                {types.data?.map((t) => (
                  <NativeSelectOption key={t.id} value={t.id}>
                    {t.icon ? `${t.icon} ` : ""}
                    {t.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
            <div className="grid content-start gap-1">
              <Label htmlFor="route-destination">Send to destination</Label>
              <NativeSelect
                id="route-destination"
                className="w-full"
                value={destinationId}
                onChange={(e) => setDestinationId(e.target.value)}
              >
                <NativeSelectOption value="">No destination</NativeSelectOption>
                {destinations.data?.map((d) => (
                  <NativeSelectOption key={d.id} value={d.id}>
                    {d.name}
                    {d.requireApproval ? " (needs approval)" : ""}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              {destinations.data?.length === 0 && (
                <p className="text-muted-foreground text-xs">
                  No destinations yet. <Link to="/destinations/new">Add one</Link>.
                </p>
              )}
            </div>
          </div>
          {destinationId &&
            destinations.data?.find((d) => d.id === destinationId)?.requireApproval && (
              <p className="text-muted-foreground text-xs">
                This destination requires approval: when the category is chosen automatically, the
                item waits in triage with an Approve button.
              </p>
            )}

          <div className="grid gap-1">
            <div className="flex items-end justify-between gap-2">
              <Label htmlFor="route-record-map">Record mapping</Label>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={!typeId || suggest.isPending}
                onClick={() => suggest.mutate()}
              >
                <Sparkles /> Suggest
              </Button>
            </div>
            <Textarea
              id="route-record-map"
              className="h-36 font-mono text-xs"
              spellCheck={false}
              value={recordMap}
              onChange={(e) => setRecordMap(e.target.value)}
              placeholder="Empty: automatic (title, URL and image fields from the signals)"
            />
            <p className="text-muted-foreground text-xs">
              JSONata over <code>{"{url, signals, item}"}</code> that returns the new record's data
              by field key. Empty fills title, URL and image fields automatically. Suggest writes
              the automatic mapping for the type as a starting point.
            </p>
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid content-start gap-1">
          <Label htmlFor="route-threshold">Auto-apply threshold</Label>
          <Input
            id="route-threshold"
            inputMode="decimal"
            value={threshold}
            onChange={(e) => setThreshold(e.target.value)}
            placeholder="Workspace default"
            aria-invalid={thresholdValue === undefined || undefined}
          />
          <p className="text-muted-foreground text-xs">
            0–1. AI picks of this category at or above it apply without triage. Empty uses the{" "}
            <Link to="/settings/workspace">workspace's</Link>.
          </p>
        </div>
        <div className="grid content-start gap-1">
          <Label htmlFor="route-position">Position</Label>
          <Input
            id="route-position"
            inputMode="numeric"
            value={position}
            onChange={(e) => setPosition(e.target.value)}
            placeholder="Last"
            aria-invalid={!positionOk || undefined}
          />
          <p className="text-muted-foreground text-xs">Order among its siblings, lowest first.</p>
        </div>
      </div>

      <div className="flex justify-end gap-2">
        <Link to="/routes" className="text-muted-foreground self-center text-sm">
          Cancel
        </Link>
        <Button type="submit" disabled={!canSave}>
          {route ? "Save" : "Add category"}
        </Button>
      </div>
    </form>
  );
}
