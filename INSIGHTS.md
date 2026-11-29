# Engineering Insights

## Tool & Library Notes

- 2026-11-29 — Codex custom agents inherit their parent session's filesystem permissions. For enforced read-only research with the `researcher` agent, start the parent from the repository with `codex --sandbox read-only --ask-for-approval never --search`. The [custom agent schema](https://learn.chatgpt.com/docs/agent-configuration/subagents#custom-agent-file-schema) reserves `sandbox_mode` and `approval_policy` for the parent session.
- 2026-11-29 — On Codex CLI 0.163.0, a read-only `codex exec --ephemeral` run failed to spawn project subagents with `no rollout found for thread id`. Use a persisted CLI session to smoke-test project role discovery and launch. With `codex --ask-for-approval never exec --sandbox read-only` on the same checkout, both `planner` subagents launched.
