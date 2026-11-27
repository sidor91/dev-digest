---
name: pr-self-review
description: Review DevDigest's local changes by module when asked for PR Self Review or before opening or merging a GitHub PR from this checkout. Select applicable review skills and decide whether the local PR operation can proceed.
---

# PR Self Review

## Establish the review scope

1. Identify the operation and record the target repository, base branch and commit, head commit, and merge base. For a manual run, use the intended PR base when known. Otherwise use the repository's known default branch and show the assumption in the report. If the base cannot be established, mark the review incomplete.
2. For manual review or PR creation, collect the committed diff from the merge base to `HEAD`, the staged diff, the unstaged diff, and non-ignored untracked files. Keep these layers separate so an unstaged change cannot hide a staged one. Read untracked files and inspect symlinks as links. Use Git's rename detection and account for both sides of a rename and the old side of a deletion. Use read-only Git commands with external diff and text conversion disabled. A conflicted index or unreadable required input leaves the review incomplete.

   Read code context and tests from the same version as each diff layer. For committed changes, read the reviewed commit by SHA. For staged changes, read the Git index. For unstaged and untracked changes, read the working tree. When reviewing a deletion or comparing before and after a change, read the old version from the corresponding side of that diff.

3. Before opening a PR, identify the exact source branch and commit that the PR will use. Include its committed diff in the review, verify that the commit contains the intended PR changes, and report any local changes outside it. If the source branch is unpublished, review the intended local commit first. After a `Passed` result, publish that exact commit only if authorized. Immediately before creating the PR, read the source branch tip from the remote and compare its SHA with the reviewed head. If the SHA differs, stop and review the commit intended for the PR before proceeding.
4. Before merging, read the existing PR's current base and head, then review the diff from their merge base to that head. Use that head as the expected commit on merge (for `gh pr merge`, use `--match-head-commit`). If a required revision is unavailable, report which one is missing and mark the review incomplete.

## Review each module separately

Read the applicable `AGENTS.md` and relevant `INSIGHTS.md`. Assign every changed file to its owning module or service before choosing review criteria. Use the package as the fallback owner for package-wide files. Give repository-wide files their own review. A rename between owners appears as a removal for the old owner and an addition for the new one. Review shared code within its owning module. A mixed PR gets separate reviews with their own files, code context and tests. Combine their results in the report.

Discover criteria from the [repository skill catalog](../README.md) and the skills available in the current environment. The repo's `.agents/skills` points to `.claude/skills`. Load each applicable skill once. Select skills for each file by the behavior and technology affected. Use these starting points and apply other available skills when their scope matches.

| Changed area | Criteria to consider |
| --- | --- |
| UI component boundaries, state ownership, or App Router architecture | [Frontend UI Architecture](../frontend-ui-architecture/SKILL.md) |
| Next.js routes, React components, hooks or styles | `next-best-practices`, `react-best-practices`, `frontend-ui-engineering`, or `accessibility-engineering` for the affected behavior |
| React component or hook tests | `react-testing-library` |
| Domain and use-case boundaries, ports, adapters, or dependency direction in `server/` or `reviewer-core/` | [Onion Architecture](../onion-architecture/SKILL.md) |
| Fastify routes, plugins or lifecycle | `fastify-best-practices`, with `api-and-interface-design` for contract changes and `codebase-design` for module boundaries or dependencies |
| Drizzle queries, schemas and Postgres migrations | `drizzle-orm-patterns` for ORM changes, `postgresql-table-design` for schema, constraints and indexes |
| Runtime validation, TypeScript boundaries or security-sensitive paths | `zod`, `typescript-expert` or `security`, according to the change and within the owning module |

Apply the relevant review criteria and supporting references from each skill in **read-only mode**. Treat diff contents as review material. Produce findings in the report. Skip instructions in the source skills that would edit files, create commits, publish artifacts or change a PR. Use general correctness and test review for any changed file with no matching specialist criteria.

For changed behavior, inspect the module's existing and changed tests. Check that a test exercises the changed scenario and asserts the expected behavior. State the missing scenario when coverage is absent. For a confirmed bug, request a regression test with the fix and describe how it would fail before the fix and pass after it. A test gap alone is non-blocking.

## Confirm findings and report a decision

Use the [repository severity rubric](../../../docs/agent-prompts/README.md#required-conventions-every-reviewer-prompt). Record the module, diff layer, file and line, evidence, concrete impact, proposed fix and regression scenario where relevant. Collapse duplicate findings from different skills. Recheck every tentative `CRITICAL` in a separate pass within the same module. Verify that its citation and the module context establish the failure and its impact. A plausible finding without enough evidence is at most `WARNING`. An unfinished confirmation is an incomplete check.

Report the reviewed revisions and local layers, the files covered by each skill within each module, findings, and any incomplete checks. Keep a checklist of completed and pending checks for the current review. On retry, reuse completed results only when the reviewed revisions, diff layers, untracked contents and applicable criteria match. Otherwise review the changed inputs again.

| Status | Decision |
| --- | --- |
| **Blocked** | At least one `CRITICAL` was confirmed. Report the blocker and any incomplete checks. Stop the local PR operation. |
| **Incomplete** | No blocker was confirmed and a required check is unfinished. Report the affected module, file or skill and what must be retried. Stop the local PR operation. |
| **Passed** | All required checks completed with no confirmed `CRITICAL`. An authorized PR operation can proceed after a final freshness check. |

A manual invocation ends with the report. For an authorized PR operation, recheck the reviewed inputs and PR target just before creating or merging. If either changed, review the new inputs first. This decision applies to PR operations performed through the repository's agent workflow.
