# Browser test insights

Record verified lessons from browser tests. Describe the symptom, cause, and reusable takeaway, with a link to supporting evidence.

## What Works

## What Doesn't Work

- 2026-11-27 — The runner accepts a JSON flow with an empty steps array and reports PASS. A stdout assertion mismatch reports FAIL but skips the screenshot code path. An audit with a fake browser CLI reproduced both cases. Require nonempty flows at load time and capture diagnostics for assertion and command failures. Evidence in `e2e/run.ts` (`loadFlows`, `runFlow`).

## Codebase Patterns

## Tool & Library Notes

## Recurring Errors & Fixes

## Session Notes

## Open Questions
