ALTER TABLE "site_runs" DROP CONSTRAINT "site_runs_auth_version_id_site_auth_versions_id_fkey";--> statement-breakpoint
ALTER TABLE "site_runs" DROP CONSTRAINT "site_runs_umjpedNhZIeR_fkey";--> statement-breakpoint
ALTER TABLE "site_sessions" DROP CONSTRAINT "site_sessions_auth_version_id_site_auth_versions_id_fkey";--> statement-breakpoint
DROP TABLE "bridge_tokens";--> statement-breakpoint
DROP TABLE "site_auth_versions";--> statement-breakpoint
DROP TABLE "site_runs";--> statement-breakpoint
DROP TABLE "site_sessions";--> statement-breakpoint
DROP TABLE "site_capability_versions";--> statement-breakpoint
-- Websites, sessions, the bridge and OAuth tokens moved to Scrape Weaver (ADR 0038). Site
-- connectors without a Weaver link can't work: link the site again from Scrape Weaver.
DELETE FROM "connectors" WHERE "kind" = 'site';--> statement-breakpoint
-- OAuth apps are Weaver's now; the old settings (with a sealed client secret) go.
UPDATE "connectors" SET "config" = "config" - 'oauth' WHERE "config" ? 'oauth';--> statement-breakpoint
-- Login and OAuth accounts held a password or tokens here. They can't be used any more: they
-- show as retired until they're deleted and linked or connected again through Weaver.
UPDATE "accounts" SET "credential_type" = 'retired' WHERE "credential_type" IN ('login', 'oauth2');
