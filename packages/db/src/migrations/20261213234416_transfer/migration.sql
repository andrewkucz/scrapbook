CREATE TABLE "exporters" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"type_id" uuid NOT NULL,
	"format" text DEFAULT 'csv' NOT NULL,
	"mapping" text NOT NULL,
	"filter" text,
	"columns" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "import_runs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"workspace_id" uuid NOT NULL,
	"importer_id" uuid NOT NULL,
	"filename" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"total" integer DEFAULT 0 NOT NULL,
	"created" integer DEFAULT 0 NOT NULL,
	"updated" integer DEFAULT 0 NOT NULL,
	"unchanged" integer DEFAULT 0 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	"invalid" integer DEFAULT 0 NOT NULL,
	"errors" jsonb DEFAULT '[]' NOT NULL,
	"input" text,
	"error" text,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "importers" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"type_id" uuid NOT NULL,
	"format" text DEFAULT 'csv' NOT NULL,
	"mapping" text NOT NULL,
	"match_field" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workspace_exports" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"workspace_id" uuid NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"trigger" text DEFAULT 'manual' NOT NULL,
	"filename" text,
	"bytes" integer,
	"counts" jsonb DEFAULT '{}' NOT NULL,
	"error" text,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "exporters_ws_idx" ON "exporters" ("workspace_id");--> statement-breakpoint
CREATE INDEX "import_runs_ws_importer_idx" ON "import_runs" ("workspace_id","importer_id");--> statement-breakpoint
CREATE INDEX "importers_ws_idx" ON "importers" ("workspace_id");--> statement-breakpoint
CREATE INDEX "workspace_exports_ws_idx" ON "workspace_exports" ("workspace_id");--> statement-breakpoint
ALTER TABLE "exporters" ADD CONSTRAINT "exporters_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "exporters" ADD CONSTRAINT "exporters_type_id_type_defs_id_fkey" FOREIGN KEY ("type_id") REFERENCES "type_defs"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "import_runs" ADD CONSTRAINT "import_runs_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "import_runs" ADD CONSTRAINT "import_runs_importer_id_importers_id_fkey" FOREIGN KEY ("importer_id") REFERENCES "importers"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "importers" ADD CONSTRAINT "importers_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "importers" ADD CONSTRAINT "importers_type_id_type_defs_id_fkey" FOREIGN KEY ("type_id") REFERENCES "type_defs"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "workspace_exports" ADD CONSTRAINT "workspace_exports_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;