---
name: unit-testing
description: Rules for DevDigest unit tests in `*.test.ts`. Use when writing or reviewing a unit test in server, reviewer-core, mcp, or client.
---

# Unit testing

These rules cover plain unit tests in `*.test.ts`. Integration tests in `*.it.test.ts` and browser flows in `e2e/` follow [TESTING.md](../../../TESTING.md). Every test in a file you write or change follows every rule below before you hand it off.

## Cases to cover

List the cases from the code's contract before writing any test, and cover every one of them. Cases named in the request are a minimum: add every case below that the code has. The rules after this section decide how each test is written, never how many cases there are.

- Every branch and early return, and every failure path with its error message. When the code returns or throws before it calls a dependency, also check that the dependency was not called, for example `expect(fetchMock).not.toHaveBeenCalled()`.
- Both sides of every boundary: the exact limit and one step on each side.
- Each kind of input the code treats differently: empty, blank, missing, and values that contain the code's own separators or delimiters. Empty, blank, and missing each get their own test, even when one check such as `if (!token)` handles them all; for an environment variable, test both `vi.stubEnv('NAME', undefined)` and `vi.stubEnv('NAME', '')`.
- Each outcome of a dependency: success, every error response the code handles, and a thrown error.

A case that fails against the current code is a finding: keep its test and report the input and the suspected bug.

## Fixed clock

A test whose code reads the current time runs on a fixed clock, so it gives the same result on every run and in every time zone.

- When the code takes a clock port, such as `Clock` in `mcp/src/application/ports.ts`, pass a stub that returns a fixed value.
- Otherwise call `vi.useFakeTimers()` and `vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))`. Write the instant in UTC with `Z`.
- Move time with `vi.advanceTimersByTime()`, or `vi.advanceTimersByTimeAsync()` when promises must settle in between.
- Derive expected timestamps and durations from the fixed instant.

## Cleanup after each test

Each test leaves the process as it found it. No Vitest config here sets `restoreMocks` or `unstubGlobals`, so pair every setup with its teardown in `afterEach`:

| Setup | Teardown |
|-------|----------|
| `vi.useFakeTimers()` | `vi.useRealTimers()` |
| `vi.spyOn()` | `vi.restoreAllMocks()` |
| `vi.stubGlobal()` | `vi.unstubAllGlobals()` |
| `vi.stubEnv()` | `vi.unstubAllEnvs()` |
| `mkdtemp()` | `rm(dir, { recursive: true, force: true })` |
| a built Fastify app or started server | `await app.close()` |

`mcp/` runs without Vitest globals: import `afterEach`, `vi`, and the rest from `vitest`.

## Replace only I/O boundaries

Run the project's own code for real: domain rules, use cases, Zod schemas, prompt assembly, and pure helpers. Replace only what leaves the process or varies between runs: the network (`fetch`, GitHub), the LLM, git, the file system outside a temporary folder, the clock, randomness, and environment variables.

- Pass the replacement through the existing port: stub ports, `MockGitClient` in `server/src/adapters/mocks.ts`, or the fake HTTP API in `mcp/test/fake-api.ts`.
- Replace a global such as `fetch` with `vi.stubGlobal()` and an environment variable with `vi.stubEnv()`, and restore them in `afterEach` with `vi.unstubAllGlobals()` and `vi.unstubAllEnvs()`.
- Use `vi.mock()` only for a third-party module at the boundary, such as the `openai` SDK. To control the project's own module, inject a stub through its port instead.

## LLM through the fake provider

Every LLM call in a unit test goes to `MockLLMProvider` from `server/src/adapters/mocks.ts`; `reviewer-core` imports it from `../../server/src/adapters/mocks.js`. The test needs no provider key and makes no network call.

- Set the answer through the constructor options: `structured`, `structuredBySchema` for multi-step dialogs keyed by `schemaName`, `completionText`, or `embedding`.
- Build `structured` fixtures that pass the request schema; the provider throws on a fixture that fails it.
- Check what the code sent to the model through `llm.calls`.

## Explicit values for dynamic output

Check output with explicit values derived from the requirement. Output is dynamic when it holds timestamps, generated IDs, durations, costs, model text, or an order that depends on `Set`, `Map`, or parallel work. For such output:

- assert the fixed-clock value, or the shape with `expect.any(String)` or `expect.stringMatching()`;
- sort before comparing when the order is not part of the contract;
- leave `toMatchSnapshot()` and `toMatchInlineSnapshot()` out of the test.

## A comment before each assertion

Put a one-line comment before each `expect` that states the expected behavior in the requirement's words, so a failing assertion names the broken behavior.

```ts
// A finding without a file in the diff is dropped by grounding.
expect(result.findings).toHaveLength(1);
// The surviving finding keeps the line the model reported.
expect(result.findings[0].line).toBe(42);
```

A group of `expect` calls that checks one behavior together shares one comment. Several inputs with the same behavior fit an `it.each` table, whose `expect` carries one comment for the whole table.
