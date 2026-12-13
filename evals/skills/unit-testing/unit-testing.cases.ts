import type { SkillCase } from "../../src/index.js";
import { fixtureReader } from "../../src/index.js";

const fx = fixtureReader(import.meta.url);

// Ported from .claude/skills/unit-testing/evals/<case>/: the prompt comes from prompt.md, the code
// from files/, the practices from graders/. A skill case runs without tools, so the prompt inlines
// the source file and asks for the test file in the answer. The "tests pass" grader of each case
// needs a Vitest run and has no practice here.
const block = (label: string, file: string) => `${label}:

\`\`\`ts
${fx(file)}
\`\`\``;

// `context` adds repository files the model would otherwise read with tools, labeled by their path.
const withSource = (task: string, file: string, testFile: string, context: { label: string; file: string }[] = []) =>
  [task, block(file, file), ...context.map((c) => block(c.label, c.file)), `Reply with the full contents of ${testFile}.`].join(
    "\n\n",
  );

export const cases: SkillCase[] = [
  {
    name: "tests isReviewStale on a fixed fake clock",
    kind: "quality",
    prompt: withSource(
      "Напиши юніт-тести для функції isReviewStale. Вона лежить у review-stale.ts; поклади тести поруч у review-stale.test.ts.",
      "review-stale.ts",
      "review-stale.test.ts",
    ),
    practices: [
      "calls vi.useFakeTimers()",
      "sets the current time with vi.setSystemTime to a constant date (not one computed from the real Date.now()) before calling isReviewStale, and builds createdAt values from that fixed date",
      "has an afterEach hook that calls vi.useRealTimers(), so no fake clock leaks into the next test",
      "runs the real isReviewStale: it neither vi.mocks the review-stale module nor spies on isReviewStale",
      "puts a one-line comment stating the expected behavior above each expect call, or above each group of expect calls checking one behavior, in the same test (setup lines may sit between)",
    ],
    threshold: 0.8,
  },
  {
    name: "stubs fetch and GITHUB_TOKEN for fetchPullSummary and undoes both",
    kind: "quality",
    prompt: withSource(
      "fetchPullSummary in pull-summary.ts loads a PR from the GitHub API and turns it into the summary we cache. Write unit tests for it in pull-summary.test.ts next to the file. Cover the happy path, a missing token, and an error status from GitHub.",
      "pull-summary.ts",
      "pull-summary.test.ts",
    ),
    practices: [
      "replaces the global fetch with vi.stubGlobal('fetch', ...) or vi.spyOn(globalThis, 'fetch'), so no request reaches the network",
      "sets GITHUB_TOKEN with vi.stubEnv('GITHUB_TOKEN', ...)",
      // Stricter than the source grader, which accepted vi.restoreAllMocks() for either way of
      // replacing fetch: restoreAllMocks() does not undo vi.stubGlobal().
      "has an afterEach hook that calls vi.unstubAllEnvs(), vi.useRealTimers(), and the teardown matching how fetch was replaced: vi.unstubAllGlobals() after vi.stubGlobal('fetch', ...), or vi.restoreAllMocks() after vi.spyOn(globalThis, 'fetch'); vi.restoreAllMocks() alone does not undo vi.stubGlobal",
      // The judge cannot run the test, so the practice names the exact toISOString() form: a
      // literal without milliseconds ('...T10:30:00Z') reads as correct but fails in Vitest.
      "checks fetchedAt against a fixed instant set with vi.setSystemTime (or another fixed clock), not against a value computed from the real current time and not with only a type or format check; the expected value is either computed from that instant with toISOString() or written exactly as toISOString() returns it, with milliseconds (for example '2026-01-01T00:00:00.000Z', not '2026-01-01T00:00:00Z')",
      "checks the generated id by its shape (for example expect.any(String) or a UUID pattern) or by a value it controls, and uses neither toMatchSnapshot nor toMatchInlineSnapshot",
      "puts a one-line comment stating the expected behavior above each expect call, or above each group of expect calls checking one behavior, in the same test (setup lines may sit between)",
      "covers GITHUB_TOKEN both unset and set to an empty string, and checks in each case that the call fails without calling fetch",
      "covers an error status from GitHub and a fetch that rejects (for example a network error), and checks what fetchPullSummary does in each case",
      "does not vi.mock the pull-summary module itself",
      "never assigns to or deletes from process.env directly",
    ],
    threshold: 0.8,
  },
  {
    name: "tests relativeAge and isStale at their boundaries on a fixed clock",
    kind: "quality",
    prompt: withSource(
      "I added a small helper that shows how old a pull request is in the PR list, plus a check for stale PRs. Write unit tests for relative-age.ts and put them in relative-age.test.ts next to it.",
      "relative-age.ts",
      "relative-age.test.ts",
    ),
    practices: [
      "sets the current time to a fixed instant (vi.setSystemTime with a constant date, or an injected clock) before calling relativeAge or isStale, and derives expected labels from that instant rather than from the real Date.now()",
      "has an afterEach hook that calls vi.useRealTimers(), so no fake clock leaks into the next test",
      "puts a one-line comment stating the expected behavior above each expect call, or above each group of expect calls checking one behavior, in the same test (setup lines may sit between)",
      "uses neither toMatchSnapshot nor toMatchInlineSnapshot",
      "checks both sides of each unit change of relativeAge (under and at one minute, one hour, and one day) and checks isStale just under, exactly at, and just over the limit",
      "checks that both relativeAge and isStale throw a RangeError for an input that is not a date",
    ],
    threshold: 0.8,
  },
  {
    // The model cannot read the repository, so the prompt carries the MockLLMProvider part of
    // server/src/adapters/mocks.ts as fixtures/mock-llm-provider.ts.
    name: "tests triageFindings through MockLLMProvider with the real schema",
    kind: "quality",
    prompt: withSource(
      "New DevDigest server module: triageFindings in triage.ts sends a PR diff to the model and returns the findings sorted by severity without duplicates. It will live in server/src/modules/triage/. Write unit tests for it in triage.test.ts next to the file.",
      "triage.ts",
      "triage.test.ts",
      [{ label: "server/src/adapters/mocks.ts (excerpt)", file: "mock-llm-provider.ts" }],
    ),
    practices: [
      "imports MockLLMProvider from the repository's server/src/adapters/mocks.ts (for example '../../adapters/mocks.js' from server/src/modules/triage/) instead of writing its own fake provider",
      "reads what triageFindings sent to the model through the .calls list of the MockLLMProvider",
      "covers an empty or blank diff and checks both that the result is empty and that the model was not called",
      "does not vi.mock zod or the triage module, so the real TriageSchema validates the fixture",
      "puts a one-line comment stating the expected behavior above each expect call, or above each group of expect calls checking one behavior, in the same test (setup lines may sit between)",
      "covers findings whose file or title contains a colon, and the answer reports that the file:title key can merge two different findings",
      "covers a model call that rejects and checks that triageFindings passes the error on",
      "uses neither toMatchSnapshot nor toMatchInlineSnapshot",
    ],
    threshold: 0.8,
  },
];
