import type { Route, Rule, RuleOutcome } from "@scrapbook/contract";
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
import { Checkbox } from "@scrapbook/ui/components/checkbox";
import { Input } from "@scrapbook/ui/components/input";
import { Label } from "@scrapbook/ui/components/label";
import { NativeSelect, NativeSelectOption } from "@scrapbook/ui/components/native-select";
import { Switch } from "@scrapbook/ui/components/switch";
import { Textarea } from "@scrapbook/ui/components/textarea";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Check, CircleSlash, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "@/lib/errors";
import {
  CONDITION_HELPERS,
  addClause,
  buildRouteTree,
  flattenRouteTree,
  helperValueFrom,
  itemTitle,
  leafRoutes,
  routePathLabel,
  truncate,
} from "@/lib/inbox";
import { isHttpUrl } from "@/lib/integrations";
import { useDebounced } from "@/lib/use-debounced";
import { client, orpc } from "@/utils/orpc";

import { JsonBlock } from "./json-block";

type TestContext = Awaited<ReturnType<typeof client.rules.test>>["context"];

/**
 * Create (no `rule`) or edit a rule: a JSONata condition over the item's context, and an outcome
 * that either routes or narrows the candidates. Rules always auto-apply, lowest priority first.
 * A test panel evaluates the condition against a URL or a recent inbox item as you type.
 */
export function RuleEditor({ rule }: { rule?: Rule }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const routes = useQuery(orpc.routes.list.queryOptions());
  const allRoutes = routes.data ?? [];

  const [name, setName] = useState(rule?.name ?? "");
  const [priority, setPriority] = useState(rule ? String(rule.priority) : "");
  const [enabled, setEnabled] = useState(rule?.enabled ?? true);
  const [condition, setCondition] = useState(rule?.condition ?? "");
  const [kind, setKind] = useState<RuleOutcome["kind"]>(rule?.outcome.kind ?? "route");
  const [routeId, setRouteId] = useState(
    rule?.outcome.kind === "route" ? rule.outcome.routeId : "",
  );
  const [narrowIds, setNarrowIds] = useState<string[]>(
    rule?.outcome.kind === "narrow" ? rule.outcome.routeIds : [],
  );
  const [error, setError] = useState<string | null>(null);
  const [context, setContext] = useState<TestContext | null>(null);

  const priorityValue = priority.trim() === "" ? undefined : Number(priority);
  const priorityOk = priorityValue === undefined || Number.isInteger(priorityValue);
  const outcome: RuleOutcome | null =
    kind === "route"
      ? routeId
        ? { kind: "route", routeId }
        : null
      : narrowIds.length > 0
        ? { kind: "narrow", routeIds: narrowIds }
        : null;

  const save = useMutation({
    mutationFn: () => {
      const input = {
        name: name.trim(),
        priority: priorityValue,
        condition: condition.trim(),
        outcome: outcome!,
        enabled,
      };
      return rule ? client.rules.update({ id: rule.id, ...input }) : client.rules.create(input);
    },
    onMutate: () => setError(null),
    onSuccess: async (saved) => {
      await queryClient.invalidateQueries({ queryKey: orpc.rules.key() });
      toast.success(rule ? "Rule saved" : `Added ${saved.name}`);
      await navigate({ to: "/rules" });
    },
    onError: (e) => setError(errorMessage(e)),
  });

  const canSave = !!name.trim() && !!condition.trim() && !!outcome && priorityOk && !save.isPending;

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
        <div className="grid gap-3 sm:grid-cols-[1fr_7rem]">
          <div className="grid gap-1">
            <Label htmlFor="rule-name">Name</Label>
            <Input
              id="rule-name"
              value={name}
              maxLength={200}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. example.com is an article"
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="rule-priority">Priority</Label>
            <Input
              id="rule-priority"
              inputMode="numeric"
              value={priority}
              onChange={(e) => setPriority(e.target.value)}
              placeholder="Last"
              aria-invalid={!priorityOk || undefined}
            />
          </div>
        </div>
        <Label className="flex items-center gap-2 text-sm font-normal">
          <Switch checked={enabled} onCheckedChange={setEnabled} />
          Enabled
          <span className="text-muted-foreground text-xs">
            · lower priority runs first; rules always auto-apply
          </span>
        </Label>

        <ConditionField condition={condition} onChange={setCondition} context={context} />

        <OutcomeField
          routes={allRoutes}
          kind={kind}
          onKind={setKind}
          routeId={routeId}
          onRouteId={setRouteId}
          narrowIds={narrowIds}
          onNarrowIds={setNarrowIds}
        />

        <div className="flex justify-end gap-2">
          <Link to="/rules" className="text-muted-foreground self-center text-sm">
            Cancel
          </Link>
          <Button type="submit" disabled={!canSave}>
            {rule ? "Save" : "Add rule"}
          </Button>
        </div>
      </div>

      <div className="lg:sticky lg:top-4 lg:self-start">
        <RuleTestPanel condition={condition} routes={allRoutes} onContext={setContext} />
      </div>
    </form>
  );
}

function ConditionField({
  condition,
  onChange,
  context,
}: {
  condition: string;
  onChange: (c: string) => void;
  context: TestContext | null;
}) {
  const [helperId, setHelperId] = useState(CONDITION_HELPERS[0]!.id);
  const [value, setValue] = useState("");
  const helper = CONDITION_HELPERS.find((h) => h.id === helperId) ?? CONDITION_HELPERS[0]!;
  // The tested item's value is the default: "host is" picks up the tested host.
  const fromContext = helperValueFrom(helper, context);
  const insertValue = value.trim() || fromContext;

  return (
    <div className="grid gap-1">
      <Label htmlFor="rule-condition">Condition</Label>
      <Textarea
        id="rule-condition"
        className="h-28 font-mono text-xs"
        spellCheck={false}
        value={condition}
        onChange={(e) => onChange(e.target.value)}
        placeholder={'host = "example.com"'}
      />
      <div className="flex flex-wrap items-center gap-2">
        <NativeSelect
          aria-label="Condition helper"
          size="sm"
          value={helperId}
          onChange={(e) => {
            setHelperId(e.target.value);
            setValue("");
          }}
        >
          {CONDITION_HELPERS.map((h) => (
            <NativeSelectOption key={h.id} value={h.id}>
              {h.label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <Input
          aria-label="Helper value"
          className="h-7 w-44"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={fromContext || helper.placeholder}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              if (insertValue) {
                onChange(addClause(condition, helper.build(insertValue)));
                setValue("");
              }
            }
          }}
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!insertValue}
          onClick={() => {
            onChange(addClause(condition, helper.build(insertValue)));
            setValue("");
          }}
        >
          <Plus /> Insert
        </Button>
      </div>
      <p className="text-muted-foreground text-xs">
        A{" "}
        <a href="https://docs.jsonata.org/" target="_blank" rel="noreferrer" className="underline">
          JSONata
        </a>{" "}
        expression over the item's context (see the test panel); the rule matches when it's truthy.
        Insert adds a clause with <code>and</code>. Combine with <code>or</code>, <code>not()</code>
        , <code>$contains(text, /regex/i)</code>.
      </p>
    </div>
  );
}

function OutcomeField({
  routes,
  kind,
  onKind,
  routeId,
  onRouteId,
  narrowIds,
  onNarrowIds,
}: {
  routes: Route[];
  kind: RuleOutcome["kind"];
  onKind: (k: RuleOutcome["kind"]) => void;
  routeId: string;
  onRouteId: (id: string) => void;
  narrowIds: string[];
  onNarrowIds: (ids: string[]) => void;
}) {
  const leaves = leafRoutes(routes);
  const tree = flattenRouteTree(buildRouteTree(routes));
  const missing = kind === "route" && routeId && !leaves.some((r) => r.id === routeId);
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>Outcome</CardTitle>
        <CardDescription>
          <strong>File as</strong> picks one category and stops. <strong>Narrow to</strong> keeps
          only these candidates (a group means all its leaves); later rules, then the AI or you,
          choose among them.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        <div className="flex gap-1" role="radiogroup" aria-label="Outcome">
          {(["route", "narrow"] as const).map((k) => (
            <Button
              key={k}
              type="button"
              size="sm"
              role="radio"
              aria-checked={kind === k}
              variant={kind === k ? "default" : "outline"}
              onClick={() => onKind(k)}
            >
              {k === "route" ? "File as" : "Narrow to"}
            </Button>
          ))}
        </div>
        {routes.length === 0 ? (
          <p className="text-muted-foreground text-xs">
            No categories yet. <Link to="/routes">Add categories</Link> first.
          </p>
        ) : kind === "route" ? (
          <NativeSelect
            aria-label="Category"
            className="w-full"
            value={routeId}
            onChange={(e) => onRouteId(e.target.value)}
          >
            <NativeSelectOption value="">Pick a category…</NativeSelectOption>
            {missing && (
              <NativeSelectOption value={routeId}>(not a leaf category)</NativeSelectOption>
            )}
            {leaves.map((r) => (
              <NativeSelectOption key={r.id} value={r.id}>
                {routePathLabel(r)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        ) : (
          <ul className="grid max-h-64 gap-1 overflow-auto">
            {tree.map(({ route, depth }) => (
              <li key={route.id} style={{ paddingLeft: `${depth * 1.25}rem` }}>
                <Label className="flex items-center gap-2 text-sm font-normal">
                  <Checkbox
                    checked={narrowIds.includes(route.id)}
                    onCheckedChange={(v) =>
                      onNarrowIds(
                        v === true
                          ? [...narrowIds, route.id]
                          : narrowIds.filter((id) => id !== route.id),
                      )
                    }
                  />
                  {route.label}
                  {route.isGroup && <Badge variant="secondary">group</Badge>}
                </Label>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

const CONTEXT_FIELDS: { key: string; help: string }[] = [
  { key: "url", help: "the normalized URL (short links resolved, tracking parameters removed)" },
  { key: "host", help: "the URL's host, lower-case without www., e.g. example.com" },
  { key: "path", help: "the URL's path, e.g. /title/123/" },
  { key: "query", help: "query parameters as an object, e.g. query.v" },
  { key: "text", help: "the captured text, if any" },
  { key: "source", help: 'where it came from, e.g. {"kind": "share", "app": "Safari"}' },
  {
    key: "signals",
    help: "facts gathered from the page: title, siteName, ogType, jsonLdTypes, caption, author…",
  },
];

type TestResult =
  | { ok: true; result: Awaited<ReturnType<typeof client.rules.test>> }
  | { ok: false; error: string };

/**
 * Evaluates the condition (debounced) against a typed URL (normalized only, no network, so no
 * signals) or a recent inbox item, and shows what the saved rules would decide.
 */
export function RuleTestPanel({
  condition,
  routes,
  onContext,
}: {
  condition: string;
  routes: Route[];
  onContext?: (context: TestContext | null) => void;
}) {
  const [mode, setMode] = useState<"url" | "item">("item");
  const [url, setUrl] = useState("https://www.example.com/");
  const recent = useQuery(
    orpc.inbox.list.queryOptions({ input: { status: "all", limit: 25, offset: 0 } }),
  );
  const [pickedItemId, setItemId] = useState<string | null>(null);
  const itemId = pickedItemId ?? recent.data?.items[0]?.id ?? "";
  // No items to test against yet: fall back to a URL.
  const effectiveMode = mode === "item" && recent.data?.items.length === 0 ? "url" : mode;

  const target =
    effectiveMode === "url"
      ? isHttpUrl(url.trim())
        ? { url: url.trim() }
        : null
      : itemId
        ? { inboxItemId: itemId }
        : null;
  const key = useDebounced(JSON.stringify({ condition: condition.trim() || null, ...target }), 400);
  const input = JSON.parse(key) as {
    condition: string | null;
    url?: string;
    inboxItemId?: string;
  };
  const ready = !!(input.url || input.inboxItemId) && !!target;

  const test = useQuery({
    queryKey: ["rules", "test", key],
    queryFn: async (): Promise<TestResult> => {
      try {
        return { ok: true, result: await client.rules.test(input) };
      } catch (e) {
        return { ok: false, error: errorMessage(e) };
      }
    },
    enabled: ready,
    placeholderData: keepPreviousData,
    staleTime: 0,
  });
  const data = ready ? test.data : undefined;
  const context = data?.ok ? data.result.context : null;
  useEffect(() => onContext?.(context), [context, onContext]);
  const routeById = new Map(routes.map((r) => [r.id, r]));
  const label = (id: string) => {
    const r = routeById.get(id);
    return r ? routePathLabel(r) : "(unknown category)";
  };

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>Test</CardTitle>
        <CardDescription>
          Runs the condition against an item's context. Nothing is saved or applied.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        <div className="flex flex-wrap gap-1">
          {(["item", "url"] as const).map((m) => (
            <Button
              key={m}
              type="button"
              size="xs"
              variant={effectiveMode === m ? "secondary" : "ghost"}
              onClick={() => setMode(m)}
            >
              {m === "item" ? "Recent inbox item" : "URL"}
            </Button>
          ))}
        </div>
        {effectiveMode === "url" ? (
          <div className="grid gap-1">
            <Input
              aria-label="URL to test"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://…"
            />
            <p className="text-muted-foreground text-xs">
              Normalized only; the page isn't fetched, so <code>signals</code> is empty. Test
              against an inbox item to see real signals.
            </p>
          </div>
        ) : (
          <NativeSelect
            aria-label="Inbox item to test"
            className="w-full"
            value={itemId}
            onChange={(e) => setItemId(e.target.value)}
          >
            {recent.data?.items.map((i) => (
              <NativeSelectOption key={i.id} value={i.id}>
                {truncate(itemTitle(i), 70)}
                {i.host ? ` (${i.host})` : ""}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}

        {data && !data.ok && (
          <Alert variant="destructive">
            <AlertTitle>Test failed</AlertTitle>
            <AlertDescription>{data.error}</AlertDescription>
          </Alert>
        )}
        {data?.ok && (
          <>
            {input.condition && (
              <div className="flex items-center gap-2 text-sm">
                {data.result.error ? (
                  <span className="text-destructive font-mono text-xs break-words">
                    {data.result.error}
                  </span>
                ) : data.result.matched ? (
                  <Badge>
                    <Check /> matches
                  </Badge>
                ) : (
                  <Badge variant="secondary">
                    <CircleSlash /> doesn't match
                  </Badge>
                )}
              </div>
            )}
            <div className="grid gap-0.5 text-xs">
              <span className="text-muted-foreground">The saved rules would</span>
              {data.result.outcome.routeId ? (
                <span>
                  file as <strong>{label(data.result.outcome.routeId)}</strong>
                  {data.result.outcome.ruleId && (
                    <>
                      {" "}
                      (
                      <Link
                        to="/rules/$ruleId"
                        params={{ ruleId: data.result.outcome.ruleId }}
                        className="underline"
                      >
                        rule
                      </Link>
                      )
                    </>
                  )}
                </span>
              ) : (
                <span>
                  leave {data.result.outcome.candidates.length} candidates:{" "}
                  <span className="text-muted-foreground">
                    {data.result.outcome.candidates.map(label).join(", ") || "none"}
                  </span>
                </span>
              )}
            </div>
            <div className="grid gap-1">
              <span className="text-xs font-medium">Context</span>
              <JsonBlock value={data.result.context} className="max-h-72" />
            </div>
          </>
        )}
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
          {CONTEXT_FIELDS.map((f) => (
            <div key={f.key} className="contents">
              <dt>
                <code>{f.key}</code>
              </dt>
              <dd className="text-muted-foreground">{f.help}</dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  );
}
