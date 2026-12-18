# `@devdigest/reviewer-core` — the review engine

Pure review logic: **diff → prompt → LLM → grounded findings**. No database,
GitHub, or filesystem; the only side effect is an LLM call through an **injected**
`LLMProvider`, which is what makes it mock-testable.

In the starter the **server** (`@devdigest/api`) is its only consumer — for local
reviews in the studio. (The CI runner that runs the same engine in GitHub Actions
is added back in the Export-to-CI milestone, M6.) The server wires it via a tsconfig
path alias (`@devdigest/reviewer-core` → `../reviewer-core/src`) and consumes the
TypeScript **source** directly (tsx in dev, vitest in tests). The package never
emits JS — its `build` is a type-check.

## Pipeline

```mermaid
flowchart LR
  IN["inputs<br/>diff · system prompt · repo map"] --> PROMPT["assemblePrompt()<br/>prompt.ts"]
  PROMPT --> WRAP["wrapUntrusted() + INJECTION_GUARD<br/>fence untrusted content vs prompt injection"]
  WRAP --> LLM["LLMProvider (injected)<br/>llm/openrouter.ts"]
  LLM --> STRUCT["structured output<br/>llm/structured.ts<br/>Zod → JSON Schema · parse-with-repair"]
  STRUCT --> GROUND["groundFindings()<br/>grounding.ts<br/>mechanical citation gate vs the diff"]
  GROUND --> OUT["Review<br/>verdict · score · grounded findings"]
```

The grounding step is the mandatory gate: a finding that doesn't cite a real line
in the diff is dropped, so the engine can't hallucinate locations. The score is
recomputed deterministically from the **surviving** findings, not trusted from the
model. `review/run.ts` orchestrates the run (single-pass by default).

The engine also accepts optional prompt slots the **later milestones** start
feeding it — `skills` (M2), `memory` (M7), `specs`, `callers` — plus a
`reduce()`/map-reduce path and a `toReview()` CI payload helper used from M6.
Slots that are not supplied are omitted, so `assemblePrompt` simply leaves those
sections out.

`specs` is `{ path, text }[]` (`ProjectContextInput`): the project context
documents the user attached to the agent and its skills. The engine does not read
files; the server reads them, applies the per-run token limit, and passes the
included documents
([server/README.md](../server/README.md#project-context-documents)).
`assemblePrompt` renders them under `## Project context` with a trusted preamble
and one untrusted block per document, labelled with its path
([how a prompt is assembled](../docs/agent-prompts/README.md#how-a-prompt-is-assembled)).

## Public API

Exported from `src/index.ts`: `assemblePrompt` / `wrapUntrusted` /
`projectContextSegments` / `PROJECT_CONTEXT_HEADING` /
`PROJECT_CONTEXT_PREAMBLE` and the `ProjectContextInput` type (prompt),
`groundFindings` / `groundingSummary` (grounding), `toJsonSchema` / `extractJson`
/ `parseWithRepair` (structured output), plus the `run` entrypoint and
`reduce`. Contracts (`Review`, `Finding`, `Verdict`, …) come from
`@devdigest/shared`.

`ReviewOutcome` (the result of `reviewPullRequest`) keeps every finding the
engine removed, so the caller can show it ([Multi-Agent Review spec](../docs/specs/2026-12-17-multi-agent-review/spec.md)):

- `dropped`: findings the grounding gate removed, each with a reason.
- `filtered` (`FilteredFinding[]`: `finding`, `filter`, `reason`): grounded
  findings removed afterwards by the `out_of_scope` filter (a non-critical
  finding outside the PR Intent's scope) or the `repeated_critical` filter (a
  critical finding that repeats an earlier one). A finding is in `dropped` or
  in `filtered`, never both.

`ReviewInput.onUsage` is called after each completed model call with a
`ReviewUsage` (`tokensIn`, `tokensOut`, `costUsd`, `costSource`: the usage so
far). A caller that stops the run later, by cancel or failure, can still save
what was paid for. A call that throws reports nothing, and the first attempt
before an adapter's schema repair is not counted. `ReviewInput.checkCancelled`
is checked before each model call.

## Testing

`npm test` (vitest) — hermetic units with a stubbed `LLMProvider`: prompt
assembly, the grounding gate, `toReview` selection, and a full `run`. No keys,
no network. `npm run typecheck` doubles as the build. See
[`../TESTING.md`](../TESTING.md).
