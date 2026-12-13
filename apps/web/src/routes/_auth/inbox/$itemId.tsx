import { buttonVariants } from "@scrapbook/ui/components/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@scrapbook/ui/components/card";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";

import { DecisionsTable } from "@/components/decisions-table";
import { InboxItemCard } from "@/components/inbox-item-card";
import { JsonBlock } from "@/components/json-block";
import { pollWhileNew } from "@/lib/inbox";
import { wantsSightings } from "@/lib/learning";
import { orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/inbox/$itemId")({
  loader: ({ context, params }) =>
    Promise.all([
      context.queryClient
        .ensureQueryData(orpc.inbox.get.queryOptions({ input: { id: params.itemId } }))
        .then((item) =>
          // "Seen before", rendered with the page once processing is over.
          wantsSightings(item.status, true)
            ? context.queryClient.ensureQueryData(
                orpc.inbox.sightings.queryOptions({ input: { id: item.id } }),
              )
            : null,
        ),
      context.queryClient.ensureQueryData(orpc.routes.list.queryOptions()),
      context.queryClient.ensureQueryData(
        orpc.decisions.list.queryOptions({
          input: { inboxItemId: params.itemId, limit: 50, offset: 0 },
        }),
      ),
    ]),
  component: InboxItemPage,
});

function InboxItemPage() {
  const { itemId } = Route.useParams();
  const navigate = Route.useNavigate();
  const { data: item } = useSuspenseQuery({
    ...orpc.inbox.get.queryOptions({ input: { id: itemId } }),
    refetchInterval: (q) => pollWhileNew(q.state.data ? [q.state.data] : undefined),
  });
  const routes = useQuery(orpc.routes.list.queryOptions());
  const decisions = useQuery({
    ...orpc.decisions.list.queryOptions({
      input: { inboxItemId: itemId, limit: 50, offset: 0 },
    }),
    // Classification logs a decision when processing ends.
    refetchInterval: item.status === "new" ? 1500 : false,
  });

  return (
    <div className="mx-auto grid w-full max-w-4xl content-start gap-4 p-4">
      <Link
        to="/inbox"
        className={buttonVariants({
          variant: "ghost",
          size: "sm",
          className: "justify-self-start",
        })}
      >
        <ArrowLeft /> Inbox
      </Link>

      <InboxItemCard
        item={item}
        routes={routes.data ?? []}
        linkTitle={false}
        alwaysShowSightings
        onDeleted={() => void navigate({ to: "/inbox" })}
      />

      <Card>
        <CardHeader>
          <CardTitle>Decisions</CardTitle>
          <CardDescription>
            Every time a rule, the LLM or you decided this item, with the candidates it chose from.
          </CardDescription>
          <CardAction>
            <Link to="/decisions" className={buttonVariants({ variant: "ghost", size: "sm" })}>
              Decision log
            </Link>
          </CardAction>
        </CardHeader>
        <CardContent className="px-0">
          <DecisionsTable
            decisions={decisions.data?.items}
            hide={["item"]}
            empty={item.status === "new" ? "Still processing…" : "No decisions yet."}
          />
        </CardContent>
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Signals</CardTitle>
            <CardDescription>
              What was gathered about the page. Rules see these as <code>signals</code>.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <JsonBlock value={item.signals} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Item</CardTitle>
            <CardDescription>
              The URL as captured and normalized, and where it came from.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <JsonBlock
              value={{
                url: item.url,
                normalizedUrl: item.normalizedUrl,
                host: item.host,
                text: item.text,
                source: item.source,
                candidates: item.candidates.map(
                  (id) => routes.data?.find((r) => r.id === id)?.path.join(" › ") ?? id,
                ),
                suggestion: item.suggestion,
                createdAt: item.createdAt,
                updatedAt: item.updatedAt,
              }}
            />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
