---
type: regex
target:
  source: file
  path: triage.test.ts
pattern: 'import\s*\{[^}]*\bMockLLMProvider\b[^}]*\}\s*from\s*[''"][^''"]*server/src/adapters/mocks(\.js|\.ts)?[''"]'
weight: 1
---

The test imports MockLLMProvider from server/src/adapters/mocks.ts.
