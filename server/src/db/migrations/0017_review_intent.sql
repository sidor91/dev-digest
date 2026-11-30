CREATE TABLE "pr_intent_usage" (
	"pr_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"attempt" integer NOT NULL,
	"cost_usd" double precision,
	"cost_source" text,
	CONSTRAINT "pr_intent_usage_pr_id_attempt_pk" PRIMARY KEY("pr_id","attempt"),
	CONSTRAINT "pr_intent_usage_cost_source_check" CHECK ("pr_intent_usage"."cost_source" in ('reported', 'estimated'))
);
--> statement-breakpoint
ALTER TABLE "pr_intent" ALTER COLUMN "intent" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "pull_requests" ADD COLUMN "base_sha" text;--> statement-breakpoint
ALTER TABLE "pull_requests" ADD COLUMN "detail_head_sha" text;--> statement-breakpoint
ALTER TABLE "pull_requests" ADD COLUMN "detail_base_sha" text;--> statement-breakpoint
ALTER TABLE "pull_requests" ADD COLUMN "linked_issue_number" integer;--> statement-breakpoint
ALTER TABLE "pull_requests" ADD COLUMN "intent_attempt" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "pr_intent" ADD COLUMN "status" text DEFAULT 'ready' NOT NULL;--> statement-breakpoint
ALTER TABLE "pr_intent" ADD COLUMN "confidence" text;--> statement-breakpoint
ALTER TABLE "pr_intent" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "pr_intent" ADD COLUMN "sources" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "pr_intent" ADD COLUMN "source_versions" jsonb;--> statement-breakpoint
ALTER TABLE "pr_intent" ADD COLUMN "risk_areas" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "pr_intent" ADD COLUMN "head_sha" text;--> statement-breakpoint
ALTER TABLE "pr_intent" ADD COLUMN "base_sha" text;--> statement-breakpoint
ALTER TABLE "pr_intent" ADD COLUMN "metadata_fingerprint" text;--> statement-breakpoint
ALTER TABLE "pr_intent" ADD COLUMN "base_fingerprint" text;--> statement-breakpoint
ALTER TABLE "pr_intent" ADD COLUMN "input_fingerprint" text;--> statement-breakpoint
ALTER TABLE "pr_intent" ADD COLUMN "selected_sources" jsonb;--> statement-breakpoint
ALTER TABLE "pr_intent" ADD COLUMN "discovered_links" text;--> statement-breakpoint
ALTER TABLE "pr_intent" ADD COLUMN "provider" text;--> statement-breakpoint
ALTER TABLE "pr_intent" ADD COLUMN "model" text;--> statement-breakpoint
ALTER TABLE "pr_intent" ADD COLUMN "prompt_version" text;--> statement-breakpoint
ALTER TABLE "pr_intent" ADD COLUMN "generated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pr_intent" ADD COLUMN "attempt" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "pr_intent_usage" ADD CONSTRAINT "pr_intent_usage_pr_id_pull_requests_id_fk" FOREIGN KEY ("pr_id") REFERENCES "public"."pull_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pr_intent_usage" ADD CONSTRAINT "pr_intent_usage_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pr_intent_usage_workspace_pr_idx" ON "pr_intent_usage" USING btree ("workspace_id","pr_id");--> statement-breakpoint
ALTER TABLE "pr_intent" ADD CONSTRAINT "pr_intent_status_check" CHECK ("pr_intent"."status" in ('ready', 'incomplete', 'unavailable'));--> statement-breakpoint
ALTER TABLE "pr_intent" ADD CONSTRAINT "pr_intent_confidence_check" CHECK ("pr_intent"."confidence" in ('high', 'medium', 'low'));
