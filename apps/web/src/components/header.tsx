import { Link } from "@tanstack/react-router";

import UserMenu from "./user-menu";
import WorkspaceSwitcher from "./workspace-switcher";

const links = [
  { to: "/dashboard", label: "Dashboard" },
  { to: "/types", label: "Types" },
  { to: "/needs-fixing", label: "Needs fixing" },
  { to: "/traits", label: "Traits" },
  { to: "/settings/api-keys", label: "API keys" },
] as const;

export default function Header() {
  return (
    <div>
      <div className="flex flex-row items-center justify-between gap-4 px-4 py-2">
        <nav className="flex flex-wrap items-center gap-4">
          <Link to="/" className="font-semibold">
            scrapbook
          </Link>
          <WorkspaceSwitcher />
          {links.map(({ to, label }) => (
            <Link
              key={to}
              to={to}
              className="text-muted-foreground [&.active]:text-foreground text-sm"
            >
              {label}
            </Link>
          ))}
        </nav>
        <UserMenu />
      </div>
      <hr />
    </div>
  );
}
