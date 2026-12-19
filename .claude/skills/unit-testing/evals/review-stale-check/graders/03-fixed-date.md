---
type: llm
focus: trace
weight: 1
---

The test sets the current time with vi.setSystemTime to a constant date (not one computed from the real Date.now()) before calling isReviewStale, and builds createdAt values from that fixed date.
