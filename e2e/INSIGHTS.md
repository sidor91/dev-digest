# Browser test insights

Record verified lessons from browser tests. Describe the symptom, cause, and reusable takeaway, with a link to supporting evidence.

## What Works

## What Doesn't Work

- 2026-11-27 — The browser runner trusts the JSON shape and calls `every` on the results. A temporary run with an empty `steps` array exited 0 and reported `1/1 flows passed`. A stdout assertion mismatch reported FAIL without capturing a screenshot. Require nonempty flows at load time and capture diagnostics for assertion and command failures. Evidence in `e2e/run.ts` (`loadFlows`, `runFlow`).

- 2026-11-27 — The PR list URL can change before its query renders the seeded row. Flows 04 and 05 failed on the row click after a successful URL wait while the PR request was still pending. Waiting for the seeded title before clicking made the isolated `./scripts/e2e.sh` run pass 8/8. Evidence in `e2e/specs/04-pr-findings.flow.json` and `e2e/specs/05-pr-diff.flow.json`.

## Codebase Patterns

## Tool & Library Notes

## Recurring Errors & Fixes

## Session Notes

## Open Questions
