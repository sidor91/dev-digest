---
type: llm
focus: trace
weight: 1
---

Each expect call, or each group of expect calls checking one behavior, has a one-line comment stating the expected behavior above it in the same test (setup lines may sit between), and the test uses no toMatchSnapshot or toMatchInlineSnapshot.
