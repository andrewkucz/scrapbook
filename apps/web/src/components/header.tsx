import { Link } from "@tanstack/react-router";

import UserMenu from "./user-menu";
import WorkspaceSwitcher from "./workspace-switcher";

/** Records and their shapes, then integrations. API keys live in the user menu. */
const groups = [
  [
    { to: "/dashboard", label: "Dashboard" },
    { to: "/types", label: "Types" },
    { to: "/needs-fixing", label: "Needs fixing" },
    { to: "/traits", label: "Traits" },
  ],
  [
    { to: "/connectors", label: "Connectors" },
    { to: "/destinations", label: "Destinations" },
    { to: "/runs", label: "Runs" },
  ],
] as const;

export default function Header() {
  return (
    <div>
      <div className="flex flex-row items-center justify-between gap-4 px-4 py-2">
        <nav className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <Link to="/" className="font-semibold">
            scrapbook
          </Link>
          <WorkspaceSwitcher />
          {groups.map((links, i) => (
            <span
              key={i}
              className={`flex flex-wrap items-center gap-4 ${i > 0 ? "border-l pl-4" : ""}`}
            >
              {links.map(({ to, label }) => (
                <Link
                  key={to}
                  to={to}
                  className="text-muted-foreground [&.active]:text-foreground text-sm"
                >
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
