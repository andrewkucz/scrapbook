import { Link } from "@tanstack/react-router";

import UserMenu from "./user-menu";

const links = [
  { to: "/", label: "Home" },
  { to: "/dashboard", label: "Dashboard" },
  { to: "/settings/api-keys", label: "API keys" },
] as const;

export default function Header() {
  return (
    <div>
      <div className="flex flex-row items-center justify-between px-4 py-2">
        <nav className="flex items-center gap-4">
          <span className="font-semibold">scrapbook</span>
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
