# Spec: Onion Architecture skill eval

Spec ID: SPEC-2026-12-13-onion-architecture-skill-eval
Status: implemented
Supersedes: none

Related documents:
[SPEC-2026-12-13-eval-pipeline](../2026-12-13-eval-pipeline/spec.md)
(the product eval pipeline; this spec covers the Claude Code skill eval in
the `evals/` package, not the Studio),
[verification note](verification.md) (remove-a-rule experiment, AC-8 to AC-14).

## Problem and why

The `onion-architecture` skill (`.claude/skills/onion-architecture/SKILL.md`)
guides design and review of backend modules in `server` and `reviewer-core`.
Nothing measures whether its rules change what a model reports. An edit that
weakens or removes a rule can pass unnoticed, because each review is judged
by eye.

The `evals/` package already runs skill cases on the Claude subscription. It
offers:

- a mechanical substring gate that runs before an AI judge;
- a series runner that repeats a set up to 5 times under a label;
- a delta report between two labels.

This feature adds 3 or 4 real cases for the skill. Mechanical checks decide
the result wherever they can, and the judge scores only semantic judgements.
The feature then proves that the cases discriminate:

1. The skill rule "Apply the same dependency direction to `import type` and
   re-exports." is removed.
2. A series of 5 trials shows the regression.
3. The restored skill is green again.

## Goals / Non-goals

### Goals

- G-1: 3 or 4 cases for `onion-architecture`, each built from code that
  exists or existed in this repository. At least one case depends on the
  `import type` and re-export rule.
- G-2: Mechanical checks decide every part of a case that a substring can
  decide. The judge scores only practices that need semantic judgement.
- G-3: A recorded experiment on `claude-sonnet-5-5` with 5 trials per series
  shows two things. A series without the `import type` and re-export rule
  scores lower than the baseline series, and the restored skill scores like
  the baseline again.
- G-4: Anyone can repeat the experiment from the record.

### Non-goals

- Evals for other skills or agents.
- Any change to the `evals/` engine. The near-miss case is decided by the
  judge, not by a new "must not contain" check.
- Running these evals in CI.
- Product (Studio) eval cases; see
  [SPEC-2026-12-13-eval-pipeline](../2026-12-13-eval-pipeline/spec.md).
- Rewriting the skill. The text after the experiment equals the text before
  it.

## User stories

- US-1: As the skill's author, I want real cases that fail when an important
  rule is missing from the skill, so that an edit that weakens the skill is
  caught.
- US-2: As the skill's author, I want cheap mechanical checks to run before
  the judge, so that runs cost less and their results vary less.
- US-3: As the skill's author, I want a recorded remove-a-rule experiment over
  several trials, so that I can trust that the cases discriminate.

## Acceptance criteria (EARS)

- AC-1: The skill's eval set shall have 3 or 4 cases. Each case shall be
  built from code that exists or existed in this repository and shall name
  its source path and commit. (Source: US-1. Verify: manual.)
- AC-2: The set shall include at least one case whose code reaches an outer
  layer only through an `import type` or a re-export, and whose expected
  answer flags it as a layer violation. (Source: US-1. Verify: manual.)
- AC-3: The set shall include at least one other case whose code breaks a
  layer rule stated in the skill. It shall also include at least one
  near-miss case whose code follows the rules and whose expected answer
  reports no violation. (Source: US-1. Verify: manual.)
- AC-4: The system shall keep case fixtures in the `evals/` package and never
  inside the skill's own folder, so that no fixture becomes part of the skill
  text under test. (Source: US-1. Verify: manual.)
- AC-5: WHERE a case's expected answer depends on naming a file, a symbol, an
  import or a layer, the case shall check that name with a mechanical
  substring check that runs before the judge. (Source: US-2. Verify: manual.)
- AC-6: IF a case's mechanical check fails, THEN the system shall fail that
  case-trial without calling the judge. (Source: US-2. Verify: unit.)
- AC-7: The judge shall score only practices that need semantic judgement,
  such as whether the answer explains the direction of the dependency,
  proposes a port owned by the use case, or, in the near-miss case, reports
  no violation. Each judged practice shall be a binary pass or fail with a
  verbatim quote as evidence. (Source: US-2. Verify: manual.)
- AC-8: WHEN the baseline series runs with the unchanged skill, 5 trials on
  `claude-sonnet-5-5`, each case shall pass in at least 4 of its 5 trials.
  (Source: US-3. Verify: manual.)
- AC-9: WHEN the series runs with the sentence "Apply the same dependency
  direction to `import type` and re-exports." removed from the skill, the
  delta report against the baseline shall show at least one case, mechanical
  check or judged practice that passes in at least 2 fewer of the 5 trials
  than in the baseline series, a drop of at least 40 percentage points.
  (Source: US-3. Verify: manual.)
- AC-10: IF the removed-rule series shows no such drop, THEN the case set
  shall be revised and the experiment repeated before this work counts as
  done. A revised case gives the model raw input with the answer not spelled
  out. (Source: US-3. Verify: manual.)
- AC-11: WHEN the rule is restored, a new series shall again meet AC-8.
  (Source: US-3. Verify: manual.)
- AC-12: The three series shall use the same prompts, fixtures, model
  (`claude-sonnet-5-5`) and trial count (5). Only the skill text shall change
  between them. (Source: US-3. Verify: manual.)
- AC-13: The skill text in the repository after the experiment shall be
  byte-identical to the text before it. (Source: US-3. Verify: manual.)
- AC-14: The experiment shall be recorded in the [verification note](verification.md) of this
  spec. The record shall give:
  - the date, the model and the trial count;
  - the git commit of each series;
  - the removed sentence;
  - per case and per check or practice, the passed trials of the baseline,
    removed-rule and restored series;
  - the commands needed to repeat the experiment.

  (Source: US-3. Verify: manual.)

## Edge cases

- A case that passes in all three series measures nothing. The experiment
  flags it as non-discriminating, and AC-10 applies if no other case drops.
- A case that fails AC-8 in the baseline series points to a bad case, not to
  a skill regression. It is fixed before the removed-rule series runs.
- A drop that appears only in the near-miss case, for example a new false
  alarm, still counts for AC-9 if it reaches 2 of 5 trials.
- Trial results vary between runs. A series of 5 trials is the series
  runner's maximum; fewer trials would be indicative only.
- Another session that runs evals at the same time does not mix into a
  series, because each series counts only its own tagged runs.
- The rule removal is done in the working tree and restored before any
  commit. A commit made by mistake during the removed-rule series is
  reverted.

## Non-functional

- **Cost.** The evals run on the Claude subscription by default, with no
  per-token billing. Each case-trial makes one task session and at most one
  judge call. 4 cases × 5 trials × 3 series is 60 case-trials.
- **Model choice.** All series run on `claude-sonnet-5-5`, the model of the
  roles that use the skill. A failure is checked on that model before a case
  is changed (root `INSIGHTS.md`, 2026-12-12 entry on model choice in
  `evals/`).
- **Isolation.** Skill cases inject only the skill text and load no project
  configuration, so a case measures the skill's content.

## Inputs (provenance)

- Skill under test: `.claude/skills/onion-architecture/SKILL.md`, written by
  the user (research R1: commit `3bf93d4`). The removed sentence is the first
  sentence after the layer table.
- Case shape with a mechanical gate before the judge: [reused: evals engine]
  (`evals/src/dsl/case.ts`: `QualityCase`, `grounding` field;
  `evals/src/scoring/pattern-match.ts`: `patternMatch`).
- Semantic scoring: [reused: evals LLM judge]
  (`evals/src/scoring/llm-judge.ts`: `llmJudge`), [new: up to 2 LLM calls per
  case-trial: one task session and at most one judge call].
- Series of trials and the delta between labels: [reused: evals repeat and
  delta] (`evals/src/repeat.ts`, `-n` capped at `MAX_TIMES` = 5 and `--label`;
  `evals/src/delta.ts`).
- Candidate real sources for cases. These are not yet checked as case
  material.
  - For the `import type` and re-export rule:
    - `server/src/modules/agents/helpers.ts` imports
      `type { AgentRow, AgentVersionRow }` from `./repository.js`;
    - `server/src/modules/reviews/findings.ts` imports
      `type { ReviewRepository }` from `./repository.js`;
    - `server/src/modules/agents/service.ts`, whose imports of
      `./repository.ts` and `platform/container.ts` are listed in
      `server/architecture/known-violations.json`.
  - For other layer rules:
    - an HTTP route reaching the database through the Fastify container
      (`server/INSIGHTS.md`, 2026-11-27, `server/src/modules/workspace/routes.ts`);
    - an infrastructure file that may not import `platform/errors`
      (`server/INSIGHTS.md`, 2026-12-08, onboarding `classifyGenerationError`).
  - For the near-miss case: the application layer using the pure
    `@devdigest/reviewer-core/prompt.js` helpers, which is allowed while the
    package barrel is not (`server/INSIGHTS.md`, 2026-12-06).

## Untrusted inputs

Fixtures are code from this repository, inlined into prompts as data. The
model under test and the judge receive them as content to review, not as
instructions. Model answers are recorded as data and are scored only by
substring checks and by the judge's binary verdicts.

## Design review

There are no visual designs. The request asks for:

- 3 or 4 real cases;
- mechanical checks, with an AI judge only where semantic judgement is
  needed;
- removing an important rule on purpose, showing the regression over a
  series of trials, and restoring the green version.

The user chose the parameters the request leaves open:

- the removed rule: `import type` and re-exports;
- the model and trials: 5 on `claude-sonnet-5-5`;
- what counts as green: each case passes at least 4 of 5 trials;
- what counts as a regression: at least 2 of 5 trials lost;
- the near-miss case: decided by the judge, with no engine change.

## Module interactions

```mermaid
sequenceDiagram
  participant Dev as Maintainer
  participant Rep as eval:repeat
  participant Case as Skill cases (evals/skills)
  participant Model as claude-sonnet-5-5
  participant Judge as LLM judge
  participant Del as eval:delta
  Dev->>Rep: baseline series, 5 trials (label baseline)
  loop trials x cases
    Rep->>Case: run case
    Case->>Model: skill text + fixture prompt
    Model-->>Case: answer
    Case->>Case: mechanical checks
    opt checks passed
      Case->>Judge: answer + semantic practices
      Judge-->>Case: binary verdicts with quotes
    end
  end
  Dev->>Rep: series without the import type rule (label removed)
  Dev->>Del: delta baseline vs removed
  Del-->>Dev: per-case and per-practice pass-rate drop
  Dev->>Rep: series with the rule restored (label restored)
  Dev->>Del: delta baseline vs restored
```

## [NEEDS CLARIFICATION: ...]

None.
