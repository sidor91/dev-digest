# DevDigest Codex agents

Use the TOML definitions below to see the full instructions for each project role.

| Agent | Responsibility | Model and reasoning effort | Input | Output |
| --- | --- | --- | --- | --- |
| [`researcher`](researcher.toml) | Investigates DevDigest or an external question and checks its evidence. | `gpt-6.1-terra`, effort resolved at launch | A concrete question with scope and a revision, version, or date range where relevant. | An evidence report in chat with conclusions, citations, and open questions. |
| [`planner`](planner.toml) | Traces module ownership and turns a task into an implementable plan. | `gpt-6.1-sol`, `high` | A task or specification and the relevant checkout. | A Markdown Development Plan in chat with acceptance criteria, ordered steps, skill paths, and verification. |
| [`implementer`](implementer.toml) | Executes the supplied plan across the affected packages and verifies its own changes. | `gpt-6.1-terra`, `high` | The Development Plan and the checkout it applies to. | A workspace diff and a Markdown implementation report with applied skills, check results, deviations, and blockers. |

## Permissions

Codex subagents inherit the parent session's sandbox and approval policy. Set the sandbox in the parent before delegation. [Codex sandbox and approval controls](https://learn.chatgpt.com/docs/agent-configuration/subagents#approvals-and-sandbox-controls)

- Use a `read-only` parent session for `researcher` and `planner`. For enforced read-only access in the CLI, also set `--ask-for-approval never`. `researcher` reads the checkout and external sources. `planner` reads the checkout and project guidance. Both disable `request_permissions_tool`.
- Use a `workspace-write` parent session for `implementer` when making authorized edits and running local checks. Commits, pushes, PR operations, and deployment require separate authorization.

## Handoffs

Call `researcher` when a question needs evidence. Pass the task and any relevant findings to `planner`, then pass its Development Plan to `implementer`. After implementation and verification, the caller coordinates independent architecture and security review and runs the completion pass. [PR Self Review](../../.claude/skills/pr-self-review/SKILL.md)

## Sources for planner and implementer

| Role | Rule in the agent definition | Sources |
| --- | --- | --- |
| Both | Use the root and affected package guidance, read local insights, and open the implementation skills that match the change. | [DevDigest instructions](../../AGENTS.md), [Engineering Insights](../../.claude/skills/engineering-insights/SKILL.md), [DevDigest skill catalog](../../.claude/skills/README.md#catalog), [OpenAI Build skills](https://learn.chatgpt.com/docs/build-skills) |
| `planner` | Trace module and contract ownership. Define observable acceptance criteria and describe how to verify them. | [DevDigest architecture](../../README.md#architecture), [OpenAI Cookbook on staged development](https://developers.openai.com/cookbook/examples/codex/iterating-development-workflows-with-codex) |
| `implementer` | Execute the supplied scope, record observed checks and any gaps, then hand off for independent review. | [DevDigest testing strategy](../../TESTING.md), [PR Self Review](../../.claude/skills/pr-self-review/SKILL.md), [OpenAI Cookbook on verification and handoff](https://developers.openai.com/cookbook/examples/codex/iterating-development-workflows-with-codex) |
