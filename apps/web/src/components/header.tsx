import { useQuery } from "@tanstack/react-query";
import { Link, useMatch } from "@tanstack/react-router";

import { tabCount } from "@/lib/inbox";
import { orpc } from "@/utils/orpc";

import UserMenu from "./user-menu";
import WorkspaceSwitcher from "./workspace-switcher";

/**
 * The inbox, records and their shapes, where items go (routes and rules, then integrations),
 * moving data in and out (importers, exporters, enrichers), and the logs. API keys live in the user menu.
 */
const groups = [
  [
    { to: "/dashboard", label: "Dashboard" },
    { to: "/types", label: "Types" },
    { to: "/needs-fixing", label: "Needs fixing" },
    { to: "/traits", label: "Traits" },
  ],
  [
    { to: "/routes", label: "Routes" },
    { to: "/rules", label: "Rules" },
    { to: "/connectors", label: "Connectors" },
    { to: "/destinations", label: "Destinations" },
    { to: "/triggers", label: "Triggers" },
    { to: "/digests", label: "Digests" },
  ],
  [
    { to: "/importers", label: "Importers" },
    { to: "/exporters", label: "Exporters" },
    { to: "/enrichers", label: "Enrichers" },
  ],
  [
    { to: "/runs", label: "Runs" },
    { to: "/decisions", label: "Decisions" },
  ],
] as const;

const linkClass = "text-muted-foreground [&.active]:text-foreground text-sm";

/** Inbox, with the number of open items once signed in. */
function InboxLink() {
  const signedIn = !!useMatch({ from: "/_auth", shouldThrow: false });
  const stats = useQuery({
    ...orpc.inbox.stats.queryOptions(),
    enabled: signedIn,
    refetchInterval: 30_000,
  });
  const open = signedIn ? tabCount(stats.data?.open, "open") : 0;
  return (
    <Link to="/inbox" className={`${linkClass} flex items-center gap-1.5 font-medium`}>
      Inbox
      {open > 0 && (
        <span className="bg-primary text-primary-foreground min-w-5 px-1 text-center text-xs tabular-nums">
          {open}
        </span>
      )}
    </Link>
  );
}

export default function Header() {
  return (
    <div>
      <div className="flex flex-row items-center justify-between gap-4 px-4 py-2">
        <nav className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <Link to="/" className="font-semibold">
            scrapbook
          </Link>
          <WorkspaceSwitcher />
          <span className="border-l pl-4">
            <InboxLink />
          </span>
          {groups.map((links, i) => (
            <span key={i} className="flex flex-wrap items-center gap-4 border-l pl-4">
              {links.map(({ to, label }) => (
                <Link key={to} to={to} className={linkClass}>
                  {label}
                </Link>
              ))}
            </span>
          ))}
        </nav>
        <UserMenu />
      </div>
      <hr />
    </div>
  );
}
