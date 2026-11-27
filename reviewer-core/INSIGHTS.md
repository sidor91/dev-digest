# Reviewer core insights

Record verified lessons from review engine work. Describe the symptom, cause, and reusable takeaway, with a link to supporting evidence.

## What Works

## What Doesn't Work

- 2026-11-27 — Checking cancellation only before each model call misses cancellation during the last call. An audit probe toggled cancellation as the stubbed provider completed and `reviewPullRequest` resolved. Check again after provider completion and enforce terminal state at persistence. Evidence in `reviewer-core/src/review/run.ts` (`reviewPullRequest`).
- 2026-11-27 — Grounding recomputes score while retaining the model verdict. With all findings dropped, an audit probe returned Studio `request_changes`, score 100, and GitHub `APPROVE`. Decide verdict and export event from one grounded policy when their configured thresholds agree. Evidence in `reviewer-core/src/review/run.ts` (`reviewPullRequest`) and `reviewer-core/src/output/to-review.ts` (`toReviewPayload`).
- 2026-11-27 — Substring matching in map-reduce can pull in a second file whose name extends the requested path. An audit probe for `notes.md` included `notes.md.bak`. Build slices from file boundaries with exact paths. Evidence in `reviewer-core/src/review/reduce.ts` (`sliceDiff`).

## Codebase Patterns

## Tool & Library Notes

## Recurring Errors & Fixes

## Session Notes

## Open Questions
