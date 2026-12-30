# 0009 — Connectors implement our own `ActionProvider` contract

Accepted

## Decision

One internal contract, with many connector kinds behind it. Inputs are JSON Schema. Credentials always come from **our** accounts table per `(workspace, provider, account)`. Each action declares an `effect` that drives approvals. Every invoke runs in a pg-boss job.

```ts
type ConnectorKind = "openapi" | "native" | "webhook" | "mcp" | "activepieces" | "executor";

interface AccountRef {
  workspaceId: string;
  provider: string;
  accountId: string;
}
type Credential =
  | { type: "none" }
  | { type: "bearer"; token: string }
  | { type: "oauth2"; accessToken: string; expiresAt?: number; scopes: string[] }
  | { type: "apiKey"; in: "header" | "query"; name: string; value: string }
  | { type: "basic"; username: string; password: string };
interface CredentialResolver {
  resolve(ref: AccountRef): Promise<Credential>;
} // refreshes OAuth

interface ActionDescriptor {
  id: string; // "openapi:recitree:recipes.importUrl"
  kind: ConnectorKind;
  provider: string;
  title: string;
  description?: string;
  input: JSONSchema;
  output?: JSONSchema;
  effect: "read" | "write" | "destructive";
  idempotent?: boolean;
}
interface ActionContext {
  credential: Credential;
  idempotencyKey: string; // pg-boss job id
  signal: AbortSignal;
  state: { get<T>(k: string): Promise<T | null>; put<T>(k: string, v: T): Promise<void> }; // per (workspace, account, action)
  log(msg: string, data?: unknown): void;
}
type ActionResult =
  | { ok: true; output: unknown; ref?: { id: string; url?: string } }
  | { ok: false; error: string; retryable: boolean; status?: number };

interface ActionProvider {
  // one per connector instance (e.g. per OpenAPI spec)
  kind: ConnectorKind;
  list(): Promise<ActionDescriptor[]>;
  invoke(actionId: string, input: unknown, ctx: ActionContext): Promise<ActionResult>;
}

interface InboundItem {
  externalId: string;
  occurredAt: string;
  payload: unknown;
}
interface Source {
  id: string;
  provider: string;
  poll?(
    ctx: ActionContext,
    cursor: string | null,
  ): Promise<{ items: InboundItem[]; cursor: string | null }>;
  verifyWebhook?(
    req: { headers: Record<string, string>; body: Buffer },
    ctx: ActionContext,
  ): Promise<InboundItem[]>;
}

// Destinations are config, not code
interface Destination {
  id: string;
  workspaceId: string;
  actionId: string;
  account?: AccountRef;
  map: { kind: "jsonata"; expr: string }; // record → action input
  requireApproval?: boolean; // default true when effect !== 'read'
}
```

**Build order:**

1. **`openapi`**: parse the spec at runtime. Each `operationId` becomes an action; inputs come from params + body; auth comes from `securitySchemes` bound to an account. Covers Recitree and VB (`x-api-key`). Around 200 lines.
2. **`native`**: hand-written TS for Google Calendar and Todoist.
3. **`webhook`**: signed POST. This is how the hub reaches n8n (Webhook trigger node, optional "Respond to Webhook"). n8n calls back through the REST API.
4. **`mcp`**: `@modelcontextprotocol/sdk` `client.callTool`, e.g. Notion's hosted MCP or `@doist/todoist-mcp`.
5. _Optional_ **`activepieces`**: the MIT `@activepieces/piece-*` npm packages work standalone. Their HTTP client disables TLS verification process-wide, so run them in an isolated child process. They ship no TS types, and OAuth refresh is ours.
6. _Optional_ **`executor`**: only if agents need the same accounts. It is MCP/CLI only and keeps its own database.

## Not built

Tracked in the [roadmap](../roadmap.md#not-built): the `native` and `mcp` kinds (`openapi`, `webhook` and Scrape Weaver sites exist), and anything that runs a `Source` (only the interface exists). The optional `activepieces` and `executor` kinds aren't built or planned.

## Why not adopt one ecosystem

- n8n picks credentials per node at design time, which clashes with multiple accounts per workspace. So n8n is the long-tail sidecar only.
- Activepieces' platform and Executor would each duplicate our accounts and workspaces.

## Revisit when

Native connectors cost more than an evening each (use Activepieces pieces more), or agent use grows (reconsider Executor). Nango's free self-hosted auth proxy can stand behind `CredentialResolver` if OAuth providers multiply.
