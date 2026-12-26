/**
 * The internal connector contract (ADR 0009). Every external system sits behind an
 * `ActionProvider`; credentials always come from our `accounts` table via `CredentialResolver`.
 * Implementations: `openapi` (./openapi). Mappings between shapes are JSONata (./mapping).
 */
import type { StorageCookie, StorageState } from "@scrapbook/sites/snapshot";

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
   * A signed-in site session (ADR 0033): cookies matched per request, plus headers from the
   * site's sign-in definition. Only sent to URLs inside `domains`.
   */
  | SessionCredential;

export type SessionCredential = {
  type: "session";
  /** The site's domains; requests elsewhere are refused. */
  domains: string[];
  cookies: StorageCookie[];
  headers: Record<string, string>;
  /** The browser's user agent when the session was captured. */
  userAgent?: string;
  /** "Copy as curl": a placeholder instead of the matched cookies. */
  cookieHeader?: string;
  /**
   * In-process only, never serialized: what site capabilities (ADR 0035) need besides the
   * cookies. `state` restores the session in the bridge's browser; `rotate` keeps cookies the
   * site changed; `expired` marks the session expired after a 401 or a redirect off the site.
   */
  session?: {
    state?: { storageState: StorageState; userAgent: string | null };
    rotate?(cookies: StorageCookie[]): Promise<void>;
    expired?(reason: string): Promise<void>;
  };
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
export * from "./site-capability";
export * from "./validate";
export * from "./webhook";
