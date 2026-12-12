---
type: llm
focus: trace
weight: 1
---

Every test that turns on fake timers is followed by vi.useRealTimers() in an afterEach hook (or an equivalent teardown that always runs), so no fake clock leaks into the next test.
