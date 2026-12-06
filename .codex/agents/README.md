# DevDigest Codex agents

Use the TOML definitions below to see the full instructions for each project role.

Each role has a Claude Code mirror in [`.claude/agents/<role>.md`](../../.claude/agents/) with the same instructions. Change both files in the same commit. The Claude mirrors set their access in frontmatter: `researcher`, `implementation-planner`, `architecture-reviewer`, and `plan-verifier` cannot edit files. `spec-creator` writes only in `docs/prd/`, `docs/specs/`, `docs/adr/`, and the existing `specs/` folders of `client`, `server`, `reviewer-core`, and `mcp`, enforced by a PreToolUse hook in Claude Code. See the [Claude Code section](../../CLAUDE.md#claude-code) for launching them.

| Agent | Responsibility | Codex model and reasoning effort | Claude Code model and effort | Input | Output |
| --- | --- | --- | --- | --- | --- |
| [`researcher`](researcher.toml) | Investigates DevDigest or an external question and checks its evidence. | `gpt-6.1-terra`, effort resolved at launch | `sonnet`; `/sdd` requests `opus` once for a question about which approach to take and why | A concrete question with scope and a revision, version, or date range where relevant. | An evidence report in chat with conclusions, citations, and open questions. |
| [`spec-creator`](spec-creator.toml) | Writes draft PRDs, feature specs with EARS acceptance criteria, and ADRs, and returns questions and proposals for the user. | `gpt-6.1-sol`, `high` | `opus`, `high` | The request, any `researcher` findings, design file paths, and the creation date. | Blocking questions and research requests first; then draft documents in `docs/prd/`, `docs/specs/`, `docs/adr/`, or a package `specs/` folder, with open questions and proposals in chat. |
| [`implementation-planner`](implementation-planner.toml) | Reviews the supplied requirements, asks the user's questions and the execution mode, recommends improvements, and turns the requirements into an implementable plan. Writes no specifications. | `gpt-6.1-sol`, `high` | `opus`, `high` | A specification, ticket, or task with acceptance criteria, any answers from the user, and the relevant checkout. | A requirements review with questions and recommendations, then a Markdown Development Plan in chat with cited acceptance criteria, ordered steps, skill paths, execution, and verification. |
| [`implementer`](implementer.toml) | Executes the supplied plan test-first, one acceptance criterion or behavior at a time, and verifies its own changes. | `gpt-6.1-terra`, `high` | `sonnet`, `high`; `/sdd` may request `opus` for a large plan | The Development Plan, the criterion to take next, and the checkout it applies to. | A workspace diff and a Markdown implementation report with RED and GREEN evidence per criterion, applied skills, check results, deviations, and blockers. |
| [`test-writer`](test-writer.toml) | Manual use only, for example to reproduce a bug with a failing test before a fix. Not part of the default chain. Writes focused UI and backend tests using the existing package setup. | `gpt-6.1-terra`, effort resolved at launch | `sonnet` | A behavior or acceptance criterion, the public interface to exercise, and authorized test paths. | Test changes and a RED report with the failing assertion, applied skills, and rerun command. |
| [`architecture-reviewer`](architecture-reviewer.toml) | Traces UI, backend, and package boundaries in a read-only session. | `gpt-6.1-sol`, effort resolved at launch | `opus` | A diff or snapshot and any specific architecture questions. | Findings with the rule, file and line, dependency path, impact, and suggested correction. |
| [`plan-verifier`](plan-verifier.toml) | Checks every item in the plan and requirements against the implementation. | `gpt-6.1-terra`, effort resolved at launch | `sonnet` | The full plan, requirements, approved changes, reviewed checkout, and check results. | An item-by-item matrix with code evidence, check outcomes, status, and gaps. |
| [`doc-writer`](doc-writer.toml) | Documents features and proposals in the owning docs, with validated diagrams. | `gpt-6.1-terra`, effort resolved at launch | `sonnet` | The implementation, plan or other source material, audience, and authorized docs scope. | Documentation changes with their destination, source evidence, and validation results. |

## Permissions

Codex subagents inherit the parent session's sandbox and approval policy. Set the sandbox in the parent before delegation. [Codex sandbox and approval controls](https://learn.chatgpt.com/docs/agent-configuration/subagents#approvals-and-sandbox-controls)

- Use a `read-only` parent session for `researcher`, `implementation-planner`, `architecture-reviewer`, and `plan-verifier`. Set `--ask-for-approval never` in CLI reviews. For `architecture-reviewer`, configure inherited external tools for read access or leave them disabled. Its role disables permission requests, apps, and plugins. [MCP tool permissions](https://learn.chatgpt.com/docs/extend/mcp?surface=cli#configuration-reference)
- Use a `workspace-write` parent session for `spec-creator`. Codex cannot restrict a custom agent to paths, so its write limits are in its instructions only. Check `git status` after each run and revert anything outside `docs/prd/`, `docs/specs/`, `docs/adr/`, and the existing `specs/` folders of `client`, `server`, `reviewer-core`, and `mcp` (not `e2e/specs/`).
- Use a `workspace-write` parent session for `implementer`, `doc-writer`, and `test-writer` when used manually, when making authorized edits and running local checks. Commits, pushes, PR operations, and deployment require separate authorization.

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

The [`/sdd` skill](../../.claude/skills/sdd/SKILL.md) runs these steps with
user gates for the spec, the plan, and the choice of review fixes. In its
single-agent mode the parent session replaces only step 3; the reviewers,
`doc-writer`, and the completion review still run.

1. Send the request, any `researcher` findings, the design file paths, and the
   creation date to `spec-creator`. While blocking questions or research
   requests remain, it writes no draft: run `researcher` for each research
   request, in parallel when the questions are independent, ask the user the
   questions, and send the findings and answers back to the same
   `spec-creator`. When no blocking question remains, it writes the drafts
   with non-blocking questions marked `[NEEDS CLARIFICATION: ...]`; ask the
   user those and send the answers back. Ask the user to approve each draft
   explicitly and pass the approval to `spec-creator`, which then sets
   `approved` (`accepted` for an ADR), and delete any moved draft it reports.
   Skip this step for small changes with no
   new user-visible behavior or module contract.
2. Send the approved spec (or, for a small change, the ticket or task) and any
   `researcher` findings to `implementation-planner`. It reviews the
   requirements and returns questions for the user, including whether to run
   multi-agent or single-agent. Ask the user and send the answers back. The
   Development Plan identifies the public interfaces, expected behavior, and
   verification steps. In single-agent mode the parent session executes the
   plan itself instead of steps 3 to 5 and then runs the completion review.
3. Give `implementer` each criterion in turn. It writes one test through the
   interface named in the plan, records the observed RED failure, implements
   the smallest change, and reruns the same test for GREEN before taking the
   next criterion.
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
| `spec-creator` | Ask blocking questions and request research before drafting; write drafts in the document folders or the owning package's `specs/`, with EARS acceptance criteria tied to their source, provenance tags, and open questions instead of assumptions. | [Spec guide](../../docs/specs/README.md), [EARS](https://alistairmavin.com/ears/), [Mavin et al., "Easy Approach to Requirements Syntax (EARS)", RE'09](https://doi.org/10.1109/RE.2009.9), [Nygard, "Documenting Architecture Decisions"](https://www.cognitect.com/blog/2011/11/15/documenting-architecture-decisions), [Claude Code hooks](https://code.claude.com/docs/en/hooks), [Claude Code sub-agents](https://code.claude.com/docs/en/sub-agents), [Codex subagents](https://learn.chatgpt.com/docs/agent-configuration/subagents) |
| `implementation-planner` | Plan against the supplied requirements without writing them. Raise ambiguous or conflicting requirements as questions for the user. Trace module and contract ownership and describe how to verify each cited acceptance criterion. | [DevDigest architecture](../../README.md#architecture), [OpenAI Cookbook on staged development](https://developers.openai.com/cookbook/examples/codex/iterating-development-workflows-with-codex) |
| `implementer` | Work test-first per criterion with the package test setup: record an observed RED failure before code and GREEN after. Execute the supplied scope, record observed checks and any gaps, then hand off for independent review. | [DevDigest testing strategy](../../TESTING.md), [React Testing Library](../../.claude/skills/react-testing-library/SKILL.md), [Onion Architecture](../../.claude/skills/onion-architecture/SKILL.md), [PR Self Review](../../.claude/skills/pr-self-review/SKILL.md), [OpenAI Cookbook on verification and handoff](https://developers.openai.com/cookbook/examples/codex/iterating-development-workflows-with-codex) |
| `test-writer` | Manual use only. Use the package test setup and capture a behavior failure before a fix. | [Testing strategy](../../TESTING.md), [React Testing Library](../../.claude/skills/react-testing-library/SKILL.md), [Onion Architecture](../../.claude/skills/onion-architecture/SKILL.md) |
| `architecture-reviewer` | Trace real code and dependencies and ground findings in the owning boundary rules. | [Frontend UI Architecture](../../.claude/skills/frontend-ui-architecture/SKILL.md), [Onion Architecture](../../.claude/skills/onion-architecture/SKILL.md) |
| `plan-verifier` | Trace every obligation from source to implementation and verification evidence. | [Development Plan format](implementation-planner.toml), [NASA traceability guidance](https://swehb.nasa.gov/spaces/SWEHBVD/pages/102695427/SWE-052%2B-%2BBidirectional%2BTraceability) |
| `doc-writer` | Write for the intended reader in the owning document and verify diagram syntax and content. | [DevDigest package map](../../AGENTS.md#package-map), [Diátaxis](https://diataxis.fr/how-to-use-diataxis/), [Mermaid diagram skill](../../.claude/skills/mermaid-diagram/SKILL.md), [Mermaid validation](https://mermaid.js.org/config/usage#syntax-validation-without-rendering) |
