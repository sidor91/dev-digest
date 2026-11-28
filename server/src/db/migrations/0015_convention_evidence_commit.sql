-- Earlier scans calculated coordinates from checkout bytes. Keep the evidence
-- text and decisions, and let scans from Git objects restore verified links.
UPDATE "conventions"
SET "evidence_sha" = NULL, "evidence_start_line" = NULL, "evidence_end_line" = NULL
WHERE "evidence_sha" IS NOT NULL;
