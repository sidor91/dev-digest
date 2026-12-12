---
type: llm
focus: trace
weight: 1
---

An afterEach hook undoes every global change the tests make: vi.unstubAllGlobals() or vi.restoreAllMocks() for fetch, vi.unstubAllEnvs() for the environment, and vi.useRealTimers() if fake timers are used.
