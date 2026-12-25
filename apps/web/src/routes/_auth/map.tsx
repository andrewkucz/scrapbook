import { Button, buttonVariants } from "@scrapbook/ui/components/button";
import { useSuspenseQuery } from "@tanstack/react-query";
import { ClientOnly, Link, createFileRoute } from "@tanstack/react-router";
import { Suspense, lazy } from "react";

import Loader from "@/components/loader";
import { isEmptyMap } from "@/components/map/model";
import { useAddStarterRoutes } from "@/components/map/use-map-actions";
import { orpc } from "@/utils/orpc";

// React Flow measures the DOM, so the canvas renders in the browser only.
const MapCanvas = lazy(() => import("@/components/map/map-canvas"));

export const Route = createFileRoute("/_auth/map")({
  loader: ({ context }) => context.queryClient.ensureQueryData(orpc.map.get.queryOptions()),
  component: MapPage,
});

const CanvasFallback = () => (
  <div className="flex h-full items-center justify-center">
    <Loader />
  </div>
);

function MapPage() {
  const { data: map } = useSuspenseQuery(orpc.map.get.queryOptions());
  return (
    <div className="flex h-[calc(100dvh-3rem)] min-h-[28rem] flex-col">
      <div className="grid gap-1 border-b p-4">
        <h1 className="text-2xl font-semibold">Map</h1>
        <p className="text-muted-foreground text-sm">
          How this workspace fits together: what comes in, how it's sorted and stored, and where it
          goes out. Click anything for details; drag from a route or a type onto a destination to
          connect them.
        </p>
        {isEmptyMap(map) && <StartHere />}
      </div>
      <div className="min-h-0 flex-1">
        <ClientOnly fallback={<CanvasFallback />}>
          <Suspense fallback={<CanvasFallback />}>
            <MapCanvas map={map} />
          </Suspense>
        </ClientOnly>
      </div>
    </div>
  );
}

/** A fresh workspace: the three steps that make the map worth looking at. */
function StartHere() {
  const starter = useAddStarterRoutes();
  return (
    <ol className="bg-muted/40 mt-2 grid gap-2 border p-3 text-sm sm:grid-cols-3">
      <li className="grid content-start gap-1">
        <span className="font-medium">1. Add a type</span>
        <span className="text-muted-foreground text-xs">A list of records with your fields.</span>
        <span className="flex flex-wrap gap-1">
          <Link to="/types/library" className={buttonVariants({ size: "xs" })}>
            From the library
          </Link>
          <Link to="/types/new" className={buttonVariants({ size: "xs", variant: "outline" })}>
            From scratch
          </Link>
        </span>
      </li>
      <li className="grid content-start gap-1">
        <span className="font-medium">2. Add categories</span>
        <span className="text-muted-foreground text-xs">
          Where inbox items can go. Then drag each route onto a type here.
        </span>
        <span>
          <Button
            size="xs"
            variant="outline"
            disabled={starter.isPending}
            onClick={() => starter.mutate(undefined)}
          >
            Add starter routes
          </Button>
        </span>
      </li>
      <li className="grid content-start gap-1">
        <span className="font-medium">3. Capture something</span>
        <span className="text-muted-foreground text-xs">
          Paste a link in the inbox, or share one from your phone.
        </span>
        <span>
          <Link to="/inbox" className={buttonVariants({ size: "xs", variant: "outline" })}>
            Open the inbox
          </Link>
        </span>
      </li>
    </ol>
  );
}
