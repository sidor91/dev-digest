---
tags: [skill-creator, unit-testing]
max_turns: 30
timeout_seconds: 900
allowed_tools: [Read, Glob, Grep, Skill, Write, Edit, Bash]
---

fetchPullSummary in pull-summary.ts loads a PR from the GitHub API and turns it into the summary we cache. Write unit tests for it in pull-summary.test.ts next to the file. Cover the happy path, a missing token, and an error status from GitHub.

Input files: pull-summary.ts
