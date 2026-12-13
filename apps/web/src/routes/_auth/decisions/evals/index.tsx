import { Alert, AlertDescription, AlertTitle } from "@scrapbook/ui/components/alert";
import { Button } from "@scrapbook/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@scrapbook/ui/components/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@scrapbook/ui/components/empty";
import { Input } from "@scrapbook/ui/components/input";
import { Label } from "@scrapbook/ui/components/label";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { CircleDollarSign, FlaskConical } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";

import { DecisionsTabs, EvalsTable } from "@/components/evals";
import { errorMessage } from "@/lib/errors";
import {
  EVAL_LIMIT_DEFAULT,
  EVAL_LIMIT_MAX,
  parseEvalLimit,
  pollWhileEvalActive,
} from "@/lib/learning";
import { client, orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/decisions/evals/")({
  loader: ({ context }) => context.queryClient.ensureQueryData(orpc.evals.list.queryOptions()),
  component: EvalsPage,
});

function EvalsPage() {
  const { me } = Route.useRouteContext();
  const { data: evals } = useSuspenseQuery({
    ...orpc.evals.list.queryOptions(),
    refetchInterval: (q) => pollWhileEvalActive(q.state.data),
  });

  return (
    <div className="mx-auto grid w-full max-w-6xl content-start gap-4 p-4">
      <h1 className="text-2xl font-semibold">Decisions</h1>
      <DecisionsTabs current="evals" />
      <p className="text-muted-foreground text-sm">
        An eval replays the routes you chose by hand in{" "}
        <Link to="/inbox" className="underline">
          triage
        </Link>{" "}
        against a model, to see how it would have done before you switch to it or lower the
        auto-apply threshold. Only decisions with a real choice (two or more candidate routes)
        count.
      </p>

      <StartForm configured={me.ai.configured} defaultModel={me.ai.model} />

      {evals.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <FlaskConical className="text-muted-foreground size-6" />
            <EmptyTitle>No evals yet</EmptyTitle>
            <EmptyDescription>
              Decide a few items in triage, then evaluate a model against your choices.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="border">
          <EvalsTable evals={evals} />
        </div>
      )}
    </div>
  );
}

function StartForm({ configured, defaultModel }: { configured: boolean; defaultModel: string }) {
  const queryClient = useQueryClient();
  const navigate = Route.useNavigate();
  const ids = { model: useId(), limit: useId() };
  const [model, setModel] = useState("");
  const [limitText, setLimitText] = useState(String(EVAL_LIMIT_DEFAULT));
  const limit = parseEvalLimit(limitText);

  const start = useMutation({
    mutationFn: () => client.evals.start({ model: model.trim() || undefined, limit: limit! }),
    onSuccess: async (e) => {
      await queryClient.invalidateQueries({ queryKey: orpc.evals.key() });
      void navigate({ to: "/decisions/evals/$evalId", params: { evalId: e.id } });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>Evaluate a model</CardTitle>
        <CardDescription>
          Runs in the background; you can leave this page. Leave the model empty for the server's
          classifier model.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        {!configured && (
          <Alert>
            <FlaskConical />
            <AlertTitle>The LLM step isn't configured on this server</AlertTitle>
            <AlertDescription>
              Evals call a model through OpenRouter. Set <code>OPENROUTER_API_KEY</code> on the
              server to run one.
            </AlertDescription>
          </Alert>
        )}
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (limit) start.mutate();
          }}
        >
          <fieldset disabled={!configured || start.isPending} className="contents">
            <div className="grid min-w-64 flex-1 gap-1.5">
              <Label htmlFor={ids.model}>Model</Label>
              <Input
                id={ids.model}
                placeholder={defaultModel}
                value={model}
                onChange={(e) => setModel(e.target.value)}
                className="font-mono"
              />
            </div>
            <div className="grid w-32 gap-1.5">
              <Label htmlFor={ids.limit}>Cases</Label>
              <Input
                id={ids.limit}
                inputMode="numeric"
                value={limitText}
                aria-invalid={limit === undefined}
                onChange={(e) => setLimitText(e.target.value)}
              />
            </div>
            <Button type="submit" disabled={!configured || !limit || start.isPending}>
              <FlaskConical /> {start.isPending ? "Starting…" : "Start eval"}
            </Button>
          </fieldset>
        </form>
        <p className="text-muted-foreground flex items-start gap-1.5 text-xs">
          <CircleDollarSign className="mt-px size-3.5 shrink-0" />
          <span>
            Each case is one paid LLM call: {limit ?? "—"} {limit === 1 ? "case" : "cases"} cost up
            to {limit ?? "—"} calls. Your latest decisions are used first, at most {EVAL_LIMIT_MAX}.
          </span>
        </p>
      </CardContent>
    </Card>
  );
}
