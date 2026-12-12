ALTER TABLE "skills" ADD COLUMN "context_attachments" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "context_attachments" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "skills" ADD CONSTRAINT "skills_context_attachments_array_check" CHECK (jsonb_typeof("skills"."context_attachments") = 'array');--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_context_attachments_array_check" CHECK (jsonb_typeof("agents"."context_attachments") = 'array');