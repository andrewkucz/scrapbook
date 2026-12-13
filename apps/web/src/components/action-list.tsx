import type { Action } from "@scrapbook/contract";
import { Badge } from "@scrapbook/ui/components/badge";
import { Button } from "@scrapbook/ui/components/button";
import { Input } from "@scrapbook/ui/components/input";
import { Label } from "@scrapbook/ui/components/label";
import { Switch } from "@scrapbook/ui/components/switch";
import { cn } from "@scrapbook/ui/lib/utils";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useState } from "react";

import {
  type SchemaProperty,
  filterActions,
  groupActions,
  schemaProperties,
  shortActionId,
} from "@/lib/integrations";

import { EffectBadge, HttpMethod } from "./integration-badges";
import { JsonBlock } from "./json-block";

/**
 * A connector's actions: searchable, grouped by tag, each expandable to its input schema.
 * With `onSelect` it works as a picker (clicking a row selects it).
 */
export function ActionList({
  actions,
  selectedId,
  onSelect,
  extra,
  writeOnlyByDefault = false,
  maxHeight,
}: {
  actions: Action[];
  selectedId?: string | null;
  onSelect?: (action: Action) => void;
  /** Buttons shown on an expanded action, e.g. "Create destination". */
  extra?: (action: Action) => ReactNode;
  writeOnlyByDefault?: boolean;
  maxHeight?: string;
}) {
  const [query, setQuery] = useState("");
  const [writeOnly, setWriteOnly] = useState(writeOnlyByDefault);
  const [open, setOpen] = useState<Set<string>>(() => new Set());

  const shown = filterActions(
    writeOnly ? actions.filter((a) => a.effect !== "read") : actions,
    query,
  );
  const groups = groupActions(shown);
  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <Input
          className="max-w-xs"
          placeholder="Search actions…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Label className="flex items-center gap-2 text-sm">
          <Switch checked={writeOnly} onCheckedChange={setWriteOnly} />
          Write actions only
        </Label>
        <span className="text-muted-foreground ml-auto text-xs">
          {shown.length} of {actions.length}
        </span>
      </div>
      <div className="divide-border grid divide-y overflow-y-auto border" style={{ maxHeight }}>
        {groups.map(({ tag, actions: list }) => (
          <div key={tag}>
            <div className="bg-muted/50 text-muted-foreground sticky top-0 z-10 px-3 py-1 text-xs font-medium backdrop-blur">
              {tag}
            </div>
            <ul className="divide-border divide-y">
              {list.map((a) => (
                <ActionRow
                  key={a.id}
                  action={a}
                  expanded={open.has(a.id)}
                  onToggle={() => toggle(a.id)}
                  selected={selectedId === a.id}
                  onSelect={onSelect}
                  extra={extra}
                />
              ))}
            </ul>
          </div>
        ))}
        {groups.length === 0 && (
          <p className="text-muted-foreground p-4 text-center text-sm">
            {actions.length === 0 ? "This connector has no actions." : "No matching actions."}
          </p>
        )}
      </div>
    </div>
  );
}

function ActionRow({
  action,
  expanded,
  onToggle,
  selected,
  onSelect,
  extra,
}: {
  action: Action;
  expanded: boolean;
  onToggle: () => void;
  selected: boolean;
  onSelect?: (action: Action) => void;
  extra?: (action: Action) => ReactNode;
}) {
  return (
    <li className={cn(selected && "bg-primary/5")}>
      <div className="flex items-start gap-2 px-2 py-1.5">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={expanded ? "Hide details" : "Show details"}
          aria-expanded={expanded}
          onClick={onToggle}
        >
          <ChevronRight className={cn("transition-transform", expanded && "rotate-90")} />
        </Button>
        <button
          type="button"
          className="grid min-w-0 flex-1 gap-0.5 text-left"
          onClick={() => (onSelect ? onSelect(action) : onToggle())}
        >
          <span className="flex min-w-0 items-center gap-2">
            {action.http ? (
              <>
                <HttpMethod method={action.http.method} />
                <code className="truncate text-xs">{action.http.path}</code>
              </>
            ) : (
              <code className="truncate text-xs">{shortActionId(action.id)}</code>
            )}
            <span className="ml-auto flex shrink-0 items-center gap-1">
              {selected && <Badge>selected</Badge>}
              <EffectBadge effect={action.effect} />
            </span>
          </span>
          <span className="truncate text-sm">{action.title}</span>
          {action.description && !expanded && (
            <span className="text-muted-foreground line-clamp-1 text-xs">{action.description}</span>
          )}
        </button>
      </div>
      {expanded && <ActionDetails action={action} extra={extra} />}
    </li>
  );
}

export function ActionDetails({
  action,
  extra,
}: {
  action: Action;
  extra?: (action: Action) => ReactNode;
}) {
  const props = schemaProperties(action.input);
  const [raw, setRaw] = useState(false);
  return (
    <div className="grid gap-2 px-10 pb-3 text-sm">
      {action.description && (
        <p className="text-muted-foreground text-xs whitespace-pre-line">{action.description}</p>
      )}
      <p className="text-muted-foreground text-xs">
        <code>{action.id}</code>
        {action.idempotent && " · idempotent"}
      </p>
      <div className="grid gap-1">
        <span className="text-xs font-medium">Input</span>
        {props.length === 0 ? (
          <p className="text-muted-foreground text-xs">No input properties.</p>
        ) : (
          <PropertyList properties={props} />
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {extra?.(action)}
        <Button type="button" variant="ghost" size="xs" onClick={() => setRaw((r) => !r)}>
          {raw ? "Hide" : "Show"} JSON Schema
        </Button>
      </div>
      {raw && <JsonBlock value={action.input} />}
    </div>
  );
}

export function PropertyList({ properties }: { properties: SchemaProperty[] }) {
  return (
    <ul className="grid gap-1 border-l pl-3">
      {properties.map((p) => (
        <li key={p.name} className="grid gap-0.5">
          <span className="flex flex-wrap items-baseline gap-x-2 text-xs">
            <code className="font-semibold">{p.name}</code>
            <code className="text-muted-foreground">{p.type}</code>
            {p.required && <span className="text-destructive">required</span>}
          </span>
          {p.description && <span className="text-muted-foreground text-xs">{p.description}</span>}
          {p.children.length > 0 && <PropertyList properties={p.children} />}
        </li>
      ))}
    </ul>
  );
}
