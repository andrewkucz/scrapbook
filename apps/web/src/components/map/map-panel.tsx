import type { MapEdge, MapNode, WorkspaceMap } from "@scrapbook/contract";
import { Alert, AlertDescription } from "@scrapbook/ui/components/alert";
import { Button, buttonVariants } from "@scrapbook/ui/components/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@scrapbook/ui/components/sheet";
import { cn } from "@scrapbook/ui/lib/utils";
import { ArrowRight, ExternalLink, Unlink } from "lucide-react";

import { lastFiredLabel } from "@/lib/automation";

import { AddMenu, HEALTH_LABELS, HealthDot, KIND_ICONS, KIND_LABELS, MapLink } from "./map-nodes";
import { configLink, describeEdge, disconnectIntent, nodeShortcuts } from "./model";

export type MapSelection = { kind: "node"; id: string } | { kind: "edge"; id: string } | null;

/** Click a node or an edge: what it is, how it's doing, what it connects to, where to edit it. */
export function MapPanel({
  map,
  selection,
  onSelect,
  onDisconnect,
  onAction,
}: {
  map: WorkspaceMap;
  selection: MapSelection;
  onSelect: (selection: MapSelection) => void;
  onDisconnect: (edge: MapEdge) => void;
  onAction: (action: "addStarterRoutes") => void;
}) {
  const node = selection?.kind === "node" ? map.nodes.find((n) => n.id === selection.id) : null;
  const edge = selection?.kind === "edge" ? map.edges.find((e) => e.id === selection.id) : null;
  return (
    <Sheet open={!!(node || edge)} onOpenChange={(open) => !open && onSelect(null)}>
      <SheetContent className="w-full gap-0 overflow-y-auto sm:max-w-sm">
        {node && (
          <NodeBody
            map={map}
            node={node}
            onSelect={onSelect}
            onDisconnect={onDisconnect}
            onAction={onAction}
          />
        )}
        {edge && <EdgeBody map={map} edge={edge} onSelect={onSelect} onDisconnect={onDisconnect} />}
      </SheetContent>
    </Sheet>
  );
}

function NodeButton({ node, onSelect }: { node: MapNode; onSelect: (s: MapSelection) => void }) {
  const Icon = KIND_ICONS[node.kind];
  return (
    <button
      type="button"
      className="hover:bg-muted flex min-w-0 items-center gap-1.5 px-1 py-0.5 text-left"
      onClick={() => onSelect({ kind: "node", id: node.id })}
    >
      {node.icon ? (
        <span aria-hidden>{node.icon}</span>
      ) : (
        <Icon aria-hidden className="text-muted-foreground size-3.5 shrink-0" />
      )}
      <span className="truncate">{node.label}</span>
      {node.health && <HealthDot health={node.health} />}
    </button>
  );
}

function NodeBody({
  map,
  node,
  onSelect,
  onDisconnect,
  onAction,
}: {
  map: WorkspaceMap;
  node: MapNode;
  onSelect: (s: MapSelection) => void;
  onDisconnect: (edge: MapEdge) => void;
  onAction: (action: "addStarterRoutes") => void;
}) {
  const Icon = KIND_ICONS[node.kind];
  const link = configLink(node);
  const shortcuts = nodeShortcuts(node);
  const byId = new Map(map.nodes.map((n) => [n.id, n]));
  const incoming = map.edges.filter((e) => e.target === node.id);
  const outgoing = map.edges.filter((e) => e.source === node.id);
  const children = map.nodes.filter((n) => n.parentId === node.id && n.kind === node.kind);
  const enrichers = map.nodes.filter((n) => n.parentId === node.id && n.kind === "enricher");

  const edgeList = (title: string, edges: MapEdge[], side: "source" | "target") =>
    edges.length > 0 && (
      <section className="grid gap-1">
        <h3 className="text-muted-foreground text-[11px] font-medium uppercase">{title}</h3>
        <ul className="grid gap-0.5">
          {edges.map((e) => {
            const other = byId.get(e[side]);
            if (!other) return null;
            const removable = !!disconnectIntent(map, e);
            return (
              <li key={e.id} className="flex items-center justify-between gap-2">
                <NodeButton node={other} onSelect={onSelect} />
                <span className="flex shrink-0 items-center gap-1">
                  {e.narrow && <span className="text-muted-foreground text-[10px]">narrows</span>}
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label="About this connection"
                    title={describeEdge(map, e)}
                    onClick={() => onSelect({ kind: "edge", id: e.id })}
                  >
                    <ArrowRight />
                  </Button>
                  {removable && (
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={`Disconnect ${other.label}`}
                      title="Disconnect"
                      onClick={() => onDisconnect(e)}
                    >
                      <Unlink />
                    </Button>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      </section>
    );

  return (
    <>
      <SheetHeader className="pr-10">
        <div className="text-muted-foreground flex items-center gap-1.5 text-[11px] uppercase">
          <Icon aria-hidden className="size-3.5" />
          {node.kind === "route" && node.isGroup ? "Category group" : KIND_LABELS[node.kind]}
          {!node.enabled && <span>· off</span>}
        </div>
        <SheetTitle className="flex items-center gap-1.5 text-base">
          {node.icon && <span aria-hidden>{node.icon}</span>}
          {node.label}
        </SheetTitle>
        {node.detail && (
          <SheetDescription className="font-mono break-words">{node.detail}</SheetDescription>
        )}
      </SheetHeader>

      <div className="grid gap-4 px-4 pb-4 text-xs">
        {(node.health || node.lastActivityAt) && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {node.health && (
              <span className="flex items-center gap-1.5">
                <HealthDot health={node.health} /> {HEALTH_LABELS[node.health]}
              </span>
            )}
            {node.lastActivityAt && (
              <span className="text-muted-foreground">
                Last activity {lastFiredLabel(node.lastActivityAt)}
              </span>
            )}
          </div>
        )}
        {node.problem && (
          <Alert
            variant={node.health === "failing" ? "destructive" : "default"}
            className={cn(node.health !== "failing" && "border-amber-500/50")}
          >
            <AlertDescription className="break-words">{node.problem}</AlertDescription>
          </Alert>
        )}
        {node.facts.length > 0 && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            {node.facts.map((f) => (
              <div key={f.label} className="contents">
                <dt className="text-muted-foreground">{f.label}</dt>
                <dd className="min-w-0 font-medium break-words">{f.value}</dd>
              </div>
            ))}
          </dl>
        )}

        {children.length > 0 && (
          <section className="grid gap-1">
            <h3 className="text-muted-foreground text-[11px] font-medium uppercase">
              In this group
            </h3>
            {children.map((c) => (
              <NodeButton key={c.id} node={c} onSelect={onSelect} />
            ))}
          </section>
        )}
        {enrichers.length > 0 && (
          <section className="grid gap-1">
            <h3 className="text-muted-foreground text-[11px] font-medium uppercase">Lookups</h3>
            {enrichers.map((c) => (
              <NodeButton key={c.id} node={c} onSelect={onSelect} />
            ))}
          </section>
        )}
        {edgeList(
          "Comes from",
          incoming.filter((e) => e.kind !== "enricher-type"),
          "source",
        )}
        {edgeList("Goes to", outgoing, "target")}
        {incoming.length === 0 && outgoing.length === 0 && children.length === 0 && (
          <p className="text-muted-foreground">
            Not connected to anything yet.{" "}
            {node.kind === "type"
              ? "Drag from a category onto it, or from it onto a destination."
              : node.kind === "destination"
                ? "Drag a category or a type onto it."
                : null}
          </p>
        )}
      </div>

      <SheetFooter className="border-t sm:flex-row sm:justify-between">
        {link ? (
          <MapLink target={link} className={buttonVariants({ size: "sm" })}>
            <ExternalLink /> Open {KIND_LABELS[node.kind].toLowerCase()} page
          </MapLink>
        ) : (
          <span />
        )}
        {shortcuts.length > 0 && (
          <AddMenu items={shortcuts} onAction={onAction} title="Start from here" />
        )}
      </SheetFooter>
    </>
  );
}

function EdgeBody({
  map,
  edge,
  onSelect,
  onDisconnect,
}: {
  map: WorkspaceMap;
  edge: MapEdge;
  onSelect: (s: MapSelection) => void;
  onDisconnect: (edge: MapEdge) => void;
}) {
  const source = map.nodes.find((n) => n.id === edge.source);
  const target = map.nodes.find((n) => n.id === edge.target);
  const intent = disconnectIntent(map, edge);
  // The row that holds the relationship, whose page changes it.
  const owner =
    edge.kind === "type-trigger" || edge.kind === "type-exporter" || edge.kind === "type-tile"
      ? target
      : source;
  const link = owner ? configLink(owner) : null;
  return (
    <>
      <SheetHeader className="pr-10">
        <div className="text-muted-foreground text-[11px] uppercase">Connection</div>
        <SheetTitle className="text-base">
          {source?.label} → {target?.label}
        </SheetTitle>
        <SheetDescription>{describeEdge(map, edge)}</SheetDescription>
      </SheetHeader>
      <div className="grid gap-2 px-4 pb-4 text-xs">
        {source && <NodeButton node={source} onSelect={onSelect} />}
        {target && <NodeButton node={target} onSelect={onSelect} />}
        {!intent && (
          <p className="text-muted-foreground">
            This connection is part of {owner?.label ?? "its source"}'s settings; change it on its
            page.
          </p>
        )}
      </div>
      <SheetFooter className="border-t sm:flex-row sm:justify-between">
        {link && owner ? (
          <MapLink target={link} className={buttonVariants({ size: "sm", variant: "outline" })}>
            <ExternalLink /> Open {KIND_LABELS[owner.kind].toLowerCase()} page
          </MapLink>
        ) : (
          <span />
        )}
        {intent && (
          <Button size="sm" variant="destructive" onClick={() => onDisconnect(edge)}>
            <Unlink /> Disconnect
          </Button>
        )}
      </SheetFooter>
    </>
  );
}
