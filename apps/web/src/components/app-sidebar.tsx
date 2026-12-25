import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarRail,
} from "@scrapbook/ui/components/sidebar";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "@tanstack/react-router";

import { tabCount } from "@/lib/inbox";
import {
  ArrowLeftRight,
  BookOpen,
  Cable,
  Inbox,
  LayoutDashboard,
  type LucideIcon,
  Network,
  Send,
  Settings,
  Shapes,
  Signpost,
} from "lucide-react";

import { GUIDE, NAV, type NavIcon, type NavSection, isActive, isSectionActive } from "@/lib/nav";
import { orpc } from "@/utils/orpc";

import { NavUser } from "./nav-user";
import WorkspaceSwitcher, { type Me } from "./workspace-switcher";

/** Open inbox items, refreshed every 30 seconds. */
function useInboxCount(): number {
  const stats = useQuery({ ...orpc.inbox.stats.queryOptions(), refetchInterval: 30_000 });
  return tabCount(stats.data?.open, "open");
}

/** Each type, under "Types", so its records are one click away. */
function TypeLinks({ pathname }: { pathname: string }) {
  const types = useQuery(orpc.types.list.queryOptions());
  if (!types.data?.length) return null;
  return (
    <SidebarMenuSub>
      {types.data.map((t) => {
        const to = `/types/${t.id}`;
        return (
          <SidebarMenuSubItem key={t.id}>
            <SidebarMenuSubButton
              isActive={isActive(pathname, to) && !pathname.endsWith("/edit")}
              render={<Link to="/types/$typeId" params={{ typeId: t.id }} />}
            >
              <span className="w-4 shrink-0 text-center">{t.icon || "•"}</span>
              <span className="truncate">{t.name}</span>
            </SidebarMenuSubButton>
          </SidebarMenuSubItem>
        );
      })}
    </SidebarMenuSub>
  );
}

const ICONS: Record<NavIcon, LucideIcon> = {
  home: LayoutDashboard,
  inbox: Inbox,
  map: Network,
  types: Shapes,
  sorting: Signpost,
  sending: Send,
  transfer: ArrowLeftRight,
  connections: Cable,
  settings: Settings,
  guide: BookOpen,
};

function NavLink({
  item,
  pathname,
  badge,
}: {
  item: NavSection;
  pathname: string;
  badge?: number;
}) {
  const Icon = ICONS[item.icon];
  return (
    <>
      <SidebarMenuButton
        isActive={isSectionActive(pathname, item)}
        tooltip={item.label}
        render={<Link to={item.to} />}
      >
        <Icon />
        <span>{item.label}</span>
      </SidebarMenuButton>
      {badge ? <SidebarMenuBadge className="tabular-nums">{badge}</SidebarMenuBadge> : null}
    </>
  );
}

export function AppSidebar({ me }: { me: Me }) {
  const { pathname } = useLocation();
  const inbox = useInboxCount();

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <WorkspaceSwitcher me={me} />
      </SidebarHeader>
      <SidebarContent>
        {NAV.map((group, i) => (
          <SidebarGroup key={group.label ?? i}>
            {group.label && <SidebarGroupLabel>{group.label}</SidebarGroupLabel>}
            <SidebarMenu>
              {group.sections.map((item) => (
                <SidebarMenuItem key={item.to}>
                  <NavLink
                    item={item}
                    pathname={pathname}
                    badge={item.to === "/inbox" ? inbox : undefined}
                  />
                  {item.to === "/types" && <TypeLinks pathname={pathname} />}
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroup>
        ))}
      </SidebarContent>
      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <NavLink item={GUIDE} pathname={pathname} />
          </SidebarMenuItem>
        </SidebarMenu>
        <NavUser />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
