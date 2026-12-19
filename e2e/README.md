# `@devdigest/e2e` — browser end-to-end suite

Deterministic UI flows for the web app, driven by
[Vercel **agent-browser**](https://github.com/vercel-labs/agent-browser) — a
native (Rust + CDP) browser-automation CLI. **No Playwright, no LLM, no API key.**

agent-browser is a CLI, not a test framework, so this package adds a thin
convention: each flow is a JSON list of agent-browser commands, run in order
against one shared browser session by `run.ts`.

## How a flow works

A spec lives in `specs/NN-name.flow.json`:

```jsonc
{
  "name": "App boots and lands on the seeded repo's PR list",
  "steps": [
    { "cmd": ["open", "{BASE}/"],            "label": "load the app root" },
    { "cmd": ["wait", "--url", "/pulls"],    "label": "root redirects to PRs" },
    { "cmd": ["wait", "--text", "#482"],     "label": "seeded PR row visible" }
  ]
}
```

- `{BASE}` is replaced with `E2E_BASE_URL` (default `http://localhost:3000`).
- Each `cmd` is passed verbatim to `agent-browser`. A non-zero exit fails the
  step and the flow — so `wait --text` / `wait --url` **are** the assertions
  (they time out and exit non-zero if the condition never holds).
- Optional `"assert": { "stdoutIncludes": "…" }` adds a substring check on the
  command's stdout.
- A flow that can start a model call (flow 15 presses "Start run") sets
  `"needsKeylessApi": true` at the top level. Before it opens the page, the runner
  asks the API's `GET /settings/secrets-status` and fails that flow with the reason
  when a provider key is visible or the status cannot be read (see
  [No provider key](#no-provider-key-reaches-a-flow-that-can-start-a-model-call)).
- Locators are deterministic only (`--url`, `--text`, `find role|text|label`).
  We never use the AI `chat` command, so runs are stable and key-free.

Flows target **read-only seeded data** (the demo repo `acme/payments-api`, PR
#482, the seeded agents), so nothing triggers a model call.
Flows 14 and 15 are the exception to read-only: 14 edits the notes of one seeded
eval case and 15 starts an eval run that fails at once (no key), so run them
against a freshly seeded database, as the hermetic runner provides. Flow 15 is
marked `needsKeylessApi`, so the runner refuses it when the API has a key.

> **Precondition: a freshly-seeded DB.** Flow `02` follows the home redirect to
> the *first* repo, so it assumes the seeded demo repo is the only one. CI
> guarantees this — `e2e-web.yml` brings up an empty Postgres and seeds it.
> Your local dev DB usually has other imported repos, so running `npm test`
> straight against it makes flows 02/04/05 land on the wrong repo and fail.
> **Use the hermetic runner below** — it spins up its own isolated, freshly-seeded
> stack and leaves your dev DB untouched.
>
> ⚠️ **Never `docker compose down -v` to "reset" your dev DB** — `-v` deletes the
> `devdigest_pgdata` volume along with every real repo and review you've imported.

## Run locally

```sh
# 1. install the agent-browser CLI once (downloads Chrome for Testing)
npm i -g agent-browser && agent-browser install
```

### Hermetic (recommended)

```sh
# Boots an isolated, freshly-seeded stack on alternate ports
# (Postgres :5433, API :3101, web :3100), runs the flows, then tears it all
# down. Safe to run while your normal dev stack is up — it never touches your
# dev DB or the devdigest_pgdata volume.
./scripts/e2e.sh
# or: cd e2e && npm install && npm run e2e:hermetic
```

The isolated Postgres is ephemeral (no persistent volume), so it's empty every
run and the seeded demo repo `acme/payments-api` is the only one — which is
exactly what flows 02/04/05 need.

### Against your own running stack

Only safe if your dev DB contains *only* the seeded repo (see precondition
above). Otherwise prefer the hermetic runner.

```sh
./scripts/dev.sh          # Postgres + API :3001 + web :3000 (seeded)
cd e2e && npm install && npm test
```

Env knobs:

- Runner: `E2E_BASE_URL`, `AGENT_BROWSER_BIN` (default `agent-browser`),
  `E2E_STEP_TIMEOUT` (ms, default 60000), `E2E_API_URL` (the API the web app talks
  to, used by the key check below; default `NEXT_PUBLIC_API_BASE`, then
  `http://localhost:3001`).
- Hermetic stack (`scripts/e2e.sh`): `E2E_PG_PORT` (5433), `E2E_API_PORT` (3101),
  `E2E_WEB_PORT` (3100), `E2E_PG_CONTAINER` (`devdigest-e2e-postgres`),
  `E2E_PG_IMAGE` (`pgvector/pgvector:pg16`), `E2E_API_HOME` (an absolute path used
  as the API's `HOME` instead of a fresh temporary directory; it is not removed
  at the end, and a relative path stops the script).

### No provider key reaches a flow that can start a model call

**The hermetic API has no key.** `scripts/e2e.sh` starts it with a temporary
`HOME`, so `~/.devdigest/secrets.json` is hidden, and without `OPENAI_API_KEY`,
`ANTHROPIC_API_KEY` and `OPENROUTER_API_KEY`. A flow that starts a review, a trial
or an eval run therefore fails for lack of a key instead of calling a paid model
(flow 15 relies on this). Before the web server and the flows,
`node scripts/e2e-key-guard.mjs <api-base-url>` asks `GET /settings/secrets-status`
and stops the run (exit 1) when any of the three providers shows as configured or
the answer cannot be read; a GitHub token is not checked.

**The runner checks it too.** `run.ts` calls the same check (`guardFlow` in
`scripts/e2e-key-guard.mjs`) before every flow marked `"needsKeylessApi": true`,
against `E2E_API_URL`. If a provider key is visible or the status cannot be read,
that flow fails with `refused: ...` without opening the page, and the other flows
still run. This protects `npm test` run directly against your own stack, whose API
reads your keys: flow 15 is refused there, the read-only flows run. To run flow 15
against your own stack, start its API without a key (a temporary `HOME` and no key
variables, as `scripts/e2e.sh` does). Set `E2E_API_URL` when the API is not on
`http://localhost:3001`. CI starts an API without a key, so the check passes.
The tests are in `scripts/e2e-key-guard.test.mjs`.

Failure screenshots are written to `e2e/test-results/` (git-ignored; uploaded as
a CI artifact by `.github/workflows/e2e-web.yml`).

## Coverage (typological, not exhaustive)

| Spec | Flow |
|------|------|
| `01-app-boot` | root → redirect to first repo's PR list → seeded PR #482 |
| `02-repo-pulls-detail` | PR list → open PR #482 → review detail route |
| `03-agents` | agents list renders the seeded reviewer agents |
| `04-pr-findings` | PR #482 → Agent runs tab → seeded run verdict + findings; expand → FindingCard |
| `05-pr-diff` | PR #482 → Files changed tab → seeded file renders in the diff viewer |
| `06-onboarding` | `/onboarding` → add-repository form renders (no submit) |
| `07-settings` | `/settings/api-keys` + `/settings/models` → section titles render |
| `08-skills` | seeded skill from the catalog: instructions, history, stats, agent link (read-only) |
| `09-skill-import-layout` | skill import form keeps a long Markdown line inside the form; cancels without saving |
| `10-project-context` | sidebar → Project Context → default pattern, three fixture documents, "Indexed: 3 files"; never presses Refresh |
| `11-context-tabs` | agent and skill Context tabs list the same three documents, none attached; never presses Save |
| `12-onboarding-tour` | sidebar → Onboarding Tour → seeded tour: five sections, seeded content, run-command warning, `not_cloned` reason; never presses Generate (no model call) |
| `13-pr-brief` | PR #482 Overview → seeded PR Brief (summary, a Risk area, Review focus) → select the `src/config.ts:12` item → Files changed with file and line in the URL and the "not in the shown diff" notice; reload keeps the place; back to Overview shows the same brief; never presses Generate or Refresh (no model call) |
| `14-eval-cases` | After a 62-second pause (flows 01-13 use up the API's 120 requests per minute) → Security Reviewer's Evals tab: the 8 seeded cases (found by name; they share `created_at`, so their order is not stable), empty metrics and history, "New eval case", "Run evals" with its trial selector, "View full dashboard" → open the case "Hard-coded payment API key": stored diff, PR meta, first expectation, "Expect no findings" off, notes → edit the notes, save, reopen and reload to see the stored edit; never presses "Run evals" (no model call) |
| `15-eval-dashboard` | Sidebar "Eval Dashboard" → only the Security Reviewer, "No runs yet", empty recent runs → its dashboard (agent picker, 30-day period, empty metrics, trend and history) → "Run eval" with one trial: with no provider key the run ends failed, and the dashboard banner, the history row and the Eval Dashboard's recent runs show "OPENROUTER_API_KEY is not configured"; runs after flow 14, which expects no run yet |
| `16-multi-agent-configure` | After a 62-second pause → sidebar "Multi-Agent Review" opens `/multi-agent-review` and is marked active (the Eval Dashboard item is not) → Configure run headings "Run a Multi-Agent Review", "Pull request" and "Agents to run" → with no pull request picked: "Pick a pull request first", no agent cards, and the single "Run multi-agent review (N)" button disabled; never picks a pull request or presses the run button (no model call) |

### Fixture checkout for flows 10 and 11

The Project Context flows list documents from the seeded repo's local copy, which
a fresh stack does not have. `e2e/fixtures/create-context-checkout.sh <clone-dir>`
builds a throwaway Git repository for `acme/payments-api` with three documents
(`docs/architecture.md`, `specs/public-api.md`, `INSIGHTS.md`) in one commit and
no remote. It refuses a relative path or a non-empty directory. `scripts/e2e.sh`
creates it in a `mktemp` directory, exports it as `DEVDIGEST_CLONE_DIR` before the
API starts, and removes it on exit. `.github/workflows/e2e-web.yml` builds it
under `$RUNNER_TEMP` and does not remove it, because the runner is discarded after
the job. The seed and `repos.clone_path` are unchanged. Against your
own running stack, set `DEVDIGEST_CLONE_DIR` to such a directory before starting
the API, or flows 10 and 11 report "not cloned".
