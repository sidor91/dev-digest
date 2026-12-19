-- Written by hand: the new columns are required, and no code on main ever wrote these tables.
-- A row found here was made by hand, so name the tables and stop. User data is never deleted or rewritten here.
DO $$
DECLARE
  installations integer;
  runs integer;
BEGIN
  SELECT count(*) INTO installations FROM ci_installations;
  SELECT count(*) INTO runs FROM ci_runs;

  IF installations > 0 OR runs > 0 THEN
    RAISE EXCEPTION E'Export to CI stores installations and runs in a new shape, and the old rows cannot be converted. ci_installations has % and ci_runs has %. Nothing was changed. Delete the rows from both tables if you do not need them, then run the migration again.',
      installations || CASE WHEN installations = 1 THEN ' row' ELSE ' rows' END,
      runs || CASE WHEN runs = 1 THEN ' row' ELSE ' rows' END
      USING ERRCODE = 'check_violation';
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "ci_runs" ALTER COLUMN "ran_at" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "ci_runs" ALTER COLUMN "status" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "ci_runs" ALTER COLUMN "github_url" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "ci_installations" ADD COLUMN "workspace_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "ci_installations" ADD COLUMN "repo_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "ci_installations" ADD COLUMN "config_version" integer NOT NULL;--> statement-breakpoint
ALTER TABLE "ci_installations" ADD COLUMN "ci_fail_on" text NOT NULL;--> statement-breakpoint
ALTER TABLE "ci_installations" ADD COLUMN "post_as" text NOT NULL;--> statement-breakpoint
ALTER TABLE "ci_installations" ADD COLUMN "triggers" text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "ci_installations" ADD COLUMN "pr_url" text;--> statement-breakpoint
ALTER TABLE "ci_installations" ADD COLUMN "files_digest" text NOT NULL;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "workspace_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "repo_id" uuid;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "repo_full_name" text NOT NULL;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "agent_id" uuid;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "agent_name" text NOT NULL;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "github_run_id" bigint NOT NULL;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "run_attempt" integer NOT NULL;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "commit_sha" text NOT NULL;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "pr_url" text;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "error_reason" text;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "critical" integer;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "warning" integer;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "suggestion" integer;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "duration_s" double precision;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "agent_run_id" uuid;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "ci_installations" ADD CONSTRAINT "ci_installations_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ci_installations" ADD CONSTRAINT "ci_installations_repo_id_repos_id_fk" FOREIGN KEY ("repo_id") REFERENCES "public"."repos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD CONSTRAINT "ci_runs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD CONSTRAINT "ci_runs_repo_id_repos_id_fk" FOREIGN KEY ("repo_id") REFERENCES "public"."repos"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD CONSTRAINT "ci_runs_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ci_runs" ADD CONSTRAINT "ci_runs_agent_run_id_agent_runs_id_fk" FOREIGN KEY ("agent_run_id") REFERENCES "public"."agent_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ci_installations_repo_uq" ON "ci_installations" USING btree ("repo_id");--> statement-breakpoint
CREATE INDEX "ci_installations_agent_idx" ON "ci_installations" USING btree ("agent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ci_runs_ws_github_run_uq" ON "ci_runs" USING btree ("workspace_id","github_run_id");--> statement-breakpoint
CREATE INDEX "ci_runs_ws_ran_at_idx" ON "ci_runs" USING btree ("workspace_id","ran_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ci_runs_installation_idx" ON "ci_runs" USING btree ("ci_installation_id");--> statement-breakpoint
ALTER TABLE "ci_installations" ADD CONSTRAINT "ci_installations_ci_fail_on_check" CHECK ("ci_installations"."ci_fail_on" in ('never', 'critical', 'warning', 'any'));--> statement-breakpoint
ALTER TABLE "ci_installations" ADD CONSTRAINT "ci_installations_post_as_check" CHECK ("ci_installations"."post_as" in ('github_review', 'pr_comment', 'none'));--> statement-breakpoint
ALTER TABLE "ci_installations" ADD CONSTRAINT "ci_installations_triggers_check" CHECK (cardinality("ci_installations"."triggers") >= 1 and "ci_installations"."triggers" <@ array['opened', 'synchronize', 'reopened']);--> statement-breakpoint
ALTER TABLE "ci_runs" ADD CONSTRAINT "ci_runs_status_check" CHECK ("ci_runs"."status" in ('running', 'passed', 'blocked', 'error'));