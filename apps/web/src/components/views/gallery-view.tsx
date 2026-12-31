import type { RecordItem, TypeDef } from "@scrapbook/contract";
import type { ViewConfig } from "@scrapbook/fields/views";
import { useState } from "react";

import { cardFields, fieldById, pictureUrl } from "@/lib/views";

import { RecordFieldLines, RecordTitleLink } from "./record-card";
import { useOpenRecord } from "./use-view-records";

/** Cards in a CSS grid, each with the bound picture (or a title tile without one). */
export function GalleryView({
  type,
  records,
  config,
}: {
  type: TypeDef;
  records: RecordItem[];
  config: ViewConfig;
}) {
  const open = useOpenRecord();
  const imageKey = fieldById(type.fields, config.image)?.key;
  const shown = cardFields(type, config, 3, [config.image]);
  if (records.length === 0) return <Empty />;
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-4">
      {records.map((r) => (
        <article
          key={r.id}
          className="bg-card hover:border-foreground/30 flex cursor-pointer flex-col overflow-hidden border"
          onClick={() => open(r)}
        >
          <Picture src={pictureUrl(r, imageKey)} title={r.title} />
          <div className="grid gap-2 p-3">
            <RecordTitleLink record={r} className="line-clamp-2" />
            <RecordFieldLines record={r} fields={shown} />
          </div>
        </article>
      ))}
    </div>
  );
}

/** A fixed-ratio picture; without one (or if it fails) the title's initial fills the tile. */
function Picture({ src, title }: { src: string | null; title: string | null }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!src || failed === src) {
    return (
      <div className="bg-muted text-muted-foreground flex aspect-[4/3] items-center justify-center text-4xl font-semibold select-none">
        {(title || "?").trim().charAt(0).toUpperCase()}
      </div>
    );
  }
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={() => setFailed(src)}
      className="bg-muted aspect-[4/3] w-full object-cover"
    />
  );
}

function Empty() {
  return <p className="text-muted-foreground border py-6 text-center text-sm">No records.</p>;
}
