CREATE TABLE "weaver_sessions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"workspace_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"purpose" text NOT NULL,
	"weaver_session_id" text NOT NULL,
	"poll_token" text,
	"grant_id" uuid,
	"target" jsonb DEFAULT '{}' NOT NULL,
	"status" text NOT NULL,
	"url" text NOT NULL,
	"code" text NOT NULL,
	"waiting_for" text,
	"error" text,
	"result" jsonb,
	"expires_at" timestamp with time zone NOT NULL,
	"settled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "weaver_sessions_ws_idx" ON "weaver_sessions" ("workspace_id","created_at");--> statement-breakpoint
ALTER TABLE "weaver_sessions" ADD CONSTRAINT "weaver_sessions_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "weaver_sessions" ADD CONSTRAINT "weaver_sessions_user_id_auth_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth_user"("id") ON DELETE CASCADE;--> statement-breakpoint
-- Scrape Weaver is paired per workspace now (ADR 0039). The old accounts point at connections
-- of the one global token, which no workspace grant covers yet: they show as removed until the
-- same connection is connected again through Weaver's page, which brings the account (and the
-- destinations using it) back. Deleting them would also fail while a destination uses one.
UPDATE "accounts" SET "credential_type" = 'removed' WHERE "credential_type" = 'weaver';--> statement-breakpoint
-- OAuth apps belong to Weaver users and are managed in Weaver only; no app settings stay here,
-- except which Weaver app the connector's accounts belong to: connecting one again asks for
-- that app, and refuses an account of another (ADR 0039).
UPDATE "connectors" SET "config" = ("config" - 'oauth') || CASE
  WHEN "config"->'oauth'->>'weaverAppId' IS NOT NULL
    THEN jsonb_build_object('weaverAppId', "config"->'oauth'->>'weaverAppId')
  ELSE '{}'::jsonb
END
WHERE "config" ? 'oauth';
