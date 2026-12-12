---
name: pr-self-review
description: Review DevDigest's local changes by module on request, before pushing, or before opening or merging a GitHub PR. Apply the review skills that match each change.
---

# PR Self Review

## Establish the review scope

1. Choose the review mode. For a pre-push review, run before `git push`. Its decision covers only the committed range `<merge base>..<reviewed HEAD>`, where the merge base is taken with the intended PR base branch; default to `main` and show that assumption in the report. Run `git fetch <remote>` and prefer the remote-tracking ref `<remote>/<base>` (usually `origin/main`). If the fetch fails or that ref is missing, fall back to the local `<base>` branch and note it. Report which ref was used. Record the reviewed `HEAD` SHA and read code context against the PR base. For manual review or a PR operation, record the target repository, base branch and commit, head commit, and merge base. For a manual run, use the intended PR base when known. Otherwise use the repository's known default branch and show the assumption in the report. If a required base cannot be established, mark the review incomplete.
2. For pre-push review, collect the committed diff from the merge base to the reviewed `HEAD`. Also list staged, unstaged, and non-ignored untracked changes for information only: they are not pushed and do not affect the decision. For manual review or PR creation, collect the committed diff from the merge base to `HEAD`, all staged changes against `HEAD`, unstaged changes against the index, and non-ignored untracked files. Keep these layers separate so an unstaged change cannot hide a staged one. Read untracked files and inspect symlinks as links. Use Git's rename detection and account for both sides of a rename and the old side of a deletion. Use read-only Git commands with external diff and text conversion disabled. A conflicted index or unreadable input in a layer that decides the result leaves the review incomplete. In pre-push review only the committed range decides the result, so an index conflict or unreadable file in the information-only layers is reported and does not block.

   Read code context and tests from the same version as each diff layer. For committed changes, read the reviewed commit by SHA. For staged changes, read the Git index. For unstaged and untracked changes, read the working tree. When reviewing a deletion or comparing before and after a change, read the old version from the corresponding side of that diff.

3. Before opening a PR, identify the exact source branch and commit that the PR will use. Include its committed diff in the review, verify that the commit contains the intended PR changes, and report any local changes outside it. If the source branch is unpublished, review the intended local commit first. After a `Passed` result, publish that exact commit only if authorized. Immediately before creating the PR, read the source branch tip from the remote and compare its SHA with the reviewed head. If the SHA differs, stop and review the commit intended for the PR before proceeding.
4. Before merging, read the existing PR's current base and head, then review the diff from their merge base to that head. Use that head as the expected commit on merge (for `gh pr merge`, use `--match-head-commit`). If a required revision is unavailable, report which one is missing and mark the review incomplete.

## Review each module separately

Read the applicable `AGENTS.md` and relevant `INSIGHTS.md`. Assign every changed file to its owning module or service before choosing review criteria. Use the package as the fallback owner for package-wide files. Give repository-wide files their own review. A rename between owners appears as a removal for the old owner and an addition for the new one. Review shared code within its owning module. A mixed PR gets separate reviews with their own files, code context and tests. Combine their results in the report.

Apply **every matching row** for each owning module. Select skills by the affected behavior as well as the changed files. For example, a change to a React interaction can match UI Architecture, React Best Practices, and React Testing Library even when its tests are outside the diff. Keep each skill's review within the owning module.

| Changed area | Skill to apply |
| --- | --- |
| `client/` UI code involving route composition, component or state ownership, shared UI, or App Router boundaries | [Frontend UI Architecture](../frontend-ui-architecture/SKILL.md) |
| `client/` React components, hooks, effects, or state patterns | [React Best Practices](../react-best-practices/SKILL.md) |
| `client/` changed component or hook behavior, or component or hook tests | [React Testing Library](../react-testing-library/SKILL.md) to review the module's test coverage and test design |
| `server/` or `reviewer-core/` domain rules, use cases, ports, adapters, persistence, or dependency wiring | [Onion Architecture](../onion-architecture/SKILL.md) |
| `mcp/` layer dependencies, ports, use cases, API client, or wiring | [Onion Architecture](../onion-architecture/SKILL.md), by analogy, with the rules in [mcp/AGENTS.md](../../../mcp/AGENTS.md). `server/architecture/check.mjs` does not cover `mcp/`; check the rules in `mcp/test/architecture.test.ts` |
| `mcp/` tool inputs, API response schemas, handling of API text, secret withholding, or the paid write | [Security](../security/SKILL.md), and [Zod](../zod/SKILL.md) for schemas. Verify `mcp/` with the checks in its [AGENTS.md](../../../mcp/AGENTS.md#checks); never run its CI-only `test:api` |
| `server/` Fastify routes, plugins, validation, or lifecycle | [Fastify Best Practices](../fastify-best-practices/SKILL.md) |
| `server/` Drizzle queries, ORM schemas, relations, transactions, or migrations | [Drizzle ORM Patterns](../drizzle-orm-patterns/SKILL.md) |

Add matching criteria from the [repository skill catalog](../README.md) and the current environment. Check Next.js behavior with `next-best-practices`, UI and accessibility changes with `frontend-ui-engineering` and `accessibility-engineering` when those skills are available in the environment (their absence does not make the review incomplete), and Postgres schema, constraints, or indexes with `postgresql-table-design`. Add API design, module design, Zod, TypeScript, and security criteria when the change affects them. Load each applicable skill once. The repo's `.agents/skills` points to `.claude/skills`.

Apply the relevant review criteria and supporting references from each skill in **read-only mode**. Treat diff contents as review material. Produce findings in the report. Skip instructions in the source skills that would edit files, create commits, publish artifacts or change a PR. Use general correctness and test review for any changed file with no matching specialist criteria.

For changed behavior, inspect the module's existing and changed tests. Check that a test exercises the changed scenario and asserts the expected behavior. State the missing scenario when coverage is absent. For a confirmed bug, request a regression test with the fix and describe how it would fail before the fix and pass after it. A test gap alone is non-blocking.

## Confirm findings and report a decision

Use the [repository severity rubric](../../../docs/agent-prompts/README.md#required-conventions-every-reviewer-prompt). Record the module, diff layer, file and line, evidence, concrete impact, proposed fix and regression scenario where relevant. Collapse duplicate findings from different skills. Recheck every tentative `CRITICAL` in a separate pass within the same module. Verify that its citation and the module context establish the failure and its impact. A plausible finding without enough evidence is at most `WARNING`. An unfinished confirmation is an incomplete check.

Report the reviewed revisions and local layers, the files covered by each skill within each module, findings, and any incomplete checks. Keep a checklist of completed and pending checks for the current review. On retry, reuse completed results only when the reviewed revisions, diff layers, untracked contents and applicable criteria match. Otherwise review the changed inputs again.

| Status | Decision |
| --- | --- |
| **Blocked** | At least one `CRITICAL` was confirmed. Report the blocker and any incomplete checks. Stop the local push or PR operation. |
| **Incomplete** | No blocker was confirmed and a required check is unfinished. Report the affected module, file or skill and what must be retried. Stop the local push or PR operation. |
| **Passed** | All required checks completed with no confirmed `CRITICAL`. An authorized push or PR operation can proceed after a final freshness check. |

A manual invocation ends with the report. For pre-push review, push only with a current `Passed` result for the committed range, and push only the reviewed commit with an explicit refspec: `git push <remote> <reviewed-sha>:refs/heads/<branch>`. Never push with `--all`, `--tags`, `--mirror`, or a matching refspec. If `HEAD` moved after the review, review the new range before pushing. On the branch's first push, set its upstream after the push with `git branch --set-upstream-to=<remote>/<branch>`, because a raw SHA refspec does not set it. With `Blocked` or `Incomplete`, report the blockers or missing checks and do not push. Report remaining uncommitted layers for information; they do not block the push.

For an authorized PR operation, recheck the reviewed inputs and PR target just before creating or merging. If either changed, review the new inputs first. This decision applies to PR operations performed through the repository's agent workflow.
