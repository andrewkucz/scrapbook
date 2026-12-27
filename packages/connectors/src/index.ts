/**
 * The internal connector contract (ADR 0009). Every external system sits behind an
 * `ActionProvider`; credentials always come from our `accounts` table via `CredentialResolver`.
 * Implementations: `openapi` (./openapi), `webhook` (./webhook); websites are Scrape Weaver
 * sites (`@scrapbook/core`). Mappings between shapes are JSONata (./mapping).
 */
export type ConnectorKind =
  | "openapi"
  | "native"
  | "webhook"
  | "mcp"
  | "activepieces"
  | "executor"
  | "site";

/** JSON Schema (2020-12) document. */
export type JSONSchema = Record<string, unknown>;

export interface AccountRef {
  workspaceId: string;
  provider: string;
  accountId: string;
}

export type Credential =
  | { type: "none" }
  | { type: "bearer"; token: string }
  | { type: "oauth2"; accessToken: string; expiresAt?: number; scopes: string[] }
  | { type: "apiKey"; in: "header" | "query"; name: string; value: string }
  | { type: "basic"; username: string; password: string }
  /** Signs the body (webhooks): `x-scrapbook-signature: sha256=HMAC(secret, "<ts>.<body>")`. */
  | { type: "hmac"; secret: string }
  /**
   * A signed-in website, as a Scrape Weaver connection (ADR 0038). Its requests go through
   * Weaver's proxy, which adds the session; scrapbook never holds the cookies.
   */
  | SessionCredential;

/** A function with `fetch`'s signature (the proxy, or a test fake). */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type SessionCredential = {
  type: "session";
  /** The Scrape Weaver connection the requests are made as. */
  connectionId: string;
  /** The site's domains; requests elsewhere are refused before they reach Weaver. */
  domains: string[];
  /**
   * Sends a request as the connection, through Weaver's proxy (`connectionFetch`). In-process
   * only, never serialized.
   */
  fetch?: FetchLike;
  /** "Copy as curl": a placeholder for the session's cookies. */
  cookieHeader?: string;
};

export interface CredentialResolver {
  /** Refreshes OAuth tokens when needed. */
  resolve(ref: AccountRef): Promise<Credential>;
}

export interface ActionDescriptor {
  /** e.g. "openapi:<provider>:<operationId>" */
  id: string;
  kind: ConnectorKind;
  provider: string;
  title: string;
  description?: string;
  input: JSONSchema;
  output?: JSONSchema;
  effect: "read" | "write" | "destructive";
  idempotent?: boolean;
  /** HTTP-backed actions: shown in the UI and in "copy as curl". */
  http?: { method: string; path: string };
  tags?: string[];
}

export interface ActionContext {
  credential: Credential;
  /** The pg-boss job id. */
  idempotencyKey: string;
  signal: AbortSignal;
  /** Per (workspace, account, action) key-value state. */
  state: {
    get<T>(key: string): Promise<T | null>;
    put<T>(key: string, value: T): Promise<void>;
  };
  log(msg: string, data?: unknown): void;
}

export type ActionResult =
  | { ok: true; output: unknown; ref?: { id: string; url?: string } }
  | { ok: false; error: string; retryable: boolean; status?: number };

/** One per connector instance (e.g. per OpenAPI spec). */
export interface ActionProvider {
  kind: ConnectorKind;
  list(): Promise<ActionDescriptor[]>;
  invoke(actionId: string, input: unknown, ctx: ActionContext): Promise<ActionResult>;
}

export interface InboundItem {
  externalId: string;
  occurredAt: string;
  payload: unknown;
}

export interface Source {
  id: string;
  provider: string;
  poll?(
    ctx: ActionContext,
    cursor: string | null,
  ): Promise<{ items: InboundItem[]; cursor: string | null }>;
  verifyWebhook?(
    req: { headers: Record<string, string>; body: Uint8Array },
    ctx: ActionContext,
  ): Promise<InboundItem[]>;
}

export * from "./http";
export * from "./mapping";
export * from "./openapi";
export * from "./validate";
export * from "./webhook";
