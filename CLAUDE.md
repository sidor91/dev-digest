@AGENTS.md

## Claude Code

Project subagents live in [.claude/agents/](.claude/agents/) and mirror the Codex roles in [.codex/agents/](.codex/agents/README.md). Ask for a role by name or mention it as `@agent-<role>`.

| Role | Use it to | Access |
| --- | --- | --- |
| `researcher` | Answer a concrete repository or external question with evidence | Read-only |
| `implementation-planner` | Review the requirements, ask the user's questions, and turn them into a Development Plan with skills and verification. Writes no specifications | Read-only |
| `test-writer` | Write one behavior's test and capture RED evidence | Edits tests |
| `implementer` | Execute the plan and run the relevant checks | Edits code |
| `architecture-reviewer` | Check client, Onion, and package boundaries on a diff | Read-only |
| `plan-verifier` | Check every plan item and requirement against the code | Read-only |
| `doc-writer` | Update the owning docs and validate diagrams | Edits docs |

Subagents cannot launch other subagents, so the main session orchestrates the handoffs described in the [Codex agents README](.codex/agents/README.md#handoffs): `researcher` → `implementation-planner` → `test-writer` (RED) → `implementer` (GREEN) → `architecture-reviewer` and `plan-verifier` → `doc-writer`. The main session then runs the [PR Self Review](.claude/skills/pr-self-review/SKILL.md) completion review.

`implementation-planner` cannot ask the user itself. Relay its questions, including whether to run the plan in multi-agent or single-agent mode, with `AskUserQuestion`, and send the answers back to the same agent with `SendMessage`. Start implementation only after the blocking questions and the mode are answered. In single-agent mode the main session executes the plan itself without project subagents.
