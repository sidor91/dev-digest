DELETE FROM "onboarding";--> statement-breakpoint
ALTER TABLE "onboarding" ADD COLUMN "commit_sha" text NOT NULL;--> statement-breakpoint
ALTER TABLE "onboarding" ADD COLUMN "files_indexed" integer NOT NULL;--> statement-breakpoint
ALTER TABLE "onboarding" ADD COLUMN "model" text NOT NULL;--> statement-breakpoint
ALTER TABLE "onboarding" ADD COLUMN "tokens_in" integer NOT NULL;--> statement-breakpoint
ALTER TABLE "onboarding" ADD COLUMN "tokens_out" integer NOT NULL;--> statement-breakpoint
ALTER TABLE "onboarding" ADD COLUMN "cost_usd" double precision;--> statement-breakpoint
ALTER TABLE "onboarding" ADD CONSTRAINT "onboarding_json_object_check" CHECK (jsonb_typeof("onboarding"."json") = 'object');