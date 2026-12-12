# Repo-intel insights

Record verified lessons from repository indexing work. Describe the symptom, cause, and reusable takeaway, with a link to supporting evidence.

## What Works

## What Doesn't Work

- 2026-11-27 — The per-file parse watchdog wraps synchronous parsing in a Promise that runs on the same event loop. The timeout cannot interrupt a parse running there. Treat the current timer as a wait bound where work yields and measure synchronous parse time before choosing an isolation strategy. Evidence in `server/src/modules/repo-intel/pipeline/full.ts` (`runFullIndex`), `server/src/modules/repo-intel/pipeline/incremental.ts` (`runIncremental`), and `server/src/platform/resilience.ts` (`withTimeout`).

- 2026-12-08 — File rank suits "key shared modules", not reading order. On the fork index (522 files, `c8e7fb3`) rank put the DB schema, styles and constants files, and client `api.ts` on top and ranked entry points low, and `getCriticalPaths` returned only drizzle schema chains. The onboarding tour therefore picks its entry point by name and walks the import graph itself. Evidence: `server/src/modules/repo-intel/service.ts` (`getCriticalPaths`), `server/src/modules/onboarding/domain/reading-path.ts`.

## Codebase Patterns

- 2026-12-05 — `getBlastRadius` does not report every degraded state the `DegradedReason` type lists.
  - The persistent path returns `degraded: false` for an index in `partial` status.
  - Every other case falls back to the ripgrep path with `reason: 'no_data'`, so `flag_off` and `index_failed` are never emitted for blast.
  - A consumer that must tell the user why a blast radius is incomplete should also read `getIndexState` and `config.repoIntelEnabled` and not rely on `reason` alone.
  - Evidence: `server/src/modules/repo-intel/service.ts` (`getBlastRadius`, `tryPersistentBlast`).
- 2026-12-05 — The blast limits behaved differently from their names.
  - `MAX_CALLERS_PER_SYMBOL` used to cap the whole caller list after the rank sort, not each changed symbol, so one heavily used symbol could push out every caller of the others. Fixed the same day in commit 168a068: the cap now applies per changed symbol. Evidence: `server/test/repo-intel-blast-cap.test.ts`.
  - `BFS_DEPTH` is not used by blast at all; blast lists only direct callers.
  - Evidence: `server/src/modules/repo-intel/service.ts` (`tryPersistentBlast`) and `server/src/modules/repo-intel/constants.ts`.
- 2026-12-05 — Blast caller line numbers and per-file endpoint and cron facts come from the stored index. They refer to the indexed commit (`lastIndexedSha`), not the PR head. Link a caller's `file:line` to the indexed commit when it exists. Evidence: `server/src/modules/repo-intel/service.ts` (`tryPersistentBlast`, `getResolvedCallers`, `getFileFacts`).
- 2026-12-05 — `POST /repos/:id/resync` reindexes even with `REPO_INTEL_ENABLED=false`: the route enqueues the job and `resyncRepo` fetches `origin/<defaultBranch>` and runs the incremental pipeline without checking `repoIntelEnabled`, while blast and the other readers stay off. With the flag off, the blast card's Resync on fork `sidor91/dev-digest` moved the index from `4c65313` (320 files) to `c8e7fb3` (522 files) within seconds, and the map stayed `flag_off`. Treat Resync as a real reindex to the branch tip in any mode; it changes line numbers and counts that demos or notes rely on. Evidence: `server/src/modules/repo-intel/routes.ts` (resync), `server/src/modules/repo-intel/service.ts` (`resyncRepo`), and `GET /repos/:id/index-state` before and after on the local stack.

- 2026-12-08 — `isJunkPath` misses root-level `test/`, `tests/`, `migrations/`, and `e2e/` folders and plain `fixtures/` folders, and `getRankedPaths` orders by rank only, with no path tie-break (`getAllRankedPaths`, behind `getRankedFiles`, adds one). Onboarding adds its own test, migration, and fixture rules. Evidence: `server/src/modules/repo-intel/service.ts` (`isJunkPath`, `getTopFilesByRank`), `server/src/modules/onboarding/domain/paths.ts`.

## Tool & Library Notes

## Recurring Errors & Fixes

## Session Notes

## Open Questions

- 2026-11-27 — Full and incremental indexing replace stored symbols and references in separate calls before publishing index state. Determine which records may be published as a partial index and which must be committed together with the SHA. Next check is a real-Postgres test that interrupts the write after deletion and observes the visible data and index state before a retry. Evidence in `server/src/modules/repo-intel/pipeline/full.ts` (`runFullIndex`) and `server/src/modules/repo-intel/pipeline/incremental.ts` (`runIncremental`).
- 2026-12-05 — `extractEndpoints` stores test requests as endpoints in `file_facts`. Its `routeObjRe` matches `method: 'GET' … url: '…'` on any line, so `app.inject({ method: 'GET', url: \`/repos/${repoId}/pulls\` })` in a test file becomes the endpoint `GET /repos/${repoId}/pulls`. The full and incremental pipelines run it on every indexed file, tests included, and the legacy blast fallback in `service.ts` does the same. On fork PR #9 at index `4c65313`, 20 of the 23 blast radius endpoints came from `server/test/*.it.test.ts`. The blast module now skips facts from test files (ticket 07 of the blast radius homework), but every other reader of `file_facts` still sees them. Should the indexer skip endpoint and cron facts for test files, or should `extractEndpoints` ignore `inject(` request objects? Either change needs a reindex. Evidence: `server/src/adapters/codeindex/extract.ts` (`extractEndpoints`, `routeObjRe`), `server/src/modules/repo-intel/pipeline/full.ts` and `pipeline/incremental.ts` (`extractEndpoints(source)` per file), and `server/src/modules/repo-intel/service.ts` (legacy blast endpoints).
- 2026-12-05 — Follow-up to the entry above: `extractEndpoints` also stores client API calls as endpoints. Its `verbRe` matches `api.get('/repos')`-style calls, so `client/src/lib/hooks/core.ts`, `agents.ts`, `reviews.ts`, `repo-intel.ts` and `trace.ts` hold endpoints such as `GET /repos/${repoId}/pulls` in `file_facts`. These are not test files, so the blast module's test-file filter does not remove them; a blast radius whose callers sit in those hooks would list them as affected endpoints. A fix in the indexer should treat request calls and route declarations differently, not only skip tests. Evidence: `select file_path, endpoints from file_facts` for the fork `sidor91/dev-digest` at index `4c65313` on the local database, and `server/src/adapters/codeindex/extract.ts` (`verbRe`).
