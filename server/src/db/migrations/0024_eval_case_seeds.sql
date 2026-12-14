-- Eval case seed marker (SPEC-2026-12-13-eval-pipeline AC-19, AC-69): one row per
-- agent the demo eval case set was applied to, so the seed never adds it again.
CREATE TABLE "eval_case_seeds" (
	"agent_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"applied_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "eval_case_seeds" ADD CONSTRAINT "eval_case_seeds_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_case_seeds" ADD CONSTRAINT "eval_case_seeds_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Backfill: an agent that already has a seeded case or an eval run had the set
-- applied, so a database upgraded from 0023 is not reseeded.
INSERT INTO "eval_case_seeds" ("agent_id", "workspace_id")
SELECT "a"."id", "a"."workspace_id" FROM "agents" "a"
WHERE EXISTS (SELECT 1 FROM "eval_cases" "c" WHERE "c"."agent_id" = "a"."id" AND "c"."seed_key" IS NOT NULL)
   OR EXISTS (SELECT 1 FROM "eval_runs" "r" WHERE "r"."agent_id" = "a"."id");
