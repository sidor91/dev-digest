import { describe, expect, it } from "vitest";
import type { EvalRun } from "@devdigest/shared/contracts/eval";
import { passedText, runMetrics, runRates, sparklineValues } from "./helpers";

function run(overrides: Partial<EvalRun> = {}): EvalRun {
  return {
    id: "run-1",
    agent_id: "agent-1",
    agent_name: "Security Reviewer",
    status: "succeeded",
    failure_reason: null,
    trials: 1,
    dataset_version: { number: 3, fingerprint: "1a2b3c4d5e" },
    case_count: 8,
    scoring_rule_version: "file-line-overlap/1",
    config: {
      agent_version: 7,
      provider: "openrouter",
      model: "gpt-4.1",
      system_prompt: "You are a security reviewer.",
      strategy: "auto",
      skills: [],
    },
    skills_changed_since_same_version: false,
    metrics: {
      recall: 0.82,
      precision: 0.91,
      grounding_pass_rate: 0.95,
      invalid_citations: 0,
      case_trials_passed: 17,
      case_trials_scored: 20,
      case_trials_errored: 0,
    },
    progress: { done: 20, total: 20 },
    cost_usd: 0.23,
    cost_partial: false,
    started_at: "2026-12-10T09:14:00.000Z",
    finished_at: "2026-12-10T09:20:00.000Z",
    duration_ms: 360000,
    ...overrides,
  };
}

describe("runMetrics", () => {
  it("shows the recall, precision and grounding pass rate of a succeeded latest run", () => {
    // EP AC-59: the agent row shows its latest recall, precision and grounding pass rate.
    expect(runMetrics(run())).toEqual({ recall: "82%", precision: "91%", grounding: "95%" });
  });

  it("shows a null rate as a dash", () => {
    const latest = run({
      metrics: { ...run().metrics, recall: null, precision: 0.5, grounding_pass_rate: null },
    });
    // EP AC-37, AC-39: a rate whose denominator was 0 is shown as "—".
    expect(runMetrics(latest)).toEqual({ recall: "—", precision: "50%", grounding: "—" });
  });

  it.each(["queued", "running", "failed"] as const)(
    "shows dashes while the latest run is %s",
    (status) => {
      // Metrics come from succeeded runs only: a run that has not succeeded measured nothing.
      expect(runMetrics(run({ status }))).toEqual({
        recall: "—",
        precision: "—",
        grounding: "—",
      });
    },
  );

  it("shows dashes for an agent without a run", () => {
    // An agent with cases but no run has no metrics yet.
    expect(runMetrics(null)).toEqual({ recall: "—", precision: "—", grounding: "—" });
  });
});

describe("runRates", () => {
  it("gives the rates of a succeeded run", () => {
    // EP AC-59: the recent runs draw a bar for each rate of a succeeded run.
    expect(runRates(run())).toEqual({ recall: 0.82, precision: 0.91, grounding: 0.95 });
  });

  it.each(["queued", "running", "failed"] as const)(
    "gives no rates while a run is %s",
    (status) => {
      // Results come from succeeded runs only, so the bars stay empty.
      expect(runRates(run({ status }))).toEqual({ recall: null, precision: null, grounding: null });
    },
  );
});

describe("passedText", () => {
  it("shows the passed case-trials of a succeeded run", () => {
    // EP AC-46, AC-59: passed case-trials out of the scored ones.
    expect(passedText(run())).toBe("17/20");
  });

  it.each(["queued", "running", "failed"] as const)("shows a dash while a run is %s", (status) => {
    // Results come from succeeded runs only.
    expect(passedText(run({ status }))).toBe("—");
  });
});

describe("sparklineValues", () => {
  it("keeps the recall of each finished run in start order", () => {
    // EP AC-59: the sparkline draws the recall of the agent's runs in the period.
    expect(sparklineValues([0.7, 0.75, 0.82])).toEqual([0.7, 0.75, 0.82]);
  });

  it("leaves out runs whose recall is null", () => {
    // EP AC-37: a null recall has no value to draw.
    expect(sparklineValues([0.7, null, 0.82])).toEqual([0.7, 0.82]);
  });

  it("draws a single value as a flat line", () => {
    // One finished run in the period still shows its level.
    expect(sparklineValues([null, 0.8])).toEqual([0.8, 0.8]);
  });

  it.each([[[]], [[null, null]]])("draws nothing without a value (%j)", (trend) => {
    // No finished run with a recall in the period: no sparkline.
    expect(sparklineValues(trend)).toEqual([]);
  });
});
