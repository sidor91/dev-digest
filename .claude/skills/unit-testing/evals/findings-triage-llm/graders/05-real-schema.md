---
type: regex
target:
  source: file
  path: triage.test.ts
pattern: 'vi\.mock\(\s*[''"](zod|\./triage)'
match: not_contains
weight: 1
---

The test does not vi.mock zod or the triage module, so the real TriageSchema validates the fixture.
