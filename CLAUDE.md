@AGENTS.md

## Claude Code

Project subagents live in [.claude/agents/](.claude/agents/) and mirror the Codex roles in [.codex/agents/](.codex/agents/README.md). Ask for a role by name or mention it as `@agent-<role>`.

| Role | Use it to | Access |
| --- | --- | --- |
| `researcher` | Answer a concrete repository or external question with evidence | Read-only |
| `spec-creator` | Write draft PRDs, feature specs, and ADRs from a request and designs, with questions for the user | Edits `docs/prd`, `docs/specs`, `docs/adr`, and the existing `specs/` folders of `client`, `server`, `reviewer-core`, and `mcp` (not `e2e/specs/`) only (hook) |
| `implementation-planner` | Review the requirements, ask the user's questions, and write a Development Plan split into tasks `T1..Tn` with skills and verification. Writes no specifications | Edits only `.scratch/<slug>/plan.md`; Bash runs only read-only commands (hooks) |
| `test-writer` | Manual only: write one behavior's test, e.g. to reproduce a bug | Edits tests |
| `implementer` | Execute one plan task test-first (RED → GREEN) and run the relevant checks | Edits code |
| `reviewer` | Review a change in one pass: architecture boundaries, every plan item and requirement with its missing test cases, and security when it applies | Read-only |
| `architecture-reviewer` | Manual only: check client, Onion, and package boundaries on a diff | Read-only |
| `plan-verifier` | Manual only: check every plan item and requirement against the code | Read-only |
| `doc-writer` | Update the owning docs and validate diagrams | Edits docs |

Subagents cannot launch other subagents, so the main session orchestrates the handoffs described in the [Codex agents README](.codex/agents/README.md#handoffs): `researcher` → `spec-creator` → user approval → `implementation-planner` → user approval → `implementer` (a new one per plan task, test-first, RED → GREEN) → `scripts/verify.sh` → `reviewer` → `doc-writer` → `scripts/verify.sh`. The [`/sdd` skill](.claude/skills/sdd/SKILL.md) runs this chain with three user gates: spec approval, plan approval, and the choice of review fixes. Skip `spec-creator` for small changes with no new user-visible behavior or module contract. Specs, PRDs, and ADRs are committed; implementation plans and `.scratch/` tickets are not. Run [PR Self Review](.claude/skills/pr-self-review/SKILL.md) before a push or a PR.

`implementation-planner` cannot ask the user itself. Relay its questions, including whether to run the plan in multi-agent or single-agent mode, with `AskUserQuestion`, and send the answers back to the same agent with `SendMessage`. Start implementation only after the blocking questions and the mode are answered. Give it the plan path `.scratch/<slug>/plan.md`; it writes the plan there with `Status: draft` and sets `approved` only after you pass on the user's approval. Its PreToolUse hooks block every other write and allow only an allowlist of read-only Bash commands (`git` read subcommands, `ls`, `cat`, `head`, `tail`, `wc`, and `pwd`, with listed options, joined only by `|`); it searches with the Grep and Glob tools. Like the `spec-creator` hook, they run only in a trusted interactive session. In single-agent mode the main session executes the plan itself without project subagents; under `/sdd` `scripts/verify.sh`, `reviewer`, and `doc-writer` still run.

`spec-creator` cannot ask the user or launch other agents. Give it the request, any `researcher` findings, the paths of design files (in the spec's `designs/` folder once its location is known), and `Creation date: YYYY-MM-DD`. It first returns blocking questions and research requests without a draft. Run `researcher` for each research request, several in parallel when the questions are independent, relay the questions with `AskUserQuestion`, and send the findings and answers back to the same agent with `SendMessage`. Once no blocking question remains, it writes the draft with the remaining questions marked `[NEEDS CLARIFICATION: ...]`; relay those and its proposals the same way. Ask the user to approve each draft explicitly and pass the approval to the agent, which then sets `approved` (`accepted` for an ADR). Add any `Superseded by:` marker or ADR status change it reports yourself, after the user agrees, and delete any moved draft it reports. Its PreToolUse hook runs only in a trusted workspace, so launch it from an interactive session opened in this checkout. A `claude -p` session never counts as trusted, so the hook does not run there ([sub-agents docs](https://code.claude.com/docs/en/sub-agents)).
