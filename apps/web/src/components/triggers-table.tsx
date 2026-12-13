import type { Trigger } from "@scrapbook/contract";
import { Switch } from "@scrapbook/ui/components/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@scrapbook/ui/components/table";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";

import { lastFiredLabel, sortTriggers } from "@/lib/automation";
import { errorMessage } from "@/lib/errors";
import { client, orpc } from "@/utils/orpc";

/** Turns a trigger on or off (the update takes the whole trigger). */
function useToggleTrigger() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (t: Trigger) =>
      client.triggers.update({
        id: t.id,
        name: t.name,
        typeId: t.typeId,
        condition: t.condition,
        destinationId: t.destinationId,
        enabled: !t.enabled,
      }),
    onSuccess: async (saved) => {
      toast.success(`${saved.name} ${saved.enabled ? "enabled" : "disabled"}`);
      await queryClient.invalidateQueries({ queryKey: orpc.triggers.key() });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
}

/** Triggers as a table; rows open the trigger. `hideType` on a type's own page. */
export function TriggersTable({
  triggers,
  hideType,
  empty = "No triggers yet.",
}: {
  triggers: Trigger[];
  hideType?: boolean;
  empty?: string;
}) {
  const navigate = useNavigate();
  const toggle = useToggleTrigger();
  const stop = (e: React.MouseEvent) => e.stopPropagation();
  const cols = hideType ? 6 : 7;

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Name</TableHead>
          {!hideType && <TableHead>Type</TableHead>}
          <TableHead>Condition</TableHead>
          <TableHead>Destination</TableHead>
          <TableHead className="text-right" title="Sends started in the last 30 days">
            Fires (30 d)
          </TableHead>
          <TableHead>Last fired</TableHead>
          <TableHead>Enabled</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {sortTriggers(triggers).map((t) => (
          <TableRow
            key={t.id}
            className="cursor-pointer"
            onClick={() =>
              void navigate({ to: "/triggers/$triggerId", params: { triggerId: t.id } })
            }
          >
            <TableCell className="max-w-56 truncate font-medium">
              <Link
                to="/triggers/$triggerId"
                params={{ triggerId: t.id }}
                className="hover:underline"
                onClick={stop}
              >
                {t.name}
              </Link>
            </TableCell>
            {!hideType && (
              <TableCell className="max-w-40 truncate">
                <Link
                  to="/types/$typeId"
                  params={{ typeId: t.typeId }}
                  className="hover:underline"
                  onClick={stop}
                >
                  {t.typeName ?? "Untitled type"}
                </Link>
              </TableCell>
            )}
            <TableCell className="max-w-72">
              <code className="bg-muted block truncate px-1 py-0.5 text-xs" title={t.condition}>
                {t.condition}
              </code>
            </TableCell>
            <TableCell className="max-w-48 truncate">
              <Link
                to="/destinations/$destinationId"
                params={{ destinationId: t.destinationId }}
                className="hover:underline"
                onClick={stop}
              >
                → {t.destinationName ?? "Untitled destination"}
              </Link>
            </TableCell>
            <TableCell className="text-right tabular-nums">{t.fires}</TableCell>
            <TableCell
              className="text-muted-foreground"
              title={t.lastFiredAt ? new Date(t.lastFiredAt).toLocaleString() : undefined}
            >
              {lastFiredLabel(t.lastFiredAt)}
            </TableCell>
            <TableCell onClick={stop}>
              <Switch
                aria-label={t.enabled ? "Disable trigger" : "Enable trigger"}
                checked={t.enabled}
                disabled={toggle.isPending && toggle.variables?.id === t.id}
                onCheckedChange={() => toggle.mutate(t)}
              />
            </TableCell>
          </TableRow>
        ))}
        {triggers.length === 0 && (
          <TableRow>
            <TableCell colSpan={cols} className="text-muted-foreground py-6 text-center">
              {empty}
            </TableCell>
          </TableRow>
        )}
      </TableBody>
    </Table>
  );
}
