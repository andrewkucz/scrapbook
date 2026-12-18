import type { LucideIcon } from "lucide-react";
import {
  Archive,
  Bot,
  Cable,
  FileInput,
  FileOutput,
  Globe,
  History,
  Inbox,
  LayoutDashboard,
  ListFilter,
  Newspaper,
  Plug,
  Puzzle,
  Scale,
  Send,
  Settings,
  Shapes,
  Signpost,
  Sparkles,
  TriangleAlert,
  Zap,
} from "lucide-react";

export type NavItem = { to: string; label: string; icon: LucideIcon };
export type NavGroup = { label: string | null; items: NavItem[] };

/**
 * The sidebar: the inbox and dashboard, records and their shapes, where items go, moving data
 * in and out, the logs, then workspace settings. API keys live in the account menu.
 */
export const NAV: NavGroup[] = [
  {
    label: null,
    items: [
      { to: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
      { to: "/inbox", label: "Inbox", icon: Inbox },
    ],
  },
  {
    label: "Data",
    items: [
      { to: "/types", label: "Types", icon: Shapes },
      { to: "/traits", label: "Traits", icon: Puzzle },
      { to: "/needs-fixing", label: "Needs fixing", icon: TriangleAlert },
    ],
  },
  {
    label: "Automation",
    items: [
      { to: "/routes", label: "Routes", icon: Signpost },
      { to: "/rules", label: "Rules", icon: ListFilter },
      { to: "/triggers", label: "Triggers", icon: Zap },
      { to: "/digests", label: "Digests", icon: Newspaper },
    ],
  },
  {
    label: "Integrations",
    items: [
      { to: "/connectors", label: "Connectors", icon: Plug },
      { to: "/sites", label: "Sites", icon: Globe },
      { to: "/destinations", label: "Destinations", icon: Send },
      { to: "/importers", label: "Importers", icon: FileInput },
      { to: "/exporters", label: "Exporters", icon: FileOutput },
      { to: "/enrichers", label: "Enrichers", icon: Sparkles },
    ],
  },
  {
    label: "Activity",
    items: [
      { to: "/runs", label: "Runs", icon: History },
      { to: "/decisions", label: "Decisions", icon: Scale },
    ],
  },
  {
    label: "Settings",
    items: [
      { to: "/settings/workspace", label: "Workspace", icon: Settings },
      { to: "/settings/agents", label: "Agents", icon: Bot },
      { to: "/settings/bridge", label: "Bridge", icon: Cable },
      { to: "/settings/export", label: "Export", icon: Archive },
    ],
  },
];

/** Pages reached from the account menu rather than the sidebar. */
const EXTRA: Array<{ group: string | null; item: Omit<NavItem, "icon"> }> = [
  { group: "Account", item: { to: "/settings/api-keys", label: "API keys" } },
  { group: "Data", item: { to: "/records", label: "Records" } },
];

export function isActive(pathname: string, to: string): boolean {
  return pathname === to || pathname.startsWith(`${to}/`);
}

/** The group and page a path belongs to, for the header breadcrumb. */
export function sectionFor(
  pathname: string,
): { group: string | null; label: string; to: string } | null {
  const all = [...NAV.flatMap((g) => g.items.map((item) => ({ group: g.label, item }))), ...EXTRA];
  const hit = all
    .filter(({ item }) => isActive(pathname, item.to))
    .toSorted((a, b) => b.item.to.length - a.item.to.length)[0];
  return hit ? { group: hit.group, label: hit.item.label, to: hit.item.to } : null;
}
