# Repo-intel insights

Record verified lessons from repository indexing work. Describe the symptom, cause, and reusable takeaway, with a link to supporting evidence.

## What Works

## What Doesn't Work

- 2026-11-27 — The per-file parse watchdog wraps synchronous parsing in a Promise that runs on the same event loop. The timeout cannot interrupt a parse running there. Treat the current timer as a wait bound where work yields and measure synchronous parse time before choosing an isolation strategy. Evidence in `server/src/modules/repo-intel/pipeline/full.ts` (`runFullIndex`), `server/src/modules/repo-intel/pipeline/incremental.ts` (`runIncremental`), and `server/src/platform/resilience.ts` (`withTimeout`).

## Codebase Patterns

## Tool & Library Notes

## Recurring Errors & Fixes

## Session Notes

## Open Questions

- 2026-11-27 — Full and incremental indexing replace stored symbols and references in separate calls before publishing index state. Determine which records may be published as a partial index and which must be committed together with the SHA. Next check is a real-Postgres test that interrupts the write after deletion and observes the visible data and index state before a retry. Evidence in `server/src/modules/repo-intel/pipeline/full.ts` (`runFullIndex`) and `server/src/modules/repo-intel/pipeline/incremental.ts` (`runIncremental`).
- 2026-12-05 — `extractEndpoints` stores test requests as endpoints in `file_facts`. Its `routeObjRe` matches `method: 'GET' … url: '…'` on any line, so `app.inject({ method: 'GET', url: \`/repos/${repoId}/pulls\` })` in a test file becomes the endpoint `GET /repos/${repoId}/pulls`. The full and incremental pipelines run it on every indexed file, tests included, and the legacy blast fallback in `service.ts` does the same. On fork PR #9 at index `4c65313`, 20 of the 23 blast radius endpoints came from `server/test/*.it.test.ts`. The blast module now skips facts from test files (ticket 07 of the blast radius homework), but every other reader of `file_facts` still sees them. Should the indexer skip endpoint and cron facts for test files, or should `extractEndpoints` ignore `inject(` request objects? Either change needs a reindex. Evidence: `server/src/adapters/codeindex/extract.ts` (`extractEndpoints`, `routeObjRe`), `server/src/modules/repo-intel/pipeline/full.ts` and `pipeline/incremental.ts` (`extractEndpoints(source)` per file), and `server/src/modules/repo-intel/service.ts` (legacy blast endpoints).
