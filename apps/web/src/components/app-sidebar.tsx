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
import { NAV, type NavItem, isActive } from "@/lib/nav";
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

function NavLink({ item, pathname, badge }: { item: NavItem; pathname: string; badge?: number }) {
  const Icon = item.icon;
  return (
    <>
      <SidebarMenuButton
        isActive={isActive(pathname, item.to)}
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
              {group.items.map((item) => (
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
        <NavUser />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
