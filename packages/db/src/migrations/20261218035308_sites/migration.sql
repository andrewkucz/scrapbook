CREATE TABLE "bridge_tokens" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"workspace_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"prefix" text NOT NULL,
	"token_hash" text NOT NULL,
	"last_hello" jsonb,
	"last_connected_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "site_auth_versions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"workspace_id" uuid NOT NULL,
	"connector_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"definition" jsonb NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"note" text,
	"ai_call_id" uuid,
	"tested_at" timestamp with time zone,
	"test_run_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "site_runs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"workspace_id" uuid NOT NULL,
	"connector_id" uuid NOT NULL,
	"account_id" uuid,
	"auth_version_id" uuid,
	"kind" text NOT NULL,
	"mode" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"waiting_for" text,
	"control" text,
	"log" jsonb DEFAULT '[]' NOT NULL,
	"observations" jsonb DEFAULT '{}' NOT NULL,
	"screenshot" text,
	"url" text,
	"error" text,
	"job_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "site_sessions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"workspace_id" uuid NOT NULL,
	"connector_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"status" text NOT NULL,
	"state" text NOT NULL,
	"auth_version_id" uuid,
	"authenticated_at" timestamp with time zone NOT NULL,
	"checked_at" timestamp with time zone,
	"check_error" text,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "bridge_tokens_hash_uq" ON "bridge_tokens" ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "site_auth_versions_connector_version_uq" ON "site_auth_versions" ("connector_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "site_auth_versions_active_uq" ON "site_auth_versions" ("connector_id") WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "site_runs_ws_connector_idx" ON "site_runs" ("workspace_id","connector_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "site_sessions_account_uq" ON "site_sessions" ("account_id");--> statement-breakpoint
ALTER TABLE "bridge_tokens" ADD CONSTRAINT "bridge_tokens_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "bridge_tokens" ADD CONSTRAINT "bridge_tokens_user_id_auth_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth_user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "site_auth_versions" ADD CONSTRAINT "site_auth_versions_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "site_auth_versions" ADD CONSTRAINT "site_auth_versions_connector_id_connectors_id_fkey" FOREIGN KEY ("connector_id") REFERENCES "connectors"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "site_auth_versions" ADD CONSTRAINT "site_auth_versions_ai_call_id_ai_calls_id_fkey" FOREIGN KEY ("ai_call_id") REFERENCES "ai_calls"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "site_runs" ADD CONSTRAINT "site_runs_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "site_runs" ADD CONSTRAINT "site_runs_connector_id_connectors_id_fkey" FOREIGN KEY ("connector_id") REFERENCES "connectors"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "site_runs" ADD CONSTRAINT "site_runs_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "site_runs" ADD CONSTRAINT "site_runs_auth_version_id_site_auth_versions_id_fkey" FOREIGN KEY ("auth_version_id") REFERENCES "site_auth_versions"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "site_sessions" ADD CONSTRAINT "site_sessions_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "site_sessions" ADD CONSTRAINT "site_sessions_connector_id_connectors_id_fkey" FOREIGN KEY ("connector_id") REFERENCES "connectors"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "site_sessions" ADD CONSTRAINT "site_sessions_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "site_sessions" ADD CONSTRAINT "site_sessions_auth_version_id_site_auth_versions_id_fkey" FOREIGN KEY ("auth_version_id") REFERENCES "site_auth_versions"("id") ON DELETE SET NULL;