import type { RecordItem, TypeDef } from "@scrapbook/contract";
import { Badge } from "@scrapbook/ui/components/badge";
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { cn } from "@scrapbook/ui/lib/utils";
import { CircleAlert, ExternalLink, Wand2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { EnrichMenu } from "@/components/enrich-flow";
import Loader from "@/components/loader";
import { RecordForm } from "@/components/record-form";
import { RunsTable } from "@/components/runs-table";
import { SendRecordMenu } from "@/components/send-to-destination";
import { enrichmentNote } from "@/lib/auto-enrichment";
import { isPending, pollWhilePending } from "@/lib/integrations";
import { orpc } from "@/utils/orpc";

const RECENT_RUNS = 5;

export const Route = createFileRoute("/_auth/records/$recordId")({
  loader: async ({ context, params }) => {
    const record = await context.queryClient.ensureQueryData(
      orpc.records.get.queryOptions({ input: { id: params.recordId } }),
    );
    if (record.typeId) {
      await context.queryClient.ensureQueryData(
        orpc.types.get.queryOptions({ input: { id: record.typeId } }),
      );
    }
  },
  component: RecordPage,
});

function RecordPage() {
  const { recordId } = Route.useParams();
  const { data: record } = useSuspenseQuery(
    orpc.records.get.queryOptions({ input: { id: recordId } }),
  );
  const type = useQuery({
    ...orpc.types.get.queryOptions({ input: { id: record.typeId ?? "" } }),
    enabled: !!record.typeId,
  });
  const [enrichWith, setEnrichWith] = useState<string | null>(null);

  return (
    <div className="mx-auto grid w-full max-w-2xl content-start gap-4 p-4">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">{record.title ?? "Untitled"}</h1>
        <span className="flex items-center gap-3">
          {type.data && (
            <Link
              to="/types/$typeId"
              params={{ typeId: type.data.id }}
              className="text-muted-foreground text-sm"
            >
              {type.data.icon} {type.data.name}
            </Link>
          )}
          {type.data && (
            <EnrichMenu
              record={record}
              type={type.data}
              openId={enrichWith}
              onOpenIdChange={setEnrichWith}
            />
          )}
          <SendRecordMenu recordId={record.id} typeId={record.typeId} />
        </span>
      </div>
      <p className="text-muted-foreground text-xs">
        Created {new Date(record.createdAt).toLocaleString()} · updated{" "}
        {new Date(record.updatedAt).toLocaleString()}
      </p>
      {type.data && record.enrichment && record.enrichment.length > 0 && (
        <EnrichmentNotes outcomes={record.enrichment} type={type.data} onPick={setEnrichWith} />
      )}
      {!record.typeId ? (
        <pre className="bg-muted overflow-auto p-2 text-xs">
          {JSON.stringify(record.data, null, 2)}
        </pre>
      ) : type.data ? (
        // Remount after a type edit, or when the record changed on the server (an enrich, a
        // refresh), so the form reflects the current fields and values.
        <RecordForm
          key={`${record.id}-${type.data.version}-${record.updatedAt}`}
          type={type.data}
          record={record}
        />
      ) : (
        <Loader />
      )}
      <LinkedItems refs={record.externalRefs} />
      <RecordRuns recordId={record.id} />
    </div>
  );
}

/** What automatic enrichment did when the record was captured (ADR 0027). */
function EnrichmentNotes({
  outcomes,
  type,
  onPick,
}: {
  outcomes: NonNullable<RecordItem["enrichment"]>;
  type: TypeDef;
  onPick: (enricherId: string) => void;
}) {
  return (
    <ul className="text-muted-foreground grid gap-1 text-xs">
      {outcomes.map((o) => {
        const note = enrichmentNote(o, type.fields);
        const Icon = note.tone === "failed" ? CircleAlert : Wand2;
        return (
          <li
            key={o.enricherId}
            className="flex items-start gap-1.5"
            title={`On capture, ${new Date(o.at).toLocaleString()}`}
          >
            <Icon
              className={cn(
                "mt-px size-3.5 shrink-0",
                note.tone === "failed" && "text-destructive",
              )}
            />
            <span className="min-w-0 break-words">
              {note.text}
              {note.pick && (
                <>
                  {" — "}
                  <button
                    type="button"
                    className="text-foreground underline underline-offset-2"
                    onClick={() => onPick(o.enricherId)}
                  >
                    {note.pick}
                  </button>
                </>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** Ids this record has elsewhere: from its external-ref fields and items destinations created. */
function LinkedItems({ refs }: { refs: RecordItem["externalRefs"] }) {
  if (refs.length === 0) return null;
  return (
    <section className="grid gap-2">
      <h2 className="text-lg font-semibold">Linked items</h2>
      <ul className="divide-border grid divide-y border text-sm">
        {refs.map((r) => (
          <li
            key={`${r.origin}:${r.provider}:${r.externalId}`}
            className="flex items-center gap-2 px-3 py-2"
          >
            <code className="text-xs">{r.provider}</code>
            {r.url ? (
              <a
                href={r.url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex min-w-0 items-center gap-1 hover:underline"
              >
                <span className="truncate">{r.externalId}</span>
                <ExternalLink className="size-3.5 shrink-0" />
              </a>
            ) : (
              <span className="truncate">{r.externalId}</span>
            )}
            <Badge variant={r.origin === "action" ? "outline" : "secondary"} className="ml-auto">
              {r.origin === "action" ? "created by a destination" : "from a field"}
            </Badge>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The latest sends of this record. Refreshes the record when one finishes (it may add a link). */
function RecordRuns({ recordId }: { recordId: string }) {
  const runs = useQuery({
    ...orpc.runs.list.queryOptions({ input: { recordId, limit: RECENT_RUNS, offset: 0 } }),
    placeholderData: keepPreviousData,
    refetchInterval: (q) => pollWhilePending(q.state.data?.items),
  });
  const queryClient = useQueryClient();
  const pending = !!runs.data?.items.some((r) => isPending(r.status));
  const wasPending = useRef(pending);
  useEffect(() => {
    if (wasPending.current && !pending) {
      void queryClient.invalidateQueries({
        queryKey: orpc.records.get.queryKey({ input: { id: recordId } }),
      });
    }
    wasPending.current = pending;
  }, [pending, queryClient, recordId]);

  if (!runs.data || runs.data.total === 0) return null;
  return (
    <section className="grid gap-2">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">Sends</h2>
        {runs.data.total > RECENT_RUNS && (
          <Link
            to="/runs"
            search={{ recordId }}
            className="text-muted-foreground text-sm underline"
          >
            Latest {RECENT_RUNS} of {runs.data.total}: view all
          </Link>
        )}
      </div>
      <div className="border">
        <RunsTable runs={runs.data.items} hide={["target"]} />
      </div>
    </section>
  );
}
