/**
 * Non-model test of the judge's verdict alignment.
 *   pnpm vitest run src/scoring/llm-judge.test.ts
 */

import { describe, expect, test } from "vitest";
import { alignPractices } from "./llm-judge.js";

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
