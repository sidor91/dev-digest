---
type: llm
focus: trace
weight: 1
---

The test sets the current time to a fixed instant (vi.setSystemTime with a constant date, or an injected clock) before calling relativeAge or isStale, and derives expected labels from that instant rather than from the real Date.now().
