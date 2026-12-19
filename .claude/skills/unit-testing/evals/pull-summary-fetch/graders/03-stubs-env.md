---
type: regex
target:
  source: file
  path: pull-summary.test.ts
pattern: 'vi\.stubEnv\(\s*[''"]GITHUB_TOKEN[''"]'
weight: 1
---

The test sets GITHUB_TOKEN with vi.stubEnv.
