# Browser test insights

Record verified lessons from browser tests. Describe the symptom, cause, and reusable takeaway, with a link to supporting evidence.

## What Works

## What Doesn't Work

- 2026-11-27 — The browser runner trusts the JSON shape and calls `every` on the results. A temporary run with an empty `steps` array exited 0 and reported `1/1 flows passed`. A stdout assertion mismatch reported FAIL without capturing a screenshot. Require nonempty flows at load time and capture diagnostics for assertion and command failures. Evidence in `e2e/run.ts` (`loadFlows`, `runFlow`).

- 2026-11-27 — The PR list URL can change before its query renders the seeded row. Flows 04 and 05 failed on the row click after a successful URL wait while the PR request was still pending. Waiting for the seeded title before clicking made the isolated `./scripts/e2e.sh` run pass 8/8. Evidence in `e2e/specs/04-pr-findings.flow.json` and `e2e/specs/05-pr-diff.flow.json`.

## Codebase Patterns

- 2026-12-06 — Flows that list project context documents need a local copy of the seeded repo, which a fresh stack lacks (the page shows "not cloned"). `e2e/fixtures/create-context-checkout.sh` builds a throwaway Git repository in a `mktemp` directory that `scripts/e2e.sh` exports as `DEVDIGEST_CLONE_DIR` before the API starts; the seed and `repos.clone_path` stay unchanged. Flows 10 and 11 went from 9/11 passing without it to 11/11 with it. The script ignores the caller's Git configuration (`GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=/dev/null`) and fixes author and date so the commit is the same everywhere. Evidence in `e2e/fixtures/create-context-checkout.sh`, `scripts/e2e.sh`, `.github/workflows/e2e-web.yml`.

- 2026-12-14 — The API reads provider keys from `~/.devdigest/secrets.json` (`config.secretsPath` uses `homedir()`) and falls back to `process.env`, so before this change the hermetic stack on a developer machine could call a paid model from any flow that starts a review, trial or eval run (flow 15 presses "Start run"). `scripts/e2e.sh` now starts the API with a temporary `HOME` (or `E2E_API_HOME`) and without `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` and `OPENROUTER_API_KEY`, and `scripts/e2e-key-guard.mjs` stops the run before the web server and the flows when `GET /settings/secrets-status` reports any of those keys. With the guard line removed and `E2E_API_HOME` holding a fake `secrets.json`, the status showed `"openrouter":true` and the flows started; with the guard the script printed "refusing to run the browser flows: provider keys visible to the e2e API: openrouter" and exited 1. Exported fake key variables did not reach the API. Evidence in `scripts/e2e.sh`, `scripts/e2e-key-guard.test.mjs`, `server/src/platform/config.ts`, `server/src/adapters/secrets/local.ts`.

## Tool & Library Notes

- 2026-12-07 — Reproducing a RED for a flow that depends on a merged UI task: `git checkout <task commit>^ -- client` (restore with `git checkout HEAD -- client`) before `./scripts/e2e.sh`. Flow 12 then passed the page-title and five section-title waits (the T9 shell) and failed on `wait --text src/middleware/ratelimit.ts` (T10 content), 11/12 flows; with the client restored it passed 12/12. Evidence in `e2e/specs/12-onboarding-tour.flow.json`.

- 2026-12-06 — `agent-browser is checked <css>` prints `true` or `false`, so assert it with `stdoutIncludes`. `find role button ... --name Context` also matches longer names such as "Project Context"; add `--exact` for short names. Evidence in `e2e/specs/11-context-tabs.flow.json`.

- 2026-12-08 — `agent-browser wait --text` matches the rendered text after CSS `text-transform`, so a `SectionLabel` or list heading styled uppercase never matches its source wording. `wait --text "PR Brief"` timed out while the screenshot showed "PR BRIEF" (12/13 flows). Wait on the accessible name with a CSS selector instead, e.g. `wait "section[aria-label='PR Brief']"` or `wait "ul[aria-label='…']"`; the run then passed 13/13. Evidence in `e2e/specs/13-pr-brief.flow.json`.

- 2026-12-14 — `assert.stdoutIncludes` is a substring check, so `get count ... ` with "8" or "1" also passes for 18, 28 or 10-19, and a period check that joins every `select` value passes when an agent UUID contains "30". Assert a count or value exactly with an `eval` step that prints `String(<expression> === <expected>)` and check it against "true"; `agent-browser eval` prints `"true"` or `"false"` (with quotes), and "false" never contains "true". Find a select by its label (`label.htmlFor` then `getElementById`) because React `useId` ids are not stable. Run against the real expressions in jsdom, the old checks passed for 18/28 cases, 10-12 rows and a period of 7 or 90 with a UUID containing "30", and the new ones printed `false`. Evidence in `e2e/specs/14-eval-cases.flow.json` and `e2e/specs/15-eval-dashboard.flow.json`.

## Recurring Errors & Fixes

- 2026-12-07 — `./scripts/e2e.sh` hung at "waiting for web :3100" with `EADDRINUSE` for :3100 and :3101 in its log, because an orphaned `next dev -p 3100` and API on :3101 from an earlier run of the same worktree were still listening (`lsof -nP -iTCP -sTCP:LISTEN | grep -E ":(3100|3101)"`). The script's readiness `curl` then talked to the stale server and never returned, and its cleanup trap would have killed whatever holds those ports. Check the ports first and run with the documented knobs `E2E_PG_PORT=5440 E2E_API_PORT=3201 E2E_WEB_PORT=3200 E2E_PG_CONTAINER=<other name>`; that run passed 12/12. Evidence in `scripts/e2e.sh` (`wait for web`, `cleanup`).

- 2026-12-14 — The API allows 120 requests per minute per client (`server/src/app.ts`, global `@fastify/rate-limit`), and flows 01-13 already send about 121 API requests within one minute. In one of three isolated runs, flow 14 got HTTP 429 for `/agents/:id/eval-cases` and `/eval-dashboard`; the Evals tab stayed in its error state ("Rate limit exceeded, retry in 4 seconds", query `retry: 1`), and the step `wait ul[aria-label='Eval cases']` failed (13/15). Flow 14 now starts with two `wait 31000` steps so the earlier window expires; both later runs with the pause had no 429 (one passed 15/15, the other failed only on two deliberately wrong expectations). A flow added after 13 that makes API calls right away needs the same pause, or an e2e-only higher limit. Evidence in `e2e/specs/14-eval-cases.flow.json` and the API log (`"statusCode": 429`, requests counted per minute from `incoming request` lines).
- 2026-12-19 — Flows 08 and 15 failed once on `main` (14/16) and passed on the rerun and on the PR runs with the same tree. Flow 08 clicked the sidebar "Skills" link right after `open {BASE}/`, while the root route was still redirecting to the active repo. Flow 15 looked up the heading "Security Reviewer" before the agent list loaded, and until then the agent dashboard's `<h1>` shows the agent id. Wait for `**/pulls` and `#482` before the first sidebar click, as flows 01 and 15 do, and wait for `h1[title='Security Reviewer']` before the heading lookup. The isolated run then passed 16/16. Evidence: `e2e/specs/08-skills.flow.json`, `e2e/specs/15-eval-dashboard.flow.json`, `client/src/app/evals/_components/AgentDashboard/DashboardHeader.tsx`.

## Session Notes

## Open Questions
