/**
 * Sign-in definitions (ADR 0033): how to sign in to a site, as data. A definition says where the
 * sign-in page is, which steps fill it, how to tell it worked, and how to check a stored session
 * later. Steps are a closed vocabulary run by the bridge; there is no way to run code.
 *
 * Credential values never appear in a definition. A `fill` step names a credential field
 * (`username`, `password`, `totp`) that is resolved from the account at run time and typed only
 * on pages inside `credentialDomains`.
 */
import { z } from "zod";

import { hostInDomains, normalizeDomain, urlInDomains } from "./domains";

export const DEFINITION_VERSION = 1;

/** A host name with at least two labels, or `localhost`. */
const DOMAIN_SHAPE = /^(localhost|[a-z0-9-]+(\.[a-z0-9-]+)+)$/;

/** Roles a target may name (Playwright's `getByRole`). */
export const TARGET_ROLES = [
  "button",
  "link",
  "textbox",
  "checkbox",
  "radio",
  "combobox",
  "menuitem",
  "tab",
  "option",
] as const;

/**
 * An element on the page. `css` is a CSS selector; the others use the accessible name, label,
 * placeholder or visible text. The first match is used.
 */
export const targetSchema = z.union([
  z.strictObject({ css: z.string().min(1).max(500) }),
  z.strictObject({ role: z.enum(TARGET_ROLES), name: z.string().max(200).optional() }),
  z.strictObject({ label: z.string().min(1).max(200) }),
  z.strictObject({ placeholder: z.string().min(1).max(200) }),
  z.strictObject({ text: z.string().min(1).max(200) }),
]);
export type Target = z.infer<typeof targetSchema>;

export const CREDENTIAL_FIELDS = ["username", "password", "totp"] as const;
export type CredentialField = (typeof CREDENTIAL_FIELDS)[number];

export const STEP_KEYS = ["Enter", "Tab", "Escape", "Space"] as const;

export const stepSchema = z.discriminatedUnion("op", [
  /** Open a page inside the site's (or credential) domains. */
  z.strictObject({ op: z.literal("goto"), url: z.url() }),
  /** `optional`: skip when the element isn't there (cookie banners, "use password instead"). */
  z.strictObject({
    op: z.literal("click"),
    target: targetSchema,
    optional: z.boolean().optional(),
  }),
  /** Type a literal `value`, or a `credential` field from the account. Exactly one of them. */
  z.strictObject({
    op: z.literal("fill"),
    target: targetSchema,
    credential: z.enum(CREDENTIAL_FIELDS).optional(),
    value: z.string().max(500).optional(),
  }),
  z.strictObject({
    op: z.literal("press"),
    key: z.enum(STEP_KEYS),
    target: targetSchema.optional(),
  }),
  /** Wait until an element appears and/or the URL contains a string. */
  z.strictObject({
    op: z.literal("waitFor"),
    target: targetSchema.optional(),
    urlIncludes: z.string().min(1).max(300).optional(),
    timeoutMs: z.number().int().min(500).max(60_000).optional(),
  }),
  /** Stop automating: the person finishes signing in (a code by email, a passkey…). */
  z.strictObject({ op: z.literal("handOver"), reason: z.string().max(300) }),
]);
export type AuthStep = z.infer<typeof stepSchema>;

const pattern = z
  .string()
  .min(1)
  .max(300)
  .refine((p) => {
    try {
      new RegExp(p, "i");
      return true;
    } catch {
      return false;
    }
  }, "Not a valid regular expression");

/**
 * Assertions about a page; all given ones must hold. `pattern` is a case-insensitive regular
 * expression over the page's text (browser) or the response body (http).
 */
export const pageCheckSchema = z.strictObject({
  /** None of these may be part of the URL (e.g. the sign-in path). */
  urlExcludes: z.array(z.string().min(1).max(300)).max(10).optional(),
  urlIncludes: z.string().min(1).max(300).optional(),
  /** Browser only: an element that exists only when signed in. */
  selector: z.string().min(1).max(500).optional(),
  pattern: pattern.optional(),
  /** A cookie with this name exists. */
  cookie: z.string().min(1).max(200).optional(),
});
export type PageCheck = z.infer<typeof pageCheckSchema>;

/** How a stored session is checked later: a signed-in page, fetched or opened. */
export const sessionCheckSchema = pageCheckSchema.extend({
  /** `http`: fetched by the hub with the session. `browser`: opened by the bridge. */
  mode: z.enum(["http", "browser"]),
  url: z.url(),
  /** http only: the expected status (default: any 2xx). */
  status: z.number().int().min(100).max(599).optional(),
});
export type SessionCheck = z.infer<typeof sessionCheckSchema>;

const headerName = z
  .string()
  .regex(/^[A-Za-z0-9-]{1,100}$/, "Not a header name")
  .refine((n) => !["cookie", "host", "content-length"].includes(n.toLowerCase()), {
    message: "Cookie, Host and Content-Length are set automatically",
  });

/**
 * A header sent with session requests, e.g. a bearer token a single-page app keeps in local
 * storage. `value` may use `{{cookie.NAME}}` and `{{localStorage.KEY}}`.
 */
export const sessionHeaderSchema = z.strictObject({
  name: headerName,
  value: z.string().min(1).max(2000),
});
export type SessionHeader = z.infer<typeof sessionHeaderSchema>;

export const authDefinitionSchema = z
  .strictObject({
    version: z.literal(DEFINITION_VERSION),
    /** `form`: the steps sign in. `manual`: the person signs in; steps only prepare the page. */
    strategy: z.enum(["form", "manual"]),
    loginUrl: z.url(),
    /**
     * Where credential values may be typed. Defaults to the site's domains. Add an identity
     * provider here when the sign-in form lives on another domain.
     */
    credentialDomains: z
      .array(
        z
          .string()
          .min(1)
          .max(253)
          .refine(
            (d) => DOMAIN_SHAPE.test(normalizeDomain(d)),
            "Not a domain (e.g. login.example.com)",
          ),
      )
      .max(10)
      .optional(),
    steps: z.array(stepSchema).max(40),
    /** Signed in: checked on the current page while the sign-in runs (never navigates). */
    success: pageCheckSchema,
    check: sessionCheckSchema,
    headers: z.array(sessionHeaderSchema).max(10).optional(),
    /** Also keep IndexedDB in the session (some apps keep their tokens there). */
    indexedDB: z.boolean().optional(),
    notes: z.string().max(2000).optional(),
  })
  .superRefine((def, ctx) => {
    def.steps.forEach((step, i) => {
      if (step.op === "fill" && (step.credential === undefined) === (step.value === undefined)) {
        ctx.addIssue({
          code: "custom",
          path: ["steps", i],
          message: "A fill step needs either a credential or a value",
        });
      }
      if (step.op === "fill" && step.credential && def.strategy === "manual") {
        ctx.addIssue({
          code: "custom",
          path: ["steps", i],
          message: "Manual sign-ins don't type credentials; use the form strategy",
        });
      }
      if (step.op === "waitFor" && !step.target && !step.urlIncludes) {
        ctx.addIssue({
          code: "custom",
          path: ["steps", i],
          message: "Wait for an element or a URL",
        });
      }
    });
    if (!hasAssertion(def.success)) {
      ctx.addIssue({
        code: "custom",
        path: ["success"],
        message: "Say how to tell the sign-in worked",
      });
    }
    if (!hasAssertion(def.check) && def.check.status === undefined) {
      ctx.addIssue({ code: "custom", path: ["check"], message: "The check needs an assertion" });
    }
    if (def.check.mode === "http" && def.check.selector) {
      ctx.addIssue({
        code: "custom",
        path: ["check", "selector"],
        message: "HTTP checks can't use selectors; use a pattern or the browser mode",
      });
    }
  });
export type AuthDefinition = z.infer<typeof authDefinitionSchema>;

function hasAssertion(c: PageCheck): boolean {
  return !!(c.urlExcludes?.length || c.urlIncludes || c.selector || c.pattern || c.cookie);
}

export type DefinitionIssue = { path: string; message: string };

/** Parses a definition; issues carry dotted paths (`steps.2.target`). */
export function parseDefinition(
  value: unknown,
): { ok: true; definition: AuthDefinition } | { ok: false; issues: DefinitionIssue[] } {
  const parsed = authDefinitionSchema.safeParse(value);
  if (parsed.success) return { ok: true, definition: parsed.data };
  return {
    ok: false,
    issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
  };
}

/** Where credentials may be typed: the definition's list, or the site's domains. */
export function credentialDomainsOf(def: AuthDefinition, siteDomains: readonly string[]): string[] {
  return (def.credentialDomains?.length ? def.credentialDomains : siteDomains).map(normalizeDomain);
}

/**
 * Domain rules that need the site: the sign-in page and `goto` steps stay inside the site's or
 * the credential domains, and the check runs against the site itself.
 */
export function checkDefinitionDomains(
  def: AuthDefinition,
  siteDomains: readonly string[],
): DefinitionIssue[] {
  const issues: DefinitionIssue[] = [];
  const allowed = [...siteDomains, ...credentialDomainsOf(def, siteDomains)];
  if (!urlInDomains(def.loginUrl, allowed)) {
    issues.push({ path: "loginUrl", message: "The sign-in page must be on the site's domains" });
  }
  def.steps.forEach((step, i) => {
    if (step.op === "goto" && !urlInDomains(step.url, allowed)) {
      issues.push({ path: `steps.${i}.url`, message: "Steps can only open the site's domains" });
    }
  });
  if (!urlInDomains(def.check.url, siteDomains)) {
    issues.push({ path: "check.url", message: "The check must be a page on the site" });
  }
  return issues;
}

/**
 * Credential domains outside the site that no page the bridge visited was on. An AI draft may
 * not name these (ADR 0033): page text could talk a model into sending the password elsewhere,
 * so a draft can only point credentials at hosts the inspection actually saw.
 */
export function unobservedCredentialDomains(
  def: AuthDefinition,
  siteDomains: readonly string[],
  observedHosts: readonly string[],
): string[] {
  const seen = new Set(observedHosts.map(normalizeDomain));
  return (def.credentialDomains ?? [])
    .map(normalizeDomain)
    .filter((d) => !hostInDomains(d, siteDomains) && !seen.has(d));
}

/** Credential fields a definition types (so an account can be checked before a run). */
export function credentialFieldsOf(def: AuthDefinition): CredentialField[] {
  const out = new Set<CredentialField>();
  for (const s of def.steps) if (s.op === "fill" && s.credential) out.add(s.credential);
  return [...out];
}

/** A short human label for a target, for logs and the UI. */
export function describeTarget(t: Target): string {
  if ("css" in t) return t.css;
  if ("role" in t) return t.name ? `${t.role} "${t.name}"` : t.role;
  if ("label" in t) return `label "${t.label}"`;
  if ("placeholder" in t) return `placeholder "${t.placeholder}"`;
  return `text "${t.text}"`;
}

/** A short human label for a step. */
export function describeStep(step: AuthStep): string {
  switch (step.op) {
    case "goto":
      return `Open ${step.url}`;
    case "click":
      return `Click ${describeTarget(step.target)}${step.optional ? " (if there)" : ""}`;
    case "fill":
      return `Fill ${describeTarget(step.target)} with ${
        step.credential ? `the ${step.credential}` : JSON.stringify(step.value)
      }`;
    case "press":
      return `Press ${step.key}${step.target ? ` in ${describeTarget(step.target)}` : ""}`;
    case "waitFor":
      return `Wait for ${[
        step.target ? describeTarget(step.target) : null,
        step.urlIncludes ? `a URL with "${step.urlIncludes}"` : null,
      ]
        .filter(Boolean)
        .join(" and ")}`;
    case "handOver":
      return `Hand over: ${step.reason}`;
  }
}

/** Fills `{{cookie.NAME}}` / `{{localStorage.KEY}}` from a session's state. */
export function renderHeaderTemplate(
  template: string,
  values: { cookie: (name: string) => string | null; localStorage: (key: string) => string | null },
): string | null {
  let missing = false;
  const out = template.replace(
    /\{\{\s*(cookie|localStorage)\.([^}\s]+)\s*\}\}/g,
    (_m, kind: string, key: string) => {
      const v = kind === "cookie" ? values.cookie(key) : values.localStorage(key);
      if (v === null) missing = true;
      return v ?? "";
    },
  );
  return missing ? null : out;
}

/** True when `host` is allowed for credentials under this definition. */
export function canTypeCredentialsOn(
  host: string,
  def: AuthDefinition,
  siteDomains: readonly string[],
): boolean {
  return hostInDomains(host, credentialDomainsOf(def, siteDomains));
}
