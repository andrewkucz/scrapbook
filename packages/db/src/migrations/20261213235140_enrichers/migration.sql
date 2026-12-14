CREATE TABLE "enrichers" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"provider" text NOT NULL,
	"kind" text NOT NULL,
	"config" jsonb DEFAULT '{}' NOT NULL,
	"type_id" uuid NOT NULL,
	"ref_field" text,
	"query" text,
	"mapping" text NOT NULL,
	"account_id" uuid,
	"overwrite" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "enrichers_ws_type_idx" ON "enrichers" ("workspace_id","type_id");--> statement-breakpoint
ALTER TABLE "enrichers" ADD CONSTRAINT "enrichers_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "enrichers" ADD CONSTRAINT "enrichers_type_id_type_defs_id_fkey" FOREIGN KEY ("type_id") REFERENCES "type_defs"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "enrichers" ADD CONSTRAINT "enrichers_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE SET NULL;