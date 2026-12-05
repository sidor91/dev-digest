# Client insights

Record verified lessons from client work. Describe the symptom, cause, and reusable takeaway, with a link to supporting evidence.

## What Works

- 2026-11-26 — Check runtime severity values against `FINDING_SEVERITIES` before using them as counter keys. The regression test in `client/src/app/repos/[repoId]/pulls/[number]/_components/FindingsPanel/helpers.test.ts` reproduced extra `NaN` keys for unknown or missing values and an inflated `CRITICAL` count when an array was coerced to a property key. Exact membership keeps the counters limited to the three supported levels.

- 2026-11-27 — A synchronous line diff for two 8,001-line Markdown bodies with one shared line took about 8.8 seconds on Node 22, even though each body fits the Skills size limit. Compare large versions in a worker so the editor stays responsive. A Chrome production-build check loaded the worker and verified the exact columns and common line on a 1,301-line fixture. Evidence in `client/src/app/skills/_components/VersionDiff.tsx` (`useComparison`) and `client/src/app/skills/_components/version-diff.worker.ts`.

- 2026-12-05 — Refinement of the 2026-11-26 `@devdigest/shared` runtime import entry. When client code needs a runtime zod schema, import it from the contract module, for example `@devdigest/shared/contracts/brief`, not from the vendor index. That module imports only `zod`, and the `@devdigest/shared/*` paths in `client/tsconfig.json` and the `@devdigest/shared` alias in `client/vitest.config.ts` both resolve the subpath. `client/src/lib/hooks/blast.ts` (`usePullBlast`) passed Vitest and `tsc --noEmit`. The `next dev` webpack server then returned 200 for `/repos/x/pulls` and `/repos/x/pulls/1`, which load the hooks barrel, and bundled `contracts/brief` without a module-not-found error.

## What Doesn't Work

- 2026-11-26 — A runtime `Severity` import from `@devdigest/shared` passed Vitest and `tsc`, but Next.js Webpack could not resolve the `.js` re-exports in `client/src/vendor/shared/index.ts` when opening a PR page. For client code that only needs the contract type, use a type-only import and type-check the local values against it. The Agent runs page rendered after `FindingsPanel` switched to this pattern.
- 2026-11-26 — Review run accordions manage expansion independently, and each open accordion mounts a `FindingsPanel` that listens for `keydown` on `window`. With multiple panels open, one `a` or `d` keypress can dispatch an action for each panel that has a focused finding. Scope finding shortcuts to the active panel when changing this interaction. Evidence: `client/src/app/repos/[repoId]/pulls/[number]/_components/ReviewRunAccordion/ReviewRunAccordion.tsx` (`ReviewRunAccordion`) and `client/src/app/repos/[repoId]/pulls/[number]/_components/FindingsPanel/FindingsPanel.tsx` (`FindingsPanel`).

- 2026-11-27 — On a direct PR URL, resolving the PR number through `usePulls` also enables list polling and focus refetch on the detail screen. That list read may sync GitHub. Give the detail route its own query identity and retry the failed read. Evidence in `client/src/app/repos/[repoId]/pulls/[number]/page.tsx` (`PRDetailPage`), `client/src/lib/hooks/core.ts` (`usePulls`), and `server/src/modules/pulls/routes.ts` (PR list handler).

- 2026-11-28 — A long-running Next.js dev server can retain the old source path after a module is renamed. In the Skills worktree, both `/` and `/skills` returned 500 and SWC tried to open `skillPresentation.ts` after its rename to `skillPresentation.tsx`. Restarting the dev server after moving aside `client/.next` restored both routes. Chrome opened Config and Stats without errors.

- 2026-11-28 — Refetching accepted conventions after a create-skill conflict can remove a selected ID while leaving its rule in edited Markdown. Require explicit review of the refreshed selection and draft before re-enabling submit. The conflict regression in `client/src/app/repos/[repoId]/conventions/_components/ConventionsPanel.test.tsx` verified that a second submit is blocked and the draft survives.

- 2026-11-28 — Follow-up to the create-skill conflict check above. TanStack Query invalidation can resolve after a failed refetch while retaining the previous accepted rules. Require a successful post-conflict refetch before offering confirmation, and retain the draft while retrying. Evidence in `client/src/app/repos/[repoId]/conventions/_components/ConventionsPanel.test.tsx` (successful refresh required before confirming a skill conflict).

- 2026-11-28 — Follow-up to the create-skill conflict entries above. Successful refresh and confirmation can update the selected IDs while the edited Markdown still carries the rejected rule. Keep the rule selection used to generate the draft and reconcile it with the current selection. Remove intact generated blocks and rebuild from the current selection when removal is ambiguous, with the previous draft available for reference. Evidence in `client/src/app/repos/[repoId]/conventions/_components/ConventionsPanel.test.tsx` (rejected-rule removal with unrelated Markdown edits and recovery of a rewritten draft).

- 2026-11-28 — The agent editor adds the saved model to the picker if a provider catalog omits it, so a catalog scoped by provider cannot clear a stale selection on its own. Clear the draft model in the provider change handler and require a new choice before saving. The regression in `client/src/app/agents/[id]/_components/AgentEditor/AgentEditor.test.tsx` covers an unavailable original catalog and the saved OpenAI model after switching from OpenRouter.

- 2026-11-28 — Opening the PR run drawer while a review is active can show a missing trace even though the live events have arrived. Use the selected run's active status to open the live log and keep streamed lines visible until the saved trace loads. Confirmed in the browser with a delayed test provider and after reloading the completed run. Evidence in `client/src/app/repos/[repoId]/pulls/[number]/page.tsx` and `client/src/app/repos/[repoId]/pulls/[number]/_components/RunTraceDrawer/RunTraceDrawer.test.tsx`.

- 2026-11-28 — The shared searchable picker handled keys inside its search input, but its clickable div left keyboard users unable to open it. Use a native button for the trigger and restore focus to it after selection or Escape. The interaction test in `client/src/app/agents/_components/AgentsListView/_components/CreateAgentModal/CreateAgentModal.test.tsx` verifies access to the trigger, search focus, and keyboard selection.

- 2026-11-28 — The seeded `acme/payments-api` record has no checkout or pending clone, so the generic checkout retry cannot start a Conventions scan. Use the fixture identity together with the missing checkout to distinguish it from ordinary repositories still cloning. The demo and retry cases in `client/src/app/repos/[repoId]/conventions/_components/ConventionsPanel.test.tsx` exercise both states.

- 2026-11-29 — Two `next dev` instances in one checkout share `client/.next` even if they listen on different ports. A smoke run on port 3410 with a different `NEXT_PUBLIC_API_BASE` left the port 3000 instance serving missing root chunks and a client bundle pointing at the smoke API. Use a separate checkout or build directory for parallel instances. Moving aside `client/.next` and triggering the existing Next dev watcher with `touch client/next.config.mjs` restored the root assets, PR list, and Agents page in Chrome. The API process stayed up.

- 2026-11-29 — A unified diff's `\ No newline at end of file` marker consumes neither an old nor a new line number. A probe of `parsePatch` and `keysForLine` assigned `RIGHT:10` to the marker after a deletion and `RIGHT:11` to the replacement that belonged at line 10. Preserve the line counters across patch metadata so findings and GitHub threads attach to the intended code. Evidence in `client/src/components/diff-viewer/helpers.ts` and `client/src/components/diff-viewer/comments.ts`.

## Codebase Patterns

- 2026-11-29 — A PR page reopened during an active review can miss the completion if it tracks only IDs returned by its own launch. Track server-observed active IDs through the terminal history response and invalidate saved findings once on `done`. The remount and stale-active-snapshot cases are covered by `client/src/app/repos/[repoId]/pulls/[number]/_components/useTrackedRuns/useTrackedRuns.test.tsx`.

- 2026-11-26 — The screen width can overstate the space available for PR-list tables because AppFrame keeps the 264 px sidebar beside the content. At a 390 px viewport, the original list gutters left 60 px for the scroller. Responsive gutters gave it 124 px, enough to reveal the full 116 px Cost column. Evidence: browser smoke test at 390 px and `client/src/app/repos/[repoId]/pulls/styles.ts` (`pageGutter`, `tableScroll`).

- 2026-11-28 — A fenced code block in a Skills import preview can set the minimum width of the form’s implicit grid column, pushing controls out of view even when the code block itself has overflow handling. Give the form a `minmax(0, 1fr)` track and wrap long code lines in the preview. Chrome measured 1,075 px of form overflow at a 1,440 px viewport before the fix and none afterward across 320–1,440 px. Evidence in `client/src/app/skills/_components/skills.module.css` and `e2e/specs/09-skill-import-layout.flow.json`.

## Tool & Library Notes

- 2026-11-29 — Running `pnpm build` and `pnpm typecheck` concurrently can make TypeScript fail with TS6053 for `.next/types` files while Next.js regenerates them. Run the checks sequentially. The production build and the following standalone typecheck both passed in the same checkout.

- 2026-12-01 — GitHub `pulls.listFiles` patches emit blank context lines as a single space and never end with a newline. Across 497 patched files in DevDigest PRs 319–321, all 700 blank context lines were `" "`, no line was empty, and every line started with `+`, `-`, a space, `@@`, or `\`. `parsePatch` can therefore skip unprefixed lines without shifting line numbers or finding anchors, because `FileCard` renders only these stored GitHub patches. Re-check this if the client renders patches from another source, such as a local `git diff` run with `diff.suppressBlankEmpty`. Evidence in `client/src/components/diff-viewer/helpers.ts` (`parsePatch`), `client/src/components/diff-viewer/FileCard/FileCard.tsx`, and `server/src/adapters/github/octokit.ts` (PR file import).

## Recurring Errors & Fixes

- 2026-12-05 — A test can pass in Vitest but fail `tsc --noEmit` with TS2493 when it reads `mock.calls[0]?.[0]` from a parameterless `vi.fn(() => …)` fetch stub, because the calls are typed as an empty tuple. Declare the argument, as in `vi.fn(async (_url: string) => …)`, following `client/src/app/repos/[repoId]/conventions/_components/ConventionsPanel.test.tsx`. Observed in `client/src/app/repos/[repoId]/pulls/[number]/_components/BlastRadiusCard/BlastRadiusCard.test.tsx`, where the typed stub cleared the error without changing any assertion.

## Session Notes

## Open Questions

- 2026-12-05 — After a successful resync from the blast radius degraded marker, the card keeps showing the old degraded map. `useResyncRepoIntel` invalidates only `["repo-intel-state", repoId]`, the PR page does not observe that query, and the `["blast", prId]` query has the default 30 s `staleTime` with no focus refetch, while the POST only queues a reindex. Should the card refresh the map once the index state's `lastIndexedSha` advances (poll `useRepoIntelStatus` and invalidate `["blast", prId]` in the hooks layer)? Next check: resync a degraded repository in the browser and time when the marker clears. Evidence: `client/src/lib/hooks/repo-intel.ts` (`useResyncRepoIntel`), `client/src/lib/providers.tsx` (query defaults) and `client/src/app/repos/[repoId]/pulls/[number]/_components/BlastRadiusCard/BlastRadiusCard.tsx` (`DegradedMarker`).
