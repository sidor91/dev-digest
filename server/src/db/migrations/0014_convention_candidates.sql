ALTER TABLE "conventions" ADD COLUMN "status" text DEFAULT 'pending' NOT NULL;--> statement-breakpoint
ALTER TABLE "conventions" ADD COLUMN "original_key" text;--> statement-breakpoint
ALTER TABLE "conventions" ADD COLUMN "evidence_start_line" integer;--> statement-breakpoint
ALTER TABLE "conventions" ADD COLUMN "evidence_end_line" integer;--> statement-breakpoint
ALTER TABLE "conventions" ADD COLUMN "evidence_sha" text;--> statement-breakpoint
UPDATE "conventions" SET "status" = 'accepted' WHERE "accepted";--> statement-breakpoint
-- Preserve every legacy row. When originals match, prefer an accepted row as
-- the target of future scans. The other rows keep their IDs and decisions.
WITH ranked AS (
  SELECT "id", encode(sha256(convert_to("rule", 'UTF8')), 'hex') AS original_key,
    row_number() OVER (
      PARTITION BY "workspace_id", "repo_id", "rule"
      ORDER BY "accepted" DESC, "id"
    ) AS rank
  FROM "conventions"
)
UPDATE "conventions" AS candidate SET "original_key" = ranked.original_key
FROM ranked
WHERE candidate."id" = ranked."id" AND ranked.rank = 1;--> statement-breakpoint
CREATE UNIQUE INDEX "conventions_original_key_idx" ON "conventions" USING btree ("workspace_id","repo_id","original_key");--> statement-breakpoint
ALTER TABLE "conventions" DROP COLUMN "accepted";--> statement-breakpoint
ALTER TABLE "conventions" ADD CONSTRAINT "conventions_status_check" CHECK ("conventions"."status" IN ('pending', 'accepted', 'rejected'));
