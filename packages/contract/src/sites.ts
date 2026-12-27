/**
 * Websites (ADR 0038). A website lives in Scrape Weaver: its domains, sign-in definition,
 * logins, sessions and capabilities, and the bridge that signs in. A workspace links one as a
 * connector of kind `site`, so its capabilities are actions (`site:<provider>:<key>`) and its
 * Weaver connections can be linked as accounts. Passwords and sessions never reach the hub.
 */
import { oc } from "@orpc/contract";
import { keySchema } from "@scrapbook/fields/defs";
import { z } from "zod";

const jsonSchema = z.record(z.string(), z.unknown());

export const siteSchema = z.object({
  /** The hub's id for the link (a `site` connector). */
  id: z.uuid(),
  /** The key accounts, importers, enrichers and action ids use. */
  provider: z.string(),
  name: z.string(),
  /** The site in Scrape Weaver. */
  weaverSiteId: z.string(),
  startUrl: z.string(),
  /** Each covers its subdomains. Requests with the site's accounts never leave them. */
  domains: z.array(z.string()),
  /** Accounts in this workspace that use one of the site's connections. */
  accountCount: z.number().int(),
  /** The site's page in Scrape Weaver. */
  weaverUrl: z.string().nullable(),
  /** From Scrape Weaver; null when it couldn't be reached (see `weaverError`). */
  live: z
    .object({
      signIn: z
        .object({ version: z.number().int(), strategy: z.enum(["form", "manual"]) })
        .nullable(),
      capabilities: z.number().int(),
      degraded: z.number().int(),
      connections: z.object({
        total: z.number().int(),
        ready: z.number().int(),
        expired: z.number().int(),
      }),
    })
    .nullable(),
  weaverError: z.string().nullable(),
  updatedAt: z.iso.datetime(),
});
export type Site = z.infer<typeof siteSchema>;

/** An active capability of a site, as Scrape Weaver reports it. */
export const siteCapabilitySchema = z.object({
  /** `site:<provider>:<key>`: what destinations and triggers call. */
  actionId: z.string(),
  key: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  effect: z.enum(["read", "write", "destructive"]),
  /** `browser` capabilities run in the owner's bridge, which must be connected. */
  kind: z.enum(["http", "browser"]),
  input: jsonSchema,
  output: jsonSchema,
  version: z.number().int(),
  health: z.enum(["ok", "degraded"]),
  healthError: z.string().nullable(),
});
export type SiteCapability = z.infer<typeof siteCapabilitySchema>;

export const connectionStatusSchema = z.enum([
  "ready",
  "signed_out",
  "expired",
  "error",
  "needs_reauth",
]);

/** A Scrape Weaver login for the site, and the account that uses it here (if any). */
export const siteConnectionSchema = z.object({
  /** The Weaver connection id. */
  id: z.string(),
  label: z.string(),
  status: connectionStatusSchema,
  statusDetail: z.string().nullable(),
  /** What Weaver stores, without secrets: `ann@example.com · password saved · TOTP`. */
  hint: z.string(),
  session: z
    .object({
      status: z.enum(["authenticated", "expired", "error"]),
      authenticatedAt: z.iso.datetime(),
      checkedAt: z.iso.datetime().nullable(),
      checkError: z.string().nullable(),
      expiresAt: z.iso.datetime().nullable(),
    })
    .nullable(),
  /** The connection's page in Scrape Weaver. */
  url: z.string(),
  accountId: z.uuid().nullable(),
  accountLabel: z.string().nullable(),
});
export type SiteConnection = z.infer<typeof siteConnectionSchema>;

export const weaverSitesSchema = z.object({
  /** False when `SCRAPE_WEAVER_URL` / `SCRAPE_WEAVER_TOKEN` aren't set. */
  configured: z.boolean(),
  /** Scrape Weaver's sites page (to add or sign in to one there). */
  url: z.string().nullable(),
  sites: z.array(
    z.object({
      id: z.string(),
      slug: z.string(),
      name: z.string(),
      startUrl: z.string(),
      domains: z.array(z.string()),
      url: z.string(),
      capabilities: z.number().int(),
      /** The link in this workspace, if it has one. */
      linkedId: z.uuid().nullable(),
    }),
  ),
});
export type WeaverSites = z.infer<typeof weaverSitesSchema>;

const idInput = z.object({ id: z.uuid() });
const connectionInput = z.object({ id: z.uuid(), connectionId: z.string().min(1).max(100) });

const sites = {
  list: oc
    .route({ method: "GET", path: "/sites", tags: ["sites"], summary: "List linked websites" })
    .input(z.object({}))
    .output(z.array(siteSchema)),
  /** Scrape Weaver's sites, to pick one to link. */
  available: oc
    .route({
      method: "GET",
      path: "/sites/available",
      tags: ["sites"],
      summary: "Websites in Scrape Weaver",
    })
    .input(z.object({}))
    .output(weaverSitesSchema),
  get: oc
    .route({ method: "GET", path: "/sites/{id}", tags: ["sites"], summary: "Get a website" })
    .input(idInput)
    .output(siteSchema),
  /** Links a Scrape Weaver site (id or slug) to this workspace. `provider` defaults to its slug. */
  link: oc
    .route({ method: "POST", path: "/sites", tags: ["sites"], summary: "Link a website" })
    .input(
      z.object({
        weaverSite: z.string().min(1).max(100),
        provider: keySchema.optional(),
        name: z.string().min(1).max(100).optional(),
      }),
    )
    .output(siteSchema),
  /**
   * Unlinks the site and its accounts here. Scrape Weaver keeps the site and its logins.
   * Fails with 409 while a destination uses its actions or accounts.
   */
  unlink: oc
    .route({ method: "DELETE", path: "/sites/{id}", tags: ["sites"], summary: "Unlink a website" })
    .input(idInput)
    .output(z.object({ ok: z.boolean() })),
  capabilities: oc
    .route({
      method: "GET",
      path: "/sites/{id}/capabilities",
      tags: ["sites"],
      summary: "A website's active capabilities",
    })
    .input(idInput)
    .output(z.array(siteCapabilitySchema)),
  /** The site's Scrape Weaver logins; link one as an account with `accounts.link`. */
  connections: oc
    .route({
      method: "GET",
      path: "/sites/{id}/connections",
      tags: ["sites"],
      summary: "A website's logins in Scrape Weaver",
    })
    .input(idInput)
    .output(z.array(siteConnectionSchema)),
  /**
   * Starts a sign-in in the owner's bridge. The person watches it, and steps in for CAPTCHAs
   * and codes, on the returned Scrape Weaver page.
   */
  signIn: oc
    .route({
      method: "POST",
      path: "/sites/{id}/connections/{connectionId}/sign-in",
      tags: ["sites"],
      summary: "Sign a login in again",
    })
    .input(connectionInput.extend({ mode: z.enum(["auto", "manual"]).optional() }))
    .output(z.object({ url: z.string(), status: z.string(), waitingFor: z.string().nullable() })),
  /** Checks the login's session now. */
  check: oc
    .route({
      method: "POST",
      path: "/sites/{id}/connections/{connectionId}/check",
      tags: ["sites"],
      summary: "Check a login's session",
    })
    .input(connectionInput)
    .output(siteConnectionSchema),
};

export const sitesContract = { sites };
