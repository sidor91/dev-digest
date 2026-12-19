import { describe, expect, it } from "vitest";
import type { AgentEstimate } from "@devdigest/shared";
import { agentEstimateLabel, formatEstimateDuration, launchEstimate } from "./estimate";

function est(durationMs: number | null, costUsd: number | null = null): AgentEstimate {
  return { duration_ms: durationMs, cost_usd: costUsd, runs_used: 3 };
}

describe("formatEstimateDuration", () => {
  it.each([
    [400, "~1s"],
    [6_000, "~6s"],
    [59_400, "~59s"],
    [59_500, "~1m"],
    [60_000, "~1m"],
    [61_000, "~1m 1s"],
    [150_000, "~2m 30s"],
  ])("formats %i ms as %s", (ms, label) => {
    // A time estimate reads as approximate whole seconds, and minutes from 60 s on.
    expect(formatEstimateDuration(ms)).toBe(label);
  });
});

describe("agentEstimateLabel (AC-43)", () => {
  it("shows no estimate for an agent the server sent no estimate for", () => {
    // An agent without a `done` run has no estimate.
    expect(agentEstimateLabel(null)).toBeNull();
  });

  it("shows no estimate when the estimate field is missing", () => {
    // An older server that sends no `estimate` field gives no estimate.
    expect(agentEstimateLabel(undefined)).toBeNull();
  });

  it("shows no estimate when the estimate has no time", () => {
    // Without a time there is nothing to show.
    expect(agentEstimateLabel(est(null, 0.02))).toBeNull();
  });

  it("shows the time and the cost when both are known", () => {
    // Time and cost come from the agent's estimate.
    expect(agentEstimateLabel(est(6_000, 0.012))).toEqual({ time: "~6s", costUsd: 0.012 });
  });

  it("shows the time without a cost when no run has a known cost", () => {
    // AC-43: no known cost in the last 10 runs gives the time estimate without a cost.
    expect(agentEstimateLabel(est(6_000, null))).toEqual({ time: "~6s", costUsd: null });
  });
});

describe("launchEstimate (AC-44, AC-45)", () => {
  it("runs 6 equal agents on 4 slots in two rounds", () => {
    // Agents 5 and 6 start when the first two slots free at 10 s, so the last ends at 20 s.
    expect(launchEstimate([10, 10, 10, 10, 10, 10].map((s) => est(s * 1000)))?.durationMs).toBe(
      20_000,
    );
  });

  it("takes the longest agent when there are fewer agents than slots", () => {
    // Three agents start at once on three of the four slots.
    expect(launchEstimate([est(4_000), est(9_000), est(2_000)])?.durationMs).toBe(9_000);
  });

  it("starts exactly 4 agents at once", () => {
    // The fourth agent still gets a slot of its own.
    expect(launchEstimate([est(5_000), est(5_000), est(5_000), est(8_000)])?.durationMs).toBe(
      8_000,
    );
  });

  it("queues the fifth agent on the first slot that becomes free", () => {
    // The 2 s slot frees first, so the fifth agent runs from 2 s to 7 s.
    expect(
      launchEstimate([est(6_000), est(2_000), est(6_000), est(6_000), est(5_000)])?.durationMs,
    ).toBe(7_000);
  });

  it("starts the agents in their listed order", () => {
    // A long agent listed last starts only when a slot frees at 5 s and ends at 25 s.
    expect(
      launchEstimate([est(5_000), est(5_000), est(5_000), est(5_000), est(20_000)])?.durationMs,
    ).toBe(25_000);
    // Listed first, the same long agent starts at once and the four short ones fit beside it.
    expect(
      launchEstimate([est(20_000), est(5_000), est(5_000), est(5_000), est(5_000)])?.durationMs,
    ).toBe(20_000);
  });

  it("breaks a tie between free slots by slot order", () => {
    // Two slots free at 3 s; the fifth agent takes the first, the sixth the second, both end at 13 s.
    expect(
      launchEstimate([est(3_000), est(3_000), est(9_000), est(9_000), est(10_000), est(10_000)])
        ?.durationMs,
    ).toBe(13_000);
  });

  it("uses the given number of slots", () => {
    // On one slot the agents run one after another.
    expect(launchEstimate([est(2_000), est(3_000)], 1)?.durationMs).toBe(5_000);
  });

  it("sums the cost estimates and leaves out an unknown cost", () => {
    // The total cost is the sum of the known agent costs; the PR Intent cost is not added.
    expect(launchEstimate([est(1_000, 0.01), est(1_000, null), est(1_000, 0.02)])?.costUsd).toBe(
      0.03,
    );
  });

  it("has no total cost when no picked agent has a known cost", () => {
    // Time is still estimated; the cost is unknown.
    expect(launchEstimate([est(1_000, null), est(2_000, null)])).toEqual({
      durationMs: 2_000,
      costUsd: null,
      notIncluded: 0,
    });
  });

  it("counts the agents without an estimate as not included", () => {
    // AC-45: totals cover the others and say how many agents are not included.
    expect(launchEstimate([est(4_000, 0.01), null, undefined, est(null, 0.5)])).toEqual({
      durationMs: 4_000,
      costUsd: 0.01,
      notIncluded: 3,
    });
  });

  it("leaves an agent without an estimate out of the slots", () => {
    // The agent without an estimate takes no slot, so the fifth listed agent still starts at once.
    expect(launchEstimate([est(5_000), null, est(5_000), est(5_000), est(5_000)])?.durationMs).toBe(
      5_000,
    );
  });

  it("shows no estimate when none of the picked agents has one", () => {
    // AC-45: no agent with an estimate gives "no estimate".
    expect(launchEstimate([null, est(null, 0.1)])).toBeNull();
  });

  it("shows no estimate when no agent is picked", () => {
    // An empty pick has nothing to estimate.
    expect(launchEstimate([])).toBeNull();
  });
});
