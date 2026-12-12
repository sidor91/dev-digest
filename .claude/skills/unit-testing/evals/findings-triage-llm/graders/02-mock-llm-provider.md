---
type: llm
focus: trace
weight: 1
---

The test passes a MockLLMProvider imported from server/src/adapters/mocks.ts as the llm argument, not a hand-written provider object or a vi.fn() stub of completeStructured.
