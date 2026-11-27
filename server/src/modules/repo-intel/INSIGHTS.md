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
