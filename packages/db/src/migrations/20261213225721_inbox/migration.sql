CREATE TABLE "ai_calls" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"workspace_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"model" text NOT NULL,
	"request" jsonb NOT NULL,
	"response" jsonb,
	"error" text,
	"duration_ms" integer,
	"usage" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "action_runs" ADD COLUMN "inbox_item_id" uuid;--> statement-breakpoint
ALTER TABLE "decision_log" ADD COLUMN "final_kind" text DEFAULT 'route' NOT NULL;--> statement-breakpoint
ALTER TABLE "decision_log" ADD COLUMN "ai_call_id" uuid;--> statement-breakpoint
ALTER TABLE "inbox_items" ADD COLUMN "candidates" jsonb DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE "inbox_items" ADD COLUMN "suggestion" jsonb;--> statement-breakpoint
ALTER TABLE "inbox_items" ADD COLUMN "run_id" uuid;--> statement-breakpoint
ALTER TABLE "inbox_items" ADD COLUMN "duplicate_of_id" uuid;--> statement-breakpoint
ALTER TABLE "inbox_items" ADD COLUMN "other_workspace" jsonb;--> statement-breakpoint
ALTER TABLE "inbox_items" ADD COLUMN "error" text;--> statement-breakpoint
ALTER TABLE "inbox_items" ADD COLUMN "decided_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "routes" ADD COLUMN "record_map" text;--> statement-breakpoint
CREATE INDEX "ai_calls_ws_created_idx" ON "ai_calls" ("workspace_id","created_at");--> statement-breakpoint
ALTER TABLE "action_runs" ADD CONSTRAINT "action_runs_inbox_item_id_inbox_items_id_fkey" FOREIGN KEY ("inbox_item_id") REFERENCES "inbox_items"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "ai_calls" ADD CONSTRAINT "ai_calls_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "decision_log" ADD CONSTRAINT "decision_log_ai_call_id_ai_calls_id_fkey" FOREIGN KEY ("ai_call_id") REFERENCES "ai_calls"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "inbox_items" ADD CONSTRAINT "inbox_items_run_id_action_runs_id_fkey" FOREIGN KEY ("run_id") REFERENCES "action_runs"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "inbox_items" ADD CONSTRAINT "inbox_items_duplicate_of_id_inbox_items_id_fkey" FOREIGN KEY ("duplicate_of_id") REFERENCES "inbox_items"("id") ON DELETE SET NULL;