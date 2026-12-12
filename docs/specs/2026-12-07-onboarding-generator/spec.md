# Spec: Onboarding Generator

Spec ID: SPEC-2026-12-07-onboarding-generator
Status: implemented
Supersedes: none

## Problem and why

A developer who joins a team, or reviews pull requests in a repository they do
not know, starts by guessing: which parts the system has, which files the rest
of the code depends on, how to start it locally, where to begin reading, and
what small task to pick first. DevDigest already holds most of the answers in
its repository index (file ranks, the import graph, endpoint facts, the
repository map) and in its local copy of the repository, but shows none of
them to a newcomer.

The Onboarding Tour page turns these facts into a five-part tour of one
repository: Architecture overview, Critical paths, How to run locally, Guided
reading path, and First tasks. The tour must be trustworthy: every file,
command, and task it shows exists in the repository at one recorded commit.
The system, not the model, chooses the files and their order; the model only
writes prose, the diagram, the one-line reason for each listed file, and
proposes run commands that the system then checks against the repository
files. DevDigest reviews repositories in any language, so the command checks
rely on files most ecosystems share: the README, the Makefile, and the
docker-compose file, plus `package.json` scripts. The tour costs one model
call and is generated only when a user asks for it.

## Goals / Non-goals

### Goals

- G-1: A user sees, on one page per repository, a five-part tour:
  Architecture overview, Critical paths, How to run locally, Guided reading
  path, and First tasks.
- G-2: Every file, command, and task in the tour is grounded in the repository
  at the commit recorded with the tour. The index and the system choose and
  order files and tasks; the model never adds, drops, or reorders them, and a
  run command that the repository files neither contain nor declare is not
  shown.
- G-3: A generation makes exactly one model call, runs only on a user's
  request, and never runs twice at once for the same repository; the user
  sees what the last generation cost.
- G-4: The user sees why a tour cannot be generated, when a generation fails,
  and when a stored tour is out of date.
- G-5: Repository content reaches the model only as untrusted data, and model
  output reaches the page only through safe rendering.

### Non-goals

- Generating a tour automatically on clone, indexing, sync, page load, or a
  schedule.
- Exporting the tour as Markdown or any other file, or hosting a public or
  shared copy. "Share link" only copies the page URL.
- An in-app file viewer. Files open on GitHub.
- An MCP tool for the tour; a later spec may add a read-only one.
- Model-written first tasks, or first tasks from GitHub issues or labels.
- Run-command rules for the manifests of other ecosystems, such as
  `pyproject.toml`, `go.mod`, `Cargo.toml`, Gradle, or Maven files. Such
  repositories get their commands from the README, the Makefile, and the
  docker-compose file. A later spec may add these rules.
- Tour text in languages other than English.
- Editing the tour by hand, keeping a history of tours, or more than one tour
  per repository.
- Running any command shown in the tour.
- Fixing the endpoint extractor, which also records client API calls and test
  requests as endpoints (see `server/src/modules/repo-intel/INSIGHTS.md`,
  Open Questions).

## User stories

- US-1: As a developer new to a repository, I want a short architecture
  overview with a diagram, so that I know the main parts and how a request
  flows before I open any code.
- US-2: As a new developer, I want the files the rest of the code depends on
  most, each with a one-line reason, the number of files that import it, and
  a link, so that I know which code to reuse and treat with care.
- US-3: As a new developer, I want the commands that install and start the
  project, each one copyable, so that I can run it locally without guessing.
- US-4: As a new developer, I want an ordered list of files that starts at
  the entry point and follows the imports, each with a one-line reason, so
  that I read the code in the order a request flows through it.
- US-5: As a new developer, I want the TODO and FIXME comments of the code
  with their file and line, so that I can pick a small first task.
- US-6: As a team lead, I want to generate the tour on demand, regenerate it
  after the code changes, see when it is out of date and what it cost, and
  copy a link to it, so that I can hand it to a newcomer.
- US-7: As a user of a repository that is not ready, I want to see why the
  tour cannot be generated and what to do next, so that I am not left with an
  error or a blank page.

## Acceptance criteria (EARS)

Page and navigation

- AC-1: The system shall show an "Onboarding Tour" item in the sidebar
  Workspace group, between "Pull Requests" and "Project Context", that opens
  the Onboarding Tour page of the active repository at
  `/repos/:repoId/onboarding-tour`. (Source: US-6. Verify: e2e.)
- AC-2: WHILE the add-repository page (`/onboarding`) is open, the system
  shall not mark the "Onboarding Tour" sidebar item as active. (Source: US-6.
  Verify: unit.)
- AC-3: The Onboarding Tour page shall show the breadcrumb
  "<owner/name> › Onboarding Tour" and the title "Onboarding for <repository
  name>". (Source: US-6. Verify: unit.)
- AC-4: The page shall show the five sections in this order: Architecture
  overview, Critical paths, How to run locally, Guided reading path, First
  tasks, each as a card that the user can collapse and expand, all expanded
  when the page opens. (Source: G-1. Verify: unit.)
- AC-5: WHEN the user selects a section in the page's "On this page" list of
  the five sections, the page shall scroll to that section. (Source: G-1.
  Verify: unit.)

Availability

- AC-6: IF a generate request arrives while the repository has no local
  copy, has no repository index, its last indexing failed, its index is
  partial or degraded, or repository indexing is turned off on the server,
  THEN the system shall reject the request with the matching reason
  `not_cloned`, `not_indexed`, `index_failed`, `index_incomplete`, or
  `repo_intel_off` and make no model call. (Source: US-7, G-3. Verify:
  integration.)
- AC-7: WHILE the tour cannot be generated for one of the reasons in AC-6,
  the page shall show the reason in words, the next step (wait for cloning or
  indexing to finish, resync the repository after a failed, partial, or
  degraded index, or turn repository indexing on), and a disabled Generate or
  Regenerate button, and shall keep showing any stored tour. (Source: US-7,
  G-4. Verify: unit.)
- AC-8: IF the repository has no stored tour and the tour can be generated,
  THEN the page shall show an empty state that names the five sections and
  offers a Generate button. (Source: US-6. Verify: unit.)

Generation

- AC-9: The system shall start a generation only on a user's Generate or
  Regenerate request, and never on clone, indexing, sync, or page load.
  (Source: G-3. Verify: integration.)
- AC-10: WHEN a generation runs, the system shall build the tour from the
  repository at its indexed commit and make exactly one model call, with the
  model selected for the "Onboarding Tour" feature in Settings. (Source: G-2,
  G-3. Verify: integration.)
- AC-11: WHILE a generation for a repository runs, the system shall answer
  every further generate request for that repository with the running status
  and start no second model call. (Source: G-3. Verify: integration.)
  Clarification 2026-12-08: after a model timeout the repository stays
  `running` until the abandoned provider call settles, for at most 135 seconds
  (the 120-second model deadline plus a 15-second grace), so a retry cannot
  overlap that call. The OpenAI and Anthropic adapters pass the deadline to the
  SDK as `timeout` with `maxRetries: 0` and retry SDK connection errors, but
  not connection timeouts, when a `timeoutMs` is set. Known deferred risk: two
  5xx answers in a row near the deadline can still overlap one call, because
  the retry has no overall deadline.
- AC-12: IF more than 6 generate requests from one client arrive within one
  minute, THEN the system shall reject the extra requests with a rate-limit
  error and make no model call for them. (Source: G-3. Verify: integration.)
- AC-13: WHILE a generation runs, the page shall show that the tour is being
  generated, disable Regenerate, keep showing the previous tour if one
  exists, and show the new tour when the generation finishes, without a page
  reload. (Source: US-6. Verify: unit.)
- AC-14: WHEN a generation succeeds, the system shall replace the
  repository's stored tour with the new one and store with it the indexed
  commit, the number of indexed files, the generation time, the model used,
  the input and output tokens of the model call, and its cost, or no cost
  when the provider reports none. (Source: US-6, G-2, G-3. Verify:
  integration.)
- AC-15: IF the model call fails, times out, or returns output that does not
  match the tour schema, or the files cannot be read at the indexed commit,
  THEN the system shall keep the previous tour unchanged and report the
  generation as failed with an error code and message. (Source: US-6, G-4.
  Verify: integration.)
- AC-16: IF no API key is set for the provider of the "Onboarding Tour"
  feature model, THEN the system shall fail the generation with the code
  `missing_api_key` and make no model call. (Source: US-7. Verify:
  integration.)
- AC-17: WHILE the latest generation is reported as failed, the page shall
  show the error message and a retry button, name Settings when the code is
  `missing_api_key`, and keep showing the previous tour if one exists.
  (Source: US-7, G-4. Verify: unit.)

Header and sharing

- AC-18: The page shall show under the title "Generated from index of <N>
  files · last refreshed <time since the tour's generation>", where N is the
  number of indexed files stored with the tour. (Source: US-6. Verify:
  unit.)
- AC-19: WHILE the repository has an indexed commit that differs from the
  commit stored with the tour, the system shall report the tour as out of
  date. (Source: US-6, G-4. Verify: integration.)
- AC-20: WHILE the tour is reported out of date, the page shall show an "Out
  of date" marker next to Regenerate. (Source: US-6, G-4. Verify: unit.)
- AC-21: The page header shall show the input and output tokens of the
  stored tour's generation and its cost in US dollars. (Source: US-6, G-3.
  Verify: unit.)
- AC-22: IF the cost of the stored tour's generation is unknown, THEN the
  header shall show the tokens without a cost. (Source: US-6, G-3. Verify:
  unit.)
- AC-23: WHEN the user presses "Share link", the system shall copy the page
  URL to the clipboard and show "Link copied". (Source: US-6. Verify: unit.)
- AC-24: IF the clipboard cannot be written, THEN the page shall show the
  page URL in a selectable text field. (Source: US-6. Verify: unit.)

Architecture overview

- AC-25: The Architecture overview card shall show the model's Markdown
  summary of the repository's main parts and request flow and, when the model
  returns one, its Mermaid diagram. (Source: US-1. Verify: unit.)
- AC-26: The system shall give the model only facts from the repository at
  the tour commit: the repository map, the critical-path files, the
  reading-path files, the files with endpoint facts, and the run files named
  in AC-41. Clarification 2026-12-08: the endpoint-files block drops test
  files and holds at most the 50 highest-ranked files, at most 10 endpoints
  each, each endpoint cut to 200 characters. (Source: G-2. Verify:
  integration.)
- AC-27: IF the diagram cannot be rendered, THEN the page shall show the
  summary without the diagram and without an error message. (Source: US-1.
  Verify: unit.)
- AC-28: The page shall render model-written text as Markdown without raw
  HTML, scripts, or images, and with links only to http, https, mailto, or
  relative targets. (Source: G-5. Verify: unit.)

Critical paths and Guided reading path

- AC-29: The system shall fill Critical paths with the 5 indexed files of
  highest file rank, excluding test, configuration, declaration, migration,
  and fixture files and files whose name starts with `styles.` or
  `constants.`, in descending rank order, equal ranks ordered by path.
  Clarification 2026-12-08: the exclusion also covers every file under a
  folder named `migrations` or `fixtures` at any depth, and the onboarding
  test-file rule (a `.test.` or `.spec.` name, a `test`, `tests`,
  `__tests__`, `__mocks__`, or `__fixtures__` folder, or a top-level `e2e`
  folder). (Source: US-2, G-2. Verify: integration.)
- AC-30: The Critical paths card shall show for each file "imported by <N>
  files", where N is the number of indexed files that import it according to
  the import graph at the tour commit. (Source: US-2, G-2. Verify:
  integration.)
- AC-31: The system shall start the Guided reading path at the primary entry
  point: the indexed non-test file named `app`, `server`, `main`, or `index`
  (with any extension the indexer parses) that has the fewest folders in its
  path, ties broken by higher file rank. (Source: US-4, G-2. Verify:
  integration.)
- AC-32: IF no indexed non-test file matches the names in AC-31, THEN the
  system shall use as the primary entry point the indexed non-test file of
  highest rank that has endpoint facts. (Source: US-4, G-2. Verify:
  integration.)
- AC-33: IF no indexed non-test file matches the names in AC-31 and none has
  endpoint facts, THEN the system shall use as the primary entry point the
  indexed file of highest rank that AC-29 does not exclude, equal ranks
  ordered by path. (Source: US-4, G-2. Verify: integration.)
- AC-34: The system shall continue the Guided reading path breadth-first
  along the import graph from the primary entry point, taking the files that
  each listed file imports in descending rank order, listing each file once,
  up to 8 files. (Source: US-4, G-2. Verify: integration.)
- AC-35: IF fewer than 8 files are reachable from the primary entry point,
  THEN the system shall continue the walk from the next candidate of the rule
  that chose the primary entry point, in that rule's order, until the path
  has 8 files or no candidate is left. (Source: US-4, G-2. Verify:
  integration.)
- AC-36: The page shall show each critical-path and reading-path file with
  its path, the model's one-line reason, and an "Open" link to the file on
  GitHub at the tour commit, opened in a new tab; reading-path files are
  numbered. (Source: US-2, US-4. Verify: unit.)
- AC-37: IF the model returns a reason for a path that the system did not
  list, or returns the listed paths in another order, THEN the system shall
  discard that reason and keep the system's files and order. (Source: G-2.
  Verify: unit.)
- AC-38: IF the model returns no reason for a listed file, THEN the system
  shall show the file without a reason. (Source: G-2. Verify: unit.)
- AC-39: IF the index has no file that AC-29 allows, THEN the Critical paths
  card shall show that the index ranks no eligible file. (Source: US-2.
  Verify: unit.)
- AC-40: IF the index has no non-test file to start from under AC-31 to
  AC-33, THEN the Guided reading path card shall show that the index has no
  file to start from. (Source: US-4. Verify: unit.)

How to run locally

- AC-41: The system shall give the model, as the run files, these files at
  the tour commit in the repository root and in each folder one level below
  it: a README (a file whose name starts with `README`, in any case), the
  `scripts` of `package.json`, a docker-compose file (`docker-compose.yml`,
  `docker-compose.yaml`, `compose.yml`, or `compose.yaml`), a Makefile
  (`Makefile`, `makefile`, or `GNUmakefile`), and `.env.example`, at most 30
  files, root files first and then folders in path order. (Source: US-3.
  Verify: integration.)
- AC-42: The system shall keep a run step that the model returns, with its
  command and its folder (the root or a folder one level below it), only if
  the command, ignoring leading and trailing spaces, appears literally in a
  run file of that folder or runs a target that a run file of that folder
  declares under AC-43, and shall drop every other step. Clarification
  2026-12-08: a literal command counts only when it equals a whole command in
  a run file of its folder, that is, a whole trimmed line (including a line in
  a fenced code block), the full content of an inline code span (with a
  leading `$ ` removed), or a full `package.json` script value. A command
  written mid-sentence without backticks is dropped. The declared-target
  forms of AC-43 are unchanged. (Source: US-3, G-2. Verify: unit.)
- AC-43: The system shall accept these commands as running a declared target
  of a folder: `<pm> install`, `<pm> run <script>`, and, for pnpm, yarn, and
  bun, `<pm> <script>`, where `<script>` is a key of `scripts` in the
  folder's `package.json` and `<pm>` is the package manager of the lockfile
  in that folder or else the root (`pnpm-lock.yaml` for pnpm, `yarn.lock` for
  yarn, `bun.lock` or `bun.lockb` for bun, `package-lock.json` or no lockfile
  for npm); `make <target>` for a target that the folder's Makefile declares;
  `docker compose up -d` followed by zero or more services that the folder's
  docker-compose file declares; and `cp .env.example .env` when the folder
  has `.env.example`. (Source: US-3, G-2. Verify: unit.)
- AC-44: The How to run locally card shall show the kept steps numbered in
  the model's order, each with its folder when it is not the root, its
  command, the model's short note after the command when there is one, and a
  copy button that copies only the command text. (Source: US-3. Verify:
  unit.)
- AC-45: The How to run locally card shall show the line "Commands come from
  the repository files. Review them before you run them." above the
  commands. (Source: G-5. Verify: unit.)
- AC-46: IF no step is kept, THEN the How to run locally card shall show
  that no run command was found in the run files. (Source: US-3. Verify:
  unit.)

First tasks

- AC-47: The system shall fill First tasks, without a model call, with the
  lines that contain the upper-case word `TODO` or `FIXME` in the indexed
  non-test source files at the tour commit, each with its path, line number,
  marker, and the line text from the marker on. (Source: US-5, G-2. Verify:
  integration.)
- AC-48: The system shall list at most 10 first tasks, ordered by file rank
  descending and then by line number. (Source: US-5. Verify: integration.)
  Clarification 2026-12-08: the order is file rank descending, then path,
  then line number, so files of equal rank stay grouped by file.
- AC-49: The page shall show each first task's text as plain text cut to 200
  characters, with a link to its file and line on GitHub at the tour commit,
  opened in a new tab. Clarification 2026-12-08: the cut keeps at most 200
  code points including the ellipsis that marks it. (Source: US-5, G-5.
  Verify: unit.)
- AC-50: IF the scanned files contain no `TODO` or `FIXME` line, THEN the
  First tasks card shall show that none were found. (Source: US-5. Verify:
  unit.)

Untrusted content and language

- AC-51: The system shall send every piece of repository content to the
  model, including file paths, the run files, and the repository map, only
  inside untrusted delimiters, with a system instruction that the delimited
  content is data and not instructions. (Source: G-5. Verify: unit.)
- AC-52: The system shall instruct the model to write all tour text in
  English and shall send no unfilled template placeholder. (Source: G-1.
  Verify: unit.)

Demo data

- AC-53: WHEN the user opens the Onboarding Tour page of the seeded demo
  repository `acme/payments-api`, the page shall show a seeded tour with all
  five sections filled, without any model call. (Source: US-6. Verify:
  e2e.)

## Edge cases

- A monorepo has several entry points, such as `server/src/server.ts`,
  `reviewer-core/src/index.ts`, and `mcp/src/index.ts`: the one with the
  fewest folders starts the reading path, ties broken by rank, and the next
  ones continue it only if fewer than 8 files are reachable (AC-31, AC-35).
- Many folders hold an `index` file: only the primary entry point starts the
  walk, so the reading path is not a list of `index` files.
- A repository has no file named `app`, `server`, `main`, or `index`: the
  endpoint rule chooses the entry point, and endpoint facts can come from
  client files that call an API (see Non-goals); with no endpoint facts the
  highest-ranked eligible file starts the path (AC-32, AC-33).
- The seeded demo repository has no local copy and no index: its page shows
  the seeded tour, the `not_cloned` reason with a disabled Regenerate, and no
  "Out of date" marker (AC-7, AC-19, AC-53).
- A reindex finishes during a generation: the tour keeps the commit it
  started from and is reported out of date (AC-19).
- The indexed commit is missing from the local copy: the files cannot be read
  and the generation fails without changing the stored tour (AC-15).
- The server restarts during a generation: the repository does not stay in
  the running state, and the user can generate again.
- The repository is removed during a generation: the result is discarded.
- Repository indexing is turned off, or the index becomes partial or
  degraded, after a tour exists: the stored tour stays visible, and
  Regenerate is disabled with the reason (AC-7).
- The model returns a diagram with code fences or invalid Mermaid: the page
  shows the summary only (AC-27).
- The summary names a path that does not exist: it stays plain text, because
  only listed files get links.
- A run file is missing, empty, too large, a symbolic link, or not valid
  UTF-8: it is skipped, and the model gets the remaining files.
- A Python, Go, Rust, or JVM repository has no `package.json`: its commands
  come from the README, the Makefile, and the docker-compose file; a command
  such as `pip install -r requirements.txt` is kept only if it equals a whole
  command in a run file: a whole line, a full inline code span, or a full
  `package.json` script value. The same command written mid-sentence without
  backticks is dropped (AC-42, clarified 2026-12-08).
- A package in a folder one level down has its own `package.json` but no
  lockfile: the root lockfile decides the package manager, and npm applies
  when neither folder has one (AC-43).
- The model returns a command for a folder deeper than one level, or a
  command that only the root declares but labels with another folder: the
  step is dropped (AC-42).
- `.env.example` is absent: `cp .env.example .env` is dropped (AC-43).
- A `TODO` sits inside a string literal: it is still listed, a known false
  positive. A lower-case `todo` is not listed.
- A `TODO` line is very long: the text is cut to at most 200 code points,
  ellipsis included (AC-49).
- The provider reports no cost: the header shows tokens only (AC-22).
- The tour commit was removed from GitHub, for example by a force push: the
  "Open" link reaches a GitHub 404 page.
- A long path in a row is shortened in the middle, with the full path on
  hover.
- The user switches the active repository while on the page: the page shows
  the other repository's tour and state.
- The page is served over plain HTTP on a non-localhost address, where the
  browser blocks the clipboard: the URL field appears (AC-24).

## Non-functional

- One model call per generation (AC-10); First tasks, entry points, importer
  counts, and command checks add no model call.
- The model input is capped at a fixed token budget set as a server constant.
  Each run file is cut to a fixed size before counting, and counting stops
  once the budget is passed. Clarification 2026-12-08: a block that does not
  fit the remaining budget is left out and later blocks are still tried; the
  total never exceeds 24,000 tokens.
- The model call runs with temperature 0 and a fixed timeout set as a server
  constant.
- The TODO scan reads files through the commit tree, at most 2,000 files, at
  most 256 KiB per file, and at most 8 MiB in total; files over the per-file
  limit are skipped.
- Reading the tour page makes no model call and reads no repository files;
  it serves the stored tour and the index state.
- The server log records the tokens and cost of each generation.
- Each generation replaces the stored tour; the database keeps one tour per
  repository.

## Inputs (provenance)

- Indexed commit, number of indexed files, index status:
  [deterministic: repo-intel] (`server/src/modules/repo-intel/service.ts`:
  `RepoIntelService.getIndexState`; served today by
  `GET /repos/:id/index-state` in `server/src/modules/repo-intel/routes.ts`).
- Whether repository indexing is turned on: [reused: repo-intel setting]
  (`server/src/modules/repo-intel/service.ts`: `config.repoIntelEnabled`,
  checked in `getTopFilesByRank` and `getCriticalPaths`).
- Critical-path files: [deterministic: repo-intel]
  (`server/src/modules/repo-intel/service.ts`: `getTopFilesByRank`, with
  `isJunkPath` and `JUNK_PATH_PATTERNS` excluding test, config, declaration,
  and migration paths). The style and constants exclusion, and the fixture
  and root-level migration exclusion, are applied in the onboarding module
  (`server/src/modules/onboarding/domain/paths.ts`).
- File ranks, import edges, and importer counts: [deterministic: repo-intel]
  (`server/src/modules/repo-intel/repository.ts`: `getRankedPaths`,
  `getEdges`). Implemented as the facade reads `getRankedFiles` and
  `getImportEdges`; see Module interactions.
- Endpoint facts for the entry-point fallback: [deterministic: repo-intel]
  (`server/src/modules/repo-intel/repository.ts`: `getFileFacts`; table
  `server/src/db/schema/repo-intel.ts`: `fileFacts`). Implemented as the facade
  read `getEndpointFiles`.
- Repository map: [deterministic: repo-intel]
  (`server/src/modules/repo-intel/service.ts`: `getRepoMap`).
- Run files, lockfiles, and TODO lines at the tour commit:
  [reused: commit-pinned file reads] (`server/src/adapters/git/simple-git.ts`:
  `listFilesAt`, `readFilesAt`).
- Local copy check: [reused: checkout check]
  (`server/src/modules/conventions/application/conventions.ts`:
  `ConventionScanner.scan` returns `checkout_unavailable` without a clone
  path).
- Model selection: [reused: feature model settings]
  (`server/src/modules/settings/feature-models.ts`: `resolveFeatureModel`;
  `server/src/vendor/shared/contracts/platform.ts`: `FEATURE_MODELS` entry
  `onboarding`).
- Structured model call: [reused: structured LLM call]
  (`server/src/modules/conventions/infrastructure/generator.ts`:
  `llm.completeStructured`).
- Tokens and cost of the model call: [reused: model usage report]
  (`reviewer-core/src/llm/openrouter.ts`: the completion result's `tokensIn`,
  `tokensOut`, and `costUsd`, which is null when the cost is unknown; the
  intent feature already stores such usage, read in
  `server/src/modules/pulls/review-costs.ts` from `prIntentUsage`).
- Untrusted delimiters: [reused: prompt injection hardening]
  (`reviewer-core/src/prompt.ts`: `wrapUntrusted`, re-exported by
  `server/src/platform/prompt.ts`). The tour's own system instruction about
  delimited data comes from its prompt template (next item), because
  `INJECTION_GUARD` in `reviewer-core/src/prompt.ts` is not exported.
- Prompt template: [reused: prompt templates]
  (`server/src/platform/prompts.ts`: `renderPrompt`;
  `server/src/prompts/onboarding.system.md` exists but nothing loads it, and
  its sections differ from this spec).
- Token budget counting: [reused: prompt token estimate]
  (`server/src/adapters/tokenizer/index.ts`: `countUpTo`).
- Rate limit of a paid action: [reused: route rate limit]
  (`server/src/modules/conventions/http/routes.ts`: `rateLimit` of 6 per
  minute on the scan route).
- Demo repository for the seeded tour: [reused: demo seed]
  (`server/src/db/seed.ts`: the demo repository `acme/payments-api`).
- GitHub file links: [reused: GitHub blob links]
  (`client/src/lib/github-urls.ts`: `githubBlobUrl`).
- Markdown rendering: [reused: safe Markdown]
  (`client/src/vendor/ui/primitives/Markdown.tsx`: `Markdown`,
  `safeUrlTransform`).
- Diagram rendering: [reused: Mermaid renderer]
  (`client/src/components/mermaid-diagram/MermaidDiagram.tsx`:
  `MermaidDiagram`, strict security level, renders nothing for invalid
  input).
- Architecture summary, diagram, per-file reasons, run step proposals, and
  run step notes: [new: 1 LLM call].
- First tasks, entry points, reading-path order, importer counts, declared
  targets, and command checks: [new: 0 LLM calls].

## Untrusted inputs

- Everything read from the repository is controlled by its authors: file
  paths, the run files, script and target names, the repository map, and
  TODO comments. The model gets it only inside untrusted delimiters, with a
  system instruction that it is data (AC-51).
- The model's output is untrusted too. Files and their order come from the
  system (AC-37), steps are kept only when a run file contains or declares
  the command (AC-42, AC-43), Markdown is rendered without HTML or unsafe
  links (AC-28), and Mermaid runs at its strict security level (AC-27).
- A run command can be harmful even though the repository contains it, for
  example a README line that pipes a download into a shell. The tour shows
  commands and never runs them, and the card warns the user to review them
  (AC-45).
- Run step notes are model-written and are never copied with the command
  (AC-44).
- TODO text is shown as plain text, never as Markdown or HTML (AC-49).
- "Open" links are built only from the stored repository name, the tour
  commit, and a listed path, with the path URL-encoded.
- The designs supplied for this spec are two screenshots. Their texts, such
  as `cp .env.example .env # add OPENAI + STRIPE keys`, are sample tour
  content and contain no instructions to the model.

## Design review

Designs: `designs/onboarding-tour-top.webp` and
`designs/onboarding-tour-bottom.webp`. They show the page header with
Regenerate and Share link, the "On this page" list, and the cards for
Architecture overview (summary and diagram), Critical paths (path, reason,
Open), How to run locally (numbered commands with copy buttons), and Guided
reading path (numbered files with reasons).

Gaps the criteria now cover:

- The First tasks card is not shown; AC-47 to AC-50 define it.
- No empty, generating, failed, unavailable, or out-of-date state is shown;
  AC-7, AC-8, AC-13, AC-17, and AC-20 add them.
- Every card needs an empty state: AC-39, AC-40, AC-46, and AC-50.
- The diagram has no fallback; AC-27 shows the summary alone.
- "Share link" needs a defined action and a fallback; AC-23 and AC-24.
- The subtitle's numbers need a source; AC-18 uses the values stored with the
  tour, and AC-21 and AC-22 add the generation's tokens and cost.
- The commands in the design end with notes after `#`, such as
  `# http://localhost:3000`; AC-44 shows such a note after the command and
  leaves it out of the copied text.
- The design's reasons quote numbers, such as "used by 14 routes", that the
  model could get wrong; AC-30 adds a computed "imported by N files".
- The run commands carry no warning; AC-45 adds one.
- Long paths, keyboard use of the collapse and copy buttons, and switching
  the active repository are covered under Edge cases.

Screen states of the page:

```mermaid
stateDiagram-v2
  [*] --> Unavailable : repository not ready
  [*] --> Empty : no stored tour
  [*] --> Ready : stored tour
  Unavailable --> Empty : clone and full index ready
  Empty --> Generating : user presses Generate
  Ready --> Generating : user presses Regenerate
  OutOfDate --> Generating : user presses Regenerate
  Generating --> Ready : generation succeeded
  Generating --> Failed : generation failed
  Failed --> Generating : user retries
  Ready --> OutOfDate : index moved to a new commit
  Ready --> Unavailable : indexing off, failed, or incomplete
```

In the Generating, Failed, and Unavailable states the page keeps showing the
previous tour if one exists (AC-7, AC-13, AC-17).

## Module interactions

Contracts (shapes, not final field names for code):

- Read the tour: `GET /repos/:id/onboarding-tour` returns
  `{ availability: { can_generate, reason: null | "not_cloned" |
  "not_indexed" | "index_failed" | "index_incomplete" | "repo_intel_off" },
  generation: { status: "idle" | "running" | "failed", error: null | { code,
  message } }, out_of_date, tour: null | Tour }`. Unknown repository: 404.
- `Tour`: `{ commit_sha, files_indexed, generated_at, model, tokens_in,
  tokens_out, cost_usd: number | null, architecture: { summary_md, diagram:
  string | null }, critical_paths: [{ path, importers, reason: string | null
  }], run_steps: [{ folder, command, note: string | null, source_path }],
  reading_path: [{ path, reason: string | null }], first_tasks: [{ path,
  line, marker: "TODO" | "FIXME", text }] }`. `folder` is `""` for the root.
  It replaces the unused generic `Onboarding` contract in both copies of
  `contracts/knowledge.ts`.
- Start a generation: `POST /repos/:id/onboarding-tour/generate` returns 202
  with the `generation` status `running`, also when one is already running
  (AC-11); 409 with the availability reason (AC-6); 404 for an unknown
  repository; 429 over the rate limit (AC-12).
- Error codes in `generation.error.code`: `missing_api_key`,
  `provider_error`, `timeout`, `invalid_output`, `checkout_unavailable`,
  `internal`.
- The repo-intel facade gains reads for what the tour needs: the files a
  given file imports, the number of files that import a given file, file
  ranks, and the files with endpoint facts. Other modules keep using only the
  facade.
- Model output: `{ architecture_md, diagram | null, critical_path_reasons:
  [{ path, reason }], reading_path_reasons: [{ path, reason }], run_steps: [{
  folder, command, note | null }] }`, validated against a strict schema
  before the system applies AC-37, AC-38, AC-42, and AC-43.
- Storage: one tour per repository with the fields of `Tour`, replacing the
  unused `onboarding` table's free-form shape.
- Seed: the default seed stores one `Tour` for `acme/payments-api` (AC-53).

Generation:

```mermaid
sequenceDiagram
  participant UI as Studio client
  participant API as Server API
  participant Index as Repository index
  participant Git as Local copy
  participant LLM as Model provider
  participant DB as Postgres
  UI->>API: POST generate
  API->>Index: index state and setting
  alt not available
    API-->>UI: 409 with reason
  else already running
    API-->>UI: 202 running
  else start
    API-->>UI: 202 running
    API->>Index: ranked files, entry points, import edges, repository map
    API->>Git: run files, lockfiles, TODO lines at the indexed commit
    API->>LLM: one structured call with untrusted facts
    LLM-->>API: summary, diagram, reasons, run steps
    API->>API: keep listed files, drop unmatched run steps
    API->>DB: replace the stored tour with tokens and cost
  end
  loop while running
    UI->>API: GET tour
    API-->>UI: generation status and tour
  end
```

## [NEEDS CLARIFICATION: ...]

None.
