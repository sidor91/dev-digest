# Testing & CI strategy

DevDigest is five independent packages (no workspace), so testing is organised
as **one suite per package**, each with its own CI workflow, runner, and path
filter. A package's suite runs only when that package (or a package it depends
on at type-check time) changes.

Run the [Onion Architecture check](#onion-architecture) locally for changes
to either backend package. The boundaries of `mcp/` are checked by its own test.

## Philosophy — typological, not exhaustive

We do **not** chase line coverage. Each suite covers the *kinds* of things that
can break in that layer — one happy path plus the edge that actually matters per
workflow — and deliberately skips the rest. Concretely:

- **Test behaviour at the seams**, not implementation details. Routes, adapters,
  contracts, the review pipeline, the rendered component.
- **Mock the outside world.** LLMs, GitHub, and git are stubbed via
  `server/src/adapters/mocks.ts` so unit tests are hermetic and key-free.
- **One real integration per data-backed workflow**, against a real Postgres —
  not a mock DB — because the bugs there live in SQL, migrations, and wiring.
- **A few end-to-end browser flows** over the *main* user journeys, on seeded
  data, with no LLM in the loop.

If a test wouldn't catch a class of regression we care about, we don't write it.

## Suite map

| Suite | Package | Kind | Runner | Workflow | Docker? |
|-------|---------|------|--------|----------|---------|
| client | `client/` | component / unit (jsdom) | vitest | `client.yml` | no |
| server-unit | `server/` | unit (hermetic) | vitest | `server-unit.yml` | no |
| server-integration | `server/` | integration (real Postgres) | vitest | `server-integration.yml` | **yes** |
| reviewer-core | `reviewer-core/` | unit (engine) | vitest | `reviewer-core.yml` | no |
| e2e web | `e2e/` | browser e2e (deterministic) | agent-browser + `run.ts` | `e2e-web.yml` | yes (stack) |
| mcp | `mcp/` | unit, contract, protocol, stdio, architecture | vitest | `mcp.yml`, job `tests` | no |
| mcp API smoke | `mcp/` | built server against a real seeded API, **CI only** | vitest | `mcp.yml`, job `api-smoke` | yes (Postgres) |
| harness evals | `evals/` | skill, agent and workflow evals on a model, paid; not in `verify.sh`, CI or by hand | vitest | `evals.yml` | no |

## What each suite covers

**client** — components render and react to interaction (React Testing Library
+ jsdom). `fetch` is mocked; no API, DB, or browser. Covers the PR-review
surface (list, diff, findings, run controls) and the agent editor.

**server-unit** — the DB-free majority: adapters, prompt assembly, grounding,
repo-intel ranking & indexing, pricing, route smoke. The `typecheck` job also
runs on Windows, which doubles as the `@ast-grep/napi` prebuilt gate (install
fails there if the win32 prebuilt is missing).

**server-integration** — the `*.it.test.ts` files. Each starts a real Postgres
(pgvector) via testcontainers, builds the Fastify app, migrates + seeds, and
drives routes end-to-end: reviews + run lifecycle (incl. grounding), agents CRUD,
repo-intel symbol clamping, pulls comments, settings models. They self-skip when
Docker is unavailable.

**reviewer-core** — the pure engine: `toReview` selection, prompt construction,
and a `run` with a stubbed model → grounded findings. No DB / GitHub / FS.

**e2e web** — see `e2e/README.md`. Deterministic agent-browser flows over the
main journeys (boot → PR list → PR detail; agents; skills; Project Context;
Onboarding Tour, seeded tour only; PR Brief, seeded brief only; Evals tab and Eval Dashboard, with no model call) against
a real seeded stack. The Project Context flows read a throwaway local copy built by
`e2e/fixtures/create-context-checkout.sh` (see
[e2e/README.md](e2e/README.md#fixture-checkout-for-flows-10-and-11)). No `chat`, no model key.

**mcp** — the local MCP server, hermetic (loopback only). Use cases with stub
ports, the API client against a fake HTTP API, drift of the server's response
contracts, tool behavior through a real MCP client in both protocol eras, the
built command over stdio, and the package's
[architecture rules](mcp/test/architecture.test.ts). The drift test loads
contracts from `server/src/vendor/shared`, so `mcp.yml` also runs on changes in
`server/` and `reviewer-core/` sources.

**mcp API smoke** — the built server against a real API over a migrated and
seeded database with no provider key or GitHub token. See
[API smoke](mcp/README.md#api-smoke-ci-only). As of 2026-12-04 it has never run.

> **Do not run the API smoke locally.** `npm run test:api` in `mcp/` ends with a
> review run, which costs money if the API has a provider key. Its guard refuses
> to run outside GitHub Actions. Do not get around that refusal, for example by
> setting `GITHUB_ACTIONS` by hand.

**harness evals** — the evals of `.claude/` skills and agents in [`evals/`](evals/README.md),
run on OpenRouter with the `OPENROUTER_API_KEY` Actions secret. `evals/scripts/ci-detect.mjs`
maps the PR's changed files to suites. Each changed skill with evals runs on
`deepseek/deepseek-chat` and each changed agent with evals on `anthropic/claude-haiku-4.5`,
one agent at a time; a failure in either fails the PR's checks. These are not required status
checks, so a red eval does not stop a merge by itself. A change to any `AGENTS.md` or
`CLAUDE.md`, an agent, the workflow cases or the engine also runs the workflow tier, which only
reports. A changed skill or agent without evals is listed as SKIP. The engine's typecheck and
`src/` unit tests run on every such PR without a model or key. Without the secret, for example
on a fork PR, the model jobs are skipped. Each run spends OpenRouter credit, so `scripts/verify.sh` never runs these
suites; run one locally as described in [evals/README.md](evals/README.md#runners-claude-code-default-vs-openrouter).

## Running locally

```sh
# per package
cd client        && pnpm test           # + pnpm typecheck, pnpm format:check, pnpm lint
cd reviewer-core && npm test
cd mcp           && npm run typecheck && npm test   # builds first; the API smoke is skipped

# server — the unit/integration split (see note below)
cd server && pnpm exec vitest run --exclude '**/*.it.test.ts'   # unit, no Docker
cd server && pnpm exec vitest run .it.test                      # integration, needs Docker
cd server && pnpm test                                          # both

# browser e2e (needs the full stack + agent-browser CLI)
./scripts/dev.sh
npm i -g agent-browser && agent-browser install
cd e2e && npm install && npm test
```

## Local verify script

`scripts/verify.sh` runs the checks that CI would run for your change, so you
can find failures before pushing. Run it from the repository root. It needs
Node.js only; it installs nothing.

```sh
./scripts/verify.sh                  # changed files since the merge base with main
./scripts/verify.sh --base <ref>     # compare with another base
./scripts/verify.sh --integration    # also run the server integration tests (Docker)
./scripts/verify.sh --all            # every check, not only those of the changed packages
./scripts/verify.sh --verbose        # print full output instead of logging it
./scripts/verify.sh --timeout 300    # kill a check after 300 seconds
```

**What it selects.** The changed files are the staged, unstaged, and untracked
files plus the commits since the merge base with `--base` (default `main`).
`scripts/verify.mjs` maps them to checks the way the `paths:` filters of
`.github/workflows/*.yml` do, including dependent packages:

- `client/` runs the client format check (`pnpm format:check`), lint (`pnpm lint`), typecheck, and tests.
- `server/` runs the server typecheck and unit tests plus the
  [Onion Architecture check](#onion-architecture) and its test.
- `reviewer-core/` runs its typecheck and tests, and also the server checks,
  because `server-unit.yml` lists `reviewer-core/**` (the server compiles
  against `../reviewer-core/src`).
- `server/src/vendor/shared/` also runs the reviewer-core checks, as in
  `reviewer-core.yml`.
- `e2e/` runs its typecheck only; `mcp/` runs its typecheck and tests when
  `mcp/package.json` exists.
- `.claude/`, `.codex/`, `AGENTS.md`, and `CLAUDE.md` run the
  [agent configuration checks](#agent-configuration-checks); `.claude/hooks/`
  and `.claude/agents/*.md` also run the hook tests, and `scripts/` runs
  `scripts/*.test.mjs`.
- Changes under `<package>/specs/` (not `e2e/specs/`) and `.scratch/` select
  nothing, like the `!<package>/specs/**` filters.

**Output.** Each check's output goes to
`<os.tmpdir()>/devdigest-verify-<pid>/<check>.log`. A failed check prints a
short excerpt and the log path; the run ends with a Markdown table of
results. `--verbose` prints everything and writes no logs.

**Timeout.** A check that runs longer than the timeout is killed with
`SIGKILL` and reported as `FAIL (timed out after <n>s; log <path>)`. The
timeout is `--timeout <seconds>`, else the `VERIFY_TIMEOUT_SECONDS`
environment variable, else 900 seconds (15 minutes) per check.

**Exit codes.**

| Code | Meaning |
|------|---------|
| 0 | every check passed or was skipped |
| 1 | a check failed or timed out |
| 2 | the script could not start (bad option or timeout value, unknown `--base` ref, git error) |
| 3 | a needed package has no `node_modules` and no check failed; the table shows the install command (`SETUP`) |

**What it does not run.** Browser e2e (`e2e/` and `e2e-web.yml`) needs the full
stack and stays a separate step (see [Running locally](#running-locally)).
Server integration tests run only with `--integration`, because they need
Docker.

## Conventions

- **Integration tests end in `*.it.test.ts`.** The unit lane excludes that glob
  (`vitest run --exclude '**/*.it.test.ts'`); the integration lane selects only
  it (`vitest run .it.test`). A DB-backed test that imports `test/helpers/pg.ts`
  must use the `.it.test.ts` suffix.
- **`server/package.json` is a normal tracked file** (`git ls-files -v` prints
  `H`, not the skip-worktree flag `S`, in the main checkout and in worktrees), and
  it holds the `verify:l06` and `verify:evals` scripts. CI still invokes the unit
  and integration split with `pnpm exec vitest run …` rather than `test:unit` /
  `test:integration` scripts.
- **Hermetic by default.** Reach for `src/adapters/mocks.ts` (MockLLMProvider,
  MockGitClient) rather than real network/keys.
- **E2E specs are deterministic batch JSON** (`e2e/specs/*.flow.json`) using
  only `--url` / `--text` / `find` locators — never the AI `chat` command.
- **CI is path-filtered per package.** Cross-package source aliases are encoded
  in each workflow's `paths:` (e.g. `reviewer-core/**` triggers `server-unit`
  because the server type-checks against `../reviewer-core/src`). Feature
  specs in `client/specs/`, `server/specs/`, `reviewer-core/specs/`, and
  `mcp/specs/` are excluded with `!<package>/specs/**`, so a spec-only change
  runs no suite.
  `e2e/specs/` holds test flows and stays in the filter.
- **`server/clones/**` is runtime data** (git-ignored) and never collected by
  any suite.

## Eval pipeline checks

The product eval pipeline ([spec](docs/specs/2026-12-13-eval-pipeline/spec.md),
[ADR-0001](docs/adr/0001-mechanical-eval-scoring.md)) has a model-free check
command, `verify:l06` (`verify:evals` is an alias), run from `server/`:

```sh
cd server && pnpm verify:l06
```

It runs seven test files (see the `verify:l06` script in `server/package.json`):

| File | What it checks |
|------|----------------|
| `eval-scoring.test.ts` | The ADR-0001 match rule (same file, overlapping inclusive lines) and recall, precision, grounding pass rate and case passing computed from it. |
| `eval-dataset-version.test.ts` | The dataset version: the content fingerprint of a case set. |
| `eval-contracts.test.ts` | The server and client copies of the eval contracts are byte-identical, and the contract schemas accept and reject the documented shapes. |
| `eval-seed-cases.test.ts` | The content of the seeded Security Reviewer case set: at least 8 cases with a `must_find`, a `must_not_flag` and an "Expect no findings" case, unique names and seed keys, valid under the case rules, and no real provider key format in a seeded diff. |
| `eval-estimate.test.ts` | The cost-estimate rule: reviews (`cases × trials`) times the mean cost of a scored case-trial; "unavailable" and partial totals. |
| `eval-snapshot.test.ts` | The frozen snapshot: a run copies its cases, configuration and scoring rule version at its start and is scored only from those copies. |
| `eval-pipeline.it.test.ts` | A Docker smoke test: a fresh Postgres gets every migration and the default seed, then the case and run routes run through `buildApp` with a mock provider. It skips (is reported skipped) without Docker. |

It makes no model call and needs no key. The other eval tests of `server/`
(`eval-*.test.ts` unit, `eval-*.it.test.ts` integration) run in the ordinary
server lanes; the manual sensitivity check of the spec (manual step M1, run on 2026-12-14) is not
part of the command.

The `evals/` package has its own non-model test of the skill-case grounding gate,
`cd evals && pnpm exec vitest run src/dsl/case.test.ts` (a failed grounding
substring fails the case-trial and the judge is never called). See
[evals/README.md](evals/README.md#onion-architecture-skill-cases).

## Push test gate

[Push test gate](README.md#push-test-gate) tests need no dependencies and are part
of the hook tests (`node --test .claude/hooks/*.test.mjs`, see
[Agent configuration checks](#agent-configuration-checks)):
`.claude/hooks/push-test-gate.test.mjs` covers the command scanner
(compound commands, quoting, substitutions, wrappers such as `env`, `sudo`,
`timeout`, `nice`, `xargs`), the choice of the checkout, the refusal reasons
and the pre-push mode. `.githooks/pre-push` is checked through that file, for
example that a push from a worktree or subdirectory passes no `GIT_DIR`.

## Browser key guard

`scripts/e2e.sh` starts the hermetic API with a temporary `HOME` and without the
provider key variables, then runs `node scripts/e2e-key-guard.mjs <api-base-url>`.
The guard asks `GET /settings/secrets-status` and stops the run when OpenAI,
Anthropic or OpenRouter shows as configured, or the answer cannot be read.
Its test, `scripts/e2e-key-guard.test.mjs`, runs with
`node --test scripts/*.test.mjs` (no CI workflow). The runner `e2e/run.ts` repeats
the check before each flow marked `needsKeylessApi` (flow 15 presses Start run),
so running the flows directly against a stack with a key refuses that flow. See
[e2e/README.md](e2e/README.md#against-your-own-running-stack).

## Onion Architecture

Install dependencies in `server/` and `reviewer-core/` using their lockfiles.
Run these commands from the repository root.

```sh
node server/architecture/check.mjs
node --test server/architecture/check.test.mjs
```

The check reports the rule, importing file, and imported file. It also reports
unresolved imports and source files outside the recognized layers. See the
[skill](.claude/skills/onion-architecture/SKILL.md) for the layer boundaries.

The [baseline](server/architecture/known-violations.json) lists existing debt.
Run `node server/architecture/check.mjs --report` to see all current violations.
Remove entries as their violations are fixed. To detect added baseline entries,
pass `--base <full-commit-sha>` for a local commit that contains the baseline.

## Agent configuration checks

The `spec-creator` role runs a PreToolUse hook that limits its writes to
`docs/prd/`, `docs/specs/`, `docs/adr/`, and the existing `specs/` folders of
`client`, `server`, `reviewer-core`, and `mcp` (not `e2e/specs/`, which holds
executable browser flows). It accepts only absolute paths to
Markdown files, and blocks `..` segments, symlink escapes, hidden files, agent
instruction files such as `CLAUDE.md`, templates, folder READMEs, and settled
ADRs. Run its test from the repository root after changing the hook or the
role's frontmatter. It needs no dependencies, and no CI workflow runs it.

```sh
node --test .claude/hooks/spec-creator-write-guard.test.mjs
```

A structural test checks the project roles and the `/sdd` skill: the same
roles in `.claude/agents/` and `.codex/agents/`, each role's Claude and Codex
model in the role files and in the `.codex/agents/README.md` table, the
skill's user-only frontmatter and links, and that `test-writer` is not in the
default chain. For the `/sdd` workflow it also checks that the skill names
`reviewer` and `scripts/verify.sh` and that its stages do not run
`architecture-reviewer` or `plan-verifier`; that `implementation-planner`
has the tools `Read, Grep, Glob, Bash, Write, Edit` and wires both its write
guard and its Bash guard; that `spec-creator` and `implementation-planner`
set `experimental: cacheTtl: 1h`; and that `scripts/verify.sh` is
executable. Run it from the repository root after changing a role file,
the role docs, or the skill. It needs no dependencies, and no CI workflow
runs it.

```sh
node --test .claude/agent-config.test.mjs
```

The `implementation-planner` role has two PreToolUse hooks: a write guard and
a Bash guard. It writes `.scratch/<slug>/plan.md` itself, so `planner-write-guard.mjs` accepts
only that absolute path and blocks `..`, symlink escapes, and hidden segments
other than `.scratch`. `planner-bash-guard.mjs` allows only a strict allowlist of
read-only commands and options (`git` read subcommands, `ls`, `cat`, `head`,
`tail`, `wc`, `pwd`; a single command or a `|` pipeline), and its tests keep
each confirmed bypass as a regression case. Both load
`.claude/hooks/guard-common.mjs`, shared with the `spec-creator` guard, and
block when it is missing. Run all hook tests from the repository root:

```sh
node --test .claude/hooks/*.test.mjs
```

The tests of the scripts run the same way. `scripts/verify.test.mjs` covers
the file-to-check selection, option parsing, exit codes, failure excerpts,
the per-check timeout, and the changed-file collection (committed, staged,
unstaged, untracked, deleted, and renamed files in a temporary Git
repository) of `verify.mjs`. `scripts/sdd-usage.test.mjs` covers `sdd-usage.mjs`, which
sums the token usage of a Claude Code session by role for `/sdd` runs (Claude
Code transcripts only, not Codex). `scripts/sdd-preflight.test.mjs` covers
`sdd-preflight.mjs`, which checks before an `/sdd` run that the session
started in the checkout it works in, that the role hook scripts exist there,
and that the named packages and tools are installed (temporary Git
checkouts and transcripts). No CI workflow runs them.

```sh
node --test scripts/*.test.mjs
```
