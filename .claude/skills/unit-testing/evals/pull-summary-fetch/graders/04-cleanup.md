---
type: regex
target:
  source: file
  path: pull-summary.test.ts
pattern: 'afterEach\((?=[\s\S]*?unstubAllEnvs\(\))(?=[\s\S]*?(unstubAllGlobals|restoreAllMocks)\(\))(?=[\s\S]*?useRealTimers\(\))'
weight: 1
---

The test has an afterEach hook, and after it the file calls vi.unstubAllEnvs(), vi.unstubAllGlobals() or vi.restoreAllMocks(), and vi.useRealTimers(), so every global change is undone.
