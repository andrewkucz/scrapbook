import { type Sighting, inboxStatusSchema } from "@scrapbook/contract";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { FileText, History, Inbox, Send } from "lucide-react";

import { formatAge } from "@/lib/inbox";
import { SIGHTING_KIND_LABEL, sightingLink } from "@/lib/learning";
import { orpc } from "@/utils/orpc";

import { InboxStatusBadge } from "./inbox-badges";
import { RunStatusBadge } from "./integration-badges";

const KIND_ICON = { inbox: Inbox, record: FileText, run: Send } as const;

/**
 * "Where have I seen this URL?": other inbox items, records and sends with the same URL, in
 * this and your other workspaces. Renders nothing until there's something to show.
 */
export function Sightings({ itemId, enabled }: { itemId: string; enabled: boolean }) {
  const me = useQuery(orpc.me.get.queryOptions());
  const sightings = useQuery({
    ...orpc.inbox.sightings.queryOptions({ input: { id: itemId } }),
    enabled,
    staleTime: 60_000,
  });
  const items = sightings.data ?? [];
  if (!enabled || items.length === 0) return null;
  const currentWorkspaceId = me.data?.currentWorkspaceId ?? null;

  return (
    <section className="grid gap-1" aria-label="Seen before">
      <h3 className="text-muted-foreground flex items-center gap-1.5 text-xs font-medium">
        <History className="size-3.5" /> Seen before
      </h3>
      <ul className="grid gap-0.5">
        {items.map((s) => (
          <SightingRow key={`${s.kind}:${s.id}`} s={s} currentWorkspaceId={currentWorkspaceId} />
        ))}
      </ul>
    </section>
  );
}

function SightingRow({
  s,
  currentWorkspaceId,
}: {
  s: Sighting;
  currentWorkspaceId: string | null;
}) {
  const Icon = KIND_ICON[s.kind];
  const link = sightingLink(s, currentWorkspaceId);
  const title = s.title ?? SIGHTING_KIND_LABEL[s.kind];
  const titleClass = "min-w-0 truncate";
  return (
    <li className="flex min-w-0 items-center gap-2 text-xs">
      <Icon
        className="text-muted-foreground size-3.5 shrink-0"
        aria-label={SIGHTING_KIND_LABEL[s.kind]}
      />
      {link ? (
        <Link
          {...link}
          className={`${titleClass} hover:underline`}
          title={title}
          onClick={(e) => e.stopPropagation()}
        >
          {title}
        </Link>
      ) : (
        <span className={titleClass} title={title}>
          {title}
        </span>
      )}
      {s.workspaceId !== currentWorkspaceId && (
        <span className="text-muted-foreground shrink-0" title="In another workspace">
          in <strong className="font-medium">{s.workspaceName}</strong>
        </span>
      )}
      {s.status && <SightingStatus kind={s.kind} status={s.status} />}
      <time
        dateTime={s.at}
        title={new Date(s.at).toLocaleString()}
        className="text-muted-foreground ml-auto shrink-0 tabular-nums"
      >
        {formatAge(s.at)}
      </time>
    </li>
  );
}

function SightingStatus({ kind, status }: { kind: Sighting["kind"]; status: string }) {
  const inboxStatus = kind === "inbox" ? inboxStatusSchema.safeParse(status) : null;
  if (inboxStatus?.success) return <InboxStatusBadge status={inboxStatus.data} />;
  return <RunStatusBadge status={status} />;
}
