import type { MapHealth, MapNode } from "@scrapbook/contract";
import { Button, buttonVariants } from "@scrapbook/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@scrapbook/ui/components/dropdown-menu";
import { cn } from "@scrapbook/ui/lib/utils";
import { Link } from "@tanstack/react-router";
import { Handle, type Node, type NodeProps, Position } from "@xyflow/react";
import {
  Bot,
  CircleAlert,
  FileInput,
  FileOutput,
  FolderTree,
  Globe,
  Inbox,
  KeyRound,
  LayoutDashboard,
  ListFilter,
  type LucideIcon,
  Mail,
  Newspaper,
  Plug,
  Plus,
  Send,
  Shapes,
  Share2,
  Signpost,
  Sparkles,
  Zap,
} from "lucide-react";
import type { ReactNode } from "react";

import type { LaneAdd, LaneInfo, LinkTarget, MapPlaceholder } from "./model";

export const KIND_ICONS: Record<MapNode["kind"], LucideIcon> = {
  capture: Share2,
  email: Mail,
  agents: Bot,
  importer: FileInput,
  inbox: Inbox,
  rule: ListFilter,
  route: Signpost,
  type: Shapes,
  enricher: Sparkles,
  trigger: Zap,
  digest: Newspaper,
  exporter: FileOutput,
  dashboard: LayoutDashboard,
  destination: Send,
  connector: Plug,
  site: Globe,
  service: KeyRound,
};

export const KIND_LABELS: Record<MapNode["kind"], string> = {
  capture: "Capture",
  email: "Email intake",
  agents: "Agents",
  importer: "Importer",
  inbox: "Inbox",
  rule: "Rule",
  route: "Route",
  type: "Type",
  enricher: "Enricher",
  trigger: "Trigger",
  digest: "Digest",
  exporter: "Exporter",
  dashboard: "Dashboard",
  destination: "Destination",
  connector: "Connector",
  site: "Site",
  service: "Accounts",
};

export const HEALTH_LABELS: Record<MapHealth, string> = {
  ok: "Healthy",
  degraded: "Some failures",
  failing: "Failing",
  idle: "No recent activity",
};

export function HealthDot({ health, className }: { health: MapHealth; className?: string }) {
  return (
    <span
      role="img"
      aria-label={HEALTH_LABELS[health]}
      title={HEALTH_LABELS[health]}
      className={cn(
        "inline-block size-2 shrink-0 rounded-full",
        health === "ok" && "bg-emerald-500",
        health === "degraded" && "bg-amber-500",
        health === "failing" && "bg-destructive",
        health === "idle" && "bg-muted-foreground/40",
        className,
      )}
    />
  );
}

/** A link to an app page from the map's typed targets. */
export function MapLink({
  target,
  className,
  children,
}: {
  target: LinkTarget;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Link {...target} className={className}>
      {children}
    </Link>
  );
}

/** "+ Add" with the create flows for a lane (or a node's shortcuts). */
export function AddMenu({
  items,
  onAction,
  label = "Add",
  title,
}: {
  items: LaneAdd[];
  onAction: (action: "addStarterRoutes") => void;
  label?: string;
  title?: string;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button size="xs" variant="ghost" className="nodrag nopan" aria-label={title ?? label} />
        }
      >
        <Plus /> {label}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {title && <DropdownMenuLabel>{title}</DropdownMenuLabel>}
        {items.map((item) =>
          "to" in item ? (
            <DropdownMenuItem key={item.label} render={<Link {...item.to} />}>
              {item.label}
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem key={item.label} onClick={() => onAction(item.action)}>
              {item.label}
            </DropdownMenuItem>
          ),
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// ---------- Node types ----------

export type ItemNodeData = {
  node: MapNode;
  canStart: boolean;
  canEnd: boolean;
  dim: boolean;
};
export type LaneNodeData = { info: LaneInfo; onAction: (action: "addStarterRoutes") => void };
export type PlaceholderNodeData = {
  holder: MapPlaceholder;
  onAction: (action: "addStarterRoutes") => void;
};

export type ItemFlowNode = Node<ItemNodeData, "item">;
export type LaneFlowNode = Node<LaneNodeData, "lane">;
export type PlaceholderFlowNode = Node<PlaceholderNodeData, "placeholder">;
export type MapFlowNode = ItemFlowNode | LaneFlowNode | PlaceholderFlowNode;

function headline(node: MapNode): string | null {
  const fact = node.facts[0];
  if (!fact || node.kind === "route") return null;
  return `${fact.label}: ${fact.value}`;
}

export function ItemNode({ data, selected }: NodeProps<ItemFlowNode>) {
  const { node, canStart, canEnd, dim } = data;
  const Icon = node.kind === "route" && node.isGroup ? FolderTree : KIND_ICONS[node.kind];
  const compact = node.kind === "enricher" || (node.kind === "route" && node.isGroup);
  const warn = node.problem && node.health !== "failing";
  const line = headline(node);
  return (
    <div
      className={cn(
        "bg-card text-card-foreground flex h-full w-full flex-col justify-center gap-0.5 border px-2.5 text-left transition-opacity",
        selected && "ring-ring ring-2",
        !node.enabled && "border-dashed",
        node.health === "failing" && "border-l-destructive border-l-4",
        warn && "border-l-4 border-l-amber-500",
        compact && "bg-muted/60",
        dim && "opacity-35",
      )}
    >
      <Handle
        type="target"
        position={Position.Left}
        isConnectableStart={false}
        isConnectableEnd={canEnd}
      />
      <div className="flex min-w-0 items-center gap-1.5">
        {node.icon ? (
          <span aria-hidden className="text-sm leading-none">
            {node.icon}
          </span>
        ) : (
          <Icon aria-hidden className="text-muted-foreground size-3.5 shrink-0" />
        )}
        <span
          className={cn("truncate text-xs font-medium", !node.enabled && "text-muted-foreground")}
        >
          {node.label}
        </span>
        {!node.enabled && (
          <span className="text-muted-foreground shrink-0 text-[10px] uppercase">off</span>
        )}
        {node.health && <HealthDot health={node.health} className="ml-auto" />}
      </div>
      {!compact && node.detail && (
        <div className="text-muted-foreground truncate text-[11px]" title={node.detail}>
          {node.detail}
        </div>
      )}
      {!compact &&
        (node.problem ? (
          <div
            className={cn(
              "flex min-w-0 items-center gap-1 text-[11px]",
              node.health === "failing" ? "text-destructive" : "text-amber-600 dark:text-amber-400",
            )}
            title={node.problem}
          >
            <CircleAlert aria-hidden className="size-3 shrink-0" />
            <span className="truncate">{node.problem}</span>
          </div>
        ) : line ? (
          <div className="text-muted-foreground truncate text-[11px]">{line}</div>
        ) : null)}
      <Handle
        type="source"
        position={Position.Right}
        isConnectableStart={canStart}
        isConnectableEnd={false}
        title={canStart ? "Drag to connect" : undefined}
      />
    </div>
  );
}

export function LaneNode({ data }: NodeProps<LaneFlowNode>) {
  const { info, onAction } = data;
  return (
    <div className="bg-muted/25 border-border/60 h-full w-full border border-dashed">
      <div className="flex items-start justify-between gap-2 px-3.5 pt-3">
        <div className="min-w-0">
          <div className="text-sm font-semibold">{info.title}</div>
          <div className="text-muted-foreground text-[11px]">{info.hint}</div>
        </div>
        <AddMenu items={info.add} onAction={onAction} title={`Add to ${info.title}`} />
      </div>
    </div>
  );
}

export function PlaceholderNode({ data }: NodeProps<PlaceholderFlowNode>) {
  const { holder, onAction } = data;
  return (
    <div className="border-muted-foreground/40 bg-background/60 flex h-full w-full flex-col justify-between gap-1 border border-dashed p-2.5">
      <div>
        <div className="text-xs font-medium">{holder.title}</div>
        <p className="text-muted-foreground text-[11px] leading-snug">{holder.hint}</p>
      </div>
      {"to" in holder.add ? (
        <Link
          {...holder.add.to}
          className={cn(
            buttonVariants({ size: "xs", variant: "outline" }),
            "nodrag nopan self-start",
          )}
        >
          <Plus /> {holder.add.label}
        </Link>
      ) : (
        <Button
          size="xs"
          variant="outline"
          className="nodrag nopan self-start"
          onClick={() => onAction("addStarterRoutes")}
        >
          <Plus /> {holder.add.label}
        </Button>
      )}
    </div>
  );
}

export const nodeTypes = { item: ItemNode, lane: LaneNode, placeholder: PlaceholderNode };
