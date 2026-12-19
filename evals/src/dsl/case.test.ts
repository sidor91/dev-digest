/**
 * Non-model test of the grounding gate in runSkillCases (SPEC-2026-12-13-onion-architecture-skill-eval
 * AC-6): when a case's answer misses a grounding substring, the case-trial fails and the judge is
 * never called.
 *   pnpm exec vitest run src/dsl/case.test.ts
 */

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cases } from "../../skills/onion-architecture/onion-architecture.cases.js";
import { patternMatch } from "../scoring/pattern-match.js";
import { runSkillCases, type QualityCase } from "./case.js";

const sdk = vi.hoisted(() => {
  // dispatch.ts reads the backend when it loads; keep both the task and the judge on the Agent SDK.
  vi.stubEnv("EVAL_BACKEND", "subscription");
  return { prompts: [] as string[], replies: [] as string[] };
});

// The model boundary. runClaude (the task) and llmJudge (through runContent) both call query();
// each call takes the next scripted reply.
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: ({ prompt }: { prompt: string }) => {
    sdk.prompts.push(prompt);
    const result = sdk.replies.shift() ?? "";
    return (async function* () {
      yield { type: "result", subtype: "success", result, num_turns: 1, duration_ms: 1, usage: {} };
    })();
  },
}));

// runSkillCases registers one vitest test per case, and a failed gate makes that test fail on
// purpose. Capture the registered bodies so this file can run them and check how they end.
const registered = vi.hoisted(() => [] as { name: string; fn: () => Promise<void> }[]);
vi.mock("vitest", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vitest")>();
  return {
    ...actual,
    test: (name: string, fn: () => Promise<void>) => {
      registered.push({ name, fn });
    },
  };
});

/** A judge reply that passes every practice of the case; a practice without a verdict fails. */
const judgePass = (c: QualityCase) =>
  JSON.stringify({ results: (c.practices ?? []).map((practice) => ({ practice, passed: true, evidence: "quote" })) });

/** The case-trial body that runSkillCases registers for one case. */
function caseTrial(c: QualityCase): () => Promise<void> {
  registered.length = 0;
  runSkillCases("onion-architecture", [c]);
  return registered[0]!.fn;
}

beforeEach(() => {
  sdk.prompts.length = 0;
  sdk.replies.length = 0;
});

afterAll(() => {
  vi.unstubAllEnvs();
});

describe("runSkillCases grounding gate", () => {
  it.each(cases.map((c) => [c.name, c] as const))(
    "fails %s without calling the judge when the answer misses a grounding substring",
    async (_name, c) => {
      // The answer names every grounding substring except the last one.
      const answer = (c.grounding ?? []).slice(0, -1).join("\n");
      sdk.replies.push(answer, judgePass(c));
      // The case has a grounding gate and this answer does not pass it.
      expect(patternMatch(answer, c.grounding ?? [])).toBeLessThan(1);

      const trial = caseTrial(c);

      // The case-trial fails on the grounding gate.
      await expect(trial()).rejects.toThrow("missing concrete evidence");
      // Only the task session ran; the judge was never called.
      expect(sdk.prompts).toEqual([c.prompt]);
    },
  );

  it("calls the judge with the case's practices once the answer names every grounding substring", async () => {
    const c = cases[0]!;
    sdk.replies.push((c.grounding ?? []).join("\n"), judgePass(c));

    const trial = caseTrial(c);

    // The case-trial passes with the judge's verdict.
    await expect(trial()).resolves.toBeUndefined();
    // The task ran first, then one judge call that lists every practice of the case.
    expect(sdk.prompts).toHaveLength(2);
    expect(sdk.prompts[0]).toBe(c.prompt);
    for (const practice of c.practices ?? []) expect(sdk.prompts[1]).toContain(practice);
  });
});
