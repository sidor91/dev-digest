# Testing & CI strategy

DevDigest is four independent packages (no workspace), so testing is organised
as **one suite per package**, each with its own CI workflow, runner, and path
filter. A package's suite runs only when that package (or a package it depends
on at type-check time) changes.

Run the [Onion Architecture check](#onion-architecture) locally for changes
to either backend package.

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
main journeys (boot → PR list → PR detail; agents) against a real seeded stack.
No `chat`, no model key.

## Running locally

```sh
# per package
cd client        && pnpm test           # + pnpm typecheck
cd reviewer-core && npm test

# server — the unit/integration split (see note below)
cd server && pnpm exec vitest run --exclude '**/*.it.test.ts'   # unit, no Docker
cd server && pnpm exec vitest run .it.test                      # integration, needs Docker
cd server && pnpm test                                          # both

# browser e2e (needs the full stack + agent-browser CLI)
./scripts/dev.sh
npm i -g agent-browser && agent-browser install
cd e2e && npm install && npm test
```

## Conventions

- **Integration tests end in `*.it.test.ts`.** The unit lane excludes that glob
  (`vitest run --exclude '**/*.it.test.ts'`); the integration lane selects only
  it (`vitest run .it.test`). A DB-backed test that imports `test/helpers/pg.ts`
  must use the `.it.test.ts` suffix.
- **`server/package.json` is `skip-worktree`** (a local variant diverges from the
  committed file). CI therefore invokes the split with
  `pnpm exec vitest run …` rather than relying on committed `test:unit` /
  `test:integration` scripts.
- **Hermetic by default.** Reach for `src/adapters/mocks.ts` (MockLLMProvider,
  MockGitClient) rather than real network/keys.
- **E2E specs are deterministic batch JSON** (`e2e/specs/*.flow.json`) using
  only `--url` / `--text` / `find` locators — never the AI `chat` command.
- **CI is path-filtered per package.** Cross-package source aliases are encoded
  in each workflow's `paths:` (e.g. `reviewer-core/**` triggers `server-unit`
  because the server type-checks against `../reviewer-core/src`). Feature
  specs in `client/specs/`, `server/specs/`, and `reviewer-core/specs/` are
  excluded with `!<package>/specs/**`, so a spec-only change runs no suite.
  `e2e/specs/` holds test flows and stays in the filter.
- **`server/clones/**` is runtime data** (git-ignored) and never collected by
  any suite.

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
default chain. Run it from the repository root after changing a role file,
the role docs, or the skill. It needs no dependencies, and no CI workflow
runs it.

```sh
node --test .claude/agent-config.test.mjs
```
