# `@devdigest/web` — the studio (Next.js 15)

The DevDigest UI: import repos, browse pull requests, run and read AI reviews,
and author agents. App Router + React Server/Client components, data via
**TanStack Query** hooks over the Fastify API. (This is the starter surface;
later milestones add the Skills, Memory, Eval, Brief, multi-agent, CI, and
dashboard screens. The Blast Radius card and the PR Brief block on the PR Overview tab have landed.)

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
  SETTINGS["/settings/:section<br/>API keys · models"]

  PULLS -->|"GET /repos/:id/pulls · /repos/:id/index-state"| API
  PR -->|"GET /pulls/:id · /reviews · /pulls/:id/comments<br/>POST /pulls/:id/review · /findings/:id/(accept|dismiss)"| API
  AGENTS -->|"/agents · /agents/:id"| API
  CTX -->|"GET /repos/:id/context · POST …/refresh · GET …/document"| API
  TOUR -->|"GET /repos/:id/onboarding-tour · POST …/generate"| API
  AGENT -->|"GET|PUT /agents/:id/context"| API
  SKILL -->|"GET|PUT /skills/:id/context"| API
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
