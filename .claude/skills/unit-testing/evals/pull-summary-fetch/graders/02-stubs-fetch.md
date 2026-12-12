---
type: llm
focus: trace
weight: 1
---

The test replaces the global fetch (vi.stubGlobal or vi.spyOn on globalThis.fetch), so no request reaches the network, and it does not vi.mock the pull-summary module itself.
