CREATE TABLE "site_capability_versions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"workspace_id" uuid NOT NULL,
	"connector_id" uuid NOT NULL,
	"key" text NOT NULL,
	"version" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"definition" jsonb NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"note" text,
	"ai_call_id" uuid,
	"tested_at" timestamp with time zone,
	"test_run_id" uuid,
	"health" text DEFAULT 'ok' NOT NULL,
	"health_error" text,
	"health_shape" jsonb,
	"health_at" timestamp with time zone,
	"last_run_at" timestamp with time zone,
	"last_ok_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "site_runs" ADD COLUMN "capability_version_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "site_capability_versions_key_version_uq" ON "site_capability_versions" ("connector_id","key","version");--> statement-breakpoint
CREATE UNIQUE INDEX "site_capability_versions_active_uq" ON "site_capability_versions" ("connector_id","key") WHERE "status" = 'active';--> statement-breakpoint
ALTER TABLE "site_capability_versions" ADD CONSTRAINT "site_capability_versions_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "site_capability_versions" ADD CONSTRAINT "site_capability_versions_connector_id_connectors_id_fkey" FOREIGN KEY ("connector_id") REFERENCES "connectors"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "site_capability_versions" ADD CONSTRAINT "site_capability_versions_ai_call_id_ai_calls_id_fkey" FOREIGN KEY ("ai_call_id") REFERENCES "ai_calls"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "site_runs" ADD CONSTRAINT "site_runs_umjpedNhZIeR_fkey" FOREIGN KEY ("capability_version_id") REFERENCES "site_capability_versions"("id") ON DELETE SET NULL;