/**
 * Websites (ADR 0038, 0039). A website lives in Scrape Weaver: its domains, sign-in definition,
 * logins, sessions and capabilities, and the bridge that signs in. A workspace links one, as a
 * connector of kind `site`, when the person shares one of its logins with the workspace on
 * Weaver's page (`accounts.connect`): its capabilities become actions (`site:<provider>:<key>`)
 * and its logins accounts. Passwords and sessions never reach the hub.
 */
import { oc } from "@orpc/contract";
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

const idInput = z.object({ id: z.uuid() });
const connectionInput = z.object({ id: z.uuid(), connectionId: z.string().min(1).max(100) });

const sites = {
  list: oc
    .route({ method: "GET", path: "/sites", tags: ["sites"], summary: "List linked websites" })
    .input(z.object({}))
    .output(z.array(siteSchema)),
  get: oc
    .route({ method: "GET", path: "/sites/{id}", tags: ["sites"], summary: "Get a website" })
    .input(idInput)
    .output(siteSchema),
  /**
   * Unlinks the site and its accounts here, and stops sharing its logins with the workspace in
   * Scrape Weaver, which keeps the site and its logins. Fails with 409 while a destination uses
   * its actions or accounts.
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
  /**
   * The site's logins shared with this workspace, with the account each is linked as. Add one
   * with `accounts.connect` (`site`); sign one in again with `repair`.
   */
  connections: oc
    .route({
      method: "GET",
      path: "/sites/{id}/connections",
      tags: ["sites"],
      summary: "A website's logins in Scrape Weaver",
    })
    .input(idInput)
    .output(z.array(siteConnectionSchema)),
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
