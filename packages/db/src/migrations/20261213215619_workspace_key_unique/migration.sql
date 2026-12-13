DROP INDEX "workspaces_owner_key_uq";--> statement-breakpoint
CREATE UNIQUE INDEX "workspaces_key_uq" ON "workspaces" ("key");