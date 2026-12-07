# Browser test insights

Record verified lessons from browser tests. Describe the symptom, cause, and reusable takeaway, with a link to supporting evidence.

## What Works

## What Doesn't Work

- 2026-11-27 — The browser runner trusts the JSON shape and calls `every` on the results. A temporary run with an empty `steps` array exited 0 and reported `1/1 flows passed`. A stdout assertion mismatch reported FAIL without capturing a screenshot. Require nonempty flows at load time and capture diagnostics for assertion and command failures. Evidence in `e2e/run.ts` (`loadFlows`, `runFlow`).

- 2026-11-27 — The PR list URL can change before its query renders the seeded row. Flows 04 and 05 failed on the row click after a successful URL wait while the PR request was still pending. Waiting for the seeded title before clicking made the isolated `./scripts/e2e.sh` run pass 8/8. Evidence in `e2e/specs/04-pr-findings.flow.json` and `e2e/specs/05-pr-diff.flow.json`.

## Codebase Patterns

- 2026-12-06 — Flows that list project context documents need a local copy of the seeded repo, which a fresh stack lacks (the page shows "not cloned"). `e2e/fixtures/create-context-checkout.sh` builds a throwaway Git repository in a `mktemp` directory that `scripts/e2e.sh` exports as `DEVDIGEST_CLONE_DIR` before the API starts; the seed and `repos.clone_path` stay unchanged. Flows 10 and 11 went from 9/11 passing without it to 11/11 with it. The script ignores the caller's Git configuration (`GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=/dev/null`) and fixes author and date so the commit is the same everywhere. Evidence in `e2e/fixtures/create-context-checkout.sh`, `scripts/e2e.sh`, `.github/workflows/e2e-web.yml`.

## Tool & Library Notes

- 2026-12-06 — `agent-browser is checked <css>` prints `true` or `false`, so assert it with `stdoutIncludes`. `find role button ... --name Context` also matches longer names such as "Project Context"; add `--exact` for short names. Evidence in `e2e/specs/11-context-tabs.flow.json`.

## Recurring Errors & Fixes

## Session Notes

## Open Questions
