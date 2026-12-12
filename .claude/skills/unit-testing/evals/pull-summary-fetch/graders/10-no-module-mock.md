---
type: regex
target:
  source: file
  path: pull-summary.test.ts
pattern: 'vi\.mock\(\s*[''"]\./pull-summary'
match: not_contains
weight: 1
---

The test does not vi.mock the pull-summary module itself.
