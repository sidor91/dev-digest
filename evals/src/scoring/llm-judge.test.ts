/**
 * Non-model test of the judge's verdict alignment and scoring.
 *   pnpm vitest run src/scoring/llm-judge.test.ts
 */

import { beforeEach, describe, expect, test, vi } from "vitest";
import { alignPractices, llmJudge } from "./llm-judge.js";

const sdk = vi.hoisted(() => {
  // dispatch.ts reads the backend when it loads; keep the judge on the Agent SDK.
  vi.stubEnv("EVAL_BACKEND", "subscription");
  return { replies: [] as string[] };
});

// The model boundary: llmJudge reaches query() through runContent and takes the next scripted reply.
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: () => {
    const result = sdk.replies.shift() ?? "";
    return (async function* () {
      yield { type: "result", subtype: "success", result, num_turns: 1, duration_ms: 1, usage: {} };
    })();
  },
}));

beforeEach(() => {
  sdk.replies.length = 0;
});

const practices = ["calls vi.useFakeTimers()", "restores real timers in afterEach"];

describe("alignPractices", () => {
  test("keys each verdict by the case's own practice text when the judge paraphrases it", () => {
    const results = [
      { practice: "uses fake timers", passed: true, evidence: "vi.useFakeTimers();" },
      { practice: "afterEach ... useRealTimers", passed: false, evidence: "" },
    ];

    // The texts come from the case, so every run aggregates under the same practice.
    expect(alignPractices(practices, results).map((r) => r.practice)).toEqual(practices);
    // Verdicts and evidence stay with their position.
    expect(alignPractices(practices, results).map((r) => [r.passed, r.evidence])).toEqual([
      [true, "vi.useFakeTimers();"],
      [false, ""],
    ]);
  });

  test("leaves the judge's texts as they are when it returned a different number of verdicts", () => {
    const results = [{ practice: "uses fake timers", passed: true, evidence: "vi.useFakeTimers();" }];

    // Without one verdict per practice the positions cannot be trusted.
    expect(alignPractices(practices, results)).toEqual(results);
  });
});

describe("llmJudge scoring", () => {
  test("scores over the case's practices and fails a practice the judge returned no verdict for", async () => {
    // The judge drops the second practice and passes the first.
    sdk.replies.push(JSON.stringify({ results: [{ practice: practices[0], passed: true, evidence: "vi.useFakeTimers();" }] }));

    const verdict = await llmJudge("vi.useFakeTimers();", practices);

    // The dropped practice counts against the score: 1 of 2, not 1 of 1.
    expect([verdict.passed, verdict.total, verdict.score]).toEqual([1, 2, 0.5]);
    // Every practice keeps a row under its own text, so per-practice series keep the trial.
    expect(verdict.results.map((r) => [r.practice, r.passed])).toEqual([
      [practices[0], true],
      [practices[1], false],
    ]);
    // The missing verdict says why it failed.
    expect(verdict.results[1]!.evidence).toBe("judge returned no verdict");
  });

  test("keeps a verdict with its own practice when the judge drops an earlier one", async () => {
    // The judge skips the first practice and answers the second by its exact text.
    sdk.replies.push(JSON.stringify({ results: [{ practice: practices[1], passed: true, evidence: "vi.useRealTimers();" }] }));

    const verdict = await llmJudge("vi.useRealTimers();", practices);

    // The verdict is not shifted onto the first practice.
    expect(verdict.results.map((r) => [r.practice, r.passed])).toEqual([
      [practices[0], false],
      [practices[1], true],
    ]);
  });

  test("fails every practice when the judge returns an empty list", async () => {
    sdk.replies.push(JSON.stringify({ results: [] }));

    const verdict = await llmJudge("anything", practices);

    // An empty reply is not a pass: both practices fail.
    expect([verdict.passed, verdict.total, verdict.score]).toEqual([0, 2, 0]);
  });
});
