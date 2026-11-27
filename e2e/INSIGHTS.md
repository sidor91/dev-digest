# Browser test insights

Record verified lessons from browser tests. Describe the symptom, cause, and reusable takeaway, with a link to supporting evidence.

## What Works

## What Doesn't Work

- 2026-11-27 — The browser runner trusts the JSON shape and calls `every` on the results. A temporary run with an empty `steps` array exited 0 and reported `1/1 flows passed`. A stdout assertion mismatch reported FAIL without capturing a screenshot. Require nonempty flows at load time and capture diagnostics for assertion and command failures. Evidence in `e2e/run.ts` (`loadFlows`, `runFlow`).

## Codebase Patterns

## Tool & Library Notes

## Recurring Errors & Fixes

## Session Notes

## Open Questions
