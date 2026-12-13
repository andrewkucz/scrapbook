CREATE TABLE "action_runs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"workspace_id" uuid NOT NULL,
	"destination_id" uuid,
	"action_id" text NOT NULL,
	"provider" text NOT NULL,
	"account_id" uuid,
	"record_id" uuid,
	"trigger" jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 4 NOT NULL,
	"input" jsonb,
	"output" jsonb,
	"error" text,
	"http_status" integer,
	"ref_id" text,
	"ref_url" text,
	"log" jsonb DEFAULT '[]' NOT NULL,
	"job_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"duration_ms" integer
);
--> statement-breakpoint
CREATE TABLE "connector_state" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"workspace_id" uuid NOT NULL,
	"scope" text NOT NULL,
	"key" text NOT NULL,
	"value" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "connectors" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"workspace_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"config" jsonb DEFAULT '{}' NOT NULL,
	"spec" jsonb,
	"spec_loaded_at" timestamp with time zone,
	"spec_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "destinations" ADD COLUMN "result_map" text;--> statement-breakpoint
ALTER TABLE "destinations" ADD COLUMN "type_id" uuid;--> statement-breakpoint
ALTER TABLE "external_refs" ADD COLUMN "origin" text DEFAULT 'field' NOT NULL;--> statement-breakpoint
CREATE INDEX "action_runs_ws_created_idx" ON "action_runs" ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "action_runs_destination_idx" ON "action_runs" ("destination_id");--> statement-breakpoint
CREATE INDEX "action_runs_record_idx" ON "action_runs" ("record_id");--> statement-breakpoint
CREATE UNIQUE INDEX "connector_state_uq" ON "connector_state" ("workspace_id","scope","key");--> statement-breakpoint
CREATE UNIQUE INDEX "connectors_ws_provider_uq" ON "connectors" ("workspace_id","provider");--> statement-breakpoint
ALTER TABLE "action_runs" ADD CONSTRAINT "action_runs_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "action_runs" ADD CONSTRAINT "action_runs_destination_id_destinations_id_fkey" FOREIGN KEY ("destination_id") REFERENCES "destinations"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "action_runs" ADD CONSTRAINT "action_runs_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "action_runs" ADD CONSTRAINT "action_runs_record_id_records_id_fkey" FOREIGN KEY ("record_id") REFERENCES "records"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "connector_state" ADD CONSTRAINT "connector_state_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "connectors" ADD CONSTRAINT "connectors_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "destinations" ADD CONSTRAINT "destinations_type_id_type_defs_id_fkey" FOREIGN KEY ("type_id") REFERENCES "type_defs"("id") ON DELETE SET NULL;