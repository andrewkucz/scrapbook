import "./map.css";

import type { MapEdge, WorkspaceMap } from "@scrapbook/contract";
import { Button } from "@scrapbook/ui/components/button";
import { cn } from "@scrapbook/ui/lib/utils";
import {
  Background,
  BackgroundVariant,
  type Connection,
  Controls,
  type Edge,
  MarkerType,
  MiniMap,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
} from "@xyflow/react";
import { useCallback, useMemo, useState } from "react";

import { ConfirmDialog } from "@/components/confirm-dialog";

import { MapPanel, type MapSelection } from "./map-panel";
import { type MapFlowNode, nodeTypes } from "./map-nodes";
import {
  CONNECTABLE_FROM,
  CONNECTABLE_TO,
  type ChangeSummary,
  LANES,
  type MapLayout,
  connectIntent,
  connectSummary,
  describeEdge,
  disconnectIntent,
  disconnectSummary,
  isOnDemandEdge,
  isQuietEdge,
  layoutMap,
  neighborhood,
  placeholders,
} from "./model";
import { NewTriggerDialog } from "./new-trigger-dialog";
import {
  applyConnect,
  applyDisconnect,
  useAddStarterRoutes,
  useMapMutation,
} from "./use-map-actions";

type Pending = { summary: ChangeSummary; run: () => Promise<unknown>; done: string };
type NewTrigger = {
  typeId: string;
  destinationId: string;
  typeName: string;
  destinationName: string;
};

const WIDE = 1100;
/** Room at the top for the lane buttons. */
const FIT_PADDING = { padding: { top: "48px", x: "16px", bottom: "16px" } } as const;

/** The map's canvas: lanes, nodes and edges, drag-to-connect, a panel for what's clicked. */
export default function MapCanvas({ map }: { map: WorkspaceMap }) {
  return (
    <ReactFlowProvider>
      <Canvas map={map} />
    </ReactFlowProvider>
  );
}

function Canvas({ map }: { map: WorkspaceMap }) {
  const [selection, setSelection] = useState<MapSelection>(null);
  const [connecting, setConnecting] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [newTrigger, setNewTrigger] = useState<NewTrigger | null>(null);
  const starter = useAddStarterRoutes();
  const change = useMapMutation(
    (p: Pending) => p.run(),
    (p) => p.done,
  );

  const layout = useMemo(() => layoutMap(map, placeholders(map)), [map]);
  const byId = useMemo(() => new Map(map.nodes.map((n) => [n.id, n])), [map]);

  // What to light up: a node and its neighbours, or an edge's two ends.
  const focus = useMemo(() => {
    if (selection?.kind === "node" && byId.has(selection.id))
      return neighborhood(map, selection.id);
    if (selection?.kind === "edge") {
      const e = map.edges.find((x) => x.id === selection.id);
      return e ? new Set([e.source, e.target]) : null;
    }
    return null;
  }, [map, byId, selection]);

  const startStarter = starter.mutate;
  const onAction = useCallback(
    (action: "addStarterRoutes") => {
      if (action === "addStarterRoutes") startStarter(undefined);
    },
    [startStarter],
  );

  const nodes = useMemo(
    () => toFlowNodes(layout, focus, selection, onAction),
    [layout, focus, selection, onAction],
  );
  const edges = useMemo(() => toFlowEdges(map, focus, selection), [map, focus, selection]);

  const askDisconnect = (edge: MapEdge) => {
    const intent = disconnectIntent(map, edge);
    if (!intent) return;
    setPending({
      summary: disconnectSummary(map, intent),
      run: () => applyDisconnect(intent),
      done: "Disconnected",
    });
  };

  const onConnect = (c: Connection) => {
    const intent = connectIntent(map, c.source, c.target);
    if (!intent) return;
    if (intent.kind === "trigger") {
      setNewTrigger({
        ...intent,
        typeName: byId.get(c.source)?.label ?? "",
        destinationName: byId.get(c.target)?.label ?? "",
      });
      return;
    }
    setPending({
      summary: connectSummary(map, intent),
      run: () => applyConnect(intent),
      done: "Connected",
    });
  };

  return (
    <div className={cn("scrapbook-map h-full w-full", connecting && "connecting")}>
      <ReactFlow<MapFlowNode, Edge>
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        nodesDraggable={false}
        nodesFocusable
        edgesFocusable
        elementsSelectable
        minZoom={0.15}
        maxZoom={1.75}
        fitView={typeof window !== "undefined" && window.innerWidth >= WIDE}
        fitViewOptions={FIT_PADDING}
        defaultViewport={{ x: 12, y: 48, zoom: 0.7 }}
        proOptions={{ hideAttribution: true }}
        isValidConnection={(c) => !!connectIntent(map, c.source, c.target)}
        onConnectStart={() => setConnecting(true)}
        onConnectEnd={() => setConnecting(false)}
        onConnect={onConnect}
        onNodeClick={(_, n) => {
          if (n.type === "item") setSelection({ kind: "node", id: n.id });
        }}
        onEdgeClick={(_, e) => setSelection({ kind: "edge", id: e.id })}
        onPaneClick={() => setSelection(null)}
        onBeforeDelete={async ({ edges: gone }) => {
          const edge = gone[0] && map.edges.find((e) => e.id === gone[0]!.id);
          if (edge) askDisconnect(edge);
          return false;
        }}
      >
        <Background variant={BackgroundVariant.Dots} gap={20} size={1} />
        <Controls showInteractive={false} />
        <MiniMap
          pannable
          zoomable
          className="hidden md:block"
          nodeColor={(n) => (n.type === "lane" ? "transparent" : "var(--muted-foreground)")}
          nodeStrokeColor={(n) => (n.type === "lane" ? "var(--border)" : "transparent")}
        />
        <LaneJumper layout={layout} />
      </ReactFlow>

      <MapPanel
        map={map}
        selection={selection}
        onSelect={setSelection}
        onDisconnect={askDisconnect}
        onAction={onAction}
      />

      {pending && (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setPending(null)}
          title={pending.summary.title}
          confirmLabel={pending.summary.confirmLabel}
          destructive={pending.summary.destructive}
          pending={change.isPending}
          onConfirm={() => {
            change.mutate(pending, {
              onSuccess: () => {
                if (pending.done === "Disconnected") setSelection(null);
              },
            });
            setPending(null);
          }}
        >
          {pending.summary.body}
        </ConfirmDialog>
      )}

      {newTrigger && <NewTriggerDialog {...newTrigger} onClose={() => setNewTrigger(null)} />}
    </div>
  );
}

/** Buttons that scroll the canvas to a lane; the quickest way around on a phone. */
function LaneJumper({ layout }: { layout: MapLayout }) {
  const flow = useReactFlow();
  return (
    <Panel position="top-left" className="!m-2 flex max-w-[calc(100%-1rem)] gap-1 overflow-x-auto">
      {LANES.map((l) => {
        const box = layout.lanes.find((b) => b.lane === l.lane)!;
        return (
          <Button
            key={l.lane}
            size="xs"
            variant="outline"
            className="bg-card shrink-0"
            onClick={() => {
              // A readable zoom, with the lane's left edge and header in view.
              const zoom = Math.min(1, Math.max(0.65, flow.getZoom()));
              void flow.setViewport({ x: 16 - box.x * zoom, y: 48, zoom }, { duration: 300 });
            }}
          >
            {l.title}
          </Button>
        );
      })}
      <Button
        size="xs"
        variant="outline"
        className="bg-card shrink-0"
        onClick={() => void flow.fitView({ ...FIT_PADDING, duration: 300 })}
      >
        All
      </Button>
    </Panel>
  );
}

function toFlowNodes(
  layout: MapLayout,
  focus: Set<string> | null,
  selection: MapSelection,
  onAction: (action: "addStarterRoutes") => void,
): MapFlowNode[] {
  const fixed = { draggable: false, selectable: false, connectable: false, focusable: false };
  return [
    ...layout.lanes.map((l): MapFlowNode => ({
      id: `lane:${l.lane}`,
      type: "lane",
      position: { x: l.x, y: 0 },
      width: l.width,
      height: l.height,
      zIndex: -1,
      data: { info: LANES.find((x) => x.lane === l.lane)!, onAction },
      ...fixed,
    })),
    ...layout.placeholders.map((p): MapFlowNode => ({
      id: p.item.id,
      type: "placeholder",
      position: { x: p.x, y: p.y },
      width: p.width,
      height: p.height,
      data: { holder: p.item, onAction },
      ...fixed,
    })),
    ...layout.nodes.map((p): MapFlowNode => ({
      id: p.item.id,
      type: "item",
      position: { x: p.x, y: p.y },
      width: p.width,
      height: p.height,
      selected: selection?.kind === "node" && selection.id === p.item.id,
      deletable: false,
      ariaLabel: p.item.label,
      data: {
        node: p.item,
        canStart:
          CONNECTABLE_FROM.includes(p.item.kind) && !(p.item.kind === "route" && p.item.isGroup),
        canEnd: CONNECTABLE_TO.includes(p.item.kind),
        dim: !!focus && !focus.has(p.item.id),
      },
    })),
  ];
}

function toFlowEdges(
  map: WorkspaceMap,
  focus: Set<string> | null,
  selection: MapSelection,
): Edge[] {
  const selectedNode = selection?.kind === "node" ? selection.id : null;
  return (
    map.edges
      // The inbox sits atop the rules in the same lane; an edge to each would loop back on itself.
      .filter((e) => e.kind !== "inbox-rule")
      .filter(
        (e) =>
          !isOnDemandEdge(map, e) ||
          (selectedNode !== null && (e.source === selectedNode || e.target === selectedNode)) ||
          (selection?.kind === "edge" && selection.id === e.id),
      )
      .map((e) => {
        const lit =
          (selection?.kind === "edge" && selection.id === e.id) ||
          (selectedNode !== null && (e.source === selectedNode || e.target === selectedNode));
        const quiet = isQuietEdge(e);
        return {
          id: e.id,
          source: e.source,
          target: e.target,
          selected: selection?.kind === "edge" && selection.id === e.id,
          deletable: !!disconnectIntent(map, e),
          ariaLabel: describeEdge(map, e),
          className: cn(
            quiet && "map-edge-quiet",
            e.narrow && "map-edge-narrow",
            focus && (lit ? "map-edge-lit" : "map-edge-dim"),
          ),
          markerEnd: quiet
            ? undefined
            : {
                type: MarkerType.ArrowClosed,
                width: 14,
                height: 14,
                color: lit ? "var(--foreground)" : "var(--muted-foreground)",
              },
        };
      })
  );
}
