# Verification report: PR Brief

Spec: [SPEC-2026-12-08-pr-brief](spec.md) (implemented). Plan: [plan.md](plan.md).
Date: 2026-12-08. Branch: `feature/lab-and-homework-05`.

This is the final requirement check of the `/sdd` run. In this repository the
`reviewer` role does the plan-verifier's job: it checks every plan item and
acceptance criterion against the code and names missing tests. The matrix below
is its first full report, updated with the results of the three review-fix
rounds that followed.

## Result

- All 50 acceptance criteria are verified. No requirement is open.
- One criterion has a recorded known limit (AC-17) and one uses unit evidence
  for part of its check (AC-43). Both are user decisions, listed below.
- Security review: no confirmed issues.
- Final checks: `scripts/verify.sh --integration` 15/15 PASS (client typecheck
  and tests, server typecheck, unit and integration tests, reviewer-core,
  architecture check, e2e typecheck, mcp); browser e2e `./scripts/e2e.sh`
  13/13 flows.

## Process

| Stage | Who | Result |
| --- | --- | --- |
| Spec | `spec-creator` | 10 blocking questions and 2 clarifications answered by the user; spec approved and committed before code (`401f142`) |
| Plan | `implementation-planner` | 12 tasks T1–T12; approved and committed before code (`aada21e`) |
| Cross-model plan review | — | Not done: no non-Claude model was available. The user chose to skip it |
| Implementation | `implementer`, one per task, test-first | RED then GREEN per criterion; one commit per task |
| Review | `reviewer` | 1 full review, 3 fix rounds, each re-reviewed; nothing open at the end |
| Docs | `doc-writer` | Spec, glossary, package READMEs, INSIGHTS |

## Acceptance criteria

Evidence names the test that pins each criterion. "it" means an integration
test against PostgreSQL; "e2e" means `e2e/specs/13-pr-brief.flow.json`.

### PR Brief block and banner

| AC | Evidence | Status |
| --- | --- | --- |
| AC-1 block above the cards | `OverviewTab.test.tsx`; e2e | Verified |
| AC-2 empty state with Generate | `PrBriefBlock.test.tsx` | Verified |
| AC-3 skeletons, buttons disabled, cards kept | `PrBriefBlock.test.tsx`; `OverviewTab.test.tsx` | Verified (Risk areas skeleton in the Intent card, user decision) |
| AC-4 new brief without reload | `PrBriefBlock.test.tsx`; `hooks/brief.test.tsx` | Verified |
| AC-5 error per code, retry, Settings link, previous brief kept | `PrBriefBlock.test.tsx` | Verified |
| AC-6 labels from `brief.json` | `hooks/brief.test.tsx` (messages) | Verified |
| AC-7 summary, refresh, Out of date | `PrBriefBlock.test.tsx` | Verified |
| AC-8 verdict, findings and blockers, score | `PrBriefBlock.test.tsx` | Verified |
| AC-9 no review: summary only | `PrBriefBlock.test.tsx`; `VerdictBanner.test.tsx` | Verified |
| AC-10 tokens and cost | `PrBriefBlock.test.tsx` | Verified |

### Storage and generation

| AC | Evidence | Status |
| --- | --- | --- |
| AC-11 store head, time, model, tokens, cost | `brief.it.test.ts`; `brief-store.it.test.ts` | Verified |
| AC-12 reload reads storage, no model call | `brief.it.test.ts`; e2e | Verified |
| AC-13 `out_of_date` after a new commit | `brief.it.test.ts`; `brief-domain.test.ts` | Verified |
| AC-14 refresh generates for the current head | `PrBriefBlock.test.tsx` | Verified |
| AC-15 only on user request | `brief.it.test.ts` | Verified |
| AC-16 one call, no resend, `risk_brief` model | `brief-writer.test.ts`; `brief.it.test.ts` | Verified |
| AC-17 one log line with tokens and cost | `brief-service.test.ts`; `brief.it.test.ts` | Verified, with a known limit (below) |
| AC-18 `already_generating` | `brief.it.test.ts`; `brief-service.test.ts` | Verified |
| AC-19 10 requests per minute | `brief.it.test.ts` (`NODE_ENV=production`) | Verified |
| AC-20 `missing_api_key`, no call | `brief.it.test.ts`; `brief-service.test.ts` | Verified |
| AC-21 provider error, timeout, invalid output; stored brief kept | `brief.it.test.ts`; `brief-writer.test.ts`; `brief-routes.test.ts` | Verified |
| AC-22 404 on GET and POST, no call | `brief.it.test.ts`; `brief-routes.test.ts` | Verified |

### Model input and output checks

| AC | Evidence | Status |
| --- | --- | --- |
| AC-23 facts and their order | `brief-prompt.test.ts`; `brief-service.test.ts` | Verified (dismissed findings excluded, user decision; `brief-facts.it.test.ts`) |
| AC-24 no diff hunk content | `brief-prompt.test.ts` (marker); `brief-facts.it.test.ts` | Verified |
| AC-25 attached documents, deduplicated, read at head | `brief-facts.it.test.ts`; `brief.it.test.ts` | Verified |
| AC-26 8,000 tokens including the system text | `brief-prompt.test.ts` (real cl100k tokenizer) | Verified |
| AC-27 budget filling rules | `brief-prompt.test.ts` | Verified |
| AC-28 used and missing inputs stored | `brief-service.test.ts`; `brief.it.test.ts` | Verified |
| AC-29 generate without inputs and name them | `brief-service.test.ts`; `PrBriefBlock.test.tsx` | Verified |
| AC-30 English, cite only given files, reading order | `brief-prompt.test.ts` | Verified |
| AC-31 risk files from the PR or the blast map | `brief-domain.test.ts` | Verified |
| AC-32 focus only on listed changed files | `brief-domain.test.ts` | Verified |
| AC-33 snap to the nearest changed line | `brief-domain.test.ts` | Verified |
| AC-34 drop items without ranges or findings | `brief-domain.test.ts` | Verified |
| AC-35 at most 5 risks and 6 focus items | `brief-domain.test.ts` | Verified |

### Risk areas, Review focus, untrusted content, contract, seed

| AC | Evidence | Status |
| --- | --- | --- |
| AC-36 brief risks replace Intent chips | `OverviewTab.test.tsx` | Verified |
| AC-37 title, severity, paths | `RiskAreasList.test.tsx` | Verified |
| AC-38 expand shows explanation | `RiskAreasList.test.tsx` | Verified |
| AC-39 risk file opens Files changed | `RiskAreasList.test.tsx`; `OverviewTab.test.tsx`; `usePrPageUrl.test.tsx` | Verified |
| AC-40 blast files as plain text | `RiskAreasList.test.tsx` | Verified |
| AC-41 no risks message | `RiskAreasList.test.tsx`; `OverviewTab.test.tsx` | Verified |
| AC-42 Review focus list, `file:line — reason` | `ReviewFocusList.test.tsx`; `OverviewTab.test.tsx` | Verified |
| AC-43 switch tab, expand group, scroll | `DiffTab.test.tsx`; e2e | Verified (group expansion by unit test only, user decision) |
| AC-44 notice when the line is not in the diff | `DiffTab.test.tsx`; e2e | Verified |
| AC-45 file and line in the URL | `usePrPageUrl.test.tsx`; e2e reload | Verified |
| AC-46 empty Review focus | `ReviewFocusList.test.tsx` | Verified |
| AC-47 untrusted delimiters and system rule | `brief-prompt.test.ts` | Verified |
| AC-48 plain-text rendering of model text | `PrBriefBlock.test.tsx`; `RiskAreasList.test.tsx`; `ReviewFocusList.test.tsx` | Verified |
| AC-49 `summary` and `review_focus` in both `brief.ts` copies | `server/test/contracts.test.ts`; `client/src/vendor/shared/contracts/brief.test.ts` | Verified |
| AC-50 seeded brief for demo PR #482 | `brief-seed.it.test.ts`; e2e | Verified |

## Known limits and user decisions

- **AC-17.** When a real OpenAI, Anthropic or OpenRouter adapter rejects the
  structured output itself, it throws without token usage, so that failure log
  line has no tokens or cost. Fixing it needs a change to the shared LLM
  adapters in `server` and `reviewer-core`; the user deferred it.
- **AC-43.** Every file of the seeded demo PR #482 is in an expanded Smart Diff
  group, so the browser flow cannot show a group expanding. Group expansion is
  pinned by `DiffTab.test.tsx`.
- **Deferred suggestion.** The input budget fills strictly in order (AC-27), so
  a very large changed-file or caller list can push out the description and
  findings. Giving each list a share of the budget needs a spec change; it is
  recorded as an open question in `server/INSIGHTS.md`.

## Review rounds

| Round | Fixed | Commit |
| --- | --- | --- |
| 1 | Usage logged for billed calls that fail after finishing (AC-17); brief no longer imports reviews internals; seeded brief inputs match a real generation; shared path helper; no re-scroll after a group remount | `b337693` |
| 2 | Handled diff target reset per layout; large target cards stay open; state instead of a ref read during render | `79ab236` |
| 3 | Files changed renders from one layout value | `278dacf` |

## Security

No confirmed issues. Briefs are scoped to the workspace on read and write; all
untrusted text (PR text, issue, documents, Intent, findings, paths) reaches the
model inside escaped untrusted delimiters; model output is checked by a strict
schema, file and line checks and caps, and rendered as plain text; error
responses carry fixed messages. Existing debt, not introduced here: body-less
`POST` routes, including this one, can be triggered cross-origin by anyone who
knows the pull request's UUID.
