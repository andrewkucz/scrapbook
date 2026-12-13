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
import { useState } from "react";
import { toast } from "sonner";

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
    case "oauth2":
      return null;
  }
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
    case "oauth2":
      return null;
  }
}

const EMPTY: Secrets = { value: "", name: "", in: "header", username: "" };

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
  connector: Connector;
  account?: Account;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const all = credentialOptions(connector.securitySchemes);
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

  const save = useMutation({
    mutationFn: async () => {
      if (isOAuth) {
        const { url } = await client.accounts.startOAuth({
          connectorId: connector.id,
          label: label.trim(),
        });
        window.location.assign(url);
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
      if (!saved) return; // Leaving for the provider's consent page.
      toast.success(account ? "Account saved" : `Added ${saved.label}`);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: orpc.accounts.key() }),
        queryClient.invalidateQueries({ queryKey: orpc.connectors.key() }),
        queryClient.invalidateQueries({ queryKey: orpc.destinations.key() }),
      ]);
      reset();
      onOpenChange(false);
    },
    onError: (e) => setError(errorMessage(e)),
  });

  const oauthBlocked = isOAuth && !connector.oauth;
  const canSave =
    !!label.trim() &&
    !save.isPending &&
    (isOAuth ? !oauthBlocked : replace ? credential !== null : true);

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) reset();
        onOpenChange(o);
      }}
    >
      <DialogContent className="sm:max-w-md">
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
              {isOAuth &&
                (oauthBlocked ? (
                  <p className="text-xs text-amber-600">
                    Set up this connector's OAuth app first (below on the connector page).
                  </p>
                ) : (
                  <p className="text-muted-foreground text-xs">
                    You'll be sent to the provider to sign in and come back here when it's done.
                  </p>
                ))}
            </>
          )}
          <DialogFooter>
            <Button type="submit" disabled={!canSave}>
              {isOAuth ? "Connect" : account ? "Save" : "Add account"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
