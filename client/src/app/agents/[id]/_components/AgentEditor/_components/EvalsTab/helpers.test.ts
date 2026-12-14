import { describe, expect, it } from "vitest";
import type { EvalCaseListItem, EvalCaseResult, EvalRun } from "@devdigest/shared/contracts/eval";
import {
  activeRun,
  caseChip,
  estimateCost,
  expectationCounts,
  metricCards,
  passingCount,
  runBlocker,
  trialRowView,
} from "./helpers";

// ---- Fixtures ----

function run(id: string, overrides: Partial<EvalRun> = {}): EvalRun {
  return {
    id,
    agent_id: "agent-1",
    agent_name: "Security Reviewer",
    status: "succeeded",
    failure_reason: null,
    trials: 1,
    dataset_version: { number: 3, fingerprint: "1a2b3c4d5e" },
    case_count: 4,
    scoring_rule_version: "file-line-overlap/1",
    config: {
      agent_version: 7,
      provider: "openrouter",
      model: "gpt-4.1",
      system_prompt: "You are a reviewer.",
      strategy: "auto",
      skills: [],
    },
    skills_changed_since_same_version: false,
    metrics: {
      recall: 0.82,
      precision: 0.91,
      grounding_pass_rate: 0.95,
      invalid_citations: 1,
      case_trials_passed: 17,
      case_trials_scored: 20,
      case_trials_errored: 0,
    },
    progress: { done: 20, total: 20 },
    cost_usd: 0.2,
    cost_partial: false,
    started_at: "2026-12-10T09:00:00.000Z",
    finished_at: "2026-12-10T09:02:00.000Z",
    duration_ms: 120000,
    ...overrides,
  };
}

const LATEST = run("run-2");
const PREVIOUS = run("run-1", {
  started_at: "2026-12-09T09:00:00.000Z",
  metrics: {
    recall: 0.78,
    precision: 0.93,
    grounding_pass_rate: 0.94,
    invalid_citations: 2,
    case_trials_passed: 16,
    case_trials_scored: 20,
    case_trials_errored: 0,
  },
});

// ---- Metric cards (AC-57, AC-67) ----

describe("metricCards", () => {
  it("shows the latest run's four metrics with the change against the previous comparable run", () => {
    // AC-57: recall, precision, grounding pass rate and passed case-trials, each with its change
    // in whole points; passed case-trials change as the passed/scored ratio (plan A4).
    expect(metricCards(LATEST, PREVIOUS)).toEqual([
      { key: "recall", value: "82%", change: { kind: "delta", text: "+4 pts", tone: "good" } },
      { key: "precision", value: "91%", change: { kind: "delta", text: "−2 pts", tone: "bad" } },
      { key: "grounding", value: "95%", change: { kind: "delta", text: "+1 pt", tone: "good" } },
      { key: "passed", value: "17/20", change: { kind: "delta", text: "+5 pts", tone: "good" } },
    ]);
  });

  it("shows New case set on every card when there is no previous comparable run", () => {
    // AC-67: without a previous run of the same dataset and scoring rule, no change is shown.
    expect(metricCards(LATEST, null).map((card) => card.change)).toEqual([
      { kind: "new" },
      { kind: "new" },
      { kind: "new" },
      { kind: "new" },
    ]);
  });

  it.each([
    ["a different dataset version", { dataset_version: { number: 2, fingerprint: "ffeedd0011" } }],
    ["a different scoring rule version", { scoring_rule_version: "file-line-overlap/0" }],
  ])("shows New case set when the previous run has %s", (_name, overrides) => {
    // AC-67: the change is computed only against a run with the same dataset and scoring rule.
    const cards = metricCards(LATEST, { ...PREVIOUS, ...overrides });
    expect(cards.every((card) => card.change.kind === "new")).toBe(true);
  });

  it("shows a null rate and its change as a dash", () => {
    const latest = run("run-2", {
      metrics: { ...LATEST.metrics, precision: null, case_trials_passed: 0, case_trials_scored: 0 },
    });
    const [, precision, , passed] = metricCards(latest, PREVIOUS);
    // AC-37, AC-39: a rate whose denominator is 0 is "—", and so is its change.
    expect(precision).toEqual({
      key: "precision",
      value: "—",
      change: { kind: "delta", text: "—", tone: "neutral" },
    });
    // No scored case-trial gives no passed ratio, so its change is "—" too.
    expect(passed).toEqual({
      key: "passed",
      value: "0/0",
      change: { kind: "delta", text: "—", tone: "neutral" },
    });
  });
});

// ---- Case rows (AC-57) ----

const FIND = {
  kind: "must_find" as const,
  file: "src/config.ts",
  start_line: 11,
  end_line: 11,
  severity: "CRITICAL" as const,
  category: "security",
};
const DONT_FLAG = {
  kind: "must_not_flag" as const,
  file: "src/config.ts",
  start_line: 2,
  end_line: 3,
};

function evalCase(overrides: Partial<EvalCaseListItem> = {}): EvalCaseListItem {
  return {
    id: "case-1",
    agent_id: "agent-1",
    name: "stripe-key-leak",
    input_diff: "diff",
    pr_title: "",
    pr_description: "",
    expectations: [FIND],
    expect_no_findings: false,
    notes: null,
    source_finding_id: null,
    source: null,
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
    latest_result: "passed",
    ...overrides,
  };
}

describe("expectationCounts", () => {
  it("counts the findings a case expects and the ranges it must not flag", () => {
    const counts = expectationCounts(evalCase({ expectations: [FIND, DONT_FLAG, FIND] }));
    // AC-57: the summary names the expected findings and the must-not-flag ranges.
    expect(counts).toEqual({ noFindings: false, mustFind: 2, mustNotFlag: 1 });
  });

  it("marks a case that expects no findings", () => {
    const counts = expectationCounts(evalCase({ expectations: [], expect_no_findings: true }));
    // AC-57: a case with "Expect no findings" is summarised as such.
    expect(counts).toEqual({ noFindings: true, mustFind: 0, mustNotFlag: 0 });
  });
});

describe("caseChip", () => {
  it.each([
    ["severity and category", [FIND], "CRITICAL · security"],
    ["only a severity", [{ ...FIND, category: null }], "CRITICAL"],
    ["only a category", [{ ...FIND, severity: undefined }], "security"],
    ["neither", [DONT_FLAG, FIND], null],
    ["no expectation", [], null],
  ])("shows the first expectation's %s", (_name, expectations, text) => {
    const chip = caseChip(evalCase({ expectations }));
    // Spec "Deviations": the chip comes from the first expectation's stored severity and category.
    expect(chip).toEqual(text === null ? null : { kind: "label", text });
  });

  it("shows expect no findings for a case that expects none", () => {
    // Spec "Deviations": a case without severity and category shows "expect no findings".
    expect(caseChip(evalCase({ expectations: [], expect_no_findings: true }))).toEqual({
      kind: "noFindings",
    });
  });
});

describe("passingCount", () => {
  it("counts the cases that passed in the latest finished run", () => {
    const cases = [
      evalCase({ id: "a", latest_result: "passed" }),
      evalCase({ id: "b", latest_result: "failed" }),
      evalCase({ id: "c", latest_result: "errored" }),
      evalCase({ id: "d", latest_result: "not_run" }),
      evalCase({ id: "e", latest_result: "passed" }),
    ];
    // Design-05: "3 / 5 passing" counts passed cases out of all cases.
    expect(passingCount(cases)).toEqual({ passed: 2, total: 5 });
  });
});

// ---- Starting a run (AC-28, AC-29, AC-35) ----

describe("activeRun", () => {
  it.each(["queued", "running"] as const)("finds the agent's %s run", (status) => {
    const active = run("run-3", { status, progress: { done: 3, total: 8 } });
    // AC-29, AC-35: a queued or running run is the agent's active run.
    expect(activeRun([active, LATEST, PREVIOUS])).toBe(active);
  });

  it.each([
    ["only finished runs", [LATEST, run("run-0", { status: "failed" })]],
    ["no runs", []],
    ["runs still loading", undefined],
  ])("finds none with %s", (_name, runs) => {
    // AC-29: without a queued or running run, nothing blocks a new run.
    expect(activeRun(runs)).toBeNull();
  });
});

describe("runBlocker", () => {
  const ACTIVE = run("run-3", { status: "running" });

  it.each([
    ["no cases", 0, null, "no_cases"],
    ["an active run", 2, ACTIVE, "run_active"],
    ["no cases and an active run", 0, ACTIVE, "no_cases"],
    ["cases and no active run", 1, null, null],
  ] as const)("decides whether %s block a new run", (_name, caseCount, active, blocker) => {
    // AC-28: no cases disables Run ("Add an eval case first"); AC-29: an active run blocks a new one.
    expect(runBlocker(caseCount, active)).toBe(blocker);
  });
});

// ---- Run confirmation (AC-22) ----

describe("estimateCost", () => {
  it("shows the estimated cost of the run", () => {
    const estimate = { trials: 3, reviews: 24, estimated_cost_usd: 0.12, estimate_partial: false };
    // AC-22: the confirmation shows the reviews times the mean cost per scored case-trial.
    expect(estimateCost(estimate)).toEqual({ kind: "cost", text: "$0.12", partial: false });
  });

  it("shows Estimate unavailable for an agent without a finished run with a known cost", () => {
    const estimate = { trials: 1, reviews: 8, estimated_cost_usd: null, estimate_partial: false };
    // AC-22: no estimate is shown as "Estimate unavailable".
    expect(estimateCost(estimate)).toEqual({ kind: "unavailable" });
  });

  it("marks a total partial when some agents have no estimate", () => {
    const estimate = { trials: 1, reviews: 30, estimated_cost_usd: 0.0042, estimate_partial: true };
    // AC-22: "Run all agents" marks the total "partial"; a cost under a cent keeps four decimals.
    expect(estimateCost(estimate)).toEqual({ kind: "cost", text: "$0.0042", partial: true });
  });
});

// ---- Row trial run (AC-21) ----

function trial(overrides: Partial<EvalCaseResult> = {}): EvalCaseResult {
  return {
    case_id: "case-1",
    case_name: "stripe-key-leak",
    case_deleted: false,
    trial: 1,
    status: "scored",
    error: null,
    expectations: [
      { ...FIND, outcome: "found" },
      { ...DONT_FLAG, outcome: "not_hit" },
    ],
    kept_findings: [],
    dropped_findings: [],
    pass: true,
    cost_usd: 0.0004,
    duration_ms: 1800,
    ...overrides,
  };
}

const KEPT = {
  id: "f1",
  severity: "CRITICAL" as const,
  category: "security" as const,
  title: "Hardcoded key",
  file: "src/config.ts",
  start_line: 11,
  end_line: 11,
  rationale: "A key is committed.",
  confidence: 0.9,
};

describe("trialRowView", () => {
  it("shows a passed trial as expected N, got M with duration and cost", () => {
    const view = trialRowView(trial({ kept_findings: [KEPT, { ...KEPT, id: "f2" }] }));
    // AC-21, plan A3: N counts must_find expectations, M counts kept findings.
    expect(view).toEqual({
      outcome: "passed",
      expected: 1,
      got: 2,
      duration: "1.8s",
      cost: "$0.0004",
      error: null,
    });
  });

  it("shows a failed trial", () => {
    // AC-21: the row shows whether the trial passed or failed.
    expect(trialRowView(trial({ pass: false })).outcome).toBe("failed");
  });

  it("shows an errored trial with its reason", () => {
    const view = trialRowView(
      trial({ status: "errored", pass: null, error: "Timed out after 5 minutes", cost_usd: null }),
    );
    // AC-32: an errored case-trial keeps its reason; an unknown cost is "—".
    expect(view).toMatchObject({
      outcome: "errored",
      error: "Timed out after 5 minutes",
      cost: "—",
    });
  });
});
