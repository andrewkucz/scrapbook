import type { Digest } from "@scrapbook/contract";
import { Button, buttonVariants } from "@scrapbook/ui/components/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@scrapbook/ui/components/empty";
import { Switch } from "@scrapbook/ui/components/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@scrapbook/ui/components/table";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { Plus, Send } from "lucide-react";
import { toast } from "sonner";

import { useSendDigest } from "@/components/digest-editor";
import { lastFiredLabel } from "@/lib/automation";
import { scheduleLabel, toggledInput } from "@/lib/digests";
import { errorMessage } from "@/lib/errors";
import { client, orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/digests/")({
  loader: ({ context }) => context.queryClient.ensureQueryData(orpc.digests.list.queryOptions()),
  component: DigestsPage,
});

function DigestsPage() {
  const { data: digests } = useSuspenseQuery(orpc.digests.list.queryOptions());

  return (
    <div className="mx-auto grid w-full max-w-6xl content-start gap-4 p-4">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Digests</h1>
        <Link to="/digests/new" className={buttonVariants()}>
          <Plus /> New digest
        </Link>
      </div>
      <p className="text-muted-foreground text-sm">
        A digest renders <Link to="/dashboard">dashboard</Link> tiles on a schedule and sends them
        through a <Link to="/destinations">destination</Link>, e.g. a webhook to ntfy or a chat, or
        an action that creates a to-do. Each send is a run in the <Link to="/runs">job log</Link>.
      </p>

      {digests.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No digests yet</EmptyTitle>
            <EmptyDescription>
              For example: every morning at 8, post what's due today to a chat webhook.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent className="flex-row justify-center">
            <Link to="/digests/new" className={buttonVariants()}>
              New digest
            </Link>
            <Link
              to="/connectors/new"
              search={{ kind: "webhook" }}
              className={buttonVariants({ variant: "outline" })}
            >
              Add a webhook
            </Link>
          </EmptyContent>
        </Empty>
      ) : (
        <div className="border">
          <DigestsTable digests={digests} />
        </div>
      )}
    </div>
  );
}

/** Turns a digest on or off (the update takes the whole digest). */
function useToggleDigest() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (d: Digest) => client.digests.update(toggledInput(d)),
    onSuccess: async (saved) => {
      toast.success(`${saved.name} ${saved.enabled ? "enabled" : "disabled"}`);
      await queryClient.invalidateQueries({ queryKey: orpc.digests.key() });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
}

function DigestsTable({ digests }: { digests: Digest[] }) {
  const navigate = useNavigate();
  const toggle = useToggleDigest();
  const send = useSendDigest();
  const stop = (e: React.MouseEvent) => e.stopPropagation();
  const sorted = [...digests].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { numeric: true }),
  );

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Name</TableHead>
          <TableHead>Destination</TableHead>
          <TableHead>Schedule</TableHead>
          <TableHead>Last sent</TableHead>
          <TableHead>Enabled</TableHead>
          <TableHead className="sr-only">Send now</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {sorted.map((d) => (
          <TableRow
            key={d.id}
            className="cursor-pointer"
            onClick={() => void navigate({ to: "/digests/$digestId", params: { digestId: d.id } })}
          >
            <TableCell className="max-w-56 truncate font-medium">
              <Link
                to="/digests/$digestId"
                params={{ digestId: d.id }}
                className="hover:underline"
                onClick={stop}
              >
                {d.name}
              </Link>
            </TableCell>
            <TableCell className="max-w-48 truncate">
              <Link
                to="/destinations/$destinationId"
                params={{ destinationId: d.destinationId }}
                className="hover:underline"
                onClick={stop}
              >
                → {d.destinationName ?? "Untitled destination"}
              </Link>
            </TableCell>
            <TableCell>{scheduleLabel(d)}</TableCell>
            <TableCell
              className="text-muted-foreground"
              title={d.lastSentAt ? new Date(d.lastSentAt).toLocaleString() : undefined}
            >
              {d.lastRunId ? (
                <Link
                  to="/runs/$runId"
                  params={{ runId: d.lastRunId }}
                  className="hover:underline"
                  onClick={stop}
                >
                  {lastFiredLabel(d.lastSentAt)}
                </Link>
              ) : (
                lastFiredLabel(d.lastSentAt)
              )}
            </TableCell>
            <TableCell onClick={stop}>
              <Switch
                aria-label={d.enabled ? "Disable digest" : "Enable digest"}
                checked={d.enabled}
                disabled={toggle.isPending && toggle.variables?.id === d.id}
                onCheckedChange={() => toggle.mutate(d)}
              />
            </TableCell>
            <TableCell className="text-right" onClick={stop}>
              <Button
                size="sm"
                variant="outline"
                disabled={send.isPending && send.variables?.id === d.id}
                onClick={() => send.mutate(d)}
              >
                <Send /> Send now
              </Button>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
