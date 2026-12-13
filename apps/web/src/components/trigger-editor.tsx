import type { Destination, Trigger } from "@scrapbook/contract";
import { Alert, AlertDescription, AlertTitle } from "@scrapbook/ui/components/alert";
import { Badge } from "@scrapbook/ui/components/badge";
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
import {
  NativeSelect,
  NativeSelectOptGroup,
  NativeSelectOption,
} from "@scrapbook/ui/components/native-select";
import { Switch } from "@scrapbook/ui/components/switch";
import { Textarea } from "@scrapbook/ui/components/textarea";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Check, CircleSlash } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { CONDITION_PLACEHOLDER, TRIGGER_CONTEXT_FIELDS } from "@/lib/automation";
import { errorMessage } from "@/lib/errors";
import { truncate } from "@/lib/inbox";
import { useDebounced } from "@/lib/use-debounced";
import { client, orpc } from "@/utils/orpc";

import { JsonBlock } from "./json-block";

/** Destinations offered for the type (or for every type) first; others still work. */
function splitDestinations(destinations: Destination[], typeId: string) {
  const offered = destinations.filter((d) => d.typeId === null || d.typeId === typeId);
  const other = destinations.filter((d) => d.typeId !== null && d.typeId !== typeId);
  return { offered, other };
}

/**
 * Create (no `trigger`) or edit a trigger: a type, a JSONata condition over
 * `{record, previous, workspace}` and the destination to send to when it becomes true.
 * A test panel evaluates the condition against a record of the type.
 */
export function TriggerEditor({
  trigger,
  initialTypeId,
}: {
  trigger?: Trigger;
  initialTypeId?: string;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const types = useQuery(orpc.types.list.queryOptions());
  const destinations = useQuery(orpc.destinations.list.queryOptions({ input: {} }));

  const [name, setName] = useState(trigger?.name ?? "");
  const [typeId, setTypeId] = useState(trigger?.typeId ?? initialTypeId ?? "");
  const [destinationId, setDestinationId] = useState(trigger?.destinationId ?? "");
  const [condition, setCondition] = useState(trigger?.condition ?? "");
  const [enabled, setEnabled] = useState(trigger?.enabled ?? true);
  const [error, setError] = useState<string | null>(null);

  const { offered, other } = splitDestinations(destinations.data ?? [], typeId);
  const destination = destinations.data?.find((d) => d.id === destinationId);

  const save = useMutation({
    mutationFn: () => {
      const input = {
        name: name.trim(),
        typeId,
        destinationId,
        condition: condition.trim(),
        enabled,
      };
      return trigger
        ? client.triggers.update({ id: trigger.id, ...input })
        : client.triggers.create(input);
    },
    onMutate: () => setError(null),
    onSuccess: async (saved) => {
      await queryClient.invalidateQueries({ queryKey: orpc.triggers.key() });
      toast.success(trigger ? "Trigger saved" : `Added ${saved.name}`);
      await navigate({ to: "/triggers" });
    },
    onError: (e) => setError(errorMessage(e)),
  });

  const canSave =
    !!name.trim() && !!typeId && !!destinationId && !!condition.trim() && !save.isPending;

  return (
    <form
      className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]"
      onSubmit={(e) => {
        e.preventDefault();
        if (canSave) save.mutate();
      }}
    >
      <div className="grid content-start gap-4">
        {error && (
          <Alert variant="destructive">
            <AlertTitle>Not saved</AlertTitle>
            <AlertDescription className="whitespace-pre-line">{error}</AlertDescription>
          </Alert>
        )}
        <div className="grid gap-1">
          <Label htmlFor="trigger-name">Name</Label>
          <Input
            id="trigger-name"
            value={name}
            maxLength={200}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Finished → n8n"
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid content-start gap-1">
            <Label htmlFor="trigger-type">Records of type</Label>
            <NativeSelect
              id="trigger-type"
              className="w-full"
              value={typeId}
              onChange={(e) => setTypeId(e.target.value)}
            >
              <NativeSelectOption value="">Pick a type…</NativeSelectOption>
              {types.data?.map((t) => (
                <NativeSelectOption key={t.id} value={t.id}>
                  {t.icon ? `${t.icon} ` : ""}
                  {t.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
          <div className="grid content-start gap-1">
            <Label htmlFor="trigger-destination">Send to</Label>
            <NativeSelect
              id="trigger-destination"
              className="w-full"
              value={destinationId}
              onChange={(e) => setDestinationId(e.target.value)}
            >
              <NativeSelectOption value="">Pick a destination…</NativeSelectOption>
              {offered.map((d) => (
                <NativeSelectOption key={d.id} value={d.id}>
                  {d.name}
                  {d.action ? "" : " (action missing)"}
                </NativeSelectOption>
              ))}
              {other.length > 0 && (
                <NativeSelectOptGroup label="Offered on other types">
                  {other.map((d) => (
                    <NativeSelectOption key={d.id} value={d.id}>
                      {d.name}
                    </NativeSelectOption>
                  ))}
                </NativeSelectOptGroup>
              )}
            </NativeSelect>
            <p className="text-muted-foreground text-xs">
              {destinations.data?.length === 0 ? (
                <>
                  No destinations yet. <Link to="/destinations/new">Add one</Link> first.
                </>
              ) : destination ? (
                <>
                  {destination.action?.title ?? "Its action is missing"}
                  {destination.accountLabel ? ` · ${destination.accountLabel}` : ""} ·{" "}
                  <Link
                    to="/destinations/$destinationId"
                    params={{ destinationId: destination.id }}
                  >
                    open
                  </Link>
                </>
              ) : (
                "The record goes through the destination's mapping."
              )}
            </p>
          </div>
        </div>

        <Label className="flex items-center gap-2 text-sm font-normal">
          <Switch checked={enabled} onCheckedChange={setEnabled} />
          Enabled
          <span className="text-muted-foreground text-xs">
            · sends skip the destination's approval setting
          </span>
        </Label>

        <ConditionField condition={condition} onChange={setCondition} />

        <div className="flex justify-end gap-2">
          <Link to="/triggers" className="text-muted-foreground self-center text-sm">
            Cancel
          </Link>
          <Button type="submit" disabled={!canSave}>
            {trigger ? "Save" : "Add trigger"}
          </Button>
        </div>
      </div>

      <div className="lg:sticky lg:top-4 lg:self-start">
        <TriggerTestPanel key={typeId} typeId={typeId} condition={condition} />
      </div>
    </form>
  );
}

function ConditionField({
  condition,
  onChange,
}: {
  condition: string;
  onChange: (c: string) => void;
}) {
  return (
    <div className="grid gap-1">
      <Label htmlFor="trigger-condition">Condition</Label>
      <Textarea
        id="trigger-condition"
        className="h-28 font-mono text-xs"
        spellCheck={false}
        value={condition}
        onChange={(e) => onChange(e.target.value)}
        placeholder={CONDITION_PLACEHOLDER}
      />
      <p className="text-muted-foreground text-xs">
        A{" "}
        <a href="https://docs.jsonata.org/" target="_blank" rel="noreferrer" className="underline">
          JSONata
        </a>{" "}
        expression. The trigger fires when it <strong>becomes</strong> true: when a record is
        created with it true, or when an edit turns it from false to true. Edits that keep it true
        don't send again; turning it false and true again does. Use <code>true</code> to send every
        new record.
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
  );
}

type TestResult =
  | { ok: true; result: Awaited<ReturnType<typeof client.triggers.test>> }
  | { ok: false; error: string };

/**
 * Evaluates the condition (debounced) against a record of the type as it is now, as if it had
 * just been created (`previous` is null). Nothing is sent.
 */
function TriggerTestPanel({ typeId, condition }: { typeId: string; condition: string }) {
  const [q, setQ] = useState("");
  const search = useDebounced(q.trim(), 250);
  const records = useQuery({
    ...orpc.records.list.queryOptions({
      input: {
        typeId: typeId || undefined,
        search: search || undefined,
        sort: "_updatedAt",
        dir: "desc",
        limit: 25,
        offset: 0,
      },
    }),
    enabled: !!typeId,
    placeholderData: keepPreviousData,
  });
  const [pickedId, setPickedId] = useState<string | null>(null);
  const items = records.data?.items ?? [];
  const recordId =
    pickedId && items.some((r) => r.id === pickedId) ? pickedId : (items[0]?.id ?? "");

  const key = useDebounced(JSON.stringify({ condition: condition.trim(), recordId }), 400);
  const input = JSON.parse(key) as { condition: string; recordId: string };
  const ready = !!input.condition && !!input.recordId && !!recordId;

  const test = useQuery({
    queryKey: ["triggers", "test", key],
    queryFn: async (): Promise<TestResult> => {
      try {
        return { ok: true, result: await client.triggers.test(input) };
      } catch (e) {
        return { ok: false, error: errorMessage(e) };
      }
    },
    enabled: ready,
    placeholderData: keepPreviousData,
    staleTime: 0,
  });
  const data = ready ? test.data : undefined;

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          Test against a record
          {test.isFetching && <span className="text-muted-foreground text-xs">updating…</span>}
        </CardTitle>
        <CardDescription>
          Runs the condition on a record as it is now, as if it had just been created (
          <code>previous</code> is null). Nothing is sent.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        {!typeId ? (
          <p className="text-muted-foreground text-sm">Pick a type first.</p>
        ) : (
          <div className="grid gap-2">
            <Input
              aria-label="Search records"
              placeholder="Search records of this type…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            {records.isSuccess && items.length === 0 ? (
              <p className="text-muted-foreground text-sm">
                {search ? "No records found." : "No records of this type yet."}
              </p>
            ) : (
              <NativeSelect
                aria-label="Record to test"
                className="w-full"
                value={recordId}
                onChange={(e) => setPickedId(e.target.value)}
              >
                {items.map((r) => (
                  <NativeSelectOption key={r.id} value={r.id}>
                    {truncate(r.title ?? "Untitled", 70)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
          </div>
        )}

        {typeId && !condition.trim() && (
          <p className="text-muted-foreground text-sm">Write a condition to test it.</p>
        )}
        {data && !data.ok && (
          <Alert variant="destructive">
            <AlertTitle>Test failed</AlertTitle>
            <AlertDescription>{data.error}</AlertDescription>
          </Alert>
        )}
        {data?.ok && (
          <>
            <div className="flex items-center gap-2 text-sm">
              {data.result.error ? (
                <span className="grid gap-1">
                  <Badge variant="destructive">error</Badge>
                  <span className="text-destructive font-mono text-xs break-words">
                    {data.result.error}
                  </span>
                </span>
              ) : data.result.matched ? (
                <>
                  <Badge>
                    <Check /> matches
                  </Badge>
                  <span className="text-muted-foreground text-xs">
                    Creating this record would send it.
                  </span>
                </>
              ) : (
                <>
                  <Badge variant="secondary">
                    <CircleSlash /> doesn't match
                  </Badge>
                  <span className="text-muted-foreground text-xs">
                    It would send once an edit makes this true.
                  </span>
                </>
              )}
            </div>
            <div className="grid gap-1">
              <span className="text-xs font-medium">Context</span>
              <JsonBlock value={data.result.context} className="max-h-96" />
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
