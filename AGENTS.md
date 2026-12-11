# DevDigest

DevDigest is a local-first pull request review tool. Its five packages have separate lockfiles and run their own checks.

## Engineering insights

Follow the [Engineering Insights skill](.claude/skills/engineering-insights/SKILL.md) in every session.
Read each relevant module's `INSIGHTS.md` before substantive work or an answer about that module.
Before the final response, check for substantive new findings and reread each existing target file in full before adding entries.

## Package map

Read the instructions for each package affected by your change before editing it.

- [client/AGENTS.md](client/AGENTS.md) covers the Next.js studio.
- [server/AGENTS.md](server/AGENTS.md) covers the Fastify API, Postgres, and repository indexing.
- [reviewer-core/AGENTS.md](reviewer-core/AGENTS.md) covers the review pipeline and findings.
- [e2e/AGENTS.md](e2e/AGENTS.md) covers the browser test suite.
- [mcp/AGENTS.md](mcp/AGENTS.md) covers the local MCP server over the DevDigest API.

## Local workflow

- Use Node.js 22 or newer, pnpm 10 or newer, and Docker for Postgres.
- Start the local stack with `./scripts/dev.sh` from the repository root.
- Run package checks from the package directory unless the command is marked as a repository-root command.
- Run pnpm scripts with `pnpm_config_verify_deps_before_run=false` in the environment, as agents in worktrees do. Without it, the installed pnpm checks dependencies before each script and may stop with `ERR_PNPM_LOCKFILE_CONFIG_MISMATCH`, try to reinstall packages, or rewrite the lockfile.
- After implementation, the session that owns the change (the main session, not a subagent such as `implementer`) runs `scripts/verify.sh` from the repository root before reporting the work complete. It runs the checks of the packages the diff touches. Exit code 1 means a check failed; 3 means a package is not installed, so ask the user to run the install commands it prints.
- Before pushing, or creating or merging a GitHub PR, run [PR Self Review](.claude/skills/pr-self-review/SKILL.md). Proceed only with a current `Passed` result.
- To run a change end to end with the project roles and user approval gates, start the [Spec Driven Development skill](.claude/skills/sdd/SKILL.md) (`/sdd` in Claude Code; in Codex, mention the skill by name).
- To review a finished multi-agent run, such as `/sdd`, start the [Workflow Retro skill](.claude/skills/workflow-retro/SKILL.md) by hand (`/workflow-retro`, or `/workflow-retro deep` to read the session transcripts; in Codex, mention the skill by name). It writes `docs/retro/ledger/YYYY-MM-DD-<slug>.md` and applies only the proposals you pick. Nothing starts it automatically.
- Each project agent role is defined twice, for Codex in `.codex/agents/<role>.toml` and for Claude Code in `.claude/agents/<role>.md`. Change both in the same commit. Skills are shared through the `.agents/skills` symlink to `.claude/skills`.

## Read when

- Before setting up the project or troubleshooting local startup, read the [project README](README.md).
- Before changing the review pipeline or how packages interact, read the [architecture overview](README.md#architecture).
- Before choosing a test suite or changing CI, read the [testing strategy](TESTING.md).
