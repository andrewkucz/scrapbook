/**
 * `openapi` connector (ADR 0009): parses an OpenAPI 3.x document at runtime. Each operation
 * becomes an action whose input is one flat object: path, query and header parameters plus
 * the JSON body's properties (or a `body` property when they can't be merged).
 */
import type {
  ActionContext,
  ActionDescriptor,
  ActionProvider,
  ActionResult,
  Credential,
  JSONSchema,
} from "./index";

export type OpenApiDocument = Record<string, unknown>;

type Json = Record<string, unknown>;
type ParamLocation = "path" | "query" | "header";

type Operation = {
  descriptor: ActionDescriptor;
  method: string;
  path: string;
  params: { name: string; in: ParamLocation; required: boolean }[];
  /** `merge`: body properties sit at the top level of the input; `property`: under `body`. */
  body: "none" | "merge" | "property";
};

export class OpenApiSpecError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OpenApiSpecError";
  }
}

const METHODS = ["get", "put", "post", "patch", "delete", "head", "options"] as const;
const RETRYABLE_STATUS = new Set([408, 425, 429]);

function isObject(v: unknown): v is Json {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Checks the document is OpenAPI 3.x with paths. Returns basic info for display. */
export function inspectOpenApiSpec(spec: unknown): {
  title: string;
  version: string;
  openapi: string;
  serverUrl: string | null;
} {
  if (!isObject(spec)) throw new OpenApiSpecError("The spec is not a JSON object");
  const openapi = spec.openapi;
  if (typeof openapi !== "string" || !openapi.startsWith("3.")) {
    throw new OpenApiSpecError("Only OpenAPI 3.x documents are supported");
  }
  if (!isObject(spec.paths)) throw new OpenApiSpecError("The spec has no paths");
  const info = isObject(spec.info) ? spec.info : {};
  const servers = Array.isArray(spec.servers) ? spec.servers : [];
  const first = servers.find(isObject);
  return {
    title: typeof info.title === "string" ? info.title : "Untitled API",
    version: typeof info.version === "string" ? info.version : "",
    openapi,
    serverUrl: first && typeof first.url === "string" ? first.url : null,
  };
}

/** Resolves local `$ref`s (`#/components/...`). Cycles and external refs become `{}`. */
export function deref(node: unknown, root: Json, stack: string[] = []): unknown {
  if (Array.isArray(node)) return node.map((n) => deref(n, root, stack));
  if (!isObject(node)) return node;
  const ref = node.$ref;
  if (typeof ref === "string") {
    const { $ref: _ref, ...siblings } = node;
    if (!ref.startsWith("#/") || stack.includes(ref)) return { ...siblings };
    const target = ref
      .slice(2)
      .split("/")
      .map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"))
      .reduce<unknown>((acc, key) => (isObject(acc) ? acc[key] : undefined), root);
    if (target === undefined) return { ...siblings };
    const resolved = deref(target, root, [...stack, ref]);
    return isObject(resolved) ? { ...resolved, ...siblings } : resolved;
  }
  return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, deref(v, root, stack)]));
}

export type SecuritySchemeInfo = {
  /** Name in `components.securitySchemes`. */
  name: string;
  description?: string;
  /** The credential an account needs for this scheme; null when we can't supply it. */
  credential:
    | { type: "apiKey"; in: "header" | "query"; name: string }
    | { type: "bearer" }
    | { type: "basic" }
    | { type: "oauth2"; authorizationUrl?: string; tokenUrl?: string; scopes: string[] }
    | null;
};

export function securitySchemesOf(spec: OpenApiDocument): SecuritySchemeInfo[] {
  const components = isObject(spec.components) ? spec.components : {};
  const schemes = isObject(components.securitySchemes) ? components.securitySchemes : {};
  return Object.entries(schemes).flatMap(([name, raw]) => {
    const s = deref(raw, spec) as Json;
    if (!isObject(s)) return [];
    const description = typeof s.description === "string" ? s.description : undefined;
    let credential: SecuritySchemeInfo["credential"] = null;
    if (
      s.type === "apiKey" &&
      (s.in === "header" || s.in === "query") &&
      typeof s.name === "string"
    ) {
      credential = { type: "apiKey", in: s.in, name: s.name };
    } else if (s.type === "http" && typeof s.scheme === "string") {
      const scheme = s.scheme.toLowerCase();
      if (scheme === "bearer") credential = { type: "bearer" };
      if (scheme === "basic") credential = { type: "basic" };
    } else if (s.type === "oauth2" && isObject(s.flows)) {
      const flow = (s.flows.authorizationCode ?? s.flows.clientCredentials) as Json | undefined;
      if (isObject(flow)) {
        credential = {
          type: "oauth2",
          authorizationUrl:
            typeof flow.authorizationUrl === "string" ? flow.authorizationUrl : undefined,
          tokenUrl: typeof flow.tokenUrl === "string" ? flow.tokenUrl : undefined,
          scopes: isObject(flow.scopes) ? Object.keys(flow.scopes) : [],
        };
      }
    }
    return [{ name, description, credential }];
  });
}

function slug(s: string) {
  return s
    .replace(/[{}]/g, "")
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_|_$/g, "");
}

function effectOf(method: string): ActionDescriptor["effect"] {
  if (method === "get" || method === "head" || method === "options") return "read";
  if (method === "delete") return "destructive";
  return "write";
}

function jsonContent(content: unknown): JSONSchema | undefined {
  if (!isObject(content)) return undefined;
  const key = Object.keys(content).find((k) => k === "application/json" || k.endsWith("+json"));
  const media = key ? content[key] : undefined;
  return isObject(media) && isObject(media.schema) ? (media.schema as JSONSchema) : undefined;
}

function parseOperations(provider: string, spec: OpenApiDocument): Operation[] {
  const paths = spec.paths as Json;
  const ops: Operation[] = [];
  for (const [path, rawItem] of Object.entries(paths)) {
    const item = deref(rawItem, spec) as Json;
    if (!isObject(item)) continue;
    const shared = Array.isArray(item.parameters) ? item.parameters : [];
    for (const method of METHODS) {
      const op = item[method];
      if (!isObject(op)) continue;

      // Parameters: operation-level override path-level by (name, in).
      const byKey = new Map<string, Json>();
      for (const p of [...shared, ...(Array.isArray(op.parameters) ? op.parameters : [])]) {
        if (isObject(p) && typeof p.name === "string") byKey.set(`${String(p.in)}:${p.name}`, p);
      }
      const properties: Record<string, JSONSchema> = {};
      const required: string[] = [];
      const params: Operation["params"] = [];
      for (const p of byKey.values()) {
        if (p.in !== "path" && p.in !== "query" && p.in !== "header") continue;
        const name = p.name as string;
        const schema = (isObject(p.schema) ? p.schema : {}) as JSONSchema;
        properties[name] = {
          ...schema,
          ...(typeof p.description === "string" ? { description: p.description } : {}),
        };
        const isRequired = p.in === "path" || p.required === true;
        if (isRequired) required.push(name);
        params.push({ name, in: p.in, required: isRequired });
      }

      let body: Operation["body"] = "none";
      const requestBody = isObject(op.requestBody) ? op.requestBody : undefined;
      const bodySchema = jsonContent(requestBody?.content);
      if (bodySchema) {
        const bodyProps = isObject(bodySchema.properties) ? bodySchema.properties : undefined;
        const collides = bodyProps && Object.keys(bodyProps).some((k) => k in properties);
        if (bodyProps && !collides && (bodySchema.type === "object" || !bodySchema.type)) {
          body = "merge";
          Object.assign(properties, bodyProps);
          if (Array.isArray(bodySchema.required))
            required.push(...(bodySchema.required as string[]));
        } else {
          body = "property";
          properties.body = bodySchema;
          if (requestBody?.required === true) required.push("body");
        }
      }

      const responses = isObject(op.responses) ? op.responses : {};
      const okKey = Object.keys(responses).find((k) => /^2\d\d$/.test(k));
      const okResponse = okKey ? responses[okKey] : undefined;
      const output = isObject(okResponse) ? jsonContent(okResponse.content) : undefined;

      const operationId =
        typeof op.operationId === "string" ? op.operationId : `${method}_${slug(path)}`;
      ops.push({
        method,
        path,
        params,
        body,
        descriptor: {
          id: `openapi:${provider}:${operationId}`,
          kind: "openapi",
          provider,
          title: typeof op.summary === "string" ? op.summary : operationId,
          description: typeof op.description === "string" ? op.description : undefined,
          input: {
            type: "object",
            properties,
            ...(required.length ? { required: [...new Set(required)] } : {}),
          },
          output,
          effect: effectOf(method),
          idempotent: ["get", "head", "options", "put", "delete"].includes(method),
          http: { method: method.toUpperCase(), path },
          tags: Array.isArray(op.tags) ? op.tags.filter((t) => typeof t === "string") : [],
        },
      });
    }
  }
  return ops;
}

export type OpenApiProviderOptions = {
  provider: string;
  spec: OpenApiDocument;
  /** Overrides the spec's first server URL. */
  baseUrl?: string | null;
  /** Where the spec was loaded from; a relative server URL resolves against it. */
  specUrl?: string | null;
  fetch?: typeof fetch;
  timeoutMs?: number;
};

function applyCredential(credential: Credential, url: URL, headers: Headers) {
  switch (credential.type) {
    case "none":
      return;
    case "apiKey":
      if (credential.in === "header") headers.set(credential.name, credential.value);
      else url.searchParams.set(credential.name, credential.value);
      return;
    case "bearer":
      headers.set("authorization", `Bearer ${credential.token}`);
      return;
    case "oauth2":
      headers.set("authorization", `Bearer ${credential.accessToken}`);
      return;
    case "basic":
      headers.set(
        "authorization",
        `Basic ${Buffer.from(`${credential.username}:${credential.password}`).toString("base64")}`,
      );
      return;
  }
}

function errorMessage(status: number, statusText: string, body: unknown): string {
  let detail = "";
  if (isObject(body)) {
    const m = body.message ?? body.error ?? body.detail ?? body.title;
    if (typeof m === "string") detail = m;
  } else if (typeof body === "string") {
    detail = body.slice(0, 300);
  }
  return `${status} ${detail || statusText || "Request failed"}`.trim();
}

export class OpenApiProvider implements ActionProvider {
  readonly kind = "openapi" as const;
  readonly info: ReturnType<typeof inspectOpenApiSpec>;
  private readonly ops: Map<string, Operation>;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly opts: OpenApiProviderOptions) {
    this.info = inspectOpenApiSpec(opts.spec);
    const resolved = deref(opts.spec, opts.spec) as OpenApiDocument;
    this.ops = new Map(parseOperations(opts.provider, resolved).map((o) => [o.descriptor.id, o]));
    this.fetchImpl = opts.fetch ?? fetch;
  }

  async list(): Promise<ActionDescriptor[]> {
    return [...this.ops.values()].map((o) => o.descriptor);
  }

  get actionCount(): number {
    return this.ops.size;
  }

  get(actionId: string): ActionDescriptor | undefined {
    return this.ops.get(actionId)?.descriptor;
  }

  /**
   * The URL requests go to: the override, else the spec's first server (resolved against the
   * spec URL when relative). Null when neither gives an absolute URL.
   */
  get baseUrl(): string | null {
    const base = this.opts.baseUrl || this.info.serverUrl;
    if (!base) return null;
    try {
      return new URL(base, this.opts.specUrl ?? undefined).toString().replace(/\/$/, "");
    } catch {
      return null;
    }
  }

  async invoke(actionId: string, input: unknown, ctx: ActionContext): Promise<ActionResult> {
    const op = this.ops.get(actionId);
    if (!op) return { ok: false, error: `Unknown action ${actionId}`, retryable: false };
    const base = this.baseUrl;
    if (!base) {
      return { ok: false, error: "The connector has no absolute base URL", retryable: false };
    }
    const values = isObject(input) ? input : {};

    let path = op.path;
    const headers = new Headers({ accept: "application/json" });
    const query: [string, string][] = [];
    for (const p of op.params) {
      const v = values[p.name];
      if (v === undefined || v === null) {
        if (p.required) {
          return { ok: false, error: `Missing required parameter "${p.name}"`, retryable: false };
        }
        continue;
      }
      const str = typeof v === "object" ? JSON.stringify(v) : String(v as string | number);
      if (p.in === "path") path = path.replace(`{${p.name}}`, encodeURIComponent(str));
      else if (p.in === "header") headers.set(p.name, str);
      else if (Array.isArray(v)) for (const item of v) query.push([p.name, String(item)]);
      else query.push([p.name, str]);
    }

    const url = new URL(base + path);
    for (const [k, v] of query) url.searchParams.append(k, v);

    let body: string | undefined;
    if (op.body !== "none") {
      const paramNames = new Set(op.params.map((p) => p.name));
      const payload =
        op.body === "merge"
          ? Object.fromEntries(Object.entries(values).filter(([k]) => !paramNames.has(k)))
          : values.body;
      if (payload !== undefined) {
        body = JSON.stringify(payload);
        headers.set("content-type", "application/json");
      }
    }
    applyCredential(ctx.credential, url, headers);

    const signal = AbortSignal.any([
      ctx.signal,
      AbortSignal.timeout(this.opts.timeoutMs ?? 60_000),
    ]);
    ctx.log(`${op.method.toUpperCase()} ${url.origin}${url.pathname}`);
    let res: Response;
    try {
      res = await this.fetchImpl(url, { method: op.method.toUpperCase(), headers, body, signal });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return { ok: false, error: `Request failed: ${msg}`, retryable: true };
    }

    const text = await res.text().catch(() => "");
    let parsed: unknown = text || null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      // Keep the text.
    }
    ctx.log(`→ ${res.status}`);
    if (!res.ok) {
      return {
        ok: false,
        error: errorMessage(res.status, res.statusText, parsed),
        retryable: res.status >= 500 || RETRYABLE_STATUS.has(res.status),
        status: res.status,
      };
    }
    const id = isObject(parsed) ? parsed.id : undefined;
    return {
      ok: true,
      output: parsed,
      ...(typeof id === "string" || typeof id === "number" ? { ref: { id: String(id) } } : {}),
    };
  }
}
