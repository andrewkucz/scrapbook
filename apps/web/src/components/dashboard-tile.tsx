import type { RenderedTile } from "@scrapbook/contract";
import { Alert, AlertDescription } from "@scrapbook/ui/components/alert";
import { Button } from "@scrapbook/ui/components/button";
import {
  Card,
  CardAction,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@scrapbook/ui/components/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@scrapbook/ui/components/dropdown-menu";
import { cn } from "@scrapbook/ui/lib/utils";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, ArrowRight, Ellipsis, Pencil, Trash2, TriangleAlert } from "lucide-react";

import { inboxDecisionsLabel, totalLabel } from "@/lib/dashboard";

/** One dashboard tile: its title, a menu (edit, move, delete) and its content. */
export function DashboardTile({
  rendered,
  canMoveLeft,
  canMoveRight,
  onEdit,
  onMove,
  onDelete,
}: {
  rendered: RenderedTile;
  canMoveLeft: boolean;
  canMoveRight: boolean;
  onEdit: () => void;
  onMove: (by: number) => void;
  onDelete: () => void;
}) {
  const { tile } = rendered;
  return (
    <Card size="sm" className="min-h-40">
      <CardHeader>
        <CardTitle className="truncate">{tile.name}</CardTitle>
        <CardAction>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={<Button size="icon-sm" variant="ghost" aria-label={`${tile.name} actions`} />}
            >
              <Ellipsis />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={onEdit}>
                <Pencil /> Edit
              </DropdownMenuItem>
              <DropdownMenuItem disabled={!canMoveLeft} onClick={() => onMove(-1)}>
                <ArrowLeft /> Move left
              </DropdownMenuItem>
              <DropdownMenuItem disabled={!canMoveRight} onClick={() => onMove(1)}>
                <ArrowRight /> Move right
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={onDelete}>
                <Trash2 /> Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </CardAction>
      </CardHeader>
      <TileBody rendered={rendered} />
    </Card>
  );
}

/** A tile's content by kind; also the editor's preview. */
export function TileBody({ rendered }: { rendered: RenderedTile }) {
  if (rendered.error) {
    return (
      <CardContent>
        <Alert variant="destructive">
          <TriangleAlert />
          <AlertDescription className="break-words">{rendered.error}</AlertDescription>
        </Alert>
      </CardContent>
    );
  }
  switch (rendered.tile.kind) {
    case "inbox":
      return <InboxBody rendered={rendered} />;
    case "count":
      return <CountBody rendered={rendered} />;
    case "records":
      return <RecordsBody rendered={rendered} />;
  }
}

function RecordsBody({ rendered }: { rendered: RenderedTile }) {
  const records = rendered.records ?? [];
  return (
    <>
      <CardContent className="flex-1">
        {records.length === 0 ? (
          <p className="text-muted-foreground text-sm">Nothing matches.</p>
        ) : (
          <ul className="grid gap-1.5">
            {records.map((r) => (
              <li key={r.id} className="grid min-w-0">
                <Link
                  to="/records/$recordId"
                  params={{ recordId: r.id }}
                  className="truncate text-sm hover:underline"
                >
                  {r.title || <span className="text-muted-foreground">Untitled</span>}
                </Link>
                {r.line && <span className="text-muted-foreground truncate text-xs">{r.line}</span>}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
      <CardFooter className="text-muted-foreground text-xs">
        {totalLabel(rendered.total ?? 0, rendered.truncated)}
      </CardFooter>
    </>
  );
}

function CountBody({ rendered }: { rendered: RenderedTile }) {
  return (
    <CardContent className="grid flex-1 content-center">
      {rendered.truncated && <span className="text-muted-foreground text-xs">at least</span>}
      <span className="text-5xl font-semibold tabular-nums">{rendered.total ?? 0}</span>
    </CardContent>
  );
}

function InboxBody({ rendered }: { rendered: RenderedTile }) {
  const h = rendered.inbox;
  if (!h) return null;
  const stats = [
    { label: "Untriaged", value: h.untriaged, search: { status: "triage" as const } },
    { label: "Pending", value: h.pending, search: {} },
    { label: "Failed", value: h.failed, search: { status: "failed" as const } },
  ];
  return (
    <>
      <CardContent className="grid flex-1 grid-cols-3 gap-2">
        {stats.map((s) => (
          <Link
            key={s.label}
            to="/inbox"
            search={s.search}
            className="hover:bg-muted/50 grid content-start gap-0.5 border p-2"
          >
            <span
              className={cn(
                "text-2xl font-semibold tabular-nums",
                s.label === "Failed" && s.value > 0 && "text-destructive",
              )}
            >
              {s.value}
            </span>
            <span className="text-muted-foreground text-xs">{s.label}</span>
          </Link>
        ))}
      </CardContent>
      <CardFooter className="text-muted-foreground text-xs">{inboxDecisionsLabel(h)}</CardFooter>
    </>
  );
}
