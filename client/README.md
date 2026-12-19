# `@devdigest/web` — the studio (Next.js 15)

The DevDigest UI: import repos, browse pull requests, run and read AI reviews,
and author agents. App Router + React Server/Client components, data via
**TanStack Query** hooks over the Fastify API. (This is the starter surface;
later milestones add the Skills, Memory, Eval, Brief, multi-agent, and
dashboard screens; the CI Runs page and the agent CI tab have landed. The Blast Radius card and the PR Brief block on the PR Overview tab have landed.)

- **Stack:** Next.js 15 (App Router), React 19, TanStack Query, `next-intl`
  (messages in `messages/<locale>/*.json`), `recharts`, `mermaid`,
  `react-markdown`. UI primitives are vendored under `src/vendor/ui`
  (`@devdigest/ui`) and shared Zod contracts under `src/vendor/shared`
  (`@devdigest/shared`).
- **API base:** `NEXT_PUBLIC_API_BASE` (default `http://localhost:3001`), used by
  `src/lib/api.ts`. Every data hook lives in `src/lib/hooks/*`.
- **Run:** `pnpm dev` (`:3000`). **Test:** `pnpm test` (vitest + jsdom, fetch
  mocked — no API needed). **Typecheck:** `pnpm typecheck`.

## UI route map

Routes (`src/app/**/page.tsx`) and the API surface each leans on (via
`src/lib/hooks/*` → `src/lib/api.ts`):

```mermaid
flowchart TD
  ROOT["/"] -->|"useRepos → GET /repos"| PULLS["/repos/:repoId/pulls<br/>PR list"]
  ONB["/onboarding<br/>add repo"] -->|"POST /repos"| API[("Fastify API")]
  PULLS --> PR["/pulls/:number<br/>review detail<br/>(overview · diff · findings)"]

  PULLS -.->|"sidebar"| CTX["/repos/:repoId/context<br/>Project Context"]
  PULLS -.->|"sidebar"| TOUR["/repos/:repoId/onboarding-tour<br/>Onboarding Tour"]
  AGENTS["/agents"] --> AGENT["/agents/:id<br/>editor (config · Context tab)"]
  SKILLS["/skills"] --> SKILL["skill editor<br/>(Context tab)"]
  CIRUNS["/ci-runs<br/>CI Runs"]
  SETTINGS["/settings/:section<br/>API keys · models"]
  MAR["/multi-agent-review<br/>Configure run"] --> MARRES["/multi-agent-review/:id<br/>results"]
  PR -->|"agent picker"| MARRES

  PULLS -->|"GET /repos/:id/pulls · /repos/:id/index-state"| API
  PR -->|"GET /pulls/:id · /reviews · /pulls/:id/comments<br/>POST /pulls/:id/review · /findings/:id/(accept|dismiss)"| API
  AGENTS -->|"/agents · /agents/:id"| API
  CTX -->|"GET /repos/:id/context · POST …/refresh · GET …/document"| API
  TOUR -->|"GET /repos/:id/onboarding-tour · POST …/generate"| API
  AGENT -->|"GET|PUT /agents/:id/context"| API
  AGENT -->|"?tab=evals"| EVALTAB["/agents/:id?tab=evals<br/>Evals tab"]
  EVALTAB --> CASE["/agents/:id/evals/new · /agents/:id/evals/:caseId<br/>case editor"]
  PR -->|"Turn into eval case"| CASE
  EVALS["/evals<br/>Eval Dashboard"] --> EVALAGENT["/evals/:agentId<br/>agent dashboard"]
  EVALTAB -->|"View full dashboard"| EVALAGENT
  EVALTAB -->|"/agents/:id/eval-cases · /eval-runs · /eval-runs/estimate"| API
  CASE -->|"/eval-cases · …/trial · /findings/:id/eval-case-draft"| API
  EVALS -->|"/eval-dashboard · POST /eval-runs/all"| API
  EVALAGENT -->|"/agents/:id/eval-dashboard · /eval-runs/compare · POST …/promote"| API
  SKILL -->|"GET|PUT /skills/:id/context"| API
  MAR -->|"GET /agents · POST /pulls/:id/multi-agent-run"| API
  MARRES -->|"GET /multi-agent-runs/:id · POST /runs/:id/cancel · /findings/:id/(accept|dismiss)"| API
  AGENT -->|"GET /agents/:id/ci · POST …/ci/(preview|export|collect)"| API
  CIRUNS -->|"GET /ci/runs · POST /ci/runs/collect"| API
  SETTINGS -->|"/settings · /providers"| API
```

**Project Context** (`/repos/[repoId]/context`, sidebar item "Project Context")
lists the Markdown documents of the active repository's local copy that match the
server's pattern, with type badge, token count, "used by N agents", a preview, and
Refresh. The **Context** tab of the agent editor (`?tab=context`) and of the skill
editor attaches documents to that agent or skill. Both tabs edit a local draft and
write it only on **Save** (`PUT /agents|skills/:id/context`); leaving the tab drops
unsaved edits. The agent tab also lists documents inherited from enabled skills.
Shared pieces live in `src/components/project-context`, hooks in
`src/lib/hooks/project-context.ts`, strings in `messages/en/context.json`. The run
trace drawer shows the documents a run sent. Server behavior:
[server/README.md](../server/README.md#project-context-documents).

**Onboarding Tour** (`/repos/[repoId]/onboarding-tour`, sidebar item "Onboarding
Tour", between "Pull Requests" and "Project Context") shows a five-card tour of
the active repository: Architecture overview, Critical paths, How to run locally,
Guided reading path, and First tasks. It polls `GET /repos/:id/onboarding-tour`
while a generation runs and starts one with Generate or Regenerate
(`POST …/generate`). It is not the add-repository page: `/onboarding` is that
form. Server behavior: [onboarding module](../server/src/modules/onboarding/README.md).

**PR Brief** (Overview tab of a pull request, above the Intent and Blast radius
cards) shows the stored summary, a banner with the latest review's verdict, and
the "Review focus — read these first" list (`PrBriefBlock`, `ReviewFocusList`).
The brief's Risk areas show in the Intent card (`RiskAreasList`). Generate and
refresh call `POST /pulls/:id/brief`; the page reads `GET /pulls/:id/brief`. A
Review focus item switches to Files changed and scrolls to the file and line
through the page URL (`usePrPageUrl`); a line that is not in the shown diff gets
a notice. Strings are in `messages/en/brief.json`. Server behavior:
[server/README.md](../server/README.md#pr-brief).

**Evals** (spec:
[eval pipeline](../docs/specs/2026-12-13-eval-pipeline/spec.md); server behavior:
[server/README.md](../server/README.md#eval-pipeline)):

| Route | What it shows |
|-------|---------------|
| `/agents/[id]?tab=evals` | The agent editor's Evals tab: the case list with each case's latest result, the latest run's metrics, run history, "New eval case", "Run evals" with a trial count (1 to 5), and "View full dashboard". Switching tabs keeps the page state, so a case trial in flight survives a `?tab=` change. |
| `/agents/[id]/evals/new` | The case editor for a new case. `?finding=<id>` fills it from a decided finding (`GET /findings/:id/eval-case-draft`). |
| `/agents/[id]/evals/[caseId]` | The case editor for a saved case: diff, PR meta, expectations (`must_find`, `must_not_flag`), "Expect no findings", notes, Save, and a trial run that is never stored. |
| `/evals` | The Eval Dashboard (sidebar item "Eval Dashboard"): every agent with cases or runs, the recent runs of all agents, and "Run all agents". |
| `/evals/[agentId]` | One agent's dashboard: agent and period pickers (30 days by default), metric cards, failure or drop banner, recall trend, run history, "Run eval", and the run detail, comparison and Promote dialogs. |

The **FindingCard** on the PR Agent runs tab offers "Turn into eval case" when the
finding's agent still exists. It is disabled with a reason until the finding is
accepted or dismissed, and it only navigates to `/agents/[id]/evals/new?finding=`;
nothing is saved there. Starting a run always opens a confirmation with the
estimated cost ("Estimate unavailable" before a finished run). Hooks:
`src/lib/hooks/evals.ts`; shared pieces: `src/components/evals`; the page
folders keep their own `_components`. The contracts in
`src/vendor/shared/contracts/eval.ts` are byte-identical with the server copy.

**Multi-Agent Review** (spec:
[multi-agent review](../docs/specs/2026-12-17-multi-agent-review/spec.md); server
behavior: [server/README.md](../server/README.md#multi-agent-review)). Sidebar item
"Multi-Agent Review" (GLOBAL group), active on both pages below.

| Route | What it shows |
|-------|---------------|
| `/multi-agent-review` | Configure run: step 1 picks a pull request of the active repository, step 2 lists the agents as checkbox cards with a time and cost estimate. "Select all" checks enabled agents only; a disabled agent can still be checked by hand. "Run multi-agent review (N)" shows the estimated total time and cost, and is disabled with no pull request, no agent, or more than 50 agents ("Pick at most 50 agents for one run"). Empty states link to the Pull Requests or Agents page. |
| `/multi-agent-review/[id]` | Results, polled every 2 s while a run is `queued` or `running`. Header with totals and "Cancel all"; a Columns view (one column per agent) or a Tabs view (one tab per agent), the mode kept in this browser's `localStorage`; "All findings" grouped into clusters with Accept and Dismiss per cluster; "Where agents disagree" under both modes; per-agent Cancel; the run trace drawer. |

The PR page's Run Review button opens the `AgentPicker` (it replaced
`RunReviewDropdown`): checkboxes for every agent, "Run multi-agent review (N)"
(same 50-agent limit), and the merged-PR warning. Once the pull request has a
multi-run, its header links to the latest results (`PrDetailHeader`). Shared code lives in
`src/components/multi-agent` (`agent-selection.ts`, `estimate.ts`, `useLaunch.ts`)
and hooks in `src/lib/hooks/multi-run.ts`. `isActiveRunStatus`
(`src/lib/run-status.ts`) counts `queued` as active. The run trace drawer now
lives in `src/components/review-run` and also lists the findings the engine
removed, with the failure reason of a failed run. The contracts in
`src/vendor/shared/contracts/observability.ts` are byte-identical with the server
copy.
**CI Runs** (`/ci-runs`, sidebar item "CI Runs", last under Workspace) lists
the CI runs of all agents and repositories with their verdict (running, passed,
blocked, error) and a Refresh that calls `POST /ci/runs/collect`. The **CI** tab
of the agent editor (`?tab=ci`, `CiTab`) shows the agent's installations and
recent runs and opens the Export wizard (`ExportWizard`: repository, preview and
edit of the workflow, install by pull request or zip). Runs load when the page
opens and on Refresh; a failed collection is not reported in the UI yet. Strings
are in `messages/en/ci.json`. Server behavior:
[server/README.md](../server/README.md#export-to-ci).

Cross-cutting chrome lives in `src/components/app-shell` (nav, breadcrumbs,
`g`-then-key shortcuts). Pages are thin; feature logic sits in colocated
`_components/<Name>/` folders, each with its own `*.test.tsx`.

## Testing

Component/interaction tests (`*.test.tsx`) run under vitest + jsdom with `fetch`
mocked, so they need neither the API nor a browser. The real browser journeys
(client + API + seeded DB) are covered by the deterministic agent-browser suite
in [`../e2e`](../e2e/README.md) and the `e2e-web.yml` workflow. See
[`../TESTING.md`](../TESTING.md).

## Code style

Prettier 3 (`.prettierrc.json`, print width 100) formats the client and ESLint 9
(`eslint.config.mjs`, flat config) lints it. Do not hand-tune formatting.

```sh
pnpm format         # prettier --write .
pnpm format:check   # what CI and scripts/verify.sh run
pnpm lint           # eslint .
```

Besides `next/core-web-vitals`, `next/typescript`, and `eslint-config-prettier`,
the config enforces structure rules: `no-nested-ternary`, `complexity` 15,
`max-depth` 4, `max-lines-per-function` 150 (the last two are off in
`*.test.ts(x)`), and `react-hooks/exhaustive-deps` as an error. Unused variables
need a `_` prefix, and an unused `eslint-disable` directive is an error.
`.prettierignore` skips `*.md`, the generated `eslint-suppressions.json`, and
`src/vendor/shared/`, a byte-comparable copy of `../server/src/vendor/shared/`.

Structure violations that existed when the rules were added are recorded in
`eslint-suppressions.json` (ESLint bulk suppressions); a new violation fails
`pnpm lint`. After fixing suppressed code, run `pnpm exec eslint . --prune-suppressions`
to drop the stale entries. Never run `--suppress-all` to hide a new violation.
`next build` skips its own lint pass (`eslint.ignoreDuringBuilds` in
`next.config.mjs`) because it does not read the suppressions file; `pnpm lint`
is the gate, run by `scripts/verify.sh` and `.github/workflows/client.yml`.
