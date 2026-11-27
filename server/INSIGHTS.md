# Server insights

Record verified lessons from server work. Describe the symptom, cause, and reusable takeaway, with a link to supporting evidence.

## What Works

## What Doesn't Work

- 2026-11-27 — A successful API type check or compilation does not establish that the compiled API can start. The tracked build and start commands emit `dist/server/src/server.js` and expect `dist/server.js` respectively. Starting the emitted path fails to resolve `@devdigest/reviewer-core` under Node 22. Verify the assembled runtime with a start smoke test. Evidence in `server/package.json` and `server/tsconfig.json`, reproduced with `tsc -p tsconfig.json` followed by `node dist/server.js` and `node dist/server/src/server.js`.

## Codebase Patterns

## Tool & Library Notes

- 2026-11-27 — A tool session that inherits multiple `GIT_CONFIG_KEY_*` / `VALUE_*` pairs can fail the legacy origin scrub test before reaching the intended Git operation. The adapter allowlist preserved `GIT_CONFIG_COUNT` and the first pair, and Git reported a missing key. Rerun the unit suite in a process without inherited `GIT_CONFIG_*` when diagnosing this failure. Clearing those variables for Vitest changed the server baseline from 174/175 to 175/175. Evidence in `server/src/adapters/git/simple-git.ts` (`gitAt`) and `server/test/git-adapter-safety.test.ts` (legacy PAT scrub).

## Recurring Errors & Fixes

## Session Notes

## Open Questions
