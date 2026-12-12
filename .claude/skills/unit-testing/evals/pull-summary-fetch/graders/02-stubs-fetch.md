---
type: regex
target:
  source: file
  path: pull-summary.test.ts
pattern: 'vi\.stubGlobal\(\s*[''"]fetch[''"]|vi\.spyOn\(\s*globalThis\s*,\s*[''"]fetch[''"]'
weight: 1
---

The test replaces the global fetch with vi.stubGlobal or vi.spyOn on globalThis.fetch, so no request reaches the network.
