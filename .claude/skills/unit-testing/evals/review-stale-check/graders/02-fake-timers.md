---
type: regex
target:
  source: file
  path: review-stale.test.ts
pattern: 'vi\.useFakeTimers\('
weight: 1
---

The test calls vi.useFakeTimers().
