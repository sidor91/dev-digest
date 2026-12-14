import { describe, expect, it } from "vitest";
import type { EvalCaseResult, EvalExpectation, EvalRun } from "@devdigest/shared/contracts/eval";
import { ApiError } from "../../lib/api";
import {
  activeRun,
  canCompare,
  caseChangeView,
  caseOutcome,
  caseTallyLabel,
  comparisonWarnings,
  datasetLabel,
  deltaTone,
  erroredCount,
  estimateCost,
  formatCost,
  formatCostDelta,
  formatCountDelta,
  formatDuration,
  formatLines,
  formatPointsDelta,
  formatRate,
  formatRunCost,
  formatStartTime,
  metricChange,
  passedLabel,
  passedText,
  promoteButton,
  promoteConfirmLists,
  promoteFailure,
  promptDiff,
  rateDeltas,
  runBlocker,
  runEvalAvailability,
  runProgress,
  runRates,
  skillChangeView,
  toggleSelection,
  trialCounts,
  trialResultView,
  versionLabel,
} from "./helpers";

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
      system_prompt: "Review.",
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
    cost_usd: 0.23,
    cost_partial: false,
    started_at: "2026-05-29T09:14:00.000Z",
    finished_at: "2026-05-29T09:16:00.000Z",
    duration_ms: 120000,
    ...overrides,
  };
}

describe("run labels (AC-46, AC-47)", () => {
  it("shows the agent version, with an asterisk when skills changed under the same version", () => {
    // AC-47: the same version with other skills is marked `v7*`; otherwise it is `v7`.
    expect(versionLabel(run())).toBe("v7");
    expect(versionLabel(run({ skills_changed_since_same_version: true }))).toBe("v7*");
  });

  it("labels the dataset version with its number and the first 6 fingerprint characters", () => {
    // AC-45: the label is "v<number> · ds-<first 6 characters>".
    expect(datasetLabel({ number: 3, fingerprint: "1a2b3c4d5e" })).toBe("v3 · ds-1a2b3c");
  });

  it.each([
    [0.82, "82%"],
    [0.8249, "82%"],
    [0.825, "83%"],
    [0, "0%"],
    [1, "100%"],
    [null, "—"],
  ])("formats the rate %s as %s", (rate, label) => {
    // AC-46: a rate is a whole percentage; a null rate (no denominator) is "—".
    expect(formatRate(rate)).toBe(label);
  });

  it.each([
    [0.23, "$0.23"],
    [0.0004, "$0.0004"],
    [0.01, "$0.01"],
    [0.0234, "$0.02"],
    [1.5, "$1.50"],
    [0, "$0.00"],
    [null, "—"],
  ])("formats the cost %s as %s", (usd, label) => {
    // AC-46: costs are dollars; under one cent keeps four decimals; unknown is "—".
    expect(formatCost(usd)).toBe(label);
  });

  it("shows passed case-trials out of scored ones", () => {
    // AC-46: the passed case-trials, for example 17/20.
    expect(passedLabel(run().metrics)).toBe("17/20");
  });

  it("formats the start time as date and minutes in the given time zone", () => {
    // AC-46: the start time, for example "2026-05-29 09:14".
    expect(formatStartTime("2026-05-29T09:14:59.000Z", "UTC")).toBe("2026-05-29 09:14");
    // Midnight stays 00, not 24.
    expect(formatStartTime("2026-05-29T00:05:00.000Z", "UTC")).toBe("2026-05-29 00:05");
    expect(formatStartTime("2026-05-29T23:30:00.000Z", "Europe/Kyiv")).toBe("2026-05-30 02:30");
  });
});

describe("run cost (AC-43)", () => {
  it.each([
    [0.23, false, "$0.23"],
    [0.23, true, "$0.23 (partial)"],
    [0.0004, true, "$0.0004 (partial)"],
    [null, false, "—"],
    [null, true, "—"],
  ])("shows the cost %s with partial %s as %s", (cost_usd, cost_partial, label) => {
    // AC-43: a run's cost is marked "partial" when a case-trial's cost is unknown; a cost that is
    // not known at all is "—".
    expect(formatRunCost(run({ cost_usd, cost_partial }))).toBe(label);
  });
});

describe("errored case-trials (AC-32)", () => {
  it.each([
    [2, 2],
    [1, 1],
    [0, null],
  ])("shows %s errored case-trials as %s", (errored, shown) => {
    // AC-32: a run shows its number of errored case-trials; a run without one shows nothing.
    expect(erroredCount({ ...run().metrics, case_trials_errored: errored })).toBe(shown);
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

describe("rate changes (AC-49)", () => {
  const deltas = {
    recall: 0.04,
    precision: -0.02,
    grounding_pass_rate: null,
    invalid_citations: 2,
    cost_usd: 0.02,
  };

  it("gives the rate changes of two succeeded runs", () => {
    // AC-49: the difference of each rate between the older and the newer run.
    expect(rateDeltas({ base: run(), head: run(), deltas })).toEqual({
      recall: 0.04,
      precision: -0.02,
      grounding: null,
    });
  });

  it.each([
    ["queued", "succeeded"],
    ["succeeded", "running"],
    ["failed", "succeeded"],
    ["succeeded", "failed"],
  ] as const)("gives no rate changes when the runs are %s and %s", (older, newer) => {
    // Metrics come from succeeded runs only, so a change against another run is unknown.
    expect(
      rateDeltas({ base: run({ status: older }), head: run({ status: newer }), deltas }),
    ).toEqual({ recall: null, precision: null, grounding: null });
  });
});

describe("metricChange (AC-67)", () => {
  const recall = (metrics: EvalRun["metrics"]) => metrics.recall;
  const latest = run({ id: "run-2" });
  const previous = run({ metrics: { ...latest.metrics, recall: 0.78 } });

  it("is New case set without a previous run", () => {
    // AC-67: with no previous comparable run, no change is shown.
    expect(metricChange(latest, null, recall)).toEqual({ kind: "new" });
  });

  it.each([
    ["dataset number", { dataset_version: { number: 2, fingerprint: "1a2b3c4d5e" } }],
    ["dataset fingerprint", { dataset_version: { number: 3, fingerprint: "ffeedd0011" } }],
    ["scoring rule version", { scoring_rule_version: "file-line-overlap/0" }],
  ])("is New case set when the previous run has another %s", (_name, overrides) => {
    // AC-67: a change is computed only against a run with the same dataset and scoring rule.
    expect(metricChange(latest, { ...previous, ...overrides }, recall)).toEqual({ kind: "new" });
  });

  it.each([
    [0.78, { kind: "delta", text: "+4 pts", tone: "good" }],
    [0.84, { kind: "delta", text: "−2 pts", tone: "bad" }],
    [0.82, { kind: "delta", text: "0 pts", tone: "neutral" }],
    [null, { kind: "delta", text: "—", tone: "neutral" }],
  ])("against a previous value of %s is %o", (before, expected) => {
    const earlier = run({ metrics: { ...latest.metrics, recall: before } });
    // AC-67: the change in whole points; a higher rate is good, an unknown one is "—".
    expect(metricChange(latest, earlier, recall)).toEqual(expected);
  });

  it("is a dash when the latest value is unknown", () => {
    const unknown = run({ id: "run-2", metrics: { ...latest.metrics, recall: null } });
    // AC-37: a rate whose denominator is 0 has no change either.
    expect(metricChange(unknown, previous, recall)).toEqual({
      kind: "delta",
      text: "—",
      tone: "neutral",
    });
  });
});

describe("compare enablement (AC-48)", () => {
  it.each([
    [0, false],
    [1, false],
    [2, true],
    [3, false],
  ])("with %s selected runs, Compare enabled is %s", (count, enabled) => {
    // AC-48: Compare stays disabled unless exactly two runs are selected.
    expect(canCompare(count)).toBe(enabled);
  });

  it("toggles a run in and out of the selection in selection order", () => {
    // Selecting adds the run; selecting it again removes it.
    expect(toggleSelection([], "a")).toEqual(["a"]);
    expect(toggleSelection(["a"], "b")).toEqual(["a", "b"]);
    expect(toggleSelection(["a", "b"], "a")).toEqual(["b"]);
  });
});

describe("comparison deltas (AC-49)", () => {
  it.each([
    [0.04, "+4 pts"],
    [-0.0234, "−2 pts"],
    [0.005, "+1 pt"],
    [-0.004, "0 pts"],
    [0, "0 pts"],
    [null, "—"],
  ])("formats the rate change %s as %s", (delta, label) => {
    // AC-49: a raw float rate difference is rounded to whole points; null is "—".
    expect(formatPointsDelta(delta)).toBe(label);
  });

  it.each([
    [2, "+2"],
    [-1, "−1"],
    [0, "0"],
  ])("formats the invalid citations change %s as %s", (delta, label) => {
    // AC-49: the difference in invalid citations is a signed count.
    expect(formatCountDelta(delta)).toBe(label);
  });

  it.each([
    [0.02, "+$0.02"],
    [-0.0123, "−$0.01"],
    [0.0004, "+$0.0004"],
    [0, "$0.00"],
    [null, "—"],
  ])("formats the cost change %s as %s", (delta, label) => {
    // AC-49: the cost difference keeps the cost format with a sign; unknown is "—".
    expect(formatCostDelta(delta)).toBe(label);
  });

  it.each([
    [0.04, true, "good"],
    [-0.04, true, "bad"],
    [2, false, "bad"],
    [-1, false, "good"],
    [0, true, "neutral"],
    [-0.004, true, "neutral"],
    [null, true, "neutral"],
  ] as const)("rates the change %s (higher is better: %s) as %s", (delta, higher, tone) => {
    // A rise in a rate is good; a rise in invalid citations or cost is bad; a change that
    // rounds to zero or is unknown is neutral.
    expect(deltaTone(delta, higher)).toBe(tone);
  });

  it("diffs the two system prompts line by line", () => {
    const older = "You are a reviewer.\nReturn at most 5 findings.\nCite file and lines.";
    const newer = "You are a reviewer.\nFlag unused imports.\nCite file and lines.";
    // AC-49: unchanged, removed and added lines of the prompts, in order.
    expect(promptDiff(older, newer)).toEqual([
      { kind: "same", text: "You are a reviewer." },
      { kind: "removed", text: "Return at most 5 findings." },
      { kind: "added", text: "Flag unused imports." },
      { kind: "same", text: "Cite file and lines." },
    ]);
  });

  it("diffs prompts that end with a newline without an empty trailing line", () => {
    // A final newline does not add an empty line to the diff.
    expect(promptDiff("a\n", "a\nb\n")).toEqual([
      { kind: "same", text: "a" },
      { kind: "added", text: "b" },
    ]);
  });

  it("falls back to a full replacement for two long, unrelated prompts within the time budget", () => {
    const older = Array.from({ length: 6000 }, (_, i) => `old rule ${i}`).join("\n");
    const newer = Array.from({ length: 6000 }, (_, i) => `new rule ${i}`).join("\n");
    const started = performance.now();
    const lines = promptDiff(older, newer);
    const elapsed = performance.now() - started;

    // The comparison window does not block the page on a prompt diff: it answers within 2 s.
    expect(elapsed).toBeLessThan(2000);
    // Every older line is removed and every newer line added, in order.
    expect(lines).toHaveLength(12000);
    expect(lines[0]).toEqual({ kind: "removed", text: "old rule 0" });
    expect(lines[11999]).toEqual({ kind: "added", text: "new rule 5999" });
  });

  it("shows identical prompts as unchanged lines only", () => {
    // AC-49: equal prompts give no added or removed line.
    expect(promptDiff("a\nb", "a\nb")).toEqual([
      { kind: "same", text: "a" },
      { kind: "same", text: "b" },
    ]);
  });

  it("describes a skill only in one run, and a version or position change", () => {
    const base = { id: "s", name: "Secrets", base_position: 1, head_position: 1 };
    // AC-49: a skill only in the newer run, with the version it used.
    expect(
      skillChangeView({ ...base, base_version: null, head_version: 2, base_position: null }),
    ).toEqual({ kind: "added", name: "Secrets", version: 2 });
    // A skill only in the older run.
    expect(
      skillChangeView({ ...base, base_version: 1, head_version: null, head_position: null }),
    ).toEqual({ kind: "removed", name: "Secrets", version: 1 });
    // A version change and a position change are both named.
    expect(
      skillChangeView({ ...base, base_version: 1, head_version: 2, head_position: 3 }),
    ).toEqual({
      kind: "changed",
      name: "Secrets",
      version: { from: 1, to: 2 },
      position: { from: 1, to: 3 },
    });
    // An unchanged part is left out.
    expect(skillChangeView({ ...base, base_version: 1, head_version: 2 })).toEqual({
      kind: "changed",
      name: "Secrets",
      version: { from: 1, to: 2 },
      position: null,
    });
  });
});

describe("case changes (AC-50)", () => {
  it("shows a tally as passed trials of trials, and a missing side as null", () => {
    // AC-50: "passed trials of trials", for example 2/5.
    expect(caseTallyLabel({ passed: 2, trials: 5 })).toBe("2/5");
    // A case absent from a run has no tally there.
    expect(caseTallyLabel(null)).toBeNull();
  });

  it("shows a case in both runs as a change, and a case in one run as only in that run", () => {
    const change = { case_id: "c1", case_name: "stripe-key-leak" };
    // AC-50: a case in both runs reads "2/5 → 5/5".
    expect(
      caseChangeView({ ...change, base: { passed: 2, trials: 5 }, head: { passed: 5, trials: 5 } }),
    ).toEqual({ kind: "both", name: "stripe-key-leak", older: "2/5", newer: "5/5" });
    // AC-50: a case without a newer tally is "only in older run".
    expect(caseChangeView({ ...change, base: { passed: 1, trials: 3 }, head: null })).toEqual({
      kind: "only_older",
      name: "stripe-key-leak",
      tally: "1/3",
    });
    // AC-50: a case without an older tally is "only in newer run".
    expect(caseChangeView({ ...change, base: null, head: { passed: 0, trials: 1 } })).toEqual({
      kind: "only_newer",
      name: "stripe-key-leak",
      tally: "0/1",
    });
  });
});

describe("comparison warnings (AC-51, AC-52)", () => {
  it.each([
    [true, true, []],
    [false, true, ["dataset"]],
    [true, false, ["scoring_rule"]],
    [false, false, ["dataset", "scoring_rule"]],
  ] as const)("same dataset %s, same scoring rule %s → %j", (dataset, rule, warnings) => {
    // AC-51, AC-52: one warning per version that differs between the runs.
    expect(comparisonWarnings({ same_dataset: dataset, same_scoring_rule: rule })).toEqual(
      warnings,
    );
  });
});

describe("Promote button (AC-53, AC-54, AC-56)", () => {
  it.each([
    ["available", { disabled: false, label: "promote" }],
    ["already_current", { disabled: true, label: "already_current" }],
    ["skill_missing", { disabled: false, label: "promote" }],
  ] as const)("in state %s is %j", (state, button) => {
    // AC-54: a run that equals the current configuration is "Already current" and disabled.
    // AC-56: a run with a missing skill can still be chosen; the confirmation names the skills.
    expect(promoteButton(state)).toEqual(button);
  });
});

describe("Promote confirmation lists (AC-55)", () => {
  const catalog = [
    { id: "s1", name: "Secrets", enabled: true, version: 3 },
    { id: "s2", name: "Injection", enabled: false, version: 1 },
    { id: "s3", name: "Logging", enabled: false, version: 4 },
    { id: "s4", name: "Unused", enabled: false, version: 1 },
  ];

  it("lists skills whose version changed and skills that are disabled, in the run's order", () => {
    const skills = [
      { id: "s3", name: "Logging (old name)", version: 2 },
      { id: "s1", name: "Secrets", version: 2 },
      { id: "s2", name: "Injection", version: 1 },
    ];
    // AC-55: each skill whose current version differs from the run's, with both versions,
    // and each currently disabled skill; skills the run did not use are not listed.
    expect(promoteConfirmLists(skills, catalog)).toEqual({
      versionChanged: [
        { name: "Logging", runVersion: 2, currentVersion: 4 },
        { name: "Secrets", runVersion: 2, currentVersion: 3 },
      ],
      disabled: [{ name: "Logging" }, { name: "Injection" }],
    });
  });

  it("lists nothing for current, enabled skills and ignores skills that no longer exist", () => {
    const skills = [
      { id: "s1", name: "Secrets", version: 3 },
      { id: "gone", name: "Deleted", version: 1 },
    ];
    // AC-55: nothing to warn about; a missing skill is reported by the server (AC-56).
    expect(promoteConfirmLists(skills, catalog)).toEqual({ versionChanged: [], disabled: [] });
  });
});

describe("Promote failure (AC-56)", () => {
  it("names the missing skills of a 409 skill_missing", () => {
    const error = new ApiError("These skills no longer exist: A, B", 409, "skill_missing", {
      missing_skills: ["A", "B"],
    });
    // AC-56: the confirmation names the skills the server reports as missing.
    expect(promoteFailure(error)).toEqual({ kind: "skill_missing", names: ["A", "B"] });
  });

  it("falls back to the server message when the details carry no names", () => {
    const error = new ApiError("These skills no longer exist: A", 409, "skill_missing");
    // AC-56: the same message as the server's.
    expect(promoteFailure(error)).toEqual({
      kind: "message",
      message: "These skills no longer exist: A",
    });
  });

  it.each([
    [new ApiError("Already current", 409, "already_current"), { kind: "already_current" }],
    [new ApiError("Too many", 429, "internal_error"), { kind: "rate_limited" }],
    [new ApiError("Boom", 500, "internal_error"), { kind: "unknown" }],
    [new Error("offline"), { kind: "unknown" }],
    [null, null],
  ] as const)("maps %s to %j", (error, failure) => {
    // A run made current meanwhile, a rate limit and other failures each get their message;
    // no error is no failure.
    expect(promoteFailure(error)).toEqual(failure);
  });
});

describe("run progress (AC-35)", () => {
  it.each([
    ["queued", { done: 0, total: 16 }],
    ["running", { done: 5, total: 16 }],
  ] as const)("shows finished case-trials of all while %s", (status, progress) => {
    // AC-35: a queued or running run shows finished case-trials out of all case-trials.
    expect(runProgress(run({ status, progress }))).toEqual(progress);
  });

  it.each(["succeeded", "failed"] as const)("shows no progress once %s", (status) => {
    // AC-35: a finished run shows its status only.
    expect(runProgress(run({ status, progress: { done: 3, total: 16 } }))).toBeNull();
  });
});

// ---- Run confirmation (AC-22) ----

// ---- Starting a run (AC-28, AC-29, AC-35) ----

describe("activeRun", () => {
  it.each(["queued", "running"] as const)("finds the agent's %s run", (status) => {
    const active = run({ id: "run-3", status, progress: { done: 3, total: 8 } });
    // AC-29, AC-35: a queued or running run is the agent's active run.
    expect(activeRun([active, run({ id: "run-2" }), run()])).toBe(active);
  });

  it.each([
    ["only finished runs", [run({ id: "run-2" }), run({ id: "run-0", status: "failed" })]],
    ["no runs", []],
    ["runs still loading", undefined],
  ])("finds none with %s", (_name, runs) => {
    // AC-29: without a queued or running run, nothing blocks a new run.
    expect(activeRun(runs)).toBeNull();
  });
});

describe("runBlocker", () => {
  const ACTIVE = run({ id: "run-3", status: "running" });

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

describe("runEvalAvailability", () => {
  const ACTIVE = run({ id: "run-3", status: "running" });
  const FINISHED = [run()];

  it.each([
    ["cases and runs still load", undefined, undefined, { ready: false, blocker: null }],
    ["the runs still load", 2, undefined, { ready: false, blocker: null }],
    [
      "the cases still load beside an active run",
      undefined,
      [ACTIVE],
      { ready: false, blocker: "run_active" },
    ],
    ["no cases", 0, FINISHED, { ready: true, blocker: "no_cases" }],
    ["no cases while the runs load", 0, undefined, { ready: false, blocker: "no_cases" }],
    ["an active run", 2, [ACTIVE, ...FINISHED], { ready: true, blocker: "run_active" }],
    ["cases and no active run", 2, FINISHED, { ready: true, blocker: null }],
  ] as const)("with %s", (_name, caseCount, runs, expected) => {
    // AC-28, AC-29: Run is usable once the cases and runs are known; its reason shows as soon as
    // one is known, and a case list still loading is not "no cases".
    expect(runEvalAvailability(caseCount, runs)).toEqual(expected);
  });

  it.each([
    ["no runs yet", undefined],
    ["an active run", [ACTIVE]],
    ["finished runs", FINISHED],
  ] as const)("names a failed case list as the blocker with %s", (_name, runs) => {
    // Without the case list, a run cannot be judged possible: the reason shows, not a silent block.
    expect(runEvalAvailability(undefined, runs, true)).toEqual({
      ready: false,
      blocker: "cases_failed",
    });
  });

  it("ignores a case-list failure once the case count is known", () => {
    expect(runEvalAvailability(2, FINISHED, true)).toEqual({ ready: true, blocker: null });
  });
});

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

// ---- Trial result (AC-20, AC-21) ----

function expectation(overrides: Partial<EvalExpectation> = {}): EvalExpectation {
  return { kind: "must_find", file: "src/config.ts", start_line: 11, end_line: 11, ...overrides };
}

describe("caseOutcome (AC-44)", () => {
  const result = (status: "scored" | "errored", pass: boolean | null) =>
    ({ status, pass }) as Pick<EvalCaseResult, "status" | "pass">;

  it.each([
    ["scored", true, "passed"],
    ["scored", false, "failed"],
    ["errored", null, "errored"],
    ["errored", false, "errored"],
  ] as const)("shows a %s case-trial with pass %s as %s", (status, pass, outcome) => {
    // AC-32, AC-44: an errored case-trial is errored whatever its pass value; a scored one passed
    // or failed.
    expect(caseOutcome(result(status, pass))).toBe(outcome);
  });
});

describe("formatLines", () => {
  it.each([
    [12, 12, "line 12"],
    [12, 14, "lines 12–14"],
    [Number.NaN, 14, "lines ?–14"],
    [12, Number.NaN, "lines 12–?"],
  ])("formats %s..%s as %s", (start, end, text) => {
    // AC-6: a warning names the lines; a missing number is a question mark.
    expect(formatLines(start, end)).toBe(text);
  });
});

describe("trialCounts", () => {
  function result(overrides: Partial<EvalCaseResult>): EvalCaseResult {
    return {
      case_id: null,
      case_name: "stripe-key-leak",
      case_deleted: false,
      trial: 1,
      status: "scored",
      error: null,
      expectations: [],
      kept_findings: [],
      dropped_findings: [],
      pass: true,
      cost_usd: null,
      duration_ms: 0,
      ...overrides,
    };
  }
  const finding = {
    id: "f1",
    severity: "CRITICAL" as const,
    category: "security" as const,
    title: "Key",
    file: "src/config.ts",
    start_line: 11,
    end_line: 11,
    rationale: "r",
    confidence: 0.9,
  };

  it("counts the must_find expectations as expected and the kept findings as got", () => {
    const counts = trialCounts(
      result({
        expectations: [
          { ...expectation(), outcome: "found" },
          { ...expectation({ start_line: 12, end_line: 12 }), outcome: "missed" },
          { ...expectation({ kind: "must_not_flag" }), outcome: "not_hit" },
        ],
        kept_findings: [finding],
        dropped_findings: [{ finding, reason: "outside the diff" }],
      }),
    );
    // "expected N, got M": must_not_flag rows and dropped findings are not counted.
    expect(counts).toEqual({ expected: 2, got: 1 });
  });

  it("expects nothing for a case that expects no findings", () => {
    // A case without expectations expects 0 findings.
    expect(trialCounts(result({}))).toEqual({ expected: 0, got: 0 });
  });
});

describe("trialResultView (AC-20, AC-21)", () => {
  function trial(overrides: Partial<EvalCaseResult> = {}): EvalCaseResult {
    const finding = {
      id: "f1",
      severity: "CRITICAL" as const,
      category: "security" as const,
      title: "Key",
      file: "src/config.ts",
      start_line: 11,
      end_line: 11,
      rationale: "r",
      confidence: 0.9,
    };
    return {
      case_id: "case-1",
      case_name: "stripe-key-leak",
      case_deleted: false,
      trial: 1,
      status: "scored",
      error: null,
      expectations: [{ ...expectation(), outcome: "found" }],
      kept_findings: [finding, { ...finding, id: "f2" }],
      dropped_findings: [],
      pass: true,
      cost_usd: 0.0004,
      duration_ms: 1800,
      ...overrides,
    };
  }

  it("shows a passed trial as expected N, got M with its duration and cost", () => {
    // AC-20, AC-21, plan A3: N counts must_find expectations, M counts kept findings.
    expect(trialResultView(trial())).toEqual({
      outcome: "passed",
      counts: { expected: 1, got: 2 },
      duration: "1.8s",
      cost: "$0.0004",
      error: null,
    });
  });

  it("shows a failed trial", () => {
    // AC-20, AC-21: the result says whether the trial passed or failed.
    expect(trialResultView(trial({ pass: false })).outcome).toBe("failed");
  });

  it("shows an errored trial with its reason and without counts", () => {
    const view = trialResultView(
      trial({
        status: "errored",
        pass: null,
        error: "Timed out after 5 minutes",
        expectations: [],
        kept_findings: [],
        cost_usd: null,
      }),
    );
    // AC-32: an errored trial keeps its reason and scored nothing, so it has no "expected N, got
    // M"; an unknown cost is "—".
    expect(view).toEqual({
      outcome: "errored",
      counts: null,
      duration: "1.8s",
      cost: "—",
      error: "Timed out after 5 minutes",
    });
  });
});

describe("formatDuration", () => {
  it.each([
    [0, "0.0s"],
    [1800, "1.8s"],
    [125_049, "125.0s"],
  ])("formats %s ms as %s", (ms, text) => {
    // AC-20: the duration is shown in seconds with one decimal.
    expect(formatDuration(ms)).toBe(text);
  });
});
