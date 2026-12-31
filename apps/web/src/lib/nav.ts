import type { HelpId } from "./help";

/** One page inside a section, shown as a tab. */
export type NavTab = {
  to: string;
  label: string;
  help: HelpId;
  /** Extra path prefixes that belong to this tab (detail pages under another URL). */
  also?: string[];
};

/** One sidebar entry. A section with tabs groups several pages under one name. */
export type NavSection = {
  to: string;
  label: string;
  /** Its sidebar icon, by name (`components/app-sidebar.tsx` maps names to icons). */
  icon: NavIcon;
  help: HelpId;
  tabs?: NavTab[];
  also?: string[];
};

export type NavIcon =
  | "home"
  | "inbox"
  | "map"
  | "lists"
  | "types"
  | "sorting"
  | "sending"
  | "transfer"
  | "connections"
  | "settings"
  | "guide";

export type NavGroup = { label: string | null; sections: NavSection[] };

/**
 * The sidebar follows the data: capture and look (Home, Inbox, Map), what's stored (Lists, Types),
 * how it moves (Sorting, Sending, Import & export), then what everything relies on.
 */
export const NAV: NavGroup[] = [
  {
    label: null,
    sections: [
      { to: "/dashboard", label: "Home", icon: "home", help: "dashboard" },
      { to: "/inbox", label: "Inbox", icon: "inbox", help: "inbox" },
      { to: "/map", label: "Map", icon: "map", help: "map" },
    ],
  },
  {
    label: "Data",
    sections: [
      { to: "/lists", label: "Lists", icon: "lists", help: "list" },
      {
        to: "/types",
        label: "Types",
        icon: "types",
        help: "type",
        tabs: [
          { to: "/types", label: "Types", help: "type", also: ["/records"] },
          { to: "/traits", label: "Traits", help: "trait" },
          { to: "/enrichers", label: "Lookups", help: "lookup" },
          { to: "/types/library", label: "Library", help: "library" },
          { to: "/needs-fixing", label: "Needs fixing", help: "needsFixing" },
        ],
      },
    ],
  },
  {
    label: "Flow",
    sections: [
      {
        to: "/routes",
        label: "Sorting",
        icon: "sorting",
        help: "classifier",
        tabs: [
          { to: "/routes", label: "Categories", help: "category" },
          { to: "/rules", label: "Rules", help: "rule" },
          { to: "/decisions", label: "History", help: "history" },
          { to: "/decisions/evals", label: "Accuracy", help: "accuracy" },
        ],
      },
      {
        to: "/destinations",
        label: "Sending",
        icon: "sending",
        help: "destination",
        tabs: [
          { to: "/destinations", label: "Destinations", help: "destination" },
          { to: "/triggers", label: "Triggers", help: "trigger" },
          { to: "/digests", label: "Digests", help: "digest" },
          { to: "/runs", label: "Send log", help: "log" },
        ],
      },
      {
        to: "/importers",
        label: "Import & export",
        icon: "transfer",
        help: "import",
        tabs: [
          { to: "/importers", label: "Imports", help: "import" },
          { to: "/exporters", label: "Exports", help: "export" },
          { to: "/settings/export", label: "Backup", help: "backup" },
        ],
      },
    ],
  },
  {
    label: "Setup",
    sections: [
      {
        to: "/connectors",
        label: "Connections",
        icon: "connections",
        help: "app",
        tabs: [
          { to: "/connectors", label: "Apps", help: "app" },
          { to: "/sites", label: "Websites", help: "website" },
          { to: "/settings/agents", label: "Agent access", help: "agent" },
          { to: "/settings/api-keys", label: "API keys", help: "apiKey" },
        ],
      },
      { to: "/settings/workspace", label: "Settings", icon: "settings", help: "workspace" },
    ],
  },
];

/** Reached from the sidebar footer. */
export const GUIDE: NavSection = { to: "/help", label: "Guide", icon: "guide", help: "map" };

export function isActive(pathname: string, to: string): boolean {
  return pathname === to || pathname.startsWith(`${to}/`);
}

/**
 * The path to place in the nav. A list is a type (ADR 0043), so its pages are under `/types`,
 * but they belong to Lists.
 */
export function navPath(pathname: string, listIds: ReadonlySet<string>): string {
  const [, root, id] = pathname.split("/");
  return root === "types" && id && listIds.has(id)
    ? `/lists${pathname.slice("/types".length)}`
    : pathname;
}

type Hit = { section: NavSection; group: string | null; tab: NavTab | null; length: number };

function prefixes(entry: { to: string; also?: string[] }): string[] {
  return [entry.to, ...(entry.also ?? [])];
}

function longest(pathname: string, entry: { to: string; also?: string[] }): number {
  return Math.max(-1, ...prefixes(entry).map((p) => (isActive(pathname, p) ? p.length : -1)));
}

/**
 * The section and tab a path belongs to: the longest matching prefix wins, so
 * `/decisions/evals` is Accuracy, not History, and `/types/library` is Library, not Types.
 */
export function locate(pathname: string): Omit<Hit, "length"> | null {
  let best: Hit | null = null;
  for (const group of [...NAV, { label: null, sections: [GUIDE] }]) {
    for (const section of group.sections) {
      const candidates = section.tabs?.length
        ? section.tabs.map((tab) => ({ tab, length: longest(pathname, tab) }))
        : [{ tab: null, length: longest(pathname, section) }];
      for (const c of candidates) {
        if (c.length > (best?.length ?? -1))
          best = { section, group: group.label, tab: c.tab, length: c.length };
      }
    }
  }
  return best && { section: best.section, group: best.group, tab: best.tab };
}

/** Whether a sidebar entry is the current one. */
export function isSectionActive(pathname: string, section: NavSection): boolean {
  return locate(pathname)?.section === section;
}
