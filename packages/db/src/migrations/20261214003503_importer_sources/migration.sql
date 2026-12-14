ALTER TABLE "importers" ADD COLUMN "rows_path" text;--> statement-breakpoint
ALTER TABLE "importers" ADD COLUMN "source" jsonb;--> statement-breakpoint
ALTER TABLE "importers" ADD COLUMN "account_id" uuid;--> statement-breakpoint
ALTER TABLE "importers" ADD COLUMN "schedule" text DEFAULT 'off' NOT NULL;--> statement-breakpoint
ALTER TABLE "importers" ADD CONSTRAINT "importers_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE SET NULL;