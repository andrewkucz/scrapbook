import type { Account, Connector, CredentialInput } from "@scrapbook/contract";
import { Alert, AlertDescription } from "@scrapbook/ui/components/alert";
import { Button } from "@scrapbook/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@scrapbook/ui/components/dialog";
import { Input } from "@scrapbook/ui/components/input";
import { Label } from "@scrapbook/ui/components/label";
import { NativeSelect, NativeSelectOption } from "@scrapbook/ui/components/native-select";
import { Switch } from "@scrapbook/ui/components/switch";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Copy, Dices } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import {
  HMAC_MIN_LENGTH,
  SIGNATURE_HEADERS,
  generateSecret,
  hmacSecretProblem,
} from "@/lib/automation";
import { WeaverProblemText, useWeaverProblem } from "@/components/weaver-ready";
import { pollConnect, useWeaverSession } from "@/components/weaver-session";
import { errorMessage } from "@/lib/errors";
import { type CredentialOption, credentialOptions } from "@/lib/integrations";
import { client, orpc } from "@/utils/orpc";

type Secrets = { value: string; name: string; in: "header" | "query"; username: string };

function toCredential(option: CredentialOption, s: Secrets): CredentialInput | null {
  switch (option.type) {
    case "apiKey": {
      const name = option.fixed ? option.name : s.name.trim();
      if (!name || !s.value) return null;
      return { type: "apiKey", in: option.fixed ? option.in : s.in, name, value: s.value };
    }
    case "bearer":
      return s.value ? { type: "bearer", token: s.value } : null;
    case "basic":
      return s.username.trim()
        ? { type: "basic", username: s.username.trim(), password: s.value }
        : null;
    case "hmac":
      return s.value.length >= HMAC_MIN_LENGTH ? { type: "hmac", secret: s.value } : null;
    case "oauth2":
      return null;
  }
}

/**
 * A signing secret: typed or generated, and shown while you're here so it can be copied
 * into the receiver. Afterwards only its hint is shown, like any credential.
 */
function HmacFields({ secret, onChange }: { secret: string; onChange: (s: string) => void }) {
  const problem = hmacSecretProblem(secret);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(secret);
      toast.success("Secret copied");
    } catch {
      toast.error("Couldn't copy; select the secret and copy it yourself");
    }
  };
  return (
    <div className="grid gap-1">
      <Label htmlFor="cred-value">Signing secret</Label>
      <div className="flex gap-2">
        <Input
          id="cred-value"
          className="font-mono text-xs"
          autoComplete="off"
          spellCheck={false}
          value={secret}
          aria-invalid={!!problem || undefined}
          onChange={(e) => onChange(e.target.value)}
        />
        <Button type="button" variant="outline" onClick={() => onChange(generateSecret())}>
          <Dices /> Generate
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Copy the secret"
          disabled={!secret}
          onClick={() => void copy()}
        >
          <Copy />
        </Button>
      </div>
      <p className={problem ? "text-destructive text-xs" : "text-muted-foreground text-xs"}>
        {problem ??
          `At least ${HMAC_MIN_LENGTH} characters. Copy it into the receiver now: it's stored encrypted and never shown again.`}
      </p>
      <div className="text-muted-foreground grid gap-1 text-xs">
        <span>Each request is signed with two headers:</span>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
          {SIGNATURE_HEADERS.map((h) => (
            <div key={h.name} className="contents">
              <dt>
                <code className="text-foreground">{h.name}</code>
              </dt>
              <dd className="break-words">
                <code>{h.help}</code>
              </dd>
            </div>
          ))}
        </dl>
        <span>
          <code>body</code> is the raw request body. The receiver recomputes the HMAC with the same
          secret, compares it in constant time and rejects old timestamps (e.g. older than 5
          minutes).
        </span>
      </div>
    </div>
  );
}

/** The inputs for one credential option. Secrets are typed in, never shown back. */
function CredentialFields({
  option,
  secrets,
  onChange,
}: {
  option: CredentialOption;
  secrets: Secrets;
  onChange: (s: Secrets) => void;
}) {
  const set = (patch: Partial<Secrets>) => onChange({ ...secrets, ...patch });
  switch (option.type) {
    case "apiKey":
      return (
        <>
          {!option.fixed && (
            <div className="grid grid-cols-[auto_1fr] gap-2">
              <NativeSelect
                aria-label="Where the key goes"
                value={secrets.in}
                onChange={(e) => set({ in: e.target.value as Secrets["in"] })}
              >
                <NativeSelectOption value="header">Header</NativeSelectOption>
                <NativeSelectOption value="query">Query parameter</NativeSelectOption>
              </NativeSelect>
              <Input
                aria-label="Header or parameter name"
                placeholder={secrets.in === "header" ? "x-api-key" : "api_key"}
                value={secrets.name}
                onChange={(e) => set({ name: e.target.value })}
              />
            </div>
          )}
          <div className="grid gap-1">
            <Label htmlFor="cred-value">API key</Label>
            <Input
              id="cred-value"
              type="password"
              autoComplete="off"
              value={secrets.value}
              onChange={(e) => set({ value: e.target.value })}
            />
          </div>
        </>
      );
    case "bearer":
      return (
        <div className="grid gap-1">
          <Label htmlFor="cred-value">Token</Label>
          <Input
            id="cred-value"
            type="password"
            autoComplete="off"
            value={secrets.value}
            onChange={(e) => set({ value: e.target.value })}
          />
        </div>
      );
    case "basic":
      return (
        <>
          <div className="grid gap-1">
            <Label htmlFor="cred-user">Username</Label>
            <Input
              id="cred-user"
              autoComplete="off"
              value={secrets.username}
              onChange={(e) => set({ username: e.target.value })}
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="cred-value">Password</Label>
            <Input
              id="cred-value"
              type="password"
              autoComplete="off"
              value={secrets.value}
              onChange={(e) => set({ value: e.target.value })}
            />
          </div>
        </>
      );
    case "hmac":
      return <HmacFields secret={secrets.value} onChange={(value) => set({ value })} />;
    case "oauth2":
      return null;
  }
}

const EMPTY: Secrets = { value: "", name: "", in: "header", username: "" };

/**
 * What an account is added for: a connector, or anything else with a provider key and the
 * schemes its key uses (e.g. an enricher preset).
 */
export type AccountTarget = Pick<
  Connector,
  "id" | "provider" | "name" | "kind" | "securitySchemes"
>;

/**
 * Add an account for a connector's provider, or edit one (`account`). Editing changes the
 * label and can replace the credential; the stored one is never shown.
 */
export function AccountDialog({
  connector,
  account,
  open,
  onOpenChange,
}: {
  connector: AccountTarget;
  account?: Account;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const weaver = useWeaverSession();
  const weaverProblem = useWeaverProblem();
  const all = credentialOptions(connector.securitySchemes, connector.kind);
  // An OAuth account's tokens can only be replaced by connecting again.
  const options = account ? all.filter((o) => o.type !== "oauth2") : all;
  const initial =
    (account && options.find((o) => o.type === account.credentialType)) ?? options[0]!;

  const [label, setLabel] = useState(account?.label ?? "");
  const [optionId, setOptionId] = useState(initial.id);
  const [replace, setReplace] = useState(!account);
  const [secrets, setSecrets] = useState<Secrets>(EMPTY);
  const [error, setError] = useState<string | null>(null);

  const option = options.find((o) => o.id === optionId) ?? initial;
  const credential = replace ? toCredential(option, secrets) : null;
  const isOAuth = replace && option.type === "oauth2";

  const reset = () => {
    setSecrets(EMPTY);
    setError(null);
    if (!account) {
      setLabel("");
      setOptionId(initial.id);
    }
  };

  const invalidate = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: orpc.accounts.key() }),
      queryClient.invalidateQueries({ queryKey: orpc.connectors.key() }),
      queryClient.invalidateQueries({ queryKey: orpc.destinations.key() }),
    ]);

  const save = useMutation({
    mutationFn: async () => {
      if (isOAuth) {
        // The person connects (or picks) the account on Scrape Weaver's page (ADR 0039).
        await weaver.start(
          () =>
            client.accounts.connect({
              kind: "oauth",
              connectorId: connector.id,
              label: label.trim() || undefined,
            }),
          pollConnect,
          invalidate,
        );
        return null;
      }
      return account
        ? client.accounts.update({
            id: account.id,
            label: label.trim(),
            credential: credential ?? undefined,
          })
        : client.accounts.create({
            provider: connector.provider,
            label: label.trim(),
            credential: credential!,
          });
    },
    onMutate: () => setError(null),
    onSuccess: async (saved) => {
      reset();
      onOpenChange(false);
      if (!saved) return; // Continued in Scrape Weaver; its dialog waits for the result.
      toast.success(account ? "Account saved" : `Added ${saved.label}`);
      await invalidate();
    },
    onError: (e) => setError(errorMessage(e)),
  });

  // OAuth accounts belong to a connector (its spec prefills Weaver's app form), and need the
  // workspace connected to Scrape Weaver.
  const oauthBlocked = isOAuth && (!connector.id || !!weaverProblem);
  const canSave =
    (isOAuth || !!label.trim()) &&
    !save.isPending &&
    (isOAuth ? !oauthBlocked : replace ? credential !== null : true);

  return (
    <>
      {weaver.dialog}
      <Dialog
        open={open}
        onOpenChange={(o) => {
          if (!o) reset();
          onOpenChange(o);
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {account ? `Edit ${account.label}` : `Add a ${connector.name} account`}
            </DialogTitle>
            <DialogDescription>
              Credentials are stored encrypted and are never shown again
              {account ? `; the current one is ${account.hint}` : ""}.
            </DialogDescription>
          </DialogHeader>
          <form
            className="grid gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (canSave) save.mutate();
            }}
          >
            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <div className="grid gap-1">
              <Label htmlFor="account-label">Label</Label>
              <Input
                id="account-label"
                placeholder="e.g. Personal"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                autoFocus
              />
            </div>
            {account && (
              <Label className="flex items-center gap-2 text-sm">
                <Switch checked={replace} onCheckedChange={setReplace} />
                Replace the credential
              </Label>
            )}
            {replace && (
              <>
                <div className="grid gap-1">
                  <Label htmlFor="account-method">Authentication</Label>
                  <NativeSelect
                    id="account-method"
                    className="w-full"
                    value={option.id}
                    onChange={(e) => {
                      setOptionId(e.target.value);
                      setSecrets(EMPTY);
                    }}
                  >
                    {options.map((o) => (
                      <NativeSelectOption key={o.id} value={o.id}>
                        {o.label}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </div>
                <CredentialFields option={option} secrets={secrets} onChange={setSecrets} />
                {isOAuth && !connector.id && (
                  <p className="text-xs text-amber-600">
                    Connect OAuth accounts from the app's page.
                  </p>
                )}
                {isOAuth && !!connector.id && weaverProblem && (
                  <p className="text-xs text-amber-600">
                    OAuth accounts live in Scrape Weaver.{" "}
                    <WeaverProblemText problem={weaverProblem} />
                  </p>
                )}
                {isOAuth && !oauthBlocked && (
                  <p className="text-muted-foreground text-xs">
                    It continues in Scrape Weaver, which keeps OAuth apps and tokens: pick an
                    account there, or connect a new one (its OAuth app's client secret is typed into
                    Scrape Weaver only). The label names a new account.
                  </p>
                )}
              </>
            )}
            <DialogFooter>
              <Button type="submit" disabled={!canSave}>
                {isOAuth ? "Continue in Scrape Weaver" : account ? "Save" : "Add account"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
