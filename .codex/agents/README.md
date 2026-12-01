# DevDigest Codex agents

Use the TOML definitions below to see the full instructions for each project role.

Each role has a Claude Code mirror in [`.claude/agents/<role>.md`](../../.claude/agents/) with the same instructions. Change both files in the same commit. The Claude mirrors set their access in frontmatter: `researcher`, `planner`, `architecture-reviewer`, and `plan-verifier` cannot edit files. See the [Claude Code section](../../CLAUDE.md#claude-code) for launching them.

| Agent | Responsibility | Model and reasoning effort | Input | Output |
| --- | --- | --- | --- | --- |
| [`researcher`](researcher.toml) | Investigates DevDigest or an external question and checks its evidence. | `gpt-6.1-terra`, effort resolved at launch | A concrete question with scope and a revision, version, or date range where relevant. | An evidence report in chat with conclusions, citations, and open questions. |
| [`planner`](planner.toml) | Traces module ownership and turns a task into an implementable plan. | `gpt-6.1-sol`, `high` | A task or specification and the relevant checkout. | A Markdown Development Plan in chat with acceptance criteria, ordered steps, skill paths, and verification. |
| [`implementer`](implementer.toml) | Executes the supplied plan across the affected packages and verifies its own changes. | `gpt-6.1-terra`, `high` | The Development Plan and the checkout it applies to. | A workspace diff and a Markdown implementation report with applied skills, check results, deviations, and blockers. |
| [`test-writer`](test-writer.toml) | Writes focused UI and backend tests using the existing package setup. | Resolved at launch | A behavior or acceptance criterion, the public interface to exercise, and authorized test paths. | Test changes and a RED report with the failing assertion, applied skills, and rerun command. |
| [`architecture-reviewer`](architecture-reviewer.toml) | Traces UI, backend, and package boundaries in a read-only session. | Resolved at launch | A diff or snapshot and any specific architecture questions. | Findings with the rule, file and line, dependency path, impact, and suggested correction. |
| [`plan-verifier`](plan-verifier.toml) | Checks every item in the plan and requirements against the implementation. | Resolved at launch | The full plan, requirements, approved changes, reviewed checkout, and check results. | An item-by-item matrix with code evidence, check outcomes, status, and gaps. |
| [`doc-writer`](doc-writer.toml) | Documents features and proposals in the owning docs, with validated diagrams. | Resolved at launch | The implementation, plan or other source material, audience, and authorized docs scope. | Documentation changes with their destination, source evidence, and validation results. |

## Permissions

Codex subagents inherit the parent session's sandbox and approval policy. Set the sandbox in the parent before delegation. [Codex sandbox and approval controls](https://learn.chatgpt.com/docs/agent-configuration/subagents#approvals-and-sandbox-controls)

- Use a `read-only` parent session for `researcher`, `planner`, `architecture-reviewer`, and `plan-verifier`. Set `--ask-for-approval never` in CLI reviews. For `architecture-reviewer`, configure inherited external tools for read access or leave them disabled. Its role disables permission requests, apps, and plugins. [MCP tool permissions](https://learn.chatgpt.com/docs/extend/mcp?surface=cli#configuration-reference)
- Use a `workspace-write` parent session for `implementer`, `test-writer`, and `doc-writer` when making authorized edits and running local checks. Commits, pushes, PR operations, and deployment require separate authorization.

## Launch a named role

Run from a trusted DevDigest checkout. Ask the parent to select the role by its
exact name. When the spawn tool has separate fields, use the hyphenated role
name as `agent_type` and use underscores in `task_name`.

If the tool does not expose `agent_type`, this persisted CLI launch worked on
Codex 0.163.0. Set the parent permissions before delegating.
[Engineering Insights](../../INSIGHTS.md)

```sh
codex --ask-for-approval never exec --sandbox read-only --model gpt-6.1-sol \
  'Spawn architecture-reviewer by agent_type, with task_name architecture_review if needed. Review the working-tree diff and cite the boundary rules and code.'
```

## Handoffs

1. Send the task and any `researcher` findings to `planner`. The Development
   Plan identifies the public interfaces, expected behavior, and verification
   steps.
2. For each behavior, give `test-writer` the criterion, the interface to
   exercise, and the authorized test paths. The handoff to `implementer`
   includes the test, its rerun command and the observed RED assertion failure.
3. Give `implementer` the same criterion and RED evidence. Implement the
   smallest change for that scenario and rerun the same test for GREEN before
   taking the next scenario.
4. Give `architecture-reviewer` the reviewed snapshot and
   `plan-verifier` the snapshot, complete plan, requirements, and check
   results. Use the findings and item statuses to resolve gaps. The caller
   coordinates independent security review.
5. Give `doc-writer` the verified behavior or proposed material and the
   documentation scope. The caller runs the completion review.
   [PR Self Review](../../.claude/skills/pr-self-review/SKILL.md)

## Sources

| Role | Rule in the agent definition | Sources |
| --- | --- | --- |
| Shared guidance | Use the root and affected package guidance, read local insights, and open the project skills applicable to the task. | [DevDigest instructions](../../AGENTS.md), [Engineering Insights](../../.claude/skills/engineering-insights/SKILL.md), [DevDigest skill catalog](../../.claude/skills/README.md#catalog), [OpenAI Build skills](https://learn.chatgpt.com/docs/build-skills) |
| `planner` | Trace module and contract ownership. Define observable acceptance criteria and describe how to verify them. | [DevDigest architecture](../../README.md#architecture), [OpenAI Cookbook on staged development](https://developers.openai.com/cookbook/examples/codex/iterating-development-workflows-with-codex) |
| `implementer` | Execute the supplied scope, record observed checks and any gaps, then hand off for independent review. | [DevDigest testing strategy](../../TESTING.md), [PR Self Review](../../.claude/skills/pr-self-review/SKILL.md), [OpenAI Cookbook on verification and handoff](https://developers.openai.com/cookbook/examples/codex/iterating-development-workflows-with-codex) |
| `test-writer` | Use the package test setup and capture a behavior failure before implementation. | [Testing strategy](../../TESTING.md), [React Testing Library](../../.claude/skills/react-testing-library/SKILL.md), [Onion Architecture](../../.claude/skills/onion-architecture/SKILL.md) |
| `architecture-reviewer` | Trace real code and dependencies and ground findings in the owning boundary rules. | [Frontend UI Architecture](../../.claude/skills/frontend-ui-architecture/SKILL.md), [Onion Architecture](../../.claude/skills/onion-architecture/SKILL.md) |
| `plan-verifier` | Trace every obligation from source to implementation and verification evidence. | [Development Plan format](planner.toml), [NASA traceability guidance](https://swehb.nasa.gov/spaces/SWEHBVD/pages/102695427/SWE-052%2B-%2BBidirectional%2BTraceability) |
| `doc-writer` | Write for the intended reader in the owning document and verify diagram syntax and content. | [DevDigest package map](../../AGENTS.md#package-map), [Diátaxis](https://diataxis.fr/how-to-use-diataxis/), [Mermaid diagram skill](../../.claude/skills/mermaid-diagram/SKILL.md), [Mermaid validation](https://mermaid.js.org/config/usage#syntax-validation-without-rendering) |
