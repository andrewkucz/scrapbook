import type { Connector } from "@scrapbook/contract";
import { Alert, AlertDescription, AlertTitle } from "@scrapbook/ui/components/alert";
import { Button } from "@scrapbook/ui/components/button";
import { Input } from "@scrapbook/ui/components/input";
import { Label } from "@scrapbook/ui/components/label";
import { Textarea } from "@scrapbook/ui/components/textarea";
import { cn } from "@scrapbook/ui/lib/utils";
import { KEY_PATTERN, toKey } from "@scrapbook/fields/defs";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";

import { webhookActionId } from "@/lib/automation";
import { errorMessage } from "@/lib/errors";
import { isHttpUrl, parseSpecJson } from "@/lib/integrations";
import { client, orpc } from "@/utils/orpc";

type Source = "url" | "paste";
export type ConnectorKind = Connector["kind"];

const KIND_LABEL: Record<ConnectorKind, string> = {
  openapi: "OpenAPI spec",
  webhook: "Webhook",
};

/**
 * Add a connector, or edit one (`connector`). Two kinds:
 * - OpenAPI: name, spec (URL or pasted JSON) and an optional base URL. The server loads and
 *   checks the spec right away; problems come back as a 400 and show above the form.
 * - Webhook: name and the URL to POST to. It has one action, no spec.
 */
export function ConnectorForm({
  connector,
  initialKind,
  onDone,
}: {
  connector?: Connector;
  initialKind?: ConnectorKind;
  onDone?: () => void;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const editing = !!connector;
  const [kind, setKind] = useState<ConnectorKind>(connector?.kind ?? initialKind ?? "openapi");
  const webhook = kind === "webhook";

  const [name, setName] = useState(connector?.name ?? "");
  const [key, setKey] = useState("");
  const [keyTouched, setKeyTouched] = useState(false);
  const [source, setSource] = useState<Source>(connector && !connector.specUrl ? "paste" : "url");
  const [specUrl, setSpecUrl] = useState(connector?.specUrl ?? "");
  const [specText, setSpecText] = useState("");
  const [baseUrl, setBaseUrl] = useState(connector?.baseUrl ?? "");
  const [webhookUrl, setWebhookUrl] = useState(connector?.webhookUrl ?? "");
  const [error, setError] = useState<string | null>(null);

  const effectiveKey = keyTouched ? key : toKey(name, "connector");
  const keyInvalid = !editing && !KEY_PATTERN.test(effectiveKey);
  const parsed = source === "paste" && specText.trim() ? parseSpecJson(specText) : null;
  const specUrlInvalid = source === "url" && specUrl.trim() !== "" && !isHttpUrl(specUrl.trim());
  const baseUrlInvalid = baseUrl.trim() !== "" && !isHttpUrl(baseUrl.trim());
  // When editing, an empty paste box keeps the current spec.
  const specMissing = source === "url" ? !specUrl.trim() : !specText.trim() && !editing;
  const webhookUrlInvalid = webhookUrl.trim() !== "" && !isHttpUrl(webhookUrl.trim());

  const canSave =
    !!name.trim() &&
    !keyInvalid &&
    (webhook
      ? !!webhookUrl.trim() && !webhookUrlInvalid
      : !specUrlInvalid && !baseUrlInvalid && !specMissing && !(parsed && !parsed.ok));

  const save = useMutation({
    mutationFn: () => {
      if (webhook) {
        return connector
          ? client.connectors.update({
              id: connector.id,
              name: name.trim(),
              webhookUrl: webhookUrl.trim(),
            })
          : client.connectors.create({
              kind: "webhook",
              name: name.trim(),
              provider: effectiveKey,
              webhookUrl: webhookUrl.trim(),
            });
      }
      const spec = parsed?.ok ? parsed.spec : undefined;
      const common = {
        name: name.trim(),
        baseUrl: baseUrl.trim() || null,
      };
      if (connector) {
        return client.connectors.update({
          id: connector.id,
          ...common,
          // Switching to a pasted spec drops the URL so Reload can't overwrite it.
          specUrl: source === "url" ? specUrl.trim() : spec ? null : undefined,
          spec,
        });
      }
      return client.connectors.create({
        ...common,
        provider: effectiveKey,
        specUrl: source === "url" ? specUrl.trim() : null,
        spec,
      });
    },
    onMutate: () => setError(null),
    onSuccess: async (saved) => {
      queryClient.setQueryData(orpc.connectors.get.queryKey({ input: { id: saved.id } }), saved);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: orpc.connectors.key() }),
        queryClient.invalidateQueries({ queryKey: orpc.destinations.key() }),
      ]);
      toast.success(
        editing
          ? "Connector saved"
          : saved.kind === "webhook"
            ? `Added ${saved.name}. Add an account to sign its requests.`
            : `Added ${saved.name}: ${saved.actionCount} actions`,
      );
      setSpecText("");
      onDone?.();
      if (!editing) {
        await navigate({ to: "/connectors/$connectorId", params: { connectorId: saved.id } });
      }
    },
    onError: (e) => setError(errorMessage(e)),
  });

  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (canSave) save.mutate();
      }}
    >
      {error && (
        <Alert variant="destructive">
          <AlertTitle>{editing ? "Not saved" : "Couldn't add the connector"}</AlertTitle>
          <AlertDescription className="whitespace-pre-line">{error}</AlertDescription>
        </Alert>
      )}
      {!editing && (
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-medium">Kind</legend>
          <div className="flex gap-1" role="radiogroup" aria-label="Connector kind">
            {(["openapi", "webhook"] as const).map((k) => (
              <Button
                key={k}
                type="button"
                size="sm"
                variant={kind === k ? "secondary" : "ghost"}
                role="radio"
                aria-checked={kind === k}
                onClick={() => {
                  setKind(k);
                  setError(null);
                }}
              >
                {KIND_LABEL[k]}
              </Button>
            ))}
          </div>
          <p className="text-muted-foreground text-xs">
            {webhook
              ? "POSTs a destination's mapped JSON to one URL, e.g. an n8n webhook. No spec needed."
              : "Every operation in the system's OpenAPI spec becomes an action."}
          </p>
        </fieldset>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid gap-1">
          <Label htmlFor="connector-name">Name</Label>
          <Input
            id="connector-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoFocus={!editing}
          />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="connector-key">Key</Label>
          {editing ? (
            <Input id="connector-key" value={connector.provider} disabled />
          ) : (
            <Input
              id="connector-key"
              value={effectiveKey}
              aria-invalid={keyInvalid || undefined}
              onChange={(e) => {
                setKeyTouched(true);
                setKey(e.target.value);
              }}
            />
          )}
          <p className={cn("text-xs", keyInvalid ? "text-destructive" : "text-muted-foreground")}>
            {editing
              ? "The provider key can't change; action ids and accounts use it."
              : webhook && !keyInvalid
                ? `Its action is ${webhookActionId(effectiveKey)}. Lower-case letters, digits and _.`
                : "Identifies the provider in action ids and accounts. Lower-case letters, digits and _."}
          </p>
        </div>
      </div>

      {webhook ? (
        <div className="grid gap-1">
          <Label htmlFor="connector-webhook-url">Webhook URL</Label>
          <Input
            id="connector-webhook-url"
            type="url"
            placeholder="https://n8n.example.com/webhook/…"
            value={webhookUrl}
            aria-invalid={webhookUrlInvalid || undefined}
            onChange={(e) => setWebhookUrl(e.target.value)}
          />
          <p
            className={cn(
              "text-xs",
              webhookUrlInvalid ? "text-destructive" : "text-muted-foreground",
            )}
          >
            {webhookUrlInvalid
              ? "Enter a full http(s) URL."
              : "Sends POST the destination's mapping output here as JSON."}
          </p>
        </div>
      ) : (
        <>
          <fieldset className="grid gap-2">
            <legend className="mb-1 text-sm font-medium">OpenAPI spec</legend>
            <div className="flex gap-1" role="radiogroup">
              {(["url", "paste"] as const).map((s) => (
                <Button
                  key={s}
                  type="button"
                  size="sm"
                  variant={source === s ? "secondary" : "ghost"}
                  role="radio"
                  aria-checked={source === s}
                  onClick={() => setSource(s)}
                >
                  {s === "url" ? "From a URL" : "Paste JSON"}
                </Button>
              ))}
            </div>
            {source === "url" ? (
              <>
                <Input
                  aria-label="Spec URL"
                  placeholder="https://example.com/openapi.json"
                  value={specUrl}
                  aria-invalid={specUrlInvalid || undefined}
                  onChange={(e) => setSpecUrl(e.target.value)}
                />
                <p className="text-muted-foreground text-xs">
                  {specUrlInvalid
                    ? "Enter a full http(s) URL."
                    : "JSON only. It's fetched now and again whenever you press Reload."}
                </p>
              </>
            ) : (
              <>
                <Textarea
                  aria-label="Spec JSON"
                  className="h-48 font-mono text-xs"
                  placeholder={
                    editing
                      ? "Paste a new spec to replace the current one"
                      : '{"openapi": "3.1.0", …}'
                  }
                  value={specText}
                  aria-invalid={(parsed && !parsed.ok) || undefined}
                  onChange={(e) => setSpecText(e.target.value)}
                  spellCheck={false}
                />
                {parsed && !parsed.ok ? (
                  <p className="text-destructive text-xs">{parsed.error}</p>
                ) : parsed?.ok ? (
                  <p className="text-muted-foreground text-xs">
                    Valid JSON
                    {typeof parsed.spec.info === "object" &&
                    parsed.spec.info &&
                    "title" in parsed.spec.info
                      ? `: ${String(parsed.spec.info.title)}`
                      : ""}
                    . A pasted spec has no URL, so it can't be reloaded.
                  </p>
                ) : (
                  editing && (
                    <p className="text-muted-foreground text-xs">
                      Leave empty to keep the current spec.
                    </p>
                  )
                )}
              </>
            )}
          </fieldset>

          <div className="grid gap-1">
            <Label htmlFor="connector-base">Base URL override (optional)</Label>
            <Input
              id="connector-base"
              placeholder={connector?.effectiveBaseUrl ?? "Defaults to the spec's first server"}
              value={baseUrl}
              aria-invalid={baseUrlInvalid || undefined}
              onChange={(e) => setBaseUrl(e.target.value)}
            />
            <p
              className={cn(
                "text-xs",
                baseUrlInvalid ? "text-destructive" : "text-muted-foreground",
              )}
            >
              {baseUrlInvalid
                ? "Enter a full http(s) URL."
                : "Where actions are sent, if not the spec's first server URL."}
            </p>
          </div>
        </>
      )}

      <div className="flex justify-end gap-2">
        {onDone && editing && (
          <Button type="button" variant="ghost" onClick={onDone}>
            Cancel
          </Button>
        )}
        <Button type="submit" disabled={!canSave || save.isPending}>
          {save.isPending && !webhook ? "Loading the spec…" : editing ? "Save" : "Add connector"}
        </Button>
      </div>
    </form>
  );
}
