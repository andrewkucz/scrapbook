import type { Destination, Run } from "@scrapbook/contract";
import { Button } from "@scrapbook/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@scrapbook/ui/components/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@scrapbook/ui/components/dropdown-menu";
import { Input } from "@scrapbook/ui/components/input";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Send } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "@/lib/errors";
import { isHttpUrl } from "@/lib/integrations";
import { client, orpc } from "@/utils/orpc";

/**
 * Sends a record or URL to a destination. The send only queues a run; the toast links to it
 * so the result (and the item it created) is one click away.
 */
export function useSend() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; recordId?: string; url?: string }) =>
      client.destinations.send(input),
    onSuccess: async (run: Run) => {
      toast.success(`Queued for ${run.destinationName ?? "the destination"}`, {
        action: {
          label: "View run",
          onClick: () => void navigate({ to: "/runs/$runId", params: { runId: run.id } }),
        },
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: orpc.runs.key() }),
        queryClient.invalidateQueries({ queryKey: orpc.destinations.key() }),
        queryClient.invalidateQueries({ queryKey: orpc.connectors.key() }),
      ]);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
}

/** A URL field and a Send button. */
export function SendUrlForm({
  destinationId,
  onSent,
  autoFocus,
}: {
  destinationId: string;
  onSent?: (run: Run) => void;
  autoFocus?: boolean;
}) {
  const [url, setUrl] = useState("");
  const send = useSend();
  const invalid = url.trim() !== "" && !isHttpUrl(url.trim());
  return (
    <form
      className="grid gap-1"
      onSubmit={(e) => {
        e.preventDefault();
        send.mutate(
          { id: destinationId, url: url.trim() },
          {
            onSuccess: (run) => {
              setUrl("");
              onSent?.(run);
            },
          },
        );
      }}
    >
      <div className="flex gap-2">
        <Input
          type="url"
          placeholder="https://…"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          aria-invalid={invalid || undefined}
          autoFocus={autoFocus}
        />
        <Button type="submit" disabled={!url.trim() || invalid || send.isPending}>
          <Send /> Send
        </Button>
      </div>
      {invalid && <p className="text-destructive text-xs">Enter a full http(s) URL.</p>}
    </form>
  );
}

/** "Send a URL" button that opens the form in a dialog (for list rows). */
export function SendUrlDialogButton({ destination }: { destination: Destination }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <Send /> Send a URL
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Send to {destination.name}</DialogTitle>
            <DialogDescription>
              The mapping sees the URL as <code>url</code>; <code>record</code> is null.
            </DialogDescription>
          </DialogHeader>
          <SendUrlForm destinationId={destination.id} autoFocus onSent={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </>
  );
}

/** "Send to…" menu on a record page: the destinations offered for the record's type. */
export function SendRecordMenu({ recordId, typeId }: { recordId: string; typeId: string | null }) {
  const destinations = useQuery(
    orpc.destinations.list.queryOptions({ input: typeId ? { typeId } : {} }),
  );
  const send = useSend();
  // Without a type, only destinations offered for every type apply.
  const offered = (destinations.data ?? []).filter((d) => typeId || d.typeId === null);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" disabled={send.isPending} />}>
        <Send /> Send to…
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Destinations</DropdownMenuLabel>
          {offered.map((d) => (
            <DropdownMenuItem
              key={d.id}
              disabled={!d.action}
              onClick={() => send.mutate({ id: d.id, recordId })}
            >
              <span className="grid">
                <span>{d.name}</span>
                <span className="text-muted-foreground text-xs">
                  {d.action?.title ?? "Action missing"}
                  {d.accountLabel ? ` · ${d.accountLabel}` : ""}
                </span>
              </span>
            </DropdownMenuItem>
          ))}
          {destinations.isSuccess && offered.length === 0 && (
            <DropdownMenuItem disabled>None offered for this type</DropdownMenuItem>
          )}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          render={<Link to="/destinations/new" search={typeId ? { typeId } : {}} />}
        >
          New destination…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
