ALTER TABLE "agent_skills" ADD COLUMN "enabled" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "skills_used" jsonb;
--> statement-breakpoint
INSERT INTO "skill_versions" ("skill_id", "version", "body")
SELECT "id", "version", "body" FROM "skills"
ON CONFLICT ("skill_id", "version") DO NOTHING;
