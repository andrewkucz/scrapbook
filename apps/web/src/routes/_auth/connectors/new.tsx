import { Card, CardContent, CardHeader, CardTitle } from "@scrapbook/ui/components/card";
import { createFileRoute } from "@tanstack/react-router";

import { ConnectorForm } from "@/components/connector-form";

export const Route = createFileRoute("/_auth/connectors/new")({
  component: NewConnector,
});

function NewConnector() {
  return (
    <div className="mx-auto grid w-full max-w-3xl content-start gap-4 p-4">
      <h1 className="text-2xl font-semibold">Add connector</h1>
      <Card>
        <CardHeader>
          <CardTitle>OpenAPI connector</CardTitle>
        </CardHeader>
        <CardContent>
          <ConnectorForm />
        </CardContent>
      </Card>
    </div>
  );
}
