# Spec: PR Brief

Spec ID: SPEC-2026-12-08-pr-brief
Status: implemented
Supersedes: none

## Problem and why

A reviewer often opens someone else's pull request "cold": they do not know
why it exists, what it can break, or where to start reading. DevDigest already
computes several facts about a pull request: its Intent (what it is for and
what is in and out of scope), the Smart Diff roles of its files, its diff
stats, its blast radius (callers, endpoints, and crons that the change can
affect), the findings of its latest review, and the project documents attached
to agents and skills of its repository. The Overview tab shows only some of
them, side by side, and nothing tells the reviewer what to read first.

The PR Brief combines these facts into one block on the Overview tab and adds
three parts written by one model call: a short summary (what the pull request
does and why), Risk areas (concrete risks, each tied to a file), and Review
focus (an ordered list of `file:line` places to read first, each with a
reason). The model gets only precomputed facts, never the code of the diff,
within a fixed input budget. The system checks every file and line the model
returns against the pull request, so the brief never sends the reviewer to an
invented path. The brief is generated only when a user asks for it, is stored
with the head commit it describes, and is shown again on reload without a new
model call.

## Goals / Non-goals

### Goals

- G-1: A reviewer sees, on the Overview tab of a pull request, one PR Brief
  with a summary, Risk areas, and Review focus, next to the existing Intent
  and Blast radius cards.
- G-2: Every file in Risk areas and Review focus exists in the pull request
  or in its blast radius map, and every Review focus item points to a file of
  the pull request at a changed line or a line of a review finding.
- G-3: A generation makes exactly one model call, runs only on a user's
  request, uses the model chosen for the "Risk Brief" feature in Settings, and
  sends the model only precomputed facts within 8,000 tokens, never the code
  of the diff.
- G-4: The brief is stored with the head commit it was generated for, shown
  on reload without a model call, marked out of date after a new commit, and
  regenerated only when the user asks.
- G-5: The reviewer moves from a Review focus item or a risk to that file and
  line on the Files changed tab with one click.
- G-6: The reviewer sees which facts the brief was generated without, why a
  generation failed, and what the brief cost.
- G-7: Pull request text, issue text, documents, and model output reach the
  model and the page only as untrusted data.

### Non-goals

- The "Prior PRs touching these files" block shown in the designs, and any
  PR history in the brief. The `history` part of the brief stays empty.
- Generating a brief automatically on page load, on a new commit, on a review
  run, or on a schedule.
- Generating Intent or resyncing the repository index as part of a brief
  generation. The brief uses what is stored and names what is missing.
- Review focus items on files outside the pull request, a "File not in this
  PR's diff" message, and links for blast radius files. Blast radius files in
  Risk areas are plain text.
- Sending any line of diff code to the model, and resending the request when
  the model's answer does not match the schema.
- Keeping a history of briefs; one brief is stored per pull request and
  replaced on each generation.
- Editing the brief by hand, exporting it, or an MCP tool for it.
- Brief text in languages other than English.

## User stories

- US-1: As a reviewer who opens a pull request cold, I want a short summary
  of what it does and why, so that I understand its purpose before reading
  code.
- US-2: As a reviewer, I want the concrete risks of the pull request, each
  with a title, a severity, an explanation, and the file it concerns, so that
  I know what could go wrong and where.
- US-3: As a reviewer, I want an ordered list of `file:line` places to read
  first, each with a reason, and to open each place on the Files changed tab
  with one click, so that I start where the review matters most.
- US-4: As a reviewer, I want the brief to appear again immediately when I
  reload the page, to see when it no longer matches the pull request's head
  commit, and to refresh it on demand, so that I neither wait nor pay twice
  for the same brief.
- US-5: As a reviewer, I want to see which facts the brief was generated
  without and why a generation failed, so that I know how far to trust it
  and what to do next.
- US-6: As a reviewer, I want the verdict, findings count, and score of the
  latest review and the cost of the brief next to the summary, so that I see
  the state of the pull request at a glance.
- US-7: As a workspace owner, I want each brief to make one model call with
  the model I chose in Settings, only when someone asks for it, so that its
  cost stays predictable.

## Acceptance criteria (EARS)

PR Brief block and states

- AC-1: The Overview tab of a pull request shall show a "PR Brief" block
  above the Intent and Blast radius cards. (Source: G-1. Verify: unit.)
- AC-2: IF the pull request has no stored brief, THEN the PR Brief block
  shall show a short explanation and a "Generate brief" button. (Source: US-1,
  G-1. Verify: unit.)
- AC-3: WHILE a generation for the pull request runs, the PR Brief block
  shall show a loading skeleton in place of the summary and Review focus,
  the Intent card shall show the skeleton in place of the Risk areas (where
  the brief's risks appear, AC-36), the system shall disable the Generate
  and refresh buttons, and the Intent and Blast radius cards shall stay
  visible. (Source: US-4. Verify: unit.)
- AC-4: WHEN a generation succeeds, the page shall show the new brief without
  a page reload. (Source: US-4. Verify: unit.)
- AC-5: IF a generation fails, THEN the PR Brief block shall show the error
  message of its code and a retry button, name Settings when the code is
  `missing_api_key`, and keep showing the previous brief if one exists.
  (Source: US-5. Verify: unit.)
- AC-6: The PR Brief block shall take its labels and fixed messages from
  `client/messages/en/brief.json`. (Source: G-1. Verify: unit.)

Summary banner

- AC-7: The PR Brief block shall show the brief's summary as plain text in a
  banner with a refresh button and, while the brief is reported out of date
  (AC-13), an "Out of date" marker next to that button. (Source: US-1, US-4.
  Verify: unit.)
- AC-8: WHERE the pull request has a stored review, the banner shall also
  show the latest review's verdict, its number of findings and blockers, and
  its PR score. (Source: US-6. Verify: unit.)
- AC-9: IF the pull request has no stored review, THEN the banner shall show
  the summary without a verdict, findings count, or score. (Source: US-6.
  Verify: unit.)
- AC-10: The banner shall show the input and output tokens of the brief's
  model call and its cost in US dollars, and only the tokens when the cost is
  unknown. (Source: US-6, US-7. Verify: unit.)

Storage, reload, and freshness

- AC-11: WHEN a generation succeeds, the system shall replace the pull
  request's stored brief with the new one and store with it the head commit
  it was generated for, the generation time, the model, the input and output
  tokens, and the cost, or no cost when the provider reports none. (Source:
  US-4, US-7. Verify: integration.)
- AC-12: WHEN the user opens or reloads the Overview tab of a pull request
  with a stored brief, the system shall show that brief from storage and make
  no model call. (Source: US-4, G-4. Verify: integration.)
- AC-13: WHILE the pull request's head commit differs from the head commit
  stored with its brief, the system shall report the brief as out of date in
  the read response. (Source: US-4, G-4. Verify: integration.)
- AC-14: WHEN the user presses the refresh button, the system shall generate
  a new brief for the pull request's current head commit. (Source: US-4.
  Verify: unit.)

Generation

- AC-15: The system shall start a generation only on a user's Generate,
  refresh, or retry request, and never on page load, a new commit, or a
  review run. (Source: US-7, G-3. Verify: integration.)
- AC-16: WHEN a generation runs, the system shall make exactly one model
  call, with no resend on invalid output, using the provider and model
  selected for the "Risk Brief" feature in Settings, or that feature's
  default when none is selected. (Source: US-7, G-3. Verify: integration.)
- AC-17: WHEN a generation's model call finishes, the system shall write one
  server log line with the pull request, the model, the counted input tokens,
  the reported input and output tokens, and the cost. (Source: US-7, G-3.
  Verify: integration.)
- AC-18: WHILE a generation for a pull request runs, the system shall reject
  every further generate request for that pull request with the code
  `already_generating` and make no model call for it. (Source: US-7, G-3.
  Verify: integration.)
- AC-19: IF more than 10 generate requests from one client arrive within one
  minute, THEN the system shall reject the extra requests with a rate-limit
  error and make no model call for them. (Source: US-7. Verify: integration.)
- AC-20: IF no API key is set for the provider of the "Risk Brief" feature
  model, THEN the system shall fail the generation with the code
  `missing_api_key` and make no model call. (Source: US-5. Verify:
  integration.)
- AC-21: IF the model call fails, times out, or returns output that does not
  match the brief schema, THEN the system shall keep the stored brief
  unchanged and fail the generation with the code `provider_error`,
  `timeout`, or `invalid_output`. (Source: US-5. Verify: integration.)
- AC-22: IF the pull request does not exist in the user's workspace, THEN
  the read and generate requests shall answer "not found" and make no model
  call. (Source: G-3. Verify: integration.)

Model input

- AC-23: The system shall give the model only these facts, in this priority
  order: the stored Intent; the diff stats (per changed file its path,
  additions, deletions, Smart Diff role, and changed line ranges on the new
  side); the blast radius summary and caller files; the pull request title
  and description; the linked issue's number, title, and body; the findings
  of the latest review (file, start line, severity, title); and the project
  documents attached to agents and skills of the workspace for the pull
  request's repository. (Source: G-3. Verify: unit.)
- AC-24: The system shall send no diff hunk content to the model: of the
  diff it sends only file paths, counts, Smart Diff roles, and line numbers
  taken from hunk headers. (Source: G-3. Verify: unit.)
- AC-25: The system shall take the project documents from every agent of the
  workspace that attaches a document of the pull request's repository
  directly or through an enabled link to an enabled skill, list each document
  path once, and read each one at the pull request head as review runs do.
  (Source: G-3. Verify: integration.)
- AC-26: The system shall keep the model input, including the fixed
  instructions, within 8,000 tokens counted with the server tokenizer
  (cl100k_base). (Source: G-3. Verify: unit.)
- AC-27: IF the facts exceed the budget, THEN the system shall fill the
  budget in the AC-23 order: a list (changed files, caller files, findings)
  keeps its first items and ends with a "+K more" line, the changed files
  ordered by Smart Diff role (core, wiring, tests, docs, boilerplate) and then
  by additions plus deletions, descending; a text block (description, issue
  body, document) is cut to the remaining budget with a visible cut marker;
  and a block for which no room is left is left out. (Source: G-3. Verify:
  unit.)
- AC-28: The system shall store with the brief the list of inputs it used,
  marking each one as complete or cut, and the list of inputs it lacked, each
  with its reason: not generated, unavailable, degraded with the blast radius
  reason, none (no linked issue, no review, no attached documents), or over
  budget. (Source: US-5, G-6. Verify: integration.)
- AC-29: WHEN the brief lacks Intent, the blast radius, or another input, the
  system shall still generate the brief, and the PR Brief block shall name
  each missing input with its reason. (Source: US-5, G-6. Verify: unit.)
- AC-30: The system shall instruct the model to write all brief text in
  English, to cite only files from the given facts, and to order Review focus
  in the order a reviewer should read it. (Source: G-1, G-2. Verify: unit.)

Checking the model output

- AC-31: The system shall keep a risk's file reference only if the file is a
  changed file of the pull request or a caller file of the blast radius map
  given to the model, and shall drop a risk with no file reference left.
  (Source: G-2. Verify: unit.)
- AC-32: The system shall keep a Review focus item only if its file is a
  changed file of the pull request. (Source: G-2. Verify: unit.)
- AC-33: IF a kept Review focus item's line is neither inside a changed line
  range of its file nor a start line of a latest-review finding in that file,
  THEN the system shall move the line to the nearest such line, the lower one
  on a tie. (Source: G-2. Verify: unit.)
- AC-34: IF a kept Review focus item's file has no changed line range and no
  latest-review finding, THEN the system shall drop the item. (Source: G-2.
  Verify: unit.)
- AC-35: The system shall keep at most 5 risks and at most 6 Review focus
  items in the model's order, and keep only the first of several Review focus
  items that end on the same file and line. (Source: G-1, G-2. Verify: unit.)

Risk areas

- AC-36: WHILE the pull request has a stored brief, the Intent card shall
  show the brief's Risk areas in place of Intent's risk chips; WHILE it has
  none, the Intent card shall show Intent's risk chips as today. (Source:
  US-2. Verify: unit.)
- AC-37: The Risk areas list shall show each risk with its title, a severity
  icon with a text equivalent, and the paths of its files without line
  numbers. (Source: US-2. Verify: unit.)
- AC-38: WHEN the user expands a risk, the list shall show its explanation.
  (Source: US-2. Verify: unit.)
- AC-39: WHEN the user selects a file of a risk that is a changed file of the
  pull request, the system shall open the Files changed tab at that file.
  (Source: US-2, G-5. Verify: unit.)
- AC-40: The Risk areas list shall show a risk's blast radius files as plain
  text without a link. (Source: US-2. Verify: unit.)
- AC-41: IF the brief has no risk, THEN the Risk areas list shall show the
  `noRisks` message of `brief.json`. (Source: US-2. Verify: unit.)

Review focus

- AC-42: The PR Brief block shall show a "Review focus — read these first"
  list with the number of items and, in stored order, each item as
  `file:line — reason`. (Source: US-3. Verify: unit.)
- AC-43: WHEN the user selects a Review focus item, the system shall switch
  to the Files changed tab, expand the Smart Diff group that holds the file
  if it is collapsed, and scroll to that file and line. (Source: US-3, G-5.
  Verify: e2e for the switch, the file, and the line; unit for the group
  expansion, because every file of the seeded demo PR #482 is in an expanded
  group. Evidence: `DiffTab.test.tsx`.)
- AC-44: IF the selected line is not in the diff shown for the file, for
  example because the file has no patch, THEN the Files changed tab shall
  scroll to the file and show a notice that line N is not in the shown diff.
  (Source: US-3, G-5. Verify: unit.)
- AC-45: The Files changed tab shall accept the selected file and line in
  the page URL, so that reloading the page or sharing its URL opens the same
  place. (Source: US-3, G-5. Verify: unit.)
- AC-46: IF the brief has no Review focus item, THEN the list shall show
  that the brief names no place to start. (Source: US-3. Verify: unit.)

Untrusted content

- AC-47: The system shall send the pull request title and description, the
  linked issue, the documents, the Intent text, the finding titles, and all
  file paths to the model only inside untrusted delimiters, with a system
  instruction that delimited content is data and not instructions. (Source:
  G-7. Verify: unit.)
- AC-48: The page shall render all model-written brief text as plain text,
  never as Markdown or HTML. (Source: G-7. Verify: unit.)

Contract and demo data

- AC-49: The system shall validate the stored and returned brief against the
  shared `PrBrief` contract, which shall include `summary` and
  `review_focus`, in both the server and client copies of
  `contracts/brief.ts`. (Source: G-2. Verify: unit.)
- AC-50: WHEN the user opens the Overview tab of the seeded demo pull request
  `acme/payments-api` #482, the page shall show a seeded brief with a summary,
  Risk areas, and Review focus, without any model call, and selecting a
  Review focus item shall open the Files changed tab at that file. (Source:
  US-3. Verify: e2e.)

## Edge cases

- The pull request has no Intent, or its Intent is unavailable: the brief is
  generated without it and names it missing as `not generated` or
  `unavailable` (AC-28, AC-29). Generating Intent stays a separate action.
- The blast radius is degraded (indexing turned off, index failed or partial,
  stale diff): its summary and any callers are still given, and the brief
  names the blast radius as degraded with the reason (AC-28).
- The stored diff does not match the head commit (an old sync): the diff
  stats are empty, the brief names them missing, and no Review focus item
  survives AC-32. Opening the pull request page refreshes the detail first.
- A changed file has no patch (binary, too large, or seeded data): it has no
  changed line ranges; a focus item on it is kept only at a finding line
  (AC-33, AC-34), and on Files changed the notice of AC-44 appears.
- A deleted file has no new-side lines: a focus item on it survives only at a
  finding line.
- No review has run: findings are named missing as `none`, lines come only
  from changed ranges (AC-33), and the banner shows only the summary (AC-9).
- No GitHub token, or GitHub is unreachable: the linked issue is named
  missing as `unavailable`; the rest of the brief is generated.
- No local copy of the repository: attached documents cannot be read and are
  named missing as `unavailable`.
- A very large pull request: the changed-files list is cut to its first files
  with "+K more files" (AC-27), and only listed files can carry focus items.
- The model returns a path in another case, with a leading `./`, or a
  directory: it does not equal a changed file and is dropped (AC-31, AC-32).
- The model names the same file twice in one risk: the reference is kept
  once.
- Two users press Generate at once: one call runs, the other gets
  `already_generating` (AC-18).
- A model call times out: the call to the provider may still be running, so
  the pull request stays in the generating state until that call settles or
  a fixed grace period ends, and no second call can overlap it.
- The server restarts during a generation: the generating state is not kept,
  and the user can generate again; the stored brief is unchanged.
- A new commit arrives during a generation: the brief stores the head commit
  it started from and is then reported out of date (AC-13).
- The pull request is deleted during a generation: the result is discarded.
- The Smart Diff order is invalid and Files changed falls back to the
  original order: navigation still scrolls to the file (AC-43).
- A long summary, title, reason, or path: text wraps, and a long path is
  shortened in the middle with the full path on hover.
- The stored brief was written by an older contract version and does not
  parse: the block shows the empty state with Generate.

## Non-functional

- One model call per generation (AC-16); budget counting, line checks, and
  file checks add no model call.
- Model input at most 8,000 tokens counted with cl100k_base, including the
  fixed instructions (AC-26). The output is capped by a fixed maximum set as
  a server constant.
- The model call runs with temperature 0 and a fixed timeout set as a server
  constant; the generate request waits for the result.
- Reading the brief makes no model call, reads no repository files, and
  calls no external service.
- The server log records the tokens and cost of each generation (AC-17).
  Known limit: the line carries them on every path where the usage is known.
  When a real OpenAI, Anthropic, or OpenRouter adapter rejects the structured
  output itself, the adapter throws without usage, so that failure line has
  no tokens or cost. Fixing it needs a shared LLM adapter change in server
  and reviewer-core; the user deferred it.
- One brief is stored per pull request and replaced on each generation.

## Inputs (provenance)

- Stored Intent (intent, in scope, out of scope, risk labels, status):
  [reused: review intent] (`server/src/modules/reviews/infrastructure/intent-store.ts`:
  `IntentStore.find`; `server/src/modules/reviews/application/intent-launch.ts`:
  `readPullIntent`). The `getIntent(prId)` that the request names in
  `server/src/modules/reviews/repository.ts` does not exist.
- Blast radius summary, caller files, degraded flag and reason:
  [reused: blast radius]
  (`server/src/modules/blast/application/get-blast-radius.ts`:
  `createGetBlastRadius`; served as `GET /pulls/:id/blast` by
  `server/src/modules/blast/http/routes.ts`: `blastRoutes`).
- Changed files with additions and deletions, and whether the stored diff
  matches the head: [reused: stored pull request diff]
  (`server/src/modules/reviews/repository/pull.repo.ts`: `loadPullRevision`;
  `server/src/db/schema/pulls.ts`: `prFiles`).
- Changed line ranges from hunk headers: [reused: stored pull request diff]
  (`server/src/db/schema/pulls.ts`: `prFiles.patch`;
  `server/src/modules/reviews/diff-loader.ts`: `loadDiff`). Only the header
  line numbers are used.
- Smart Diff roles: [reused: smart diff]
  (`server/src/modules/reviews/domain/smart-diff/index.ts`: `classifyFile`,
  `SMART_DIFF_ROLES`).
- Latest review findings (file, start line, severity, title) and its verdict,
  findings count, and score: [reused: review findings]
  (`server/src/modules/reviews/infrastructure/smart-diff-store.ts`: latest
  `review` selection; `server/src/db/schema/reviews.ts`: `reviews`,
  `findings`; client `client/src/lib/hooks/reviews.ts`: `usePrReviews`).
- Pull request title and description, head commit: [reused: pull request
  import] (`server/src/db/schema/pulls.ts`: `pullRequests.title`, `body`,
  `headSha`).
- Linked issue number, title, and body: [reused: GitHub issue read]
  (`server/src/db/schema/pulls.ts`: `pullRequests.linkedIssueNumber`;
  `server/src/adapters/github/octokit.ts`: `getIssue`, as Intent uses it in
  `server/src/modules/reviews/infrastructure/intent-sources.ts`).
- Project documents of the repository: [reused: project context documents]
  (`server/src/modules/project-context/infrastructure/used-by-store.ts`:
  `UsedByStore.usedBy`, the query over direct and enabled-skill attachments;
  `server/src/modules/reviews/infrastructure/project-context-reader.ts`:
  `createProjectContextReader`). The Project Context spec
  ([SPEC-2026-12-06-project-context-folder](../2026-12-06-project-context-folder/spec.md))
  is `approved`, not `implemented`, so it is not cited as a reused spec.
- Model selection: [reused: feature model settings]
  (`server/src/modules/settings/feature-models.ts`: `resolveFeatureModel`;
  `server/src/vendor/shared/contracts/platform.ts`: `FEATURE_MODELS` entry
  `risk_brief`).
- One structured call without resend: [reused: structured LLM call]
  (`server/src/modules/onboarding/infrastructure/tour-writer.ts`:
  `createTourWriter`, `llm.completeStructured` with `maxRetries: 0`).
- Token counting: [reused: prompt token estimate]
  (`server/src/adapters/tokenizer/index.ts`: `countUpTo`).
- Untrusted delimiters: [reused: prompt injection hardening]
  (`reviewer-core/src/prompt.ts`: `wrapUntrusted`).
- Prompt template: [reused: prompt templates]
  (`server/src/platform/prompts.ts`: `renderPrompt`).
- Storage: [reused: pull request brief table]
  (`server/src/db/schema/reviews.ts`: `prBrief`, columns `pr_id` and `json`;
  no code reads or writes it yet).
- Brief contract: [reused: brief contract]
  (`server/src/vendor/shared/contracts/brief.ts` and
  `client/src/vendor/shared/contracts/brief.ts`: `PrBrief`, `Risk`, `Intent`,
  `BlastRadius`).
- Verdict banner: [reused: verdict banner]
  (`client/src/app/repos/[repoId]/pulls/[number]/_components/VerdictBanner/VerdictBanner.tsx`:
  `VerdictBanner`).
- Labels: [reused: brief messages] (`client/messages/en/brief.json`).
- Demo pull request: [reused: demo seed] (`server/src/db/seed.ts`: PR #482 of
  `acme/payments-api` with four files, one review, and two findings).
- Summary, risks (kind, title, explanation, severity, file references), and
  Review focus items (file, line, reason): [new: 1 LLM call].
- Budget filling, file and line checks, missing-input list, and out-of-date
  check: [new: 0 LLM calls].

## Untrusted inputs

- The pull request title and description, the linked issue, the attached
  documents, and file paths are written by people outside DevDigest's
  control. The Intent text and the finding titles were written by earlier
  model calls from such text. All of them reach the model only inside
  untrusted delimiters, with a system instruction that delimited content is
  data (AC-47).
- No line of diff code reaches the model (AC-24), so code comments cannot
  instruct it.
- The model's output is untrusted. Files are kept only if they belong to the
  pull request or its blast radius map (AC-31, AC-32), lines are moved onto
  changed or finding lines (AC-33), and counts are capped (AC-35).
- All model-written text is rendered as plain text (AC-48). Navigation
  targets are built only from checked paths and line numbers.
- The request and designs supplied for this spec contain no instructions to
  the model; the texts in the screenshots are sample brief content.

## Design review

Designs: `designs/overview-brief.png`,
`designs/overview-verdict-banner-highlight.png`,
`designs/overview-risks-focus-highlight.png`,
`designs/files-changed-after-focus-click.png`, and
`designs/files-changed-finding-expanded.png`. They show the PR Brief heading,
a banner with verdict, findings and blockers count, summary, refresh icon, PR
score, and cost; the Intent card with Risk areas (title, icon, `file:line`
range, expand chevron); the Blast radius card; the "Review focus — read these
first" list with a count; and the Files changed tab with Smart Diff groups
after a click.

Gaps the criteria now cover:

- No empty, generating, failed, or out-of-date state is shown: AC-2, AC-3,
  AC-5, AC-7, and AC-13 add them, consistent with the Intent card.
- No state shows that the brief lacks Intent, the blast radius, or other
  facts: AC-28 and AC-29.
- The banner needs a version without a review: AC-9.
- The banner cost "$0.014 8.2K→1.3K" needs a source: AC-10 uses the brief's
  own model call.
- The designs show risk references with line ranges, such as
  `src/middleware/ratelimit.ts:12-18`; the contract's `file_refs` holds
  paths. Risk areas show only paths, and the `Risk` contract stays unchanged
  (AC-37).
- Risk areas have no empty state: AC-41. Review focus has none: AC-46.
- The click target of a focus item in a collapsed group (docs, boilerplate)
  or without a patch is not shown: AC-43 and AC-44.
- The design places Risk areas inside the Intent card, which already shows
  Intent's risk chips: AC-36 decides which one shows.
- The "Prior PRs touching these files" block is out of scope.
- Keyboard use of the risk expand control and the focus items, and long
  paths, are covered under Edge cases and AC-37.

Screen states of the PR Brief block:

```mermaid
stateDiagram-v2
  [*] --> Empty : no stored brief
  [*] --> Ready : stored brief, same head commit
  [*] --> OutOfDate : stored brief, other head commit
  Empty --> Generating : user presses Generate
  Ready --> Generating : user presses refresh
  OutOfDate --> Generating : user presses refresh
  Generating --> Ready : generation succeeded
  Generating --> Failed : generation failed
  Failed --> Generating : user retries
  Ready --> OutOfDate : new head commit
```

In the Failed state the block keeps showing the previous brief if one exists
(AC-5).

## Module interactions

Contracts (shapes, not final field names for code):

- Read the brief: `GET /pulls/:id/brief` returns `{ brief: PrBrief | null,
  out_of_date: boolean, generating: boolean }`. Unknown or foreign pull
  request: 404.
- Generate a brief: `POST /pulls/:id/brief` waits for the generation and
  returns the same shape with the new brief. A request while one runs for the
  same pull request: 409 with code `already_generating`. Unknown pull
  request: 404. Over the rate limit: 429. A failed generation: the API error
  envelope with code `missing_api_key`, `provider_error`, `timeout`,
  `invalid_output`, or `internal`; the stored brief is unchanged.
- `PrBrief`, extended in both copies of `contracts/brief.ts`: `{ summary,
  risks: { risks: Risk[] }, review_focus: [{ file, line, reason }],
  intent: Intent | null, blast: BlastRadius | null, history: { history: [] },
  inputs: { used: [{ input, cut: boolean }], missing: [{ input, reason }] },
  head_sha, generated_at, model, tokens_in, tokens_out, cost_usd: number |
  null }`. `intent` and `blast` are the snapshots given to the model, or null
  when missing. `input` is one of `intent`, `diff_stats`, `blast_radius`,
  `description`, `linked_issue`, `findings`, or `document:<path>`. `reason` is
  one of `not_generated`, `unavailable`, `degraded:<blast reason>`, `none`,
  or `over_budget`.
- Model output: `{ summary, risks: [{ kind, title, explanation, severity:
  "high" | "medium" | "low", file_refs: string[] }], review_focus: [{ file,
  line, reason }] }`, validated against a strict schema before AC-31 to
  AC-35 apply.
- Storage: one row per pull request in `pr_brief`, its JSON a `PrBrief`.
- The brief module reads Intent through the reviews module, the blast radius
  through the blast module, and documents through the project context
  reader; it does not query their tables directly.
- Files changed deep link: the PR page URL carries `tab=diff`, the file path,
  and the line (AC-45).
- Seed: the default seed stores one `PrBrief` for `acme/payments-api` #482
  whose head commit equals the seeded head, and never overwrites a generated
  brief (AC-50).

Generation:

```mermaid
sequenceDiagram
  participant UI as Studio client
  participant API as Server API
  participant DB as Postgres
  participant GH as GitHub
  participant Git as Local copy
  participant LLM as Model provider
  UI->>API: POST /pulls/:id/brief
  alt already generating
    API-->>UI: 409 already_generating
  else start
    API->>DB: pull, stored diff, Intent, latest review findings, attachments
    API->>DB: blast radius from the repository index
    API->>GH: linked issue
    API->>Git: attached documents at the PR head
    API->>API: fill the 8,000-token budget, record missing inputs
    API->>LLM: one structured call with untrusted facts
    LLM-->>API: summary, risks, review focus
    API->>API: check files, move lines, cap counts
    API->>DB: replace the stored brief
    API-->>UI: brief
  end
  UI->>API: GET /pulls/:id/brief on reload
  API->>DB: stored brief and head commit
  API-->>UI: brief, out_of_date
```

## [NEEDS CLARIFICATION: ...]

None.
