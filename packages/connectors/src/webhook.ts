/**
 * `webhook` connector: one action, `webhook:<provider>:send`, that POSTs its input as JSON to
 * a fixed URL. For n8n and any other receiver. Authenticate with an account: an `hmac`
 * secret signs the body (`x-scrapbook-signature`), or a bearer token / API-key header.
 */
import type {
  ActionContext,
  ActionDescriptor,
  ActionProvider,
  ActionResult,
  Credential,
} from "./index";
import { type HttpRequest, applyCredential, credentialRefusal, sendHttp } from "./http";

export type WebhookProviderOptions = {
  provider: string;
  name: string;
  url: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
};

export const webhookActionId = (provider: string) => `webhook:${provider}:send`;

export class WebhookProvider implements ActionProvider {
  readonly kind = "webhook" as const;
  private readonly descriptor: ActionDescriptor;

  constructor(private readonly opts: WebhookProviderOptions) {
    const url = new URL(opts.url);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      throw new Error("A webhook URL must be http(s)");
    }
    this.descriptor = {
      id: webhookActionId(opts.provider),
      kind: "webhook",
      provider: opts.provider,
      title: `Send to ${opts.name}`,
      description: `POST the mapped JSON to ${url.origin}${url.pathname}`,
      input: { type: "object", additionalProperties: true },
      effect: "write",
      http: { method: "POST", path: url.pathname },
    };
  }

  get baseUrl(): string {
    return this.opts.url;
  }

  get actionCount(): number {
    return 1;
  }

  async list(): Promise<ActionDescriptor[]> {
    return [this.descriptor];
  }

  get(actionId: string): ActionDescriptor | undefined {
    return actionId === this.descriptor.id ? this.descriptor : undefined;
  }

  buildRequest(
    actionId: string,
    input: unknown,
    credential: Credential,
    opts: { idempotencyKey?: string } = {},
  ): { ok: true; request: HttpRequest } | { ok: false; error: string } {
    if (actionId !== this.descriptor.id) return { ok: false, error: `Unknown action ${actionId}` };
    const headers = new Headers({ "content-type": "application/json", accept: "application/json" });
    // Receivers can drop retries of the same delivery.
    if (opts.idempotencyKey) headers.set("x-scrapbook-delivery", opts.idempotencyKey);
    const request: HttpRequest = {
      method: "POST",
      url: this.opts.url,
      headers,
      body: JSON.stringify(input ?? null),
    };
    const refused = credentialRefusal(credential, request.url);
    if (refused) return { ok: false, error: refused };
    applyCredential(credential, request);
    return { ok: true, request };
  }

  async invoke(actionId: string, input: unknown, ctx: ActionContext): Promise<ActionResult> {
    const built = this.buildRequest(actionId, input, ctx.credential, {
      idempotencyKey: ctx.idempotencyKey,
    });
    if (!built.ok) return { ok: false, error: built.error, retryable: false };
    return sendHttp(built.request, ctx, { fetch: this.opts.fetch, timeoutMs: this.opts.timeoutMs });
  }
}
