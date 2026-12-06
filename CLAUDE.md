@AGENTS.md

## Claude Code

Project subagents live in [.claude/agents/](.claude/agents/) and mirror the Codex roles in [.codex/agents/](.codex/agents/README.md). Ask for a role by name or mention it as `@agent-<role>`.

| Role | Use it to | Access |
| --- | --- | --- |
| `researcher` | Answer a concrete repository or external question with evidence | Read-only |
| `spec-creator` | Write draft PRDs, feature specs, and ADRs from a request and designs, with questions for the user | Edits `docs/prd`, `docs/specs`, `docs/adr`, and the existing `specs/` folders of `client`, `server`, `reviewer-core`, and `mcp` (not `e2e/specs/`) only (hook) |
| `implementation-planner` | Review the requirements, ask the user's questions, and turn them into a Development Plan with skills and verification. Writes no specifications | Read-only |
| `test-writer` | Manual only: write one behavior's test, e.g. to reproduce a bug | Edits tests |
| `implementer` | Execute the plan test-first (RED → GREEN) and run the relevant checks | Edits code |
| `architecture-reviewer` | Check client, Onion, and package boundaries on a diff | Read-only |
| `plan-verifier` | Check every plan item and requirement against the code | Read-only |
| `doc-writer` | Update the owning docs and validate diagrams | Edits docs |

Subagents cannot launch other subagents, so the main session orchestrates the handoffs described in the [Codex agents README](.codex/agents/README.md#handoffs): `researcher` → `spec-creator` → user approval → `implementation-planner` → `implementer` (test-first, RED → GREEN) → `architecture-reviewer` and `plan-verifier` → `doc-writer`. The [`/sdd` skill](.claude/skills/sdd/SKILL.md) runs this chain with three user gates: spec approval, plan approval, and the choice of review fixes. Skip `spec-creator` for small changes with no new user-visible behavior or module contract. Specs, PRDs, and ADRs are committed; implementation plans and `.scratch/` tickets are not. The main session then runs the [PR Self Review](.claude/skills/pr-self-review/SKILL.md) completion review.

`implementation-planner` cannot ask the user itself. Relay its questions, including whether to run the plan in multi-agent or single-agent mode, with `AskUserQuestion`, and send the answers back to the same agent with `SendMessage`. Start implementation only after the blocking questions and the mode are answered. In single-agent mode the main session executes the plan itself without project subagents; under `/sdd` the reviewers, `doc-writer`, and PR Self Review still run.

`spec-creator` cannot ask the user or launch other agents. Give it the request, any `researcher` findings, the paths of design files (in the spec's `designs/` folder once its location is known), and `Creation date: YYYY-MM-DD`. It first returns blocking questions and research requests without a draft. Run `researcher` for each research request, several in parallel when the questions are independent, relay the questions with `AskUserQuestion`, and send the findings and answers back to the same agent with `SendMessage`. Once no blocking question remains, it writes the draft with the remaining questions marked `[NEEDS CLARIFICATION: ...]`; relay those and its proposals the same way. Ask the user to approve each draft explicitly and pass the approval to the agent, which then sets `approved` (`accepted` for an ADR). Add any `Superseded by:` marker or ADR status change it reports yourself, after the user agrees, and delete any moved draft it reports. Its PreToolUse hook runs only in a trusted workspace, so launch it from an interactive session opened in this checkout. A `claude -p` session never counts as trusted, so the hook does not run there ([sub-agents docs](https://code.claude.com/docs/en/sub-agents)).
