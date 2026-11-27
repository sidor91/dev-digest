# Server insights

Record verified lessons from server work. Describe the symptom, cause, and reusable takeaway, with a link to supporting evidence.

## What Works

## What Doesn't Work

- 2026-11-27 — A successful API type check or compilation does not establish that the compiled API can start. The tracked build and start commands emit `dist/server/src/server.js` and expect `dist/server.js` respectively. Starting the emitted path fails to resolve `@devdigest/reviewer-core` under Node 22. Verify the assembled runtime with a start smoke test. Evidence in `server/package.json` and `server/tsconfig.json`, reproduced with `tsc -p tsconfig.json` followed by `node dist/server.js` and `node dist/server/src/server.js`.

## Codebase Patterns

- 2026-11-26 — The local PR executor discards the cost returned by the reviewer engine, and migration `0009_complex_runaways.sql` dropped the historical `agent_runs.cost_usd` column. Reuse the engine result when storing cost for new runs and keep legacy run costs unknown unless an independent historical source is available. Evidence: `server/src/modules/reviews/run-executor.ts` (review outcome and run write), `server/src/db/migrations/0009_complex_runaways.sql`, and `reviewer-core/src/review/run.ts` (`ReviewRunResult.costUsd`).
- 2026-11-26 — Migration `0010_pr_review_cost.sql` restores nullable cost storage for new runs. A timeline delete moves the run's cost contribution into `deleted_run_costs` under a row lock and deletes the run in the same transaction. Read both tables in one grouped query so a concurrent delete preserves the subtotal and its coverage flags. Evidence: `server/src/modules/reviews/repository/run.repo.ts` (`deleteAgentRun`), `server/src/modules/pulls/review-costs.ts`, and `server/test/reviews.it.test.ts` (tracked spend after concurrent deletion).
- 2026-11-26 — Follow-up to the review-cost deletion finding above. At PostgreSQL `READ COMMITTED`, the single `UNION ALL` aggregate uses one snapshot across both tables. A PostgreSQL 16 probe paused `deleteAgentRun` with a `BEFORE DELETE` trigger after the cost insert. `reviewCostsForPulls` returned $1.25 before, during, and after the transaction. See [PostgreSQL transaction isolation](https://www.postgresql.org/docs/16/transaction-iso.html#XACT-READ-COMMITTED).
- 2026-11-26 — A PostgreSQL 16 upgrade from `0010` to `0011_review_cost_source_checks.sql` preserved existing `NULL`, `reported`, and `estimated` cost sources across the two run tables and validated both constraints. PostgreSQL accepts `NULL` under `CHECK (cost_source IN (...))`. The migrated database rejects unsupported values with `23514`. Evidence: `server/test/reviews.it.test.ts` (`accepts known and null cost sources`) and [PostgreSQL check constraints](https://www.postgresql.org/docs/16/ddl-constraints.html#DDL-CONSTRAINTS-CHECK-CONSTRAINTS).
- 2026-11-27 — Agent skill links can be stored and ordered, but the Studio executor does not send their bodies to the review engine. Wire ordered skill bodies into `ReviewInput.skills` when enabling skill selection in the Studio. Evidence: `server/src/modules/agents/routes.ts` (`/agents/:id/skills`), `server/src/modules/reviews/run-executor.ts` (`runOneAgent`), and `reviewer-core/src/review/run.ts` (`ReviewInput.skills`).

## Tool & Library Notes

- 2026-11-26 — The Codex local test environment can supply multiple `GIT_CONFIG_KEY_n` and `GIT_CONFIG_VALUE_n` pairs. `gitAt` allows the count and slot 0 through simple-git, so a subprocess with a larger inherited count fails before reading `origin` with `missing config key GIT_CONFIG_KEY_1`. `scrubRemote` catches the read error and leaves the fixture URL in place. A temporary Git repo confirmed that the same local read and rewrite work with an explicit subprocess environment. Evidence: `server/src/adapters/git/simple-git.ts` (`gitAt`, `scrubRemote`) and `npm test -- test/git-adapter-safety.test.ts -t 'scrubs a PAT'` from `server/`.
- 2026-11-26 — Follow-up to the Codex environment finding above. Apply the explicit environment in `gitAt` so local commands and tokenless fetches share it. The regression test supplies two benign Git config entries and fetches from a local fixture after rewriting `origin`. The test failed with `missing config key GIT_CONFIG_KEY_1` before the fix and passed afterward. Evidence: `server/src/adapters/git/simple-git.ts` (`gitAt`) and `server/test/git-adapter-safety.test.ts` (`scrubs a PAT`).
- 2026-11-26 — Drizzle's PostgreSQL `text(..., { enum })` narrows TypeScript types only. Add an explicit `check()` to the schema when the database must enforce those values. `drizzle-kit export --config=drizzle.config.ts --sql` from `server/` emitted plain `text` for both `cost_source` columns in `server/src/db/schema/runs.ts`. Direct inserts of `unexpected` succeeded in both tables after applying migration `0010_pr_review_cost.sql`. See [Drizzle PostgreSQL text](https://orm.drizzle.team/docs/column-types#text).
- 2026-11-27 — A tool session that inherits multiple `GIT_CONFIG_KEY_*` / `VALUE_*` pairs can fail the legacy origin scrub test before reaching the intended Git operation. The adapter allowlist preserved `GIT_CONFIG_COUNT` and the first pair, and Git reported a missing key. Rerun the unit suite in a process without inherited `GIT_CONFIG_*` when diagnosing this failure. Clearing those variables for Vitest changed the server baseline from 174/175 to 175/175. Evidence in `server/src/adapters/git/simple-git.ts` (`gitAt`) and `server/test/git-adapter-safety.test.ts` (legacy PAT scrub).

## Recurring Errors & Fixes

## Session Notes

## Open Questions
