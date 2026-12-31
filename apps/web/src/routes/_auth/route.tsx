import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@scrapbook/ui/components/breadcrumb";
import { Separator } from "@scrapbook/ui/components/separator";
import { cn } from "@scrapbook/ui/lib/utils";
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@scrapbook/ui/components/sidebar";
import { Fragment } from "react";
import { Link, Outlet, createFileRoute, redirect, useLocation } from "@tanstack/react-router";

import { AppSidebar } from "@/components/app-sidebar";
import { FeedbackWidget } from "@/components/feedback-widget";
import { HelpButton } from "@/components/help";
import { SectionTabs } from "@/components/section-tabs";
import { locate } from "@/lib/nav";
import { readSidebarOpen } from "@/lib/sidebar-state";
import { useNavPath } from "@/lib/use-nav-path";
import { orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth")({
  component: AuthLayout,
  beforeLoad: async ({ context }) => {
    // Always fresh (it carries the current workspace); cached so the header can read it too.
    const me = await context.queryClient
      .fetchQuery({ ...orpc.me.get.queryOptions(), staleTime: 0 })
      .catch(() => null);
    if (!me) throw redirect({ to: "/login" });
    return { me };
  },
  loader: () => ({ sidebarOpen: readSidebarOpen() }),
});

/** Where the current page sits: its group, its section, and the tab within it. */
function PageBreadcrumb({ where }: { where: NonNullable<ReturnType<typeof locate>> }) {
  const { pathname } = useLocation();
  const { group, section, tab } = where;
  const crumbs: Array<{ label: string; to: string }> = [{ label: section.label, to: section.to }];
  if (tab && tab.label !== section.label) crumbs.push({ label: tab.label, to: tab.to });
  const last = crumbs.at(-1)!;
  const deeper = pathname !== last.to;
  return (
    <Breadcrumb className="min-w-0">
      <BreadcrumbList className="flex-nowrap">
        {group && (
          <>
            <BreadcrumbItem className="hidden md:block">{group}</BreadcrumbItem>
            <BreadcrumbSeparator className="hidden md:block" />
          </>
        )}
        {crumbs.map((c, i) => {
          const isLast = i === crumbs.length - 1;
          return (
            <Fragment key={c.to}>
              {i > 0 && <BreadcrumbSeparator />}
              <BreadcrumbItem className={cn(!isLast && "hidden sm:inline-flex")}>
                {isLast && !deeper ? (
                  <BreadcrumbPage>{c.label}</BreadcrumbPage>
                ) : (
                  <BreadcrumbLink render={<Link to={c.to} />}>{c.label}</BreadcrumbLink>
                )}
              </BreadcrumbItem>
            </Fragment>
          );
        })}
      </BreadcrumbList>
    </Breadcrumb>
  );
}

function AuthLayout() {
  const { me } = Route.useRouteContext();
  const { sidebarOpen } = Route.useLoaderData();
  const pathname = useNavPath();
  const where = locate(pathname);
  const help = where?.tab?.help ?? where?.section.help;
  return (
    <SidebarProvider defaultOpen={sidebarOpen}>
      <AppSidebar me={me} />
      <SidebarInset className="min-w-0">
        <header className="bg-background sticky top-0 z-10 flex h-12 shrink-0 items-center gap-2 border-b px-4">
          <SidebarTrigger className="-ml-1" />
          <Separator
            orientation="vertical"
            className="mr-2 data-vertical:h-4 data-vertical:self-center"
          />
          {where && <PageBreadcrumb where={where} />}
          {help && <HelpButton topic={help} label="About this page" className="ml-auto" />}
        </header>
        {where?.tab && where.section.tabs && pathname === where.tab.to && (
          <SectionTabs section={where.section} current={where.tab} />
        )}
        <div className="min-h-0 flex-1">
          <Outlet />
        </div>
      </SidebarInset>
      <FeedbackWidget />
    </SidebarProvider>
  );
}
