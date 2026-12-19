import { describe, expect, it } from "vitest";
import type { EvalAgentDashboard, EvalTrendPoint } from "@devdigest/shared/contracts/eval";
import { evalRun } from "../test-support";
import {
  bannerView,
  dashboardHref,
  hasMixedVersions,
  metricCardViews,
  periodOf,
  periodSummary,
  trendPointFacts,
  trendRows,
  versionMarkers,
} from "./helpers";

function point(id: string, overrides: Partial<EvalTrendPoint> = {}): EvalTrendPoint {
  return {
    run_id: id,
    started_at: "2026-12-10T09:14:00.000Z",
    recall: 0.82,
    precision: 0.91,
    grounding_pass_rate: 0.95,
    dataset_version: { number: 3, fingerprint: "1a2b3c4d5e" },
    scoring_rule_version: "file-line-overlap/1",
    model: "gpt-4.1",
    agent_version: 7,
    skills_changed_since_same_version: false,
    cost_usd: 0.23,
    cost_partial: false,
    trials: 1,
    ...overrides,
  };
}

function board(overrides: Partial<EvalAgentDashboard> = {}): EvalAgentDashboard {
  return {
    agent_id: "agent-1",
    period_days: 30,
    latest: null,
    previous_comparable: null,
    alert: null,
    trend: [],
    runs: [],
    ...overrides,
  };
}

describe("periodOf", () => {
  it.each([
    ["7", 7],
    ["30", 30],
    ["90", 90],
  ])("reads ?days=%s as %i days", (param, days) => {
    // AC-61: the period filter is 7, 30 or 90 days.
    expect(periodOf(param)).toBe(days);
  });

  it.each([[null], [""], ["45"], ["abc"], ["7.5"]])("falls back to 30 days for %j", (param) => {
    // AC-61: the default period is 30 days; any other value is not a period.
    expect(periodOf(param)).toBe(30);
  });
});

describe("dashboardHref", () => {
  it("opens the agent's dashboard with the period and keeps other parameters", () => {
    const search = new URLSearchParams("days=7&ref=nav");
    // AC-61: the agent and the period live in the URL; unrelated parameters stay.
    expect(dashboardHref("agent-2", search, 90)).toBe("/evals/agent-2?days=90&ref=nav");
  });

  it("encodes the agent id", () => {
    // An id with a separator stays one path segment.
    expect(dashboardHref("a/b c", new URLSearchParams(), 30)).toBe("/evals/a%2Fb%20c?days=30");
  });
});

describe("metricCardViews", () => {
  const latest = evalRun("run-2");
  const previous = evalRun("run-1", {
    metrics: { ...latest.metrics, recall: 0.78, precision: 0.93, grounding_pass_rate: 0.94 },
  });

  it("shows each metric of the latest finished run with its change and sparkline", () => {
    const views = metricCardViews(
      board({
        latest,
        previous_comparable: previous,
        trend: [point("run-1", { recall: 0.78, precision: null }), point("run-2")],
      }),
    );
    // AC-61, AC-67: recall, precision and grounding pass rate with the change in whole points
    // against the previous comparable run, and each metric's values over the period.
    expect(views?.cards).toEqual([
      {
        key: "recall",
        value: "82%",
        change: { kind: "delta", text: "+4 pts", tone: "good" },
        trend: [0.78, 0.82],
      },
      {
        key: "precision",
        value: "91%",
        change: { kind: "delta", text: "−2 pts", tone: "bad" },
        trend: [0.91, 0.91],
      },
      {
        key: "grounding",
        value: "95%",
        change: { kind: "delta", text: "+1 pt", tone: "good" },
        trend: [0.95, 0.95],
      },
    ]);
  });

  it("shows New case set without a previous comparable run", () => {
    const views = metricCardViews(board({ latest }));
    // AC-67: no previous run with the same dataset and scoring rule versions.
    expect(views?.cards.map((view) => view.change)).toEqual([
      { kind: "new" },
      { kind: "new" },
      { kind: "new" },
    ]);
  });

  it("shows a null change as a dash", () => {
    const views = metricCardViews(
      board({
        latest: evalRun("run-2", { metrics: { ...latest.metrics, precision: null } }),
        previous_comparable: previous,
      }),
    );
    // AC-37: a null rate has no change; it is shown as "—".
    expect(views?.cards[1]).toMatchObject({
      value: "—",
      change: { kind: "delta", text: "—", tone: "neutral" },
    });
  });

  it("has no cards without a finished run", () => {
    // Without a finished run the dashboard asks to run evals instead.
    expect(metricCardViews(board())).toBeNull();
  });
});

describe("bannerView", () => {
  it("names each dropped metric with its drop and the agent version", () => {
    const view = bannerView({
      kind: "drop",
      drops: [
        { metric: "recall", points: 3 },
        { metric: "grounding_pass_rate", points: 1 },
      ],
      agent_version: 7,
    });
    // AC-62: each metric that dropped, the drop in points and the agent version, nothing else.
    expect(view).toEqual({
      kind: "drop",
      drops: [
        { metric: "recall", points: 3 },
        { metric: "grounding", points: 1 },
      ],
      version: 7,
    });
  });

  it("shows the failure reason of a failed latest run", () => {
    // AC-63: the banner shows the failure reason.
    expect(bannerView({ kind: "failed", reason: "Interrupted" })).toEqual({
      kind: "failed",
      reason: "Interrupted",
    });
  });

  it("shows no banner without an alert", () => {
    // No drop of at least one point and no failure: no banner.
    expect(bannerView(null)).toBeNull();
  });
});

describe("periodSummary", () => {
  it("counts the period's runs and names the newest run's case set", () => {
    const newest = evalRun("run-3", {
      status: "running",
      dataset_version: { number: 4, fingerprint: "9f8e7d6c" },
      case_count: 9,
    });
    // Spec "Deviations": the run count in the period, the latest dataset label and its case count.
    expect(periodSummary(board({ runs: [newest, evalRun("run-2")] }))).toEqual({
      runs: 2,
      caseSet: { label: "v4 · ds-9f8e7d", cases: 9 },
    });
  });

  it("falls back to the latest finished run outside the period", () => {
    // A quiet period still names the agent's current case set.
    expect(periodSummary(board({ latest: evalRun("run-1") }))).toEqual({
      runs: 0,
      caseSet: { label: "v3 · ds-1a2b3c", cases: 8 },
    });
  });

  it("has no case set without any run", () => {
    // An agent that never ran has no case set to name.
    expect(periodSummary(board())).toEqual({ runs: 0, caseSet: null });
  });
});

describe("trendRows", () => {
  it("keeps each finished run in start order and null metrics as gaps", () => {
    const rows = trendRows([point("run-1", { recall: null }), point("run-2")]);
    // AC-64: one row per finished run in start order; a null metric stays null, drawn as a gap.
    expect(rows).toEqual([
      { index: 0, recall: null, precision: 0.91, grounding: 0.95 },
      { index: 1, recall: 0.82, precision: 0.91, grounding: 0.95 },
    ]);
  });
});

describe("versionMarkers", () => {
  it("marks each point where the dataset version or the scoring rule version changes", () => {
    const trend = [
      point("run-1"),
      point("run-2"),
      point("run-3", { dataset_version: { number: 4, fingerprint: "9f8e7d6c" } }),
      point("run-4", { dataset_version: { number: 4, fingerprint: "9f8e7d6c" } }),
      point("run-5", {
        dataset_version: { number: 4, fingerprint: "9f8e7d6c" },
        scoring_rule_version: "file-line-overlap/2",
      }),
    ];
    // AC-66: the points where either version changes from the point before.
    expect(versionMarkers(trend)).toEqual([2, 4]);
  });

  it("marks nothing when every point has the same versions", () => {
    // AC-66: a single case set and scoring rule need no marker.
    expect(versionMarkers([point("run-1"), point("run-2")])).toEqual([]);
  });

  it("marks a change back to an earlier version", () => {
    const other = { number: 4, fingerprint: "9f8e7d6c" };
    // AC-66: every change counts, also a return to an earlier case set.
    expect(
      versionMarkers([point("a"), point("b", { dataset_version: other }), point("c")]),
    ).toEqual([1, 2]);
  });
});

describe("hasMixedVersions", () => {
  it.each([
    ["one case set and rule", false, [point("a"), point("b")]],
    ["no points", false, []],
    [
      "two case sets",
      true,
      [point("a"), point("b", { dataset_version: { number: 4, fingerprint: "9f8e7d6c" } })],
    ],
    ["two scoring rules", true, [point("a"), point("b", { scoring_rule_version: "x/2" })]],
  ])("with %s is %s", (_name, mixed, trend) => {
    // AC-66: the warning shows when the period has more than one dataset or scoring rule version.
    expect(hasMixedVersions(trend)).toBe(mixed);
  });
});

describe("trendPointFacts", () => {
  it("lists the start time, model, agent version, case set, cost and trials", () => {
    // AC-65: the tooltip shows these facts of the point's run.
    expect(trendPointFacts(point("run-1", { trials: 3 }), "UTC")).toEqual({
      startedAt: "2026-12-10 09:14",
      model: "gpt-4.1",
      version: "v7",
      skillsChanged: false,
      dataset: "v3 · ds-1a2b3c",
      cost: "$0.23",
      trials: 3,
    });
  });

  it("marks the agent version when skills changed, and shows an unknown cost as a dash", () => {
    const facts = trendPointFacts(
      point("run-1", { skills_changed_since_same_version: true, cost_usd: null }),
      "UTC",
    );
    // AC-47, AC-65: the asterisk applies in the tooltip too; an unknown cost is "—".
    expect(facts).toMatchObject({ version: "v7*", skillsChanged: true, cost: "—" });
  });

  it.each([
    [true, "$0.23 (partial)"],
    [false, "$0.23"],
  ])("marks the cost as partial when cost_partial is %s", (partial, cost) => {
    // AC-43: a run with a case-trial of unknown cost shows its cost as "(partial)".
    expect(trendPointFacts(point("run-1", { cost_partial: partial }), "UTC").cost).toBe(cost);
  });
});
