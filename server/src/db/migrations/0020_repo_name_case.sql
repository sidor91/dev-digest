-- Written by hand: rows that differ only in letter case would break the new index.
-- Name them and stop. User data is never deleted or rewritten here.
DO $$
DECLARE
  duplicates text;
BEGIN
  SELECT string_agg(
      format('workspace %s: %s', workspace_id, spellings), E'\n'
      ORDER BY workspace_id, lowered
    )
    INTO duplicates
    FROM (
      SELECT workspace_id,
             lower(full_name) AS lowered,
             string_agg(full_name, ', ' ORDER BY full_name) AS spellings
        FROM repos
       GROUP BY workspace_id, lower(full_name)
      HAVING count(*) > 1
    ) AS duplicate_groups;

  IF duplicates IS NOT NULL THEN
    RAISE EXCEPTION E'Some repositories differ only in letter case. Nothing was changed. Remove the extra copies so each group keeps one, then run the migration again.\n%', duplicates
      USING ERRCODE = 'unique_violation';
  END IF;
END $$;--> statement-breakpoint
DROP INDEX "repos_ws_fullname_uq";--> statement-breakpoint
CREATE UNIQUE INDEX "repos_ws_fullname_lower_uq" ON "repos" USING btree ("workspace_id",lower("full_name"));