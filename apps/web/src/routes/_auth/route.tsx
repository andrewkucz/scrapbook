import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@scrapbook/ui/components/breadcrumb";
import { Separator } from "@scrapbook/ui/components/separator";
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@scrapbook/ui/components/sidebar";
import { Link, Outlet, createFileRoute, redirect, useLocation } from "@tanstack/react-router";

import { AppSidebar } from "@/components/app-sidebar";
import { FeedbackWidget } from "@/components/feedback-widget";
import { sectionFor } from "@/lib/nav";
import { readSidebarOpen } from "@/lib/sidebar-state";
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

/** Where the current page sits in the sidebar: its group, then the page. */
function PageBreadcrumb() {
  const { pathname } = useLocation();
  const section = sectionFor(pathname);
  if (!section) return null;
  const deeper = pathname !== section.to;
  return (
    <Breadcrumb>
      <BreadcrumbList>
        {section.group && (
          <>
            <BreadcrumbItem className="hidden md:block">{section.group}</BreadcrumbItem>
            <BreadcrumbSeparator className="hidden md:block" />
          </>
        )}
        <BreadcrumbItem>
          {deeper ? (
            <BreadcrumbLink render={<Link to={section.to} />}>{section.label}</BreadcrumbLink>
          ) : (
            <BreadcrumbPage>{section.label}</BreadcrumbPage>
          )}
        </BreadcrumbItem>
      </BreadcrumbList>
    </Breadcrumb>
  );
}

function AuthLayout() {
  const { me } = Route.useRouteContext();
  const { sidebarOpen } = Route.useLoaderData();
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
          <PageBreadcrumb />
        </header>
        <div className="min-h-0 flex-1">
          <Outlet />
        </div>
      </SidebarInset>
      <FeedbackWidget />
    </SidebarProvider>
  );
}
