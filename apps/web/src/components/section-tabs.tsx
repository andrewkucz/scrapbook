import { cn } from "@scrapbook/ui/lib/utils";
import { Link } from "@tanstack/react-router";

import type { NavSection, NavTab } from "@/lib/nav";

/** The pages of one sidebar section, as tabs under the header. */
export function SectionTabs({ section, current }: { section: NavSection; current: NavTab }) {
  if (!section.tabs?.length) return null;
  return (
    <nav
      aria-label={section.label}
      className="flex items-center gap-1 overflow-x-auto border-b px-4 [scrollbar-width:none]"
    >
      {section.tabs.map((tab) => (
        <Link
          key={tab.to}
          to={tab.to}
          aria-current={tab === current ? "page" : undefined}
          className={cn(
            "text-muted-foreground hover:text-foreground -mb-px shrink-0 border-b-2 border-transparent px-2.5 py-2 text-sm",
            tab === current && "border-foreground text-foreground",
          )}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
