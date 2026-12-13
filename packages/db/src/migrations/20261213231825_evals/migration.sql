CREATE TABLE "classifier_evals" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"workspace_id" uuid NOT NULL,
	"model" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"threshold" double precision NOT NULL,
	"decision_ids" jsonb DEFAULT '[]' NOT NULL,
	"cases" jsonb DEFAULT '[]' NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX "classifier_evals_ws_created_idx" ON "classifier_evals" ("workspace_id","created_at");--> statement-breakpoint
ALTER TABLE "classifier_evals" ADD CONSTRAINT "classifier_evals_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;