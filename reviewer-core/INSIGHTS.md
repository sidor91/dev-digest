# Reviewer core insights

Record verified lessons from review engine work. Describe the symptom, cause, and reusable takeaway, with a link to supporting evidence.

## What Works

## What Doesn't Work

- 2026-11-26 — A passing grounding count cannot establish that a citation covers the query described in a finding. `groundFindings` in `reviewer-core/src/grounding.ts` checks range intersection. In the General Reviewer prompt comparison, v2 passed 1/1 with a citation ending at line 349, while the per-review findings query it described was on lines 350–355. Verify that the cited range includes the operation supporting the finding when comparing prompt versions. [Demo PR #12](https://github.com/ai-agentic-engineering-neo/dev-digest/pull/12/files)
- 2026-11-26 — An OpenRouter structured call can retry after a schema parse failure. If some attempts report `usage.cost` and others omit it, the current sum covers only the priced attempts and still bypasses the estimator. Resolve price per attempt when using the sum as a complete run cost. Evidence: `reviewer-core/src/llm/openrouter.ts` (`OpenRouterProvider.completeStructured`, `costFromApi` accumulation and fallback).
- 2026-11-27 — Checking cancellation only before each model call misses cancellation during the last call. An audit probe toggled cancellation as the stubbed provider completed and `reviewPullRequest` resolved. Check again after provider completion and enforce terminal state at persistence. Evidence in `reviewer-core/src/review/run.ts` (`reviewPullRequest`).
- 2026-11-27 — Grounding recomputes score while retaining the model verdict. With all findings dropped, an audit probe returned Studio `request_changes`, score 100, and GitHub `APPROVE`. Decide verdict and export event from one grounded policy when their configured thresholds agree. Evidence in `reviewer-core/src/review/run.ts` (`reviewPullRequest`) and `reviewer-core/src/output/to-review.ts` (`toReviewPayload`).
- 2026-11-27 — Substring matching in map-reduce can pull in a second file whose name extends the requested path. An audit probe for `notes.md` included `notes.md.bak`. Build slices from file boundaries with exact paths. Evidence in `reviewer-core/src/review/reduce.ts` (`sliceDiff`).

- 2026-11-29 — Separate map requests can return the same issue ID for unrelated problems. Read-only audits grounded both findings and exposed collisions across files and on a single line. Require matching rationale and compatible file, category, and citation evidence before treating matching IDs as duplicates. `reviewer-core/test/run.test.ts` verifies both collision cases and exact serious deduplication without saved Intent.

- 2026-12-01 — A model-set finding `kind` does not establish what the finding is. In the recorded Test Quality Reviewer runs, all six test-coverage findings are labeled `secret_leak`. Base redaction and display decisions on content. These labels also skip line grounding. Evidence in `docs/skills-validation/results.json` and `reviewer-core/src/grounding.ts` (`FULL_FILE_KINDS`).
- 2026-12-13 — `buildLineIndex` adds every line of a hunk's declared new range to a `Set` when the hunk has no body lines, so an untrusted diff with `@@ -1 +1,20000000 @@` and nothing after it is costly: about 120 ms per million lines, and `RangeError: Set maximum size exceeded` after 2.2 s at 20 million lines. `rangeIntersects` also walks a finding's range line by line, so a huge `end_line` loops that many times (read from code, not timed). Check pasted diffs with sorted spans instead, as `diffLines` and `touchesSpans` do in `server/src/modules/eval/domain/case-rules.ts`. Evidence: a vitest probe from `server/` (5,000,000 lines took 591 ms; 20,000,000 threw after 2234 ms) and `reviewer-core/src/grounding.ts`.

## Codebase Patterns

- 2026-11-26 — The OpenRouter retry accounting gap recorded above is resolved by pricing each structured-output attempt before aggregating it. A retry with no reported cost and no usable estimate makes the run cost unknown. A run with a mix of reported and estimated amounts is estimated. Evidence: `reviewer-core/test/openrouter.test.ts` and `reviewer-core/test/run.test.ts` (map-reduce cost cases).

- 2026-11-29 — Follow-up to the map-reduce path matching finding above. Split actual Git diffs at `diff --git` file boundaries so a path prefix cannot pull a sibling file into a request. `reviewer-core/test/run.test.ts` checks that `src/config.ts` and `src/config.ts.bak` each reach their own request and that grounded serious duplicates across the requests count once.

- 2026-11-29 — Truthy prompt inputs can overstate submitted sections, including whitespace-only skills. Measure each rendered block after filtering, truncation, and wrapping. In map-reduce, observe the submitted chunks at the provider boundary. `reviewer-core/test/run.test.ts` verifies the omitted skill, Unicode character count, and one metadata report per chunk.
- 2026-12-14 — Follow-up to the 2026-12-13 `buildLineIndex` entry: `rangeIntersects` no longer walks a finding's range. `groundFindings` sorts each file's line set once and binary-searches it, so a model finding with `end_line` 9007199254740991 is checked as fast as a one-line range. Before the fix it was a synchronous loop that blocked the API's event loop for good, so the run's 5-minute timer never fired. `buildLineIndex` itself is unchanged, so a hunk header with no body lines is still costly; the eval adapter keeps its `MAX_DECLARED_LINES` guard. A vitest `testTimeout` cannot stop such a loop; observe its RED with the shell `timeout`. Evidence: `reviewer-core/test/grounding.test.ts` and "drops a model finding whose range ends at the largest safe integer within 100 ms" in `server/test/eval-runs.test.ts`; both ran into `timeout 30` (exit 124) before the fix.
- 2026-12-17 — Without a saved PR Intent the model answer is parsed with the plain `Review` schema, which has no `issue_id`, so the repeated-critical rule can only match exact repeats (same anchor, title and rationale). The same-`issue_id` rule and the `out_of_scope` filter apply only when `prIntent` is set. A test of a repeated critical with different titles must pass `prIntent`; without it both findings are kept. `reviewPullRequest` now reports both filters in `ReviewOutcome.filtered`. Evidence: `reviewer-core/test/run.test.ts` ("findings removed by the scope and repeat filters (AC-64)"; the repeat case kept 2 findings until `prIntent` was passed) and `server/src/vendor/shared/contracts/findings.ts` (`issue_id` only in the intent schema).

## Tool & Library Notes

- 2026-12-04 — A review request sets no `max_tokens`, so OpenRouter requires credit for the model's largest output before it accepts the call. With `deepseek/deepseek-v4-flash` it refused with HTTP 402: up to 131072 tokens requested, 20979 affordable, although earlier reviews with this model cost well under a cent. A small balance or key limit can therefore fail every review at once. Weigh a request limit before changing it, because it also cuts long answers. Observed with one probe through `OpenRouterProvider`. Evidence: `reviewer-core/src/review/run.ts` (`completeStructured` call without `maxTokens`) and `reviewer-core/src/llm/openrouter.ts` (`completeStructured`).
- 2026-12-06 — `npm run typecheck` in `reviewer-core/` and `pnpm typecheck` in `server/` cover only `src/**`, so a change to the `PromptParts` or `ReviewInput` shape (here `specs` from `string[]` to `{path, text}[]`) is not reported for `server/test/**`. Grep `server/test` for the changed field; `server/test/prompt-structured.test.ts` and `server/test/prompt-callers.test.ts` needed updates that only a run revealed.

## Recurring Errors & Fixes

## Session Notes

## Open Questions
