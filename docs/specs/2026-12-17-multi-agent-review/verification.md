# Verification note: Multi-Agent Review

Spec: [SPEC-2026-12-17-multi-agent-review](spec.md).
Branch: `feature/agent-runner`.

## Manual step M1: one agent against three (AC-67)

Status: done on 2026-12-18, with the user's approval. There is no target
ratio; the numbers are recorded as measured.

- Code: commit `47ce908`, local stack from `./scripts/dev.sh` (migration
  `0025` applied to the dev database).
- Pull request: `sidor91/dev-digest` #4, "feat: add severity filters to Agent
  runs" (9 files, +167 / −17).
- Agents: General Reviewer (the single agent of the first multi-run), then
  General, Performance and Security Reviewer, all `openrouter` /
  `google/gemini-2.5-flash-lite` (see "Model" below).
- Launch: `POST /pulls/:id/multi-agent-run`, the endpoint the Configure run
  page and the PR-page picker call. Numbers copied from
  `GET /multi-agent-runs/:id` once every column was `done`.

### Multi-runs

| Multi-run | Agents | Wall time | Tokens in | Tokens out | Cost (USD) | Cost partial |
| --- | --- | --- | --- | --- | --- | --- |
| `b9f5069d` | 1 | 6.6 s (6,625 ms) | 10,214 | 2,019 | 0.001829 | no |
| `14aa4172` | 3 | 7.2 s (7,157 ms) | 30,282 | 3,207 | 0.003438 | no |

### Agent runs

| Multi-run | Agent | Duration | Tokens in | Tokens out | Cost (USD) | Cost source | Score | Verdict | Findings |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 agent | General Reviewer | 6,571 ms | 10,214 | 2,019 | 0.001829 | reported | 29 | request_changes | 4 |
| 3 agents | General Reviewer | 7,114 ms | 10,214 | 2,019 | 0.000956 | reported | 29 | request_changes | 4 |
| 3 agents | Performance Reviewer | 1,708 ms | 10,146 | 56 | 0.001037 | reported | 100 | comment | 0 |
| 3 agents | Security Reviewer | 4,339 ms | 9,922 | 1,132 | 0.001445 | reported | 53 | request_changes | 2 |

### Notes

- The three agents ran in parallel: the wall time of the three-agent run
  (7.2 s) is about its slowest agent (7.1 s), not the sum of the three
  (13.2 s). Tokens grow about threefold with the agent count.
- The three-agent run formed 6 finding clusters, each flagged by one agent,
  so all 6 are conflicts ("did not flag" by the other two). No two agents
  found the same issue on this pull request.
- General Reviewer used the same tokens in both multi-runs, but OpenRouter
  reported different costs (0.001829 and 0.000956 USD), so cost per run is not
  stable even for identical token counts.
- Model: the first two one-agent attempts used the agents' configured
  `deepseek/deepseek-v4-flash` and were cancelled by the user's decision.
  - Attempt `d4f54342`: the first model call took 15.5 minutes, failed the
    schema and went into a schema repair. It was cancelled after 40.5 minutes.
  - Attempt `108bbe7c`: the first model call had no answer after 9.5 minutes,
    and it was cancelled.
  - Both cancelled runs saved no tokens or cost. This is the accepted limit:
    usage of an attempt before an adapter's schema repair is not reported.
  - The user then chose to switch the three agents to
    `google/gemini-2.5-flash-lite` for the measurement only. Their model was
    set back to `deepseek/deepseek-v4-flash` afterwards, which added two agent
    versions to each of them.
