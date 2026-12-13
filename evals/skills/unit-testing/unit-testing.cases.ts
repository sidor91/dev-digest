import type { SkillCase } from "../../src/index.js";
import { fixtureReader } from "../../src/index.js";

const fx = fixtureReader(import.meta.url);

// Ported from .claude/skills/unit-testing/evals/<case>/: the prompt comes from prompt.md, the code
// from files/, the practices from graders/. A skill case runs without tools, so the prompt inlines
// the source file and asks for the test file in the answer. The "tests pass" grader of each case
// needs a Vitest run and has no practice here.
const withSource = (task: string, file: string, testFile: string) => `${task}

${file}:

\`\`\`ts
${fx(file)}
\`\`\`

Reply with the full contents of ${testFile}.`;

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
      "checks fetchedAt against a fixed instant set with vi.setSystemTime (or another fixed clock), not against a value computed from the real current time and not with only a type or format check",
      "checks the generated id by its shape (for example expect.any(String) or a UUID pattern) or by a value it controls, and uses neither toMatchSnapshot nor toMatchInlineSnapshot",
      "puts a one-line comment stating the expected behavior above each expect call, or above each group of expect calls checking one behavior, in the same test (setup lines may sit between)",
      "covers GITHUB_TOKEN both unset and set to an empty string, and checks in each case that the call fails without calling fetch",
      "covers an error status from GitHub and a fetch that rejects (for example a network error), and checks what fetchPullSummary does in each case",
      "does not vi.mock the pull-summary module itself",
      "never assigns to or deletes from process.env directly",
    ],
    threshold: 0.8,
  },
];
