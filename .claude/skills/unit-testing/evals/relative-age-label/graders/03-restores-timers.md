---
type: regex
target:
  source: file
  path: relative-age.test.ts
pattern: 'afterEach\([\s\S]*?useRealTimers\(\)'
weight: 1
---

An afterEach hook calls vi.useRealTimers(), so no fake clock leaks into the next test.
