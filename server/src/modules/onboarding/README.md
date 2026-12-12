# `onboarding` — the Onboarding Tour

Builds a five-part tour of one repository: Architecture overview, Critical
paths, How to run locally, Guided reading path, and First tasks. The system
chooses the files, their order, and the first tasks from the
[repo-intel](../repo-intel/README.md) index and the local copy at the indexed
commit. The model makes **one** call and writes only prose, the diagram, a
one-line reason per listed file, and run-command proposals that the system then
checks against the repository files. Spec:
[Onboarding Generator](../../../../docs/specs/2026-12-07-onboarding-generator/spec.md).

## Routes

- `GET /repos/:id/onboarding-tour` — stored tour, `availability`, `generation`
  status (`idle`, `running`, `failed`), and `out_of_date`. Reads no repository
  files and makes no model call. 404 for an unknown repository.
- `POST /repos/:id/onboarding-tour/generate` — 202 with status `running` (also
  when one already runs); 409 with the availability reason (`not_cloned`,
  `not_indexed`, `index_failed`, `index_incomplete`, `repo_intel_off`); 404;
  429 over 6 requests per client per minute.

Generation starts only from the POST route: no job kind, no hook into clone,
index, or sync.

## Layers

| Folder | Holds |
|--------|-------|
| `domain/` | Pure rules: `paths.ts` (test, migration/fixture, entry-name checks), `critical-paths.ts`, `reading-path.ts`, `first-tasks.ts`, `run-files.ts`, `run-steps.ts` and `declared-targets.ts` (command checks), `reasons.ts`, `availability.ts`, `limits.ts` (all fixed limits) |
| `application/` | `OnboardingTourService` (`onboarding-tour.ts`) and its ports (`ports.ts`) |
| `infrastructure/` | Drizzle tour store, commit-pinned checkout reader, prompt builder, structured-call writer |
| `http/` | The two routes |
| `composition.ts` | Wiring; reads the index only through the repo-intel facade |

## How a generation runs

1. The POST route checks availability, then answers 202 and runs the rest in the
   background. Running and failed status live in the service's memory only, so a
   restart never leaves a repository `running`.
2. Index reads: `getRankedFiles`, `getTopFilesByRank` (eligible ranking),
   `getImportEdges`, `getEndpointFiles`, `getRepoMap`. Files are read through the
   commit tree (`listFilesAt`, `readFilesAt`).
3. Critical paths are the 5 top-ranked eligible files; the reading path is a
   breadth-first walk of up to 8 files from the primary entry point; first tasks
   are up to 10 `TODO`/`FIXME` lines. None of these uses the model.
4. One structured call (temperature 0, 120 s deadline, 24,000-token input budget,
   `limits.ts`). All repository content goes inside untrusted delimiters. The
   endpoint-files block drops test files and keeps at most 50 files, 10
   endpoints each, 200 characters each. A block that does not fit the remaining
   budget is left out and later blocks are still tried.
5. Model output is validated, then the system keeps only reasons for listed
   paths in its own order and keeps only run steps that equal a whole command in
   a run file of their folder (a whole line, a full inline code span, or a full
   `package.json` script value) or run a declared target (`<pm> install`,
   `<pm> run <script>`, `make <target>`, `docker compose up -d`,
   `cp .env.example .env`).
6. The tour replaces the stored one with commit, file count, model, tokens, and
   cost. On any failure the previous tour stays.

After a model timeout the repository stays `running` until the abandoned provider
call settles, for at most 135 s (`ONBOARDING_MODEL_TIMEOUT_MS` +
`ABANDONED_CALL_GRACE_MS`). Known deferred risk: two 5xx answers in a row near the
deadline can still overlap one call (the adapter retry has no overall deadline).
Closing the app waits up to 5 s for a generation in flight, in a `preClose` hook
(see [server INSIGHTS](../../../INSIGHTS.md)).

## Tests

Unit tests sit beside the domain rules and the service. The route, store,
rate-limit, and close behaviour are covered by `server/test/onboarding-tour.it.test.ts`
(real Postgres). The seed stores a tour for `acme/payments-api`
(`server/src/db/seed-onboarding.ts`, called from `seed.ts`), shown by e2e flow `12-onboarding-tour`.
