import { Card, CardContent, CardHeader, CardTitle } from "@scrapbook/ui/components/card";
import { createFileRoute } from "@tanstack/react-router";

import { ConnectorForm, type ConnectorKind } from "@/components/connector-form";

export const Route = createFileRoute("/_auth/connectors/new")({
  // `?kind=webhook` opens the form on the webhook kind.
  validateSearch: (s: Record<string, unknown>): { kind?: ConnectorKind } => ({
    kind: s.kind === "webhook" || s.kind === "openapi" ? s.kind : undefined,
  }),
  component: NewConnector,
});

function NewConnector() {
  const { kind } = Route.useSearch();
  return (
    <div className="mx-auto grid w-full max-w-3xl content-start gap-4 p-4">
      <h1 className="text-2xl font-semibold">Add connector</h1>
      <Card>
        <CardHeader>
          <CardTitle>New connector</CardTitle>
        </CardHeader>
        <CardContent>
          <ConnectorForm initialKind={kind} />
        </CardContent>
      </Card>
    </div>
  );
}
