# Skills

Reusable AI skills that provide specialized knowledge and workflows. Canonical location is `.claude/skills/` with a symlink at `.agents/skills → ../.claude/skills` for Codex. Shared with the team via version control.

## Catalog

The `spec-creator`, `implementation-planner`, and `implementer` roles ([Codex](../../.codex/agents/README.md) and [Claude Code](../agents/)) follow [Engineering Insights](engineering-insights/SKILL.md) at the start of every task.

For each planning or implementation step, open only the implementation skills whose rows match the affected behavior or files. Multiple rows can apply. `implementation-planner` reads the matching skills to capture implementation constraints and lists their paths in the plan. `implementer` checks the selection against the current code and reads the relevant skills before the corresponding changes.

| Change or task | Skill |
|----------------|-------|
| Backend behavior or dependencies in `server/` or `reviewer-core/`, including domain rules, use cases, ports, adapters, and dependency wiring | [onion-architecture](onion-architecture/SKILL.md) |
| Layer dependencies, ports, use cases, the API client, or wiring in `mcp/` | [onion-architecture](onion-architecture/SKILL.md), by analogy, with the dependency direction in [mcp/AGENTS.md](../../mcp/AGENTS.md). Its boundaries are checked by [mcp/test/architecture.test.ts](../../mcp/test/architecture.test.ts), not by `server/architecture/` |
| Fastify routes, plugins, request validation, serialization, or lifecycle hooks | [fastify-best-practices](fastify-best-practices/SKILL.md) |
| Drizzle queries, ORM schemas, relations, transactions, or migrations | [drizzle-orm-patterns](drizzle-orm-patterns/SKILL.md) |
| PostgreSQL tables, column types, constraints, or indexes | [postgresql-table-design](postgresql-table-design/SKILL.md) |
| Changes specific to Next.js only, such as App Router routes or layouts, server/client component boundaries, framework-level data loading or caching, or metadata | [next-best-practices](next-best-practices/SKILL.md) |
| DevDigest UI code placement, component composition, state ownership, or frontend module boundaries | [frontend-ui-architecture](frontend-ui-architecture/SKILL.md) |
| React components, hooks, effects, or state management | [react-best-practices](react-best-practices/SKILL.md) |
| React component or hook behavior that needs coverage, or changes to its tests | [react-testing-library](react-testing-library/SKILL.md) |
| Unit tests in `*.test.ts`: the clock, cleanup, what to replace, the LLM, dynamic output, and assertion comments | [unit-testing](unit-testing/SKILL.md) |
| Zod schemas, parsing, validation, or inferred contract types | [zod](zod/SKILL.md) |
| Complex TypeScript types, TypeScript tooling, or TypeScript migrations | [typescript-expert](typescript-expert/SKILL.md) |
| API endpoints, authentication, authorization, untrusted input, uploads, or secrets | [security](security/SKILL.md) for implementation guidance. In `/sdd`, the `reviewer` role runs the independent security review after implementation. |
| Mermaid diagrams requested for the deliverable | [mermaid-diagram](mermaid-diagram/SKILL.md) |
| Requested review, or review before pushing, or opening or merging a PR | [pr-self-review](pr-self-review/SKILL.md). After implementation, the caller runs `scripts/verify.sh`; PR Self Review runs before a push or a PR. |

[sdd](sdd/SKILL.md) is a user-started workflow, not an implementation skill for subagents. It runs a change end to end through spec, plan, test-first implementation with a new `implementer` per plan task, `scripts/verify.sh`, one combined `reviewer` pass, docs, and a final `scripts/verify.sh`, with user approval gates. It checks the session's start folder, role hooks, and installed packages with `node scripts/sdd-preflight.mjs`, and reports the run's token use by role with `node scripts/sdd-usage.mjs`. PR Self Review is not part of it; run it before a push or a PR. Start it with `/sdd` in Claude Code or by naming the skill in Codex; the main session orchestrates the roles.

[workflow-retro](workflow-retro/SKILL.md) is a user-started retrospective of a finished multi-agent run such as `/sdd`. It reports token use, agents and their launch order, rework, failed tool calls, and files read by several agents, from the session's context or, with `deep`, from the transcripts through `node scripts/workflow-retro.mjs`. It writes one ledger file per run in `docs/retro/ledger/` and proposes changes to roles, skills, and workflow stages, applying only those the user picks. No hook, role, or other skill starts it; `.claude/agent-config.test.mjs` checks that.

## What Are Skills?

Skills are modular packages that extend the AI agent with specialized knowledge and workflows. Unlike rules (always applied) or agents (invoked for specific tasks), skills are loaded on-demand when the agent determines they're relevant.

### Skills vs Rules vs Commands vs Agents

| Type | Scope | Loaded | Purpose |
|------|-------|--------|---------|
| **Rules** (`.mdc`) | Project conventions | Always or by file pattern | Persistent guardrails |
| **Commands** (`.md`) | User actions | On `/command` invocation | Slash commands |
| **Skills** (`.md`) | Domain knowledge | On-demand by agent | Specialized knowledge |
| **Agents** (`.md`) | Workflows | Via Task tool | Subagent orchestration |

## Creating New Skills

Each skill has:

- `SKILL.md` — Main skill file with rules and conventions (required)
- `examples.md` — Code examples showing good/bad patterns (recommended)
- `references.md` — Sources and rationale (optional)
