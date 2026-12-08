Status: approved

# Development Plan: PR Brief

Spec: [SPEC-2026-12-08-pr-brief](spec.md) (`docs/specs/2026-12-08-pr-brief/spec.md`, approved).
Designs: `docs/specs/2026-12-08-pr-brief/designs/*.png`.
User decisions: `.scratch/pr-brief/sdd-run.md`, section Decisions (2026-12-08).

## 1. Goal and acceptance criteria

Goal (spec, Problem and why; G-1 to G-7): one PR Brief block on the Overview tab of a
pull request. It combines the stored facts (Intent, Smart Diff roles, diff stats, blast
radius, latest review findings, attached project documents) and adds a summary, Risk
areas, and Review focus written by exactly one model call over precomputed facts. The
system checks every file and line against the pull request. The brief is stored with
its head commit, served again on reload, and generated only on request.

All 50 acceptance criteria come from the spec, section "Acceptance criteria (EARS)".
This plan adds none. Short index (see the spec for the exact wording):

| Group | Criteria |
| --- | --- |
| Block and states | AC-1 block above Intent and Blast cards; AC-2 empty state with Generate; AC-3 generating skeleton, buttons disabled; AC-4 new brief without reload; AC-5 error per code, retry, Settings for `missing_api_key`, previous brief kept; AC-6 labels from `client/messages/en/brief.json` |
| Summary banner | AC-7 summary, refresh, "Out of date"; AC-8 verdict, findings and blockers, PR score; AC-9 no review: summary only; AC-10 tokens and cost, tokens only without cost |
| Storage and freshness | AC-11 replace and store head, time, model, tokens, cost; AC-12 reload reads storage, no model call; AC-13 `out_of_date` in read response; AC-14 refresh generates for current head |
| Generation | AC-15 only on user request; AC-16 one call, no resend, `risk_brief` model; AC-17 one log line; AC-18 `already_generating`; AC-19 10 per minute per client; AC-20 `missing_api_key`; AC-21 `provider_error`, `timeout`, `invalid_output`, brief unchanged; AC-22 404 |
| Model input | AC-23 facts and their order; AC-24 no hunk content; AC-25 documents from agents and enabled skills, deduplicated, read at PR head; AC-26 8,000 tokens cl100k with instructions; AC-27 budget filling rules; AC-28 used and missing inputs stored; AC-29 generate without inputs and name them; AC-30 English, cite only given files, reading order |
| Output checks | AC-31 risk file refs; AC-32 focus file in PR; AC-33 snap line; AC-34 drop item without ranges and findings; AC-35 caps 5 and 6, dedupe |
| Risk areas | AC-36 brief risks replace Intent chips; AC-37 title, severity icon with text, paths; AC-38 expand shows explanation; AC-39 changed file opens Files changed; AC-40 blast files plain text; AC-41 `noRisks` |
| Review focus | AC-42 list with count, `file:line — reason`; AC-43 click switches tab, expands group, scrolls (e2e); AC-44 notice when line not shown; AC-45 file and line in URL; AC-46 empty list message |
| Untrusted content | AC-47 untrusted delimiters and system rule; AC-48 plain text rendering |
| Contract and demo | AC-49 `PrBrief` with `summary` and `review_focus` in both `contracts/brief.ts` copies; AC-50 seeded brief for `acme/payments-api` #482 (e2e) |

Non-functional (spec, Non-functional): temperature 0, fixed timeout and output cap as
server constants, the generate request waits for the result, reading makes no model
call and no external call, one stored brief per pull request.

## 2. Scope and constraints by module

| Module | Owner of | Instructions and insights |
| --- | --- | --- |
| Shared contracts (two copies) | `PrBrief`, `ReviewFocusItem`, brief inputs, `PrBriefState`, `BriefErrorCode` | `server/src/vendor/shared/contracts/brief.ts`, `client/src/vendor/shared/contracts/brief.ts`; client INSIGHTS 2026-12-06 (separate copies, edit both) |
| `server/src/modules/brief/` (new) | Fact assembly, budget, prompt, model call, output checks, storage of `pr_brief`, routes | `server/AGENTS.md`, `server/INSIGHTS.md`, `server/README.md` (API map, request and DI flow) |
| `server/src/modules/reviews/` | Intent (`IntentStore.find`, `readPullIntent`), stored diff (`loadPullRevision`), Smart Diff roles (`classifyFile`), latest review selection, project document reader (`createProjectContextReader`) | same |
| `server/src/modules/blast/` | Blast radius read (`createGetBlastRadius`) | same; server INSIGHTS 2026-12-05 entries on `degradedFor` |
| `server/src/modules/project-context/` | Document attachments per repository (`UsedByStore.usedBy`) | server INSIGHTS 2026-12-06 and 2026-12-07 (lower-case `repo_id`, `parseContextAttachments`) |
| `server/src/db/` | `pr_brief` table (exists in `0000_init.sql`, no migration needed), demo seed | `server/src/db/schema/reviews.ts` (`prBrief`), `server/src/db/seed.ts`, `server/src/db/seed-onboarding.ts` (pattern) |
| `client/src/lib/hooks/` | Brief query and mutation | `client/AGENTS.md`, `client/INSIGHTS.md`, `client/README.md` (UI route map) |
| `client/src/app/repos/[repoId]/pulls/[number]/` | Overview tab, PR Brief block, Risk areas, Review focus, URL deep link, Files changed navigation | same |
| `client/src/components/diff-viewer/` | Opening and scrolling a file card to a line | same; client INSIGHTS 2026-11-29 (patch line counters) |
| `e2e/` | Browser journey over the seeded brief | `e2e/AGENTS.md`, `e2e/INSIGHTS.md`, `e2e/README.md` |

Architecture rules that drive the design:

- Onion layers (`.claude/skills/onion-architecture/SKILL.md`; `server/architecture/rules.mjs`):
  domain pure, application owns ports, infrastructure implements them, `composition.ts`
  wires other modules' readers. Infrastructure may not import `platform/errors`, so a
  `ConfigError` is recognised by `code === 'config_error'` (server INSIGHTS 2026-12-08).
- Spec, Module interactions: the brief module reads Intent through the reviews module,
  the blast radius through the blast module, and documents through the project context
  reader; it does not query their tables. Cross-module imports in the same layer are not
  flagged by the checker (server INSIGHTS 2026-12-05), so the reviewer checks them by hand.
- The closest existing feature is the Onboarding Tour (`server/src/modules/onboarding/`):
  one structured call with `maxRetries: 0`, `withTimeout`, in-memory generating state,
  drain of an abandoned call, `preClose` wait, store `INSERT … SELECT … ON CONFLICT`.
  Reuse its patterns, not its code: its token budget excludes the system prompt, while
  AC-26 includes the fixed instructions.
- Client: route-owned UI in `_components/`, API data through hooks in `src/lib/hooks/`,
  runtime zod import from `@devdigest/shared/contracts/brief`, not the vendor index
  (client INSIGHTS 2026-11-26 and 2026-12-05). Guard double clicks with a ref (client
  INSIGHTS 2026-12-08). URL state for the deep link (`.claude/skills/frontend-ui-architecture/SKILL.md`).

Out of scope (spec, Non-goals): PR history, automatic generation, generating Intent or
reindexing, links for blast files, any diff code to the model, resend on invalid output,
brief history, editing, export, MCP tool, other languages. Docs (GLOSSARY terms PR Brief,
Review focus, Risk area; `server/README.md` API map; `client/README.md`; `e2e/README.md`
flow list; module README) are written by `doc-writer` after review, not in these tasks.

## 3. Design decisions (resolved from evidence)

D1. Wire contract (both copies of `contracts/brief.ts`, identical schema lines):
- `ReviewFocusItem = { file: string, line: int >= 1, reason: string }`.
- `BriefInputName`: `intent | diff_stats | blast_radius | description | linked_issue | findings | documents` or a string `document:<path>`. `documents` is used only for "no attached documents" (`none`); see Q1.
- `BriefMissingReason`: `not_generated | unavailable | none | over_budget` or `degraded:<BlastDegradedReason>`.
- `BriefInputs = { used: { input, cut: boolean }[], missing: { input, reason }[] }`.
- `PrBrief = { summary, risks: Risks, review_focus: ReviewFocusItem[], intent: Intent | null, blast: BlastRadius | null, history: PrHistory, inputs: BriefInputs, head_sha, generated_at (ISO), model, tokens_in, tokens_out, cost_usd: number | null }`. `Risk`, `Risks`, `Intent`, `BlastRadius`, `PrHistory` stay unchanged (decision 2026-12-08 "risk refs").
- `PrBriefState = { brief: PrBrief | null, out_of_date: boolean, generating: boolean }`.
- `BriefErrorCode = missing_api_key | provider_error | timeout | invalid_output | internal | already_generating`.

D2. Storage: the whole `PrBrief` in `pr_brief.json`, one row per pull request. Write with
one `INSERT … SELECT … FROM pull_requests WHERE id = $pr ON CONFLICT (pr_id) DO UPDATE`;
a pull request deleted before or during the statement writes nothing (foreign-key
violation `23503` read from `error.cause`, server INSIGHTS 2026-12-04). Read with
`PrBrief.safeParse`; a row that does not parse reads as no brief and logs a warning
(spec, Edge cases, older contract version).

D3. Changed line ranges: parse only `@@ -a[,b] +c[,d] @@` headers of `pr_files.patch` into
new-side ranges `[c, c + d - 1]` (`d` defaults to 1; `d = 0` gives no range). The parser
returns ranges only; patch text never leaves the domain function (AC-24).

D4. Facts and order (AC-23): Intent block, diff stats list, blast block (summary plus
caller files list), description block (title plus body), linked issue block (number,
title, body), findings list (file, start line, severity, title), one block per document.
Changed files are ordered by Smart Diff role (core, wiring, tests, docs, boilerplate) then
additions plus deletions descending, then path (AC-27; path is the tie-break for a stable
order). Document paths are sorted ascending for a stable order.

D5. Budget (AC-26, AC-27): total = tokens(system text) + tokens(user text), each counted
with `countUpTo` on the cl100k tokenizer, at most `BRIEF_INPUT_TOKEN_BUDGET = 8000`. Every
block is counted in its final wrapped form (trusted purpose line plus
`wrapUntrusted(label, content)`). Lists keep the largest prefix that fits and end with
`+K more` (binary search on the item count). Text blocks are cut to the remaining budget
(binary search on the character length, each probe bounded by `countUpTo`, without
splitting a surrogate pair) and end with a fixed marker `[… cut to fit the input budget]`.
A block that cannot fit even its smallest form is left out and recorded `over_budget`.
Later blocks are still tried after a left-out block. The provider's chat framing and the
JSON schema sent as the response format are not part of the count (Q6).

D6. Model call: one `llm.completeStructured` with `schemaName: 'PrBriefDraft'`, strict zod
schema `{ summary: string 1..1200, risks: max 20 of { kind, title, explanation, severity, file_refs: string[] max 10 }, review_focus: max 20 of { file, line: int, reason } }`
(nullable instead of optional, as `OnboardingTourDraft` does for OpenAI strict mode),
`temperature: 0`, `maxRetries: 0`, `timeoutMs: BRIEF_MODEL_TIMEOUT_MS (90_000)`,
`maxTokens: BRIEF_MAX_OUTPUT_TOKENS (2_000)`, wrapped in `withTimeout`. The schema caps
are loose on purpose; AC-35 caps are applied after the checks, so a sixth risk is not an
`invalid_output`.

D7. Output checks, in this order (AC-31 to AC-35): risks: keep a file ref only if it
equals a changed file of the pull request or a caller file listed in the prompt,
deduplicate refs, drop a risk with no ref left, keep the first 5. Focus: keep an item only
if its file equals a changed file listed in the prompt (Q2); valid lines = changed ranges
of that file plus start lines of latest-review findings in that file; no valid line →
drop; a line outside them moves to the nearest valid line, lower on a tie; drop an item
whose (file, line) repeats an earlier one; keep the first 6. Comparison is exact string
equality (spec, Edge cases: other case, `./`, directories are dropped).

D8. Inputs used and missing (AC-28, AC-29):
- Intent: `readPullIntent` status `not_generated` (or no snapshot, or empty intent text) → missing `not_generated`; `unavailable` → missing `unavailable`; otherwise used.
- Diff stats: stored diff does not match the head (`matchingDiff` false) → missing `unavailable`; no changed files → missing `none`; otherwise used.
- Blast radius: read throws or returns nothing → missing `unavailable`; `degraded` → used (summary and callers are still given) and also missing `degraded:<reason>` (spec, Edge cases; Q3).
- Description: always used (the title always exists).
- Linked issue: no `linkedIssueNumber` → missing `none`; no GitHub token, error, or 5 s timeout → missing `unavailable`.
- Findings: no review of kind `review` → missing `none`; otherwise used (an empty finding list is still used).
- Documents: no attached path → missing `documents` `none`; a path not read (no local copy, missing, unreadable) → missing `document:<path>` `unavailable`.
- Any block left out by the budget → missing `<input>` `over_budget`; a cut block or list → used with `cut: true`.

D9. Generating state and concurrency (AC-18, spec Edge cases): an in-memory map of running
generations by pull request in the service, checked and set with no `await` in between
(onboarding pattern). On a timeout the request answers `timeout` at once, while the map
entry stays until the abandoned call settles or `BRIEF_MODEL_TIMEOUT_MS + ABANDONED_CALL_GRACE_MS (15_000)`
passes; `GET` reports `generating: true` meanwhile. A server restart clears the map.
`preClose` waits for running generations (bounded 5 s), never `onClose` (server INSIGHTS
2026-12-08). The read captures `generating` before it reads the row (server INSIGHTS
2026-12-08 on polled status).

D10. Routes (spec, Module interactions; `server/src/modules/blast/http/routes.ts` and
`onboarding/http/routes.ts` patterns): `GET /pulls/:id/brief` → 200 `PrBriefState`, 404.
`POST /pulls/:id/brief` (no body) → 200 `PrBriefState`; 404; 409 `already_generating`;
429 from `@fastify/rate-limit` with `config.rateLimit = { max: 10, timeWindow: '1 minute' }`;
failures as the API error envelope: `missing_api_key` 400, `provider_error` 502,
`timeout` 504, `invalid_output` 502, `internal` 500. A pull request deleted during the
generation answers 404 and stores nothing. Messages are fixed English strings per code;
raw provider text only goes to the server log, cut to 300 characters.

D11. Log line (AC-17): on every finished model call, `info` `pr brief generated` with
`prId`, `model`, `counted_input_tokens`, `tokens_in`, `tokens_out`, `cost_usd`,
`inputs_used`, `inputs_missing`, `durationMs`; on failure `warn` `pr brief generation failed`
with `prId`, `code`, the same token fields when known, error name and cut cause. No prompt
or document text in logs.

D12. Latest review: the newest `reviews` row with `kind = 'review'` for the pull request,
the same selection as `smart-diff-store.ts` (server) and `DiffTab` (client,
`reviews.find(r => r.kind === "review")`). Blockers = `CRITICAL` findings not dismissed,
as `ReviewRunAccordion` counts them. Q4 asks whether this is right after "Run all".

D13. Client navigation (AC-39, AC-43 to AC-45): the PR page URL carries `tab=diff`,
`file=<path>`, and `line=<n>` (risk file clicks set no `line`). The page parses them, the
header tab switch clears `file` and `line`, and `DiffTab` receives `target = { path, line? }`.
`DiffTab` expands the Smart Diff group that holds the file (or uses the original order
when the Smart Diff is invalid), `DiffViewer` passes the target to that `FileCard`, which
opens itself and scrolls the line row with the new-side number into view, or scrolls the
card and shows `Line N is not in the shown diff` when no rendered line has that number.
Navigation uses `router.replace`, as the existing `setParam` does.

D14. Banner: extend `VerdictBanner` backward compatibly (spec provenance "[reused:
verdict banner]"): `verdict` may be `null` (no verdict label, counts, or score, AC-9) and
an optional `actions` slot holds refresh, "Out of date", tokens, and cost. Existing
`VerdictBanner.test.tsx` cases stay green.

D15. Seed: `server/src/db/seed-brief.ts` (`seedPrBrief(db, prId)`) inserts one `PrBrief`
for PR #482 with `head_sha = 'a1b2c3d4e5f6'` (the seeded head), `ON CONFLICT DO NOTHING`
so a generated brief is never overwritten. Review focus items sit on the two seeded
finding lines (`src/config.ts:12`, `src/api/users.ts:45`), which are the only valid lines
because the seeded files have no patch (D7). Inputs: used `diff_stats`, `description`,
`findings`; missing `intent` `not_generated`, `blast_radius` `degraded:no_data`,
`linked_issue` `none`, `documents` `none`. Tokens 8,200 → 1,300, cost 0.014 (design).

## 4. Tasks

Every task is test-first: write the listed tests, record RED, implement, record GREEN, then
run the task's checks. One commit per task. Server tests outside `src/` are not covered by
`pnpm typecheck` (server INSIGHTS 2026-12-05 and 2026-12-06): check new test files with a
temporary tsconfig that extends `server/tsconfig.json`, and grep `server/test` and
`mcp/` for every changed contract field. Client Vitest filters must not contain
`[repoId]` (client INSIGHTS 2026-12-08); filter by a substring.

### T1. Shared brief contract in both copies

- Owner: shared contracts (server and client vendor copies).
- Files: `server/src/vendor/shared/contracts/brief.ts`, `client/src/vendor/shared/contracts/brief.ts`; check the vendor `index.ts` of each copy re-exports the new names; `server/test/contracts.test.ts`; new `client/src/vendor/shared/contracts/brief.test.ts` (or the nearest existing client contract test location).
- Change: D1. Before editing, grep both packages and `mcp/` for `PrBrief` consumers and update them (making `intent` and `blast` nullable is a shape change).
- Tests: a full brief parses in both copies; a brief without `summary` or `review_focus` fails; `line: 0` fails; `cost_usd: null` parses; `document:docs/a.md` and `degraded:no_data` parse; `degraded:unknown` fails; `PrBriefState` with `brief: null` parses.
- Depends on: none. Covers: AC-49.
- Skills: `.claude/skills/zod/SKILL.md`, `.claude/skills/typescript-expert/SKILL.md`.
- Checks: `server`: `pnpm exec vitest run test/contracts.test.ts`, `pnpm typecheck`; `client`: `pnpm exec vitest run contracts`, `pnpm typecheck`; `reviewer-core`: `npm run typecheck` (verify selects it for `server/src/vendor/shared/`).

### T2. Brief domain: line ranges and output checks

- Owner: `server/src/modules/brief/domain/`.
- Files (new): `domain/limits.ts` (budget 8,000, timeout 90,000 ms, output cap 2,000, caps 5 and 6, grace 15,000 ms, issue read 5,000 ms, close wait 5,000 ms), `domain/changed-ranges.ts` (D3), `domain/output-check.ts` (D7), `domain/freshness.ts` (`isOutOfDate(prHead, briefHead)`); tests `server/test/brief-domain.test.ts`.
- Tests: header parsing (`+c,d`, `+c`, `+c,0`, several hunks, no patch, metadata lines; a body line that looks like a header is not read as one only if it does not start with `@@`); output checks per AC-31 to AC-35 including tie to the lower line, line inside a range kept, finding line kept, file with neither dropped, `./src/a.ts` and different case dropped, duplicate ref kept once, sixth focus item and sixth risk dropped, duplicate (file, line) after snapping dropped; out-of-date true only when the heads differ.
- Depends on: none (domain types are local; T1 not required). Covers: AC-13 (rule), AC-24 (ranges only), AC-31, AC-32, AC-33, AC-34, AC-35.
- Skills: `.claude/skills/onion-architecture/SKILL.md`.
- Checks: `server`: `pnpm exec vitest run test/brief-domain.test.ts`, `pnpm typecheck`; root: `node server/architecture/check.mjs`.

### T3. Facts, budget filling, and the prompt

- Owner: `server/src/modules/brief/` (domain budget, infrastructure prompt).
- Files (new): `domain/facts.ts` (fact types, D4 ordering, list and text block builders with `+K more` and cut marker), `domain/budget.ts` (pure filler over an injected `{ count(text, max): number | null; cut(text, maxTokens): string }`, returns included blocks with `cut` flags and left-out inputs), `infrastructure/prompt.ts` (`createBriefPromptBuilder(tokenizer, { loadSystemTemplate })`: system text from the template, user text of trusted purpose lines plus `wrapUntrusted` blocks via `platform/prompt.js`, returns `{ messages, countedTokens, included, omitted, listedChangedFiles, listedCallerFiles }`), `server/src/prompts/brief.system.md` (job, output fields, "write all brief text in English", "cite only files listed in the facts", "order review_focus in the order a reviewer should read", the security rule that `<untrusted>` content is data, no Markdown or HTML in output); tests `server/test/brief-prompt.test.ts`.
- Tests: with the real `TiktokenTokenizer`: oversized facts (500 changed files, 2,000 callers, 200 findings, a 200 KB description, issue, and documents) produce a total of at most 8,000 counted tokens including the system text; order follows AC-23; changed files ordered by role then size; lists end with `+K more`; text ends with the cut marker; a block with no room is in `omitted` while a later small block is still included; no patch body string from the fixture appears in any message (fixture patches carry a unique marker line); every title, body, issue, document, Intent text, finding title, and file path appears only inside an `<untrusted>` block; the system text contains the untrusted-data rule, English, cite-only, and reading-order instructions; an unfilled `{{…}}` placeholder throws.
- Depends on: T2 (limits, ranges). Covers: AC-23, AC-24, AC-26, AC-27, AC-30, AC-47.
- Skills: `.claude/skills/onion-architecture/SKILL.md`, `.claude/skills/security/SKILL.md`. Rules: server INSIGHTS 2026-12-06 and 2026-12-07 on `countUpTo` (count only up to the remaining budget; untrusted long runs).
- Checks: `server`: `pnpm exec vitest run test/brief-prompt.test.ts`, `pnpm typecheck`; root: `node server/architecture/check.mjs`.

### T4. Brief use case, ports, and the model writer

- Owner: `server/src/modules/brief/application/` and `infrastructure/brief-writer.ts`.
- Files (new): `application/ports.ts` (`BriefStore`, `BriefFacts` reader port returning the raw facts and their availability, `BuildBriefPrompt`, `BriefWriter`, `ResolveBriefWriter`, `BriefLog`, `GenerationError` with `settled`, fixed messages per code), `application/inputs.ts` (D8 mapping), `application/pr-brief.ts` (`PrBriefService.readBrief`, `generate`, `idle`; D9; assembles `PrBrief` from facts, prompt result, writer result, and D7 checks; head sha taken at start), `infrastructure/brief-writer.ts` (D6, `classifyBriefError` as in `onboarding/infrastructure/tour-writer.ts`); tests `server/test/brief-service.test.ts`, `server/test/brief-writer.test.ts`.
- Tests (stub ports and a counting LLM): exactly one `completeStructured` call with `maxRetries: 0`, `temperature: 0`, the resolved model; invalid output → `invalid_output`, one call, store untouched; provider error → `provider_error`; timeout → `timeout`, `generating` stays true until the call settles or the grace ends, and a second generate meanwhile → `already_generating` with no call; a concurrent second generate → `already_generating`; resolve writer throws `config_error` → `missing_api_key`, no call; unknown pull → not found, no call; missing Intent, blast, issue, findings, and documents → brief still produced with the D8 missing list; log line fields per D11 on success and failure; read returns `out_of_date` per head and never calls the writer or fact readers; store `replace` false → not found.
- Depends on: T2, T3. Covers: AC-11 (assembly), AC-15 (no other trigger in the service), AC-16, AC-17 (unit), AC-18, AC-20, AC-21, AC-28 (assembly), AC-29 (server).
- Skills: `.claude/skills/onion-architecture/SKILL.md`, `.claude/skills/zod/SKILL.md`, `.claude/skills/security/SKILL.md`.
- Checks: `server`: `pnpm exec vitest run test/brief-service.test.ts test/brief-writer.test.ts`, `pnpm typecheck`; root: `node server/architecture/check.mjs`.

### T5. Storage and fact readers

- Owner: `server/src/modules/brief/infrastructure/`, plus one read added in the reviews module and one reader factory in the blast module.
- Files: new `brief/infrastructure/brief-store.ts` (D2; `findPull(workspaceId, prId)` workspace-scoped), new `brief/infrastructure/pull-facts.ts` (`loadPullRevision` → title, body, head, linked issue, changed files with role via `classifyFile` and ranges via T2), new `brief/infrastructure/issue-reader.ts` (`container.github()` then `getIssue(repo, n, AbortSignal.timeout(5_000))`; any error → unavailable), new `reviews/infrastructure/latest-review.ts` (`latestReviewFindings(db, workspaceId, prId)`: D12 selection; `null` without a review; file, start line, severity, title), `blast/composition.ts` (export `createBlastRadiusReader(container)` and use it in the blast plugin, behavior unchanged); tests `server/test/brief-store.it.test.ts`, `server/test/brief-facts.it.test.ts`.
- Documents are read in composition (T6) from `UsedByStore.usedBy(workspaceId, repoId)` keys and `createProjectContextReader(container.git, container.tokenizer)`; T5 provides the adapter function `readBriefDocuments` in `brief/infrastructure/documents.ts` that takes those two as arguments and maps statuses to D8.
- Tests (real Postgres): replace twice keeps one row; replace for a deleted pull returns false and writes nothing; a row with an old shape reads as null and calls `onInvalidRow`; foreign workspace pull is not found; latest review picks the newest `kind = 'review'` row; documents attached to an agent directly and through an enabled link to an enabled skill are listed once, a disabled link or disabled skill is not, `repo_id` compared without case; a document read without a local copy maps to `unavailable`.
- Depends on: T1, T2, T4 (ports). Covers: AC-11 (storage), AC-22 (lookup), AC-25, AC-28 (sources).
- Skills: `.claude/skills/drizzle-orm-patterns/SKILL.md`, `.claude/skills/postgresql-table-design/SKILL.md` (no schema change; confirm), `.claude/skills/onion-architecture/SKILL.md`. Rules: server INSIGHTS 2026-12-06 (lower-case `repo_id`, no Git work in a locked transaction), 2026-12-07 (`parseContextAttachments`), 2026-12-06 (`.git` check before Git calls; the project context reader already does it).
- Checks: `server`: `pnpm exec vitest run test/brief-store.it.test.ts test/brief-facts.it.test.ts` (Docker), `pnpm exec vitest run test/blast` (unit and route log tests unchanged), `pnpm typecheck`; root: `node server/architecture/check.mjs`.

### T6. Routes, composition, and module registration

- Owner: `server/src/modules/brief/http/routes.ts`, `brief/composition.ts`, `server/src/modules/index.ts`.
- Change: D10 routes with `PrBriefState` response schema and `IdParams`; composition wires the service with the T5 adapters, the Intent read (`readPullIntent(await new IntentStore(db).find(...))`), the blast reader, the documents adapter, `resolveFeatureModel(container, workspaceId, 'risk_brief')` then `container.llm(provider)`, `createBriefPromptBuilder(container.tokenizer)`, `app.log`; `preClose` bounded wait; register `brief` in the module registry.
- Tests: `server/test/brief.it.test.ts` with `buildApp`, real Postgres, seeded data plus a created PR, `MockSecretsProvider`, a stub GitHub, a stub repo-intel facade (`ContainerOverrides.repoIntel`, server INSIGHTS 2026-12-05), and a counting LLM (pattern in `server/test/onboarding-tour.it.test.ts`): POST stores and returns the brief with head, time, model, tokens, cost (null cost case too); GET after POST makes no model, GitHub, or Git call; `out_of_date` after the pull head changes; POST uses the `risk_brief` model from Settings and the default without one; a second concurrent POST gets 409 `already_generating` and one call; no API key → `missing_api_key`, no call; invalid output, provider error, timeout keep the stored brief; unknown and foreign PR → 404 for GET and POST, no call; GET, `GET /pulls/:id`, `POST /pulls/:id/review` (stubbed), and the seed never create a brief; the log line (spy on `app.log` or a capture stream; if `buildApp` gives no seam, assert the line in T4's unit test and note it); 429 on the 11th POST with `NODE_ENV=production` (server INSIGHTS 2026-12-08; rate limit is off in tests otherwise). Also a hermetic route test `server/test/brief-routes.test.ts` (bare Fastify with zod compilers, fake service) for the status and envelope mapping of each code.
- Depends on: T4, T5. Covers: AC-11, AC-12, AC-13, AC-15, AC-16, AC-17, AC-18, AC-19, AC-20, AC-21, AC-22, AC-25 (end to end), AC-28.
- Skills: `.claude/skills/fastify-best-practices/SKILL.md`, `.claude/skills/onion-architecture/SKILL.md`, `.claude/skills/security/SKILL.md`.
- Checks: `server`: `pnpm exec vitest run test/brief-routes.test.ts`, `pnpm exec vitest run test/brief.it.test.ts` (Docker), `pnpm exec vitest run test/routes-smoke.test.ts`, `pnpm typecheck`, `pnpm build`; root: `node server/architecture/check.mjs`, `node --test server/architecture/check.test.mjs`.

### T7. Seeded demo brief for PR #482

- Owner: `server/src/db/`.
- Files: new `server/src/db/seed-brief.ts` (D15), call from `seed.ts` after the PR #482 block with the PR id (existing or new); test `server/test/brief-seed.it.test.ts` (pattern: `server/test/onboarding-seed.it.test.ts`).
- Tests: after `seed`, `GET /pulls/:id/brief` for #482 returns a brief that parses as `PrBrief`, `out_of_date: false`, three risks or fewer with seeded paths, focus items on seeded finding lines, no model call; a second `seed` does not overwrite a brief written by a generation.
- Depends on: T1, T6. Covers: AC-50 (server half).
- Skills: `.claude/skills/drizzle-orm-patterns/SKILL.md`.
- Checks: `server`: `pnpm exec vitest run test/brief-seed.it.test.ts` (Docker), `pnpm typecheck`.

### T8. Client data layer and messages

- Owner: `client/src/lib/hooks/brief.ts` (new), `client/messages/en/brief.json`, `client/messages/en/prReview.json` (one key for the AC-44 notice).
- Change: `briefKey(prId)`; `usePullBrief(prId)` parses `PrBriefState` from `@devdigest/shared/contracts/brief`, polls every 2 s while `generating` is true; `useGeneratePullBrief(prId)` posts, puts the returned state in the cache on success, keeps the cached brief on error, exposes the `ApiError` code; export from `hooks/index.ts` if the barrel lists siblings. Messages: block title, empty text, Generate, refresh, retry, generating, Out of date, tokens and cost format, one message per error code (the `missing_api_key` text names Settings), missing-input names and reasons, Risk areas labels, severity text, `noRisks`, Review focus title "Review focus — read these first", count, empty text. Keep existing keys.
- Tests: `client/src/lib/hooks/brief.test.tsx`: GET parsed; POST success updates the cache without a refetch; POST error keeps the previous brief and exposes the code; polling stops when `generating` turns false (fake timers, client INSIGHTS 2026-12-05).
- Depends on: T1. Covers: AC-4, AC-6 (messages), AC-14 (hook).
- Skills: `.claude/skills/react-best-practices/SKILL.md`, `.claude/skills/react-testing-library/SKILL.md`, `.claude/skills/frontend-ui-architecture/SKILL.md`.
- Checks: `client`: `pnpm exec vitest run hooks/brief`, `pnpm typecheck`.

### T9. PR Brief block and banner on the Overview tab

- Owner: `client/src/app/repos/[repoId]/pulls/[number]/_components/PrBriefBlock/` (new), `OverviewTab/`, `VerdictBanner/`, `page.tsx`.
- Change: `PrBriefBlock` with states Empty, Generating (skeleton for summary, Risk areas, Review focus; buttons disabled), Failed (message by code, retry, Settings link for `missing_api_key`, previous brief still shown), Ready, Out of date; banner per D14 with the latest review from `usePrReviews` (D12), tokens as `8.2K→1.3K`, cost via the existing `CostValue` or the same format, tokens only when cost is null; missing inputs listed with reasons; all model text rendered as React text (no `dangerouslySetInnerHTML`, no Markdown renderer); long paths shortened in the middle with the full path in `title`. `OverviewTab` renders the block above the cards row and keeps the Intent and Blast cards in every state. `page.tsx` passes `prId`, the reviews, and the hooks. Double-click guard with a ref.
- Tests: `PrBriefBlock.test.tsx`, `OverviewTab.test.tsx` updates, `VerdictBanner.test.tsx` additions (null verdict, actions slot) with mocked `fetch`: each state; AC-8 and AC-9 banners; AC-10 both cost cases; a summary containing `<b>x</b>` and `**x**` renders literally; labels come from `brief.json` (render with the real messages); refresh calls POST once on a double click.
- Depends on: T8. Covers: AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-7, AC-8, AC-9, AC-10, AC-14, AC-29 (UI), AC-48.
- Skills: `.claude/skills/frontend-ui-architecture/SKILL.md`, `.claude/skills/react-best-practices/SKILL.md`, `.claude/skills/react-testing-library/SKILL.md`, `.claude/skills/security/SKILL.md`.
- Checks: `client`: `pnpm exec vitest run PrBriefBlock OverviewTab VerdictBanner`, `pnpm typecheck`.

### T10. Risk areas in the Intent card and the Review focus list

- Owner: `_components/RiskAreasList/` (new), `_components/ReviewFocusList/` (new), `OverviewTab/`.
- Change: with a stored brief, the Intent card shows `RiskAreasList` in place of the Intent risk chips, in every Intent state (Q5); without one, the chips stay as today. Each risk: title, severity icon with visually hidden text (reuse the `RISK_STYLE` idea from `OverviewTab`), file paths without lines, a keyboard-operable expand button showing the explanation; a path that is a changed file of the brief (`review_focus` is not the source; use the PR's `files` paths) is a button calling `onOpenFile(path)`; other paths are plain text; no risk → `noRisks`. `ReviewFocusList` in the PR Brief block: heading with the count, items in stored order as `file:line — reason`, each a button calling `onOpenFile(path, line)`; empty → the brief names no place to start. Skeletons in both while generating (AC-3).
- Tests: `RiskAreasList.test.tsx`, `ReviewFocusList.test.tsx`, `OverviewTab.test.tsx` additions.
- Depends on: T9. Covers: AC-36, AC-37, AC-38, AC-39 (callback), AC-40, AC-41, AC-42, AC-46, AC-48 (lists).
- Skills: `.claude/skills/react-best-practices/SKILL.md`, `.claude/skills/react-testing-library/SKILL.md`, `.claude/skills/frontend-ui-architecture/SKILL.md`.
- Checks: `client`: `pnpm exec vitest run RiskAreasList ReviewFocusList OverviewTab`, `pnpm typecheck`.

### T11. Files changed deep link and scroll to line

- Owner: `pulls/[number]/page.tsx`, `_components/DiffTab/`, `client/src/components/diff-viewer/` (`DiffViewer`, `FileCard`, `CodeLine`).
- Change: D13. `page.tsx`: `onOpenFile(path, line?)` sets `tab=diff`, `file`, and `line` in one `router.replace`, keeps other parameters; `setTab` from the header clears `file` and `line`; the parsed target (line only when a positive integer) goes to `DiffTab`. `DiffTab`: expand the group that holds the target file once per target, fall back to the original order when the Smart Diff is invalid. `DiffViewer` and `FileCard`: optional `target`; the target card opens, scrolls into view, and scrolls the row whose new-side number equals the line (a `data-new-line` attribute on `CodeLine`), else shows the `prReview` notice "Line N is not in the shown diff". Existing callers without `target` behave as before.
- Tests: `DiffTab.test.tsx` additions (collapsed docs group expanded for a target, invalid Smart Diff still scrolls, `scrollIntoView` stubbed in jsdom and asserted on the right element, file without patch shows the notice), a page-level or `OverviewTab` test that clicking a focus item calls `router.replace` with `tab=diff&file=…&line=…` (mocked `next/navigation`), and reading `file` and `line` from the URL on load.
- Depends on: T10. Covers: AC-39, AC-43 (unit part), AC-44, AC-45.
- Skills: `.claude/skills/next-best-practices/SKILL.md` (`useSearchParams`, `router.replace`), `.claude/skills/frontend-ui-architecture/SKILL.md`, `.claude/skills/react-best-practices/SKILL.md`, `.claude/skills/react-testing-library/SKILL.md`.
- Checks: `client`: `pnpm exec vitest run DiffTab diff-viewer OverviewTab`, `pnpm typecheck`, then `pnpm build` (sequentially, client INSIGHTS 2026-11-29).

### T12. Browser journey over the seeded brief

- Owner: `e2e/specs/13-pr-brief.flow.json` (new).
- Steps (locators by URL and text, as `05-pr-diff.flow.json`): open the app, open PR #482 (wait for the seeded title first, e2e INSIGHTS 2026-11-27), wait for "PR Brief" and the seeded summary text, the "Review focus — read these first" heading, and a seeded risk title; click the `src/config.ts:12` focus item; wait for URL `tab=diff` and `file=`; wait for `src/config.ts` and the "not in the shown diff" notice (seeded files have no patch); reload; wait for the same file and notice; go back to Overview and see the same summary (no Generate button, no model key in the stack).
- Depends on: T7, T11. Covers: AC-43, AC-50, AC-12 (browser view).
- Skills: none beyond `e2e/README.md` (flow format).
- Checks: root: `./scripts/e2e.sh` (check ports 3100 and 3101 first, e2e INSIGHTS 2026-12-07); `e2e`: `npm run typecheck`.

## 5. Execution

Chosen at Gate 2 (2026-12-08): **multi-agent**, implementer model Opus. The change spans the
shared contract, four server modules, the seed, the client data layer, three client
component areas, the shared diff viewer, and a browser flow, with 50 acceptance criteria
and a public contract change. Fresh implementers per task keep each context small and
make each RED → GREEN step reviewable.

### Multi-agent

For each task T1 to T12 in order, the main session launches a new `implementer` with:
the task section of this plan, the spec path, the listed skills, the acceptance criteria
it covers, the commits of the tasks it depends on, and the instruction to work test-first
per criterion (write the test, record RED, implement, record GREEN, run the task checks,
report the INSIGHTS candidates). The main session commits each task (one commit per task).
T8 can start right after T1 in parallel with T2 to T7 if the session runs two
implementers on disjoint files; otherwise keep the listed order.

After T12: the main session runs `scripts/verify.sh --integration` from the repository
root (Docker needed; exit 3 means a package needs installing), then `./scripts/e2e.sh`.
Then one `reviewer` pass (architecture boundaries including the cross-module reads of
D2, D8, T5, T6; every plan item and AC; security of the untrusted inputs, prompt, model
output, and routes). The user chooses the fixes. Then `doc-writer` (GLOSSARY PR Brief,
Review focus, Risk area; `server/README.md` API map; brief module README; `client/README.md`;
`e2e/README.md` and `TESTING.md` flow list; spec status), then `scripts/verify.sh` again.

### Single-agent

The main session runs T1 to T12 itself in the same order, test-first per criterion, one
commit per task, without `implementer`. Under `/sdd` it then runs `scripts/verify.sh --integration`,
`./scripts/e2e.sh`, `reviewer`, `doc-writer`, and `scripts/verify.sh` as above.

## 6. Verification

Prerequisites: Node.js 22+, pnpm 10+, Docker for the integration tests and the browser
flow, installed `node_modules` in `server/`, `client/`, `reviewer-core/`, and `e2e/`, the
`agent-browser` CLI for e2e, and `pnpm_config_verify_deps_before_run=false` in the
environment for every pnpm command. No provider key is needed anywhere: every model call
in tests is a stub.

| Criteria | Check | Directory | Expected |
| --- | --- | --- | --- |
| AC-49 | `pnpm exec vitest run test/contracts.test.ts`; `pnpm exec vitest run contracts` | `server`; `client` | pass |
| AC-13 rule, AC-24, AC-31 to AC-35 | `pnpm exec vitest run test/brief-domain.test.ts` | `server` | pass |
| AC-23, AC-24, AC-26, AC-27, AC-30, AC-47 | `pnpm exec vitest run test/brief-prompt.test.ts` | `server` | pass; counted total ≤ 8,000 |
| AC-16 to AC-18, AC-20, AC-21, AC-28, AC-29 | `pnpm exec vitest run test/brief-service.test.ts test/brief-writer.test.ts` | `server` | pass; one call per generation |
| AC-11, AC-22, AC-25, AC-28 | `pnpm exec vitest run test/brief-store.it.test.ts test/brief-facts.it.test.ts` | `server` | pass (Docker) |
| AC-11 to AC-13, AC-15 to AC-22, AC-25, AC-28 | `pnpm exec vitest run test/brief.it.test.ts test/brief-routes.test.ts` | `server` | pass (Docker for `.it`) |
| AC-50 server half | `pnpm exec vitest run test/brief-seed.it.test.ts` | `server` | pass (Docker) |
| AC-1 to AC-10, AC-14, AC-29, AC-36 to AC-42, AC-44 to AC-46, AC-48 | `pnpm exec vitest run brief PrBriefBlock OverviewTab VerdictBanner RiskAreasList ReviewFocusList DiffTab diff-viewer` | `client` | pass |
| AC-43, AC-50, AC-12 in the browser | `./scripts/e2e.sh` | repository root | 13/13 flows pass |
| Layers | `node server/architecture/check.mjs`; `node --test server/architecture/check.test.mjs` | repository root | no new violation |
| Types and build | `pnpm typecheck`, `pnpm build` (server, client, sequential); `npm run typecheck` (reviewer-core, e2e) | each package | pass |
| Everything selected by the diff | `scripts/verify.sh --integration` | repository root | exit 0 |

Homework evidence (`.scratch/pr-brief/homework.md`, P2): one model call per generation is
shown by the `pr brief generated` log line (D11) and the counting-LLM tests; the input
budget by `brief-prompt.test.ts`; no hunk body by the marker test; the model from
`risk_brief` by `brief.it.test.ts`; both `brief.ts` copies by T1.

## 7. Assumptions and questions for independent review

Assumptions (routine, from evidence; change them if the reviewer disagrees):

- A1. No migration: `pr_brief (pr_id uuid primary key, json jsonb not null)` exists in `0000_init.sql`; the foreign key with `on delete cascade` is declared in `schema/reviews.ts`. T5 confirms the constraint exists in the migrated database.
- A2. The generate request has no client-side timeout; it can wait up to about 90 s for the model plus up to 35 s for a document fetch at the PR head (`PR_HEAD_FETCH_TIMEOUT_MS`) plus 5 s for the issue.
- A3. Latest-review findings are given even when the stored diff is stale; with a stale diff no focus item survives anyway (D7).
- A4. The URL parameter names are `file` and `line`; the deep link uses `router.replace` like the other tab changes.
- A5. Error status codes per D10 are an implementation choice; the client keys its message on the error `code`, not the status.
- A6. `GET` while a timed-out call drains reports `generating: true`; the block shows the failure message, and its retry stays disabled until `generating` turns false.

Requirement questions, decided 2026-12-08 (defaults accepted by the user at Gate 2):

- Q1. No attached documents: the spec's input list has no name for it. Default: input `documents` with reason `none`.
- Q2. Which files may carry a Review focus item: AC-32 says any changed file, the large-PR edge case says only listed files. Default: only changed files listed to the model; risk refs accept any changed file (AC-31 as written).
- Q3. A degraded blast radius is given to the model and also named degraded. Default: in `used` and in `missing` with `degraded:<reason>`.
- Q4. Latest review after "Run all" (one review per agent). Default: the newest single review, as the Files changed tab already does.
- Q5. Brief Risk areas when Intent is not generated or unavailable. Default: shown in the Intent card in every Intent state.
- Q6. What the 8,000 tokens include. Default: the system and user message texts; not the provider's chat framing or the JSON schema of the response format.

Questions for independent review:

- Is exporting `createBlastRadiusReader` from `blast/composition.ts` and importing reviews and project-context readers in `brief/composition.ts` the right boundary, or should the blast module expose an application-level port?
- Is the binary search over character length with `countUpTo` probes fast enough for a 200 KB document at an 8,000-token budget (about 18 probes, each bounded by the budget)?
- Does extending `VerdictBanner` with a nullable verdict and an actions slot keep the Agent runs tab unchanged, or should the brief own a separate banner that reuses `VERDICT_META`?
