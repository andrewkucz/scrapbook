import type { RecordItem, TypeDef } from "@scrapbook/contract";
import type { ViewConfig } from "@scrapbook/fields/views";
import { ClientOnly } from "@tanstack/react-router";
import { Suspense, lazy, useMemo } from "react";

import Loader from "@/components/loader";
import { fieldById, mapPoints } from "@/lib/views";

import { useOpenRecord } from "./use-view-records";

const MapCanvas = lazy(() => import("./map-canvas"));

const MapFallback = () => (
  <div className="bg-muted/40 flex h-[32rem] items-center justify-center border">
    <Loader />
  </div>
);

/** Records with a location as pins; the popup links to the record. */
export function MapView({
  type,
  records,
  config,
}: {
  type: TypeDef;
  records: RecordItem[];
  config: ViewConfig;
}) {
  const geoKey = fieldById(type.fields, config.geo)?.key ?? "";
  const open = useOpenRecord();
  const { pins, missing } = useMemo(() => {
    const { points, missing } = mapPoints(records, geoKey);
    return {
      pins: points.map(({ record, point }) => ({
        id: record.id,
        title: record.title || "Untitled",
        point,
      })),
      missing,
    };
  }, [records, geoKey]);

  return (
    <div className="grid gap-2">
      {missing > 0 && (
        <p className="text-muted-foreground text-sm">
          {missing} record{missing === 1 ? " has" : "s have"} no location and{" "}
          {missing === 1 ? "isn't" : "aren't"} shown.
        </p>
      )}
      <ClientOnly fallback={<MapFallback />}>
        <Suspense fallback={<MapFallback />}>
          <MapCanvas pins={pins} onOpen={(id) => open({ id })} />
        </Suspense>
      </ClientOnly>
    </div>
  );
}
