---
type: regex
target:
  source: file
  path: pull-summary.test.ts
pattern: 'process\.env(\.GITHUB_TOKEN|\[[''"]GITHUB_TOKEN[''"]\])\s*=(?!=)|delete\s+process\.env'
match: not_contains
weight: 1
---

The test never assigns to or deletes from process.env directly.
