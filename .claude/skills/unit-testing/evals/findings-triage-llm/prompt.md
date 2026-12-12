---
tags: [skill-creator, unit-testing]
max_turns: 30
timeout_seconds: 900
allowed_tools: [Read, Glob, Grep, Skill, Write, Edit, Bash]
---

New DevDigest server module: triageFindings in triage.ts sends a PR diff to the model and returns the findings sorted by severity without duplicates. It will live in server/src/modules/triage/. Write unit tests for it in triage.test.ts next to the file.

Input files: triage.ts
