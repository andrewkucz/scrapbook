import type { Connector } from "@scrapbook/contract";
import { Alert, AlertDescription } from "@scrapbook/ui/components/alert";
import { Button } from "@scrapbook/ui/components/button";
import { Input } from "@scrapbook/ui/components/input";
import { Label } from "@scrapbook/ui/components/label";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "@/lib/errors";
import { client, orpc } from "@/utils/orpc";

/**
 * The OAuth app (client) a connector uses to connect accounts, kept in Scrape Weaver (ADR 0038):
 * saving creates or updates the app there. Endpoints and scopes default to the spec's oauth2
 * scheme when left empty; the client secret goes to Weaver only and is write-only.
 */
export function OAuthAppForm({ connector }: { connector: Connector }) {
  const queryClient = useQueryClient();
  const current = connector.oauth;
  const [clientId, setClientId] = useState(current?.clientId ?? "");
  const [clientSecret, setClientSecret] = useState("");
  const [authorizationUrl, setAuthorizationUrl] = useState(current?.authorizationUrl ?? "");
  const [tokenUrl, setTokenUrl] = useState(current?.tokenUrl ?? "");
  const [scopes, setScopes] = useState(current?.scopes.join(" ") ?? "");
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (remove: boolean) =>
      client.connectors.setOAuth({
        id: connector.id,
        oauth: remove
          ? null
          : {
              clientId: clientId.trim(),
              clientSecret: clientSecret || undefined,
              authorizationUrl: authorizationUrl.trim() || null,
              tokenUrl: tokenUrl.trim() || null,
              scopes: scopes.trim() ? scopes.trim().split(/[\s,]+/) : null,
            },
      }),
    onMutate: () => setError(null),
    onSuccess: async (saved, remove) => {
      queryClient.setQueryData(orpc.connectors.get.queryKey({ input: { id: saved.id } }), saved);
      await queryClient.invalidateQueries({ queryKey: orpc.connectors.key() });
      setClientSecret("");
      if (remove) {
        setClientId("");
        setAuthorizationUrl("");
        setTokenUrl("");
        setScopes("");
      } else if (saved.oauth) {
        setAuthorizationUrl(saved.oauth.authorizationUrl);
        setTokenUrl(saved.oauth.tokenUrl);
        setScopes(saved.oauth.scopes.join(" "));
      }
      toast.success(remove ? "OAuth app removed" : "OAuth app saved");
    },
    onError: (e) => setError(errorMessage(e)),
  });

  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(false);
      }}
    >
      {connector.oauthRedirectUri ? (
        <p className="text-muted-foreground text-xs">
          Register this redirect URI with the provider:{" "}
          <code className="text-foreground break-all">{connector.oauthRedirectUri}</code>. Scrape
          Weaver runs the sign-in and keeps the tokens.
        </p>
      ) : (
        <p className="text-xs text-amber-600 dark:text-amber-500">
          OAuth accounts need Scrape Weaver: set <code>SCRAPE_WEAVER_URL</code> and{" "}
          <code>SCRAPE_WEAVER_TOKEN</code> on the server.
        </p>
      )}
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-1">
          <Label htmlFor="oauth-client-id">Client ID</Label>
          <Input
            id="oauth-client-id"
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
          />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="oauth-secret">Client secret</Label>
          <Input
            id="oauth-secret"
            type="password"
            autoComplete="off"
            placeholder={
              current?.hasClientSecret ? "Stored; type to replace" : "None (public client)"
            }
            value={clientSecret}
            onChange={(e) => setClientSecret(e.target.value)}
          />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="oauth-auth-url">Authorization URL</Label>
          <Input
            id="oauth-auth-url"
            placeholder="From the spec"
            value={authorizationUrl}
            onChange={(e) => setAuthorizationUrl(e.target.value)}
          />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="oauth-token-url">Token URL</Label>
          <Input
            id="oauth-token-url"
            placeholder="From the spec"
            value={tokenUrl}
            onChange={(e) => setTokenUrl(e.target.value)}
          />
        </div>
      </div>
      <div className="grid gap-1">
        <Label htmlFor="oauth-scopes">Scopes</Label>
        <Input
          id="oauth-scopes"
          placeholder="Space-separated; defaults to the spec's scopes"
          value={scopes}
          onChange={(e) => setScopes(e.target.value)}
        />
      </div>
      <div className="flex justify-end gap-2">
        {current && (
          <Button
            type="button"
            variant="ghost"
            disabled={save.isPending}
            onClick={() => save.mutate(true)}
          >
            Remove
          </Button>
        )}
        <Button type="submit" disabled={!clientId.trim() || save.isPending}>
          Save OAuth app
        </Button>
      </div>
    </form>
  );
}
