-- Eval pipeline (SPEC-2026-12-13-eval-pipeline). The old eval_cases and eval_runs
-- had no writer, so they are dropped and recreated in the new shape.
DROP TABLE "eval_cases" CASCADE;--> statement-breakpoint
DROP TABLE "eval_runs" CASCADE;--> statement-breakpoint
CREATE TABLE "eval_cases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"name" text NOT NULL,
	"input_diff" text NOT NULL,
	"pr_title" text NOT NULL,
	"pr_description" text NOT NULL,
	"expectations" jsonb NOT NULL,
	"expect_no_findings" boolean DEFAULT false NOT NULL,
	"notes" text,
	"source_finding_id" uuid,
	"source_pr_id" uuid,
	"seed_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "eval_cases_expectations_array_check" CHECK (jsonb_typeof("eval_cases"."expectations") = 'array')
);
--> statement-breakpoint
CREATE TABLE "eval_dataset_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"number" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "eval_run_results" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"case_name" text NOT NULL,
	"trial" integer NOT NULL,
	"status" text NOT NULL,
	"error" text,
	"expectations" jsonb NOT NULL,
	"kept_findings" jsonb NOT NULL,
	"dropped_findings" jsonb NOT NULL,
	"pass" boolean,
	"cost_usd" double precision,
	"duration_ms" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "eval_run_results_status_check" CHECK ("eval_run_results"."status" in ('scored', 'errored')),
	CONSTRAINT "eval_run_results_expectations_array_check" CHECK (jsonb_typeof("eval_run_results"."expectations") = 'array'),
	CONSTRAINT "eval_run_results_kept_findings_array_check" CHECK (jsonb_typeof("eval_run_results"."kept_findings") = 'array'),
	CONSTRAINT "eval_run_results_dropped_findings_array_check" CHECK (jsonb_typeof("eval_run_results"."dropped_findings") = 'array')
);
--> statement-breakpoint
CREATE TABLE "eval_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"failure_reason" text,
	"trials" integer DEFAULT 1 NOT NULL,
	"dataset_number" integer NOT NULL,
	"dataset_fingerprint" text NOT NULL,
	"case_count" integer NOT NULL,
	"scoring_rule_version" text NOT NULL,
	"config" jsonb NOT NULL,
	"cases" jsonb NOT NULL,
	"recall" double precision,
	"precision" double precision,
	"grounding_pass_rate" double precision,
	"invalid_citations" integer DEFAULT 0 NOT NULL,
	"case_trials_passed" integer DEFAULT 0 NOT NULL,
	"case_trials_scored" integer DEFAULT 0 NOT NULL,
	"case_trials_errored" integer DEFAULT 0 NOT NULL,
	"progress_done" integer DEFAULT 0 NOT NULL,
	"progress_total" integer DEFAULT 0 NOT NULL,
	"cost_usd" double precision,
	"cost_partial" boolean DEFAULT false NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"duration_ms" integer,
	CONSTRAINT "eval_runs_status_check" CHECK ("eval_runs"."status" in ('queued', 'running', 'succeeded', 'failed')),
	CONSTRAINT "eval_runs_trials_check" CHECK ("eval_runs"."trials" between 1 and 5),
	CONSTRAINT "eval_runs_config_object_check" CHECK (jsonb_typeof("eval_runs"."config") = 'object'),
	CONSTRAINT "eval_runs_cases_array_check" CHECK (jsonb_typeof("eval_runs"."cases") = 'array')
);
--> statement-breakpoint
ALTER TABLE "eval_cases" ADD CONSTRAINT "eval_cases_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_cases" ADD CONSTRAINT "eval_cases_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_cases" ADD CONSTRAINT "eval_cases_source_finding_id_findings_id_fk" FOREIGN KEY ("source_finding_id") REFERENCES "public"."findings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_cases" ADD CONSTRAINT "eval_cases_source_pr_id_pull_requests_id_fk" FOREIGN KEY ("source_pr_id") REFERENCES "public"."pull_requests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_dataset_versions" ADD CONSTRAINT "eval_dataset_versions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_dataset_versions" ADD CONSTRAINT "eval_dataset_versions_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_run_results" ADD CONSTRAINT "eval_run_results_run_id_eval_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."eval_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_runs" ADD CONSTRAINT "eval_runs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_runs" ADD CONSTRAINT "eval_runs_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "eval_cases_agent_name_lower_uq" ON "eval_cases" USING btree ("agent_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "eval_cases_agent_seed_key_uq" ON "eval_cases" USING btree ("agent_id","seed_key") WHERE "eval_cases"."seed_key" is not null;--> statement-breakpoint
CREATE INDEX "eval_cases_source_finding_idx" ON "eval_cases" USING btree ("source_finding_id");--> statement-breakpoint
CREATE INDEX "eval_cases_source_pr_idx" ON "eval_cases" USING btree ("source_pr_id");--> statement-breakpoint
CREATE UNIQUE INDEX "eval_dataset_versions_agent_fingerprint_uq" ON "eval_dataset_versions" USING btree ("agent_id","fingerprint");--> statement-breakpoint
CREATE UNIQUE INDEX "eval_dataset_versions_agent_number_uq" ON "eval_dataset_versions" USING btree ("agent_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "eval_run_results_run_case_trial_uq" ON "eval_run_results" USING btree ("run_id","case_id","trial");--> statement-breakpoint
CREATE UNIQUE INDEX "eval_runs_one_active_per_agent_uq" ON "eval_runs" USING btree ("agent_id") WHERE "eval_runs"."status" in ('queued', 'running');--> statement-breakpoint
CREATE INDEX "eval_runs_agent_started_idx" ON "eval_runs" USING btree ("agent_id","started_at");--> statement-breakpoint
CREATE INDEX "eval_runs_workspace_started_idx" ON "eval_runs" USING btree ("workspace_id","started_at");