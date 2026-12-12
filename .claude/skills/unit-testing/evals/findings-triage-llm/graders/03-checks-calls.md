---
type: regex
target:
  source: file
  path: triage.test.ts
pattern: '(?<!mock)\.calls\b'
weight: 1
---

The test reads what triageFindings sent to the model through the .calls list of the provider.
