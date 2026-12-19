---
type: regex
target:
  source: file
  path: relative-age.test.ts
pattern: 'toMatch(Inline)?Snapshot'
match: not_contains
weight: 1
---

The test uses neither toMatchSnapshot nor toMatchInlineSnapshot.
