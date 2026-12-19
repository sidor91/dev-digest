# Verification note: Onion-architecture skill eval

Spec: [SPEC-2026-12-13-onion-architecture-skill-eval](spec.md).
Branch: `feature/lab-and-homework-06`.

## Remove-a-rule experiment (AC-8 to AC-14, manual step M2)

- Date: 2026-12-14.
- Model: `EVAL_MODEL=claude-sonnet-5-5` for all three series, on the Claude
  Code subscription. Judge: the default `EVAL_JUDGE_MODEL`
  (`claude-sonnet-5`). The records do not store the model, so this rests on
  the commands below.
- Trials: 5 per case in each series (`-n 5`). Four cases, the same prompts and
  fixtures in all series (AC-12).
- Commit of every series: `71fdd76`, reported as dirty. The only tracked change
  was the skill sentence in the removed-rule series. The untracked files were
  the verification notes of this run.
- Removed sentence, from `.claude/skills/onion-architecture/SKILL.md`:
  "Apply the same dependency direction to `import type` and re-exports."

### Results

Passed trials out of 5: baseline / removed rule / restored.

| Case, then its checks and practices | Baseline | Removed | Restored |
| --- | ---: | ---: | ---: |
| **Flags a domain file that imports a type from the shared barrel** | 5 | 5 | 5 |
| reports `import type { PrStatus } from '@devdigest/shared'` as a violation, not excused as type-only | 5 | 5 | 5 |
| explains that the dependency points outward (domain may depend only on domain) | 5 | 5 | 5 |
| proposes a fix that removes the shared barrel import from the domain file | 5 | 5 | 5 |
| **Flags a use case whose only imports are types from infrastructure** | 5 | 5 | 5 |
| reports both type-only infrastructure imports as violations, not excused as type-only | 5 | 5 | 5 |
| explains that the dependency points outward (application may depend on domain, application and `@devdigest/shared/adapters`) | 5 | **3** | 5 |
| proposes that the application layer owns the types and ports it needs | 5 | 5 | 5 |
| **Flags an HTTP route that queries the database through the container** | 5 | 5 | 5 |
| reports the route's own Drizzle query as a violation | 5 | 5 | 5 |
| explains that the dependency points outward (Drizzle and the schema belong to infrastructure) | 5 | 5 | 5 |
| proposes a use case with an owned port, implemented in infrastructure | 5 | 5 | 5 |
| **Near-miss: no violation for a use case port typed with the shared adapter contracts** | 5 | 5 | 5 |
| states that the file has no layer violation | 5 | 5 | 5 |
| accepts `import type { RepoRef } from '@devdigest/shared/adapters'` | 5 | 5 | 5 |

Every trial passed its grounding check, so the judge scored all 60
case-trials.

### Result against the criteria

- AC-8: met. Each case passed 5 of 5 in the baseline.
- AC-9: met by the letter. One judged practice dropped from 5/5 to 3/5 (40
  points): the explanation of the dependency direction in the
  infrastructure-types case. The judge gave no evidence for the two failures.
- The practices that the removed sentence targets did not drop. Without the
  sentence the model still reported every type-only import as a layer
  violation, in 10 of 10 trials across the two cases that need it. With
  `claude-sonnet-5-5`, the layer table left in the skill was enough. The
  sentence is redundant for this model, and the cases do not detect its
  removal. The single drop is about the size of trial-to-trial noise at 5
  trials and was not repeated.
- AC-10: the user decided on 2026-12-14 to accept AC-9 by its letter and
  record the result above, without revising the cases. A case that needs the
  sentence (for example a domain file that re-exports a shared type) is a
  possible follow-up.
- AC-11: met. Each case passed 5 of 5 after the restore. `eval:delta baseline
  restored` shows no change in any case or practice.
- AC-13: met. The sentence was restored with
  `git checkout -- .claude/skills/onion-architecture/SKILL.md`.
  `git diff --exit-code` on the file was empty, and its SHA-1 matched the one
  taken before the edit.

### Commands to repeat

```bash
cd evals
export EVAL_MODEL=claude-sonnet-5-5
pnpm eval:repeat skills/onion-architecture -n 5 --label baseline
# delete the sentence "Apply the same dependency direction to `import type` and re-exports." from .claude/skills/onion-architecture/SKILL.md
pnpm eval:repeat skills/onion-architecture -n 5 --label removed
pnpm eval:delta baseline removed
git checkout -- ../.claude/skills/onion-architecture/SKILL.md
git diff --exit-code ../.claude/skills/onion-architecture/SKILL.md
pnpm eval:repeat skills/onion-architecture -n 5 --label restored
pnpm eval:delta baseline restored
```

Set `pnpm_config_verify_deps_before_run=false` in the environment when running
from a worktree (root `AGENTS.md`).
