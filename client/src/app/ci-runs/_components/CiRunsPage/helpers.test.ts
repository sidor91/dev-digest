import { describe, expect, it } from "vitest";
import type { CiRun } from "@devdigest/shared";
import { findingCounts, formatCost, formatDuration } from "./helpers";

const run = (over: Partial<CiRun> = {}): CiRun => ({
  id: "r1",
  ci_installation_id: "i1",
  repo_id: "repo-1",
  repo: "acme/payments",
  pr_number: 7,
  pr_title: "Fix the thing",
  pr_url: "https://github.com/acme/payments/pull/7",
  commit_sha: "a".repeat(40),
  agent_id: "a1",
  agent: "Security Reviewer",
  verdict: "passed",
  error_reason: null,
  critical: 0,
  warning: 0,
  suggestion: 0,
  findings_count: 0,
  cost_usd: 0.04,
  duration_s: 38,
  github_url: "https://github.com/acme/payments/actions/runs/1",
  github_run_id: "1",
  ran_at: "2026-12-17T10:00:00.000Z",
  ...over,
});

describe("formatCost", () => {
  it("shows a dash when no cost was recorded", () => {
    expect(formatCost(null)).toBe("—");
  });

  it("shows dollars with two decimals", () => {
    expect(formatCost(0.04)).toBe("$0.04");
    expect(formatCost(1.2)).toBe("$1.20");
  });

  it("keeps four decimals under one cent so a cheap run is not shown as $0.00", () => {
    expect(formatCost(0.0042)).toBe("$0.0042");
  });
});

describe("formatDuration", () => {
  it("shows a dash when no duration was recorded", () => {
    expect(formatDuration(null)).toBe("—");
  });

  it("shows whole seconds under a minute", () => {
    expect(formatDuration(38.4)).toBe("38s");
  });

  it("shows minutes and seconds from one minute", () => {
    expect(formatDuration(125)).toBe("2m 5s");
    expect(formatDuration(60)).toBe("1m 0s");
  });
});

describe("findingCounts", () => {
  it("lists only the severities with findings, most severe first", () => {
    expect(findingCounts(run({ critical: 1, warning: 0, suggestion: 3 }))).toEqual([
      { severity: "CRITICAL", count: 1 },
      { severity: "SUGGESTION", count: 3 },
    ]);
  });

  it("is empty when the run has no counts (error or running)", () => {
    expect(findingCounts(run({ critical: null, warning: null, suggestion: null }))).toEqual([]);
  });
});
