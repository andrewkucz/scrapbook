import { Button } from "@scrapbook/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@scrapbook/ui/components/card";
import { Input } from "@scrapbook/ui/components/input";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";

import { authClient } from "@/lib/auth-client";

export const Route = createFileRoute("/_auth/settings/api-keys")({
  component: ApiKeys,
});

const KEYS = ["api-keys"];

function ApiKeys() {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [created, setCreated] = useState<string | null>(null);

  const keys = useQuery({
    queryKey: KEYS,
    queryFn: async () => {
      const { data, error } = await authClient.apiKey.list();
      if (error) throw new Error(error.message);
      return data.apiKeys;
    },
  });
  const create = useMutation({
    mutationFn: async () => {
      const { data, error } = await authClient.apiKey.create({ name: name || "script" });
      if (error) throw new Error(error.message);
      return data;
    },
    onSuccess: (data) => {
      setCreated(data.key);
      setName("");
      void qc.invalidateQueries({ queryKey: KEYS });
    },
    onError: (e) => toast.error(e.message),
  });
  const revoke = useMutation({
    mutationFn: async (keyId: string) => {
      const { error } = await authClient.apiKey.delete({ keyId });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: KEYS }),
  });

  return (
    <div className="mx-auto grid w-full max-w-3xl gap-4 p-4">
      <h1 className="text-2xl font-semibold">API keys</h1>
      <Card>
        <CardHeader>
          <CardTitle>New key</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3">
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              create.mutate();
            }}
          >
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" />
            <Button type="submit" disabled={create.isPending}>
              Create
            </Button>
          </form>
          {created && (
            <div className="grid gap-1 text-sm">
              <span>Copy it now; it won't be shown again:</span>
              <code className="bg-muted rounded p-2 break-all">{created}</code>
              <code className="text-muted-foreground text-xs break-all">
                curl -H "x-api-key: {created}" {window.location.origin}/api/v1/me
              </code>
            </div>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Existing keys</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-2 text-sm">
          {keys.data?.length === 0 && <span className="text-muted-foreground">None yet.</span>}
          {keys.data?.map((k) => (
            <div key={k.id} className="flex items-center justify-between gap-2">
              <span>
                {k.name ?? "unnamed"}{" "}
                <span className="text-muted-foreground">
                  {k.start}… · created {new Date(k.createdAt).toLocaleDateString()}
                </span>
              </span>
              <Button size="sm" variant="outline" onClick={() => revoke.mutate(k.id)}>
                Revoke
              </Button>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
