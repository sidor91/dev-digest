ALTER TABLE "agents" ADD COLUMN "seed_key" text;--> statement-breakpoint
CREATE UNIQUE INDEX "agents_workspace_seed_key_idx" ON "agents" USING btree ("workspace_id","seed_key");