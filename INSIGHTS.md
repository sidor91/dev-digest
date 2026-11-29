# Engineering Insights

## Tool & Library Notes

- 2026-11-29 — Codex custom agents inherit their parent session's filesystem permissions. For enforced read-only research with the `researcher` agent, start the parent from the repository with `codex --sandbox read-only --ask-for-approval never --search`. The [custom agent schema](https://learn.chatgpt.com/docs/agent-configuration/subagents#custom-agent-file-schema) reserves `sandbox_mode` and `approval_policy` for the parent session.
