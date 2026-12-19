import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentListItem } from "@devdigest/shared";
import type {
  EvalAgentDashboard,
  EvalCaseListItem,
  EvalTrendPoint,
} from "@devdigest/shared/contracts/eval";
import evalMessages from "../../../../../messages/en/eval.json";
import { evalRun, renderWithApp, stubApi } from "../test-support";
import { AgentDashboard } from "./AgentDashboard";
import { TrendTooltip } from "./TrendsChart";

const navigation = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  search: "days=30",
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: navigation.push, replace: navigation.replace, back: vi.fn() }),
  usePathname: () => "/evals/agent-1",
  useSearchParams: () => new URLSearchParams(navigation.search),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  navigation.push.mockReset();
  navigation.replace.mockReset();
  navigation.search = "days=30";
});

// ---- Fixtures ----

function agent(id: string, name: string, model: string): AgentListItem {
  return {
    id,
    name,
    description: "",
    provider: "openrouter",
    model,
    system_prompt: "",
    output_schema: null,
    strategy: "auto",
    ci_fail_on: "critical",
    repo_intel: true,
    enabled: true,
    version: 7,
    enabled_skill_count: 0,
    stats_7d: { runs: 0, accept_rate: null, avg_cost_usd: null },
  };
}

const AGENTS = [
  agent("agent-1", "Security Reviewer", "gpt-4.1"),
  agent("agent-2", "<b>Custom Mentor</b>", "gpt-4o-mini"),
];

const LATEST = evalRun("run-2");
const PREVIOUS = evalRun("run-1", {
  started_at: "2026-12-08T16:40:00.000Z",
  metrics: { ...LATEST.metrics, recall: 0.78, precision: 0.93, grounding_pass_rate: 0.94 },
});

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

const TREND = [point("run-1", { recall: 0.78, started_at: PREVIOUS.started_at }), point("run-2")];

function dashboard(overrides: Partial<EvalAgentDashboard> = {}): EvalAgentDashboard {
  return {
    agent_id: "agent-1",
    period_days: 30,
    latest: LATEST,
    previous_comparable: PREVIOUS,
    alert: null,
    trend: TREND,
    runs: [LATEST, PREVIOUS],
    ...overrides,
  };
}

const CASE: EvalCaseListItem = {
  id: "case-1",
  agent_id: "agent-1",
  name: "stripe-key-leak",
  input_diff: "diff --git a/x b/x",
  pr_title: "",
  pr_description: "",
  expectations: [],
  expect_no_findings: true,
  notes: null,
  source_finding_id: null,
  source: null,
  created_at: "2026-12-01T00:00:00.000Z",
  updated_at: "2026-12-01T00:00:00.000Z",
  latest_result: "passed",
};

const AGENTS_PATH = "GET /agents";
const CASES_PATH = "GET /agents/agent-1/eval-cases";
const DASHBOARD_PATH = "GET /agents/agent-1/eval-dashboard";
const ESTIMATE_PATH = "GET /agents/agent-1/eval-runs/estimate";
const START_PATH = "POST /agents/agent-1/eval-runs";

function reads(board: EvalAgentDashboard = dashboard(), cases: EvalCaseListItem[] = [CASE]) {
  return {
    [AGENTS_PATH]: () => Response.json(AGENTS),
    [DASHBOARD_PATH]: () => Response.json(board),
    [CASES_PATH]: () => Response.json(cases),
  };
}

function renderDashboard(days: 7 | 30 | 90 = 30) {
  return renderWithApp(<AgentDashboard agentId="agent-1" days={days} />);
}

const card = (name: string) => screen.getByRole("group", { name });

// ---- AC-61 ----

describe("agent dashboard", () => {
  it("shows the agent picker, period, Run eval, metric cards, trend and history (AC-61)", async () => {
    const api = stubApi(reads());
    renderDashboard();

    // AC-61, AC-67: metric cards with their change against the previous comparable run.
    expect(await screen.findByRole("group", { name: "Recall" })).toHaveTextContent("82%+4 pts");
    expect(card("Precision")).toHaveTextContent("91%−2 pts");
    expect(card("Citation accuracy")).toHaveTextContent("95%+1 pt");
    // AC-61: each card has a sparkline of the metric over the period.
    expect(within(card("Recall")).getByTestId("metric-sparkline")).toBeInTheDocument();
    // AC-61: the dashboard reads the chosen period.
    expect(api.urls(DASHBOARD_PATH)[0]?.searchParams.get("days")).toBe("30");

    // The header names the agent, its model, the run count and the latest case set.
    expect(await screen.findByRole("heading", { name: "Security Reviewer" })).toBeInTheDocument();
    expect(screen.getByText("gpt-4.1")).toBeInTheDocument();
    expect(
      screen.getByText("2 runs in the last 30 days · case set v3 · ds-1a2b3c · 8 cases"),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /All agents/ })).toHaveAttribute("href", "/evals");

    // AC-61: an agent picker and a period filter of 7, 30 or 90 days.
    const picker = screen.getByRole("combobox", { name: "Agent" });
    expect(picker).toHaveValue("agent-1");
    expect(
      within(picker)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["Security Reviewer", "<b>Custom Mentor</b>"]);
    const period = screen.getByRole("combobox", { name: "Period" });
    expect(period).toHaveValue("30");
    expect(
      within(period)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["7 days", "30 days", "90 days"]);
    // AC-61: "Run eval", the trends chart and the run history with Compare.
    expect(screen.getByRole("button", { name: "Run eval" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Metric trend" })).toBeInTheDocument();
    expect(screen.getByRole("table", { name: "Run history" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Compare" })).toBeDisabled();
  });

  it("puts the chosen agent and period in the URL (AC-61)", async () => {
    navigation.search = "days=7&ref=nav";
    stubApi(reads());
    renderDashboard(7);

    const picker = await screen.findByRole("combobox", { name: "Agent" });
    await waitFor(() => expect(within(picker).getAllByRole("option")).toHaveLength(2));
    fireEvent.change(picker, { target: { value: "agent-2" } });
    // AC-61: another agent opens its dashboard with the same period; other parameters stay.
    expect(navigation.push).toHaveBeenCalledWith("/evals/agent-2?days=7&ref=nav");

    fireEvent.change(screen.getByRole("combobox", { name: "Period" }), {
      target: { value: "90" },
    });
    // AC-61: the period is stored in the URL.
    expect(navigation.replace).toHaveBeenCalledWith("/evals/agent-1?days=90&ref=nav");
  });

  it("reads the period of the URL", async () => {
    const api = stubApi(reads());
    renderDashboard(90);

    // AC-61: a 90-day period reads 90 days of runs.
    await screen.findByRole("group", { name: "Recall" });
    expect(api.urls(DASHBOARD_PATH)[0]?.searchParams.get("days")).toBe("90");
    expect(screen.getByRole("combobox", { name: "Period" })).toHaveValue("90");
  });

  it("shows New case set without a previous comparable run (AC-67)", async () => {
    stubApi(reads(dashboard({ previous_comparable: null })));
    renderDashboard();

    // AC-67: no previous finished run with the same dataset and scoring rule versions.
    expect(await screen.findByRole("group", { name: "Recall" })).toHaveTextContent(
      "82%New case set",
    );
  });

  it("shows the errored case-trials of the latest finished run with the metrics (AC-32)", async () => {
    const latest = evalRun("run-2", { metrics: { ...LATEST.metrics, case_trials_errored: 2 } });
    stubApi(reads(dashboard({ latest, runs: [latest, PREVIOUS] })));
    renderDashboard();

    // AC-32: errored case-trials are counted apart from the scored ones and shown with the run.
    expect(await screen.findByRole("region", { name: "Latest results" })).toHaveTextContent(
      "2 errored",
    );
  });

  it("asks to run evals when the agent has no finished run", async () => {
    stubApi(reads(dashboard({ latest: null, previous_comparable: null, trend: [], runs: [] })));
    renderDashboard();

    // Spec "Missing states": no runs.
    expect(
      await screen.findByText("No finished run yet. Run evals to see metrics."),
    ).toBeInTheDocument();
    expect(screen.getByText("No finished runs in this period.")).toBeInTheDocument();
    expect(screen.getByText("No runs in the last 30 days")).toBeInTheDocument();
  });

  it("shows a load error with a retry", async () => {
    let calls = 0;
    stubApi({
      [AGENTS_PATH]: () => Response.json(AGENTS),
      [DASHBOARD_PATH]: () => {
        calls += 1;
        return calls === 1
          ? Response.json(
              { error: { code: "not_found", message: "Agent not found" } },
              { status: 404 },
            )
          : Response.json(dashboard());
      },
    });
    renderDashboard();

    // Spec "Missing states": a route error is shown inline with a retry.
    expect(await screen.findByText("Couldn’t load this agent’s dashboard")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Retry/ }));
    expect(await screen.findByRole("group", { name: "Recall" })).toBeInTheDocument();
  });
});

// ---- AC-62, AC-63 ----

describe("banner", () => {
  it("names each metric that dropped, its drop and the agent version (AC-62)", async () => {
    stubApi(
      reads(
        dashboard({
          alert: {
            kind: "drop",
            drops: [
              { metric: "recall", points: 3 },
              { metric: "grounding_pass_rate", points: 1 },
            ],
            agent_version: 7,
          },
        }),
      ),
    );
    renderDashboard();

    // AC-62: the metrics that dropped, their drop in points and the version, and nothing else.
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /^Recall dropped 3 pts, Citation accuracy dropped 1 pt on v7$/,
    );
  });

  it("shows the reason of a failed latest run as plain text (AC-63)", async () => {
    stubApi(reads(dashboard({ alert: { kind: "failed", reason: "<b>Interrupted</b>" } })));
    renderDashboard();

    // AC-63: the banner shows the failure reason, as plain text.
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The latest run failed: <b>Interrupted</b>",
    );
  });

  it("shows no banner without an alert", async () => {
    stubApi(reads());
    renderDashboard();

    await screen.findByRole("group", { name: "Recall" });
    // No drop and no failure: no banner.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

// ---- AC-66 ----

describe("trends chart", () => {
  it("warns when the period mixes case sets or scoring rules (AC-66)", async () => {
    const mixed = [
      TREND[0]!,
      point("run-2", { dataset_version: { number: 4, fingerprint: "9f8e7d6c" } }),
    ];
    stubApi(reads(dashboard({ trend: mixed })));
    renderDashboard();

    // AC-66: the warning tells the user to compare only points with the same versions.
    const chart = await screen.findByRole("region", { name: "Metric trend" });
    expect(chart).toHaveTextContent(
      "Runs in this period use different case sets or scoring rules. Compare only points with the same versions.",
    );
  });

  it("has no warning when every point has the same versions (AC-66)", async () => {
    stubApi(reads());
    renderDashboard();

    const chart = await screen.findByRole("region", { name: "Metric trend" });
    // AC-66: one case set and one scoring rule need no warning.
    expect(chart).not.toHaveTextContent("Runs in this period use different case sets");
  });
});

describe("TrendTooltip", () => {
  function renderTooltip(props: Parameters<typeof TrendTooltip>[0]) {
    return render(
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ eval: evalMessages }}>
        <TrendTooltip {...props} />
      </NextIntlClientProvider>,
    );
  }

  it("shows the facts of the pointed run (AC-65)", () => {
    const points = [
      point("run-1"),
      point("run-2", { skills_changed_since_same_version: true, trials: 3, model: "<i>m</i>" }),
    ];
    renderTooltip({ active: true, payload: [{ payload: { index: 1 } }], points });

    const tooltip = screen.getByRole("tooltip");
    // AC-65, AC-47: start time, model, agent version with its asterisk and explanation, case set,
    // cost and trial count; the model is plain text.
    expect(tooltip).toHaveTextContent("2026-12-10 09:14");
    expect(tooltip).toHaveTextContent("Model<i>m</i>");
    expect(tooltip).toHaveTextContent("Agent versionv7*");
    expect(tooltip).toHaveTextContent("Skills changed since the previous run of v7");
    expect(tooltip).toHaveTextContent("Case setv3 · ds-1a2b3c");
    expect(tooltip).toHaveTextContent("Cost$0.23");
    expect(tooltip).toHaveTextContent("Trials3");
  });

  it("shows nothing while no point is active", () => {
    renderTooltip({ active: false, payload: [], points: [point("run-1")] });
    // The tooltip appears only while the user points at a point.
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });
});

// ---- AC-22, AC-35 ----

describe("Run eval", () => {
  it("confirms the trials, reviews and estimate before it starts the run (AC-22)", async () => {
    const api = stubApi({
      ...reads(),
      [ESTIMATE_PATH]: (_init, url) =>
        Response.json({
          trials: Number(url.searchParams.get("trials")),
          reviews: 16,
          estimated_cost_usd: 0.08,
          estimate_partial: false,
        }),
      [START_PATH]: () =>
        Response.json(evalRun("run-3", { status: "queued", trials: 2 }), { status: 202 }),
    });
    renderDashboard();

    const runEval = screen.getByRole("button", { name: "Run eval" });
    await waitFor(() => expect(runEval).toBeEnabled());
    fireEvent.change(screen.getByRole("combobox", { name: "Trials" }), { target: { value: "2" } });
    fireEvent.click(runEval);

    // AC-22: the confirmation shows the chosen trials, the reviews and the estimated cost.
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("$0.08")).toBeInTheDocument();
    expect(dialog).toHaveTextContent("Trials2");
    expect(dialog).toHaveTextContent("Reviews16");
    expect(api.urls(ESTIMATE_PATH).at(-1)?.searchParams.get("trials")).toBe("2");
    // AC-22: nothing starts before the user confirms.
    expect(api.requests()).not.toContain(START_PATH);

    fireEvent.click(within(dialog).getByRole("button", { name: "Start run" }));
    // AC-23: the run starts with the chosen trial count.
    await waitFor(() => expect(api.requests()).toContain(START_PATH));
    expect(api.bodyOf(START_PATH)).toEqual({ trials: 2 });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("shows an active run with its progress and blocks a new one (AC-35, AC-29)", async () => {
    const running = evalRun("run-3", {
      status: "running",
      progress: { done: 3, total: 8 },
      finished_at: null,
      duration_ms: null,
    });
    stubApi(reads(dashboard({ runs: [running, LATEST, PREVIOUS] })));
    renderDashboard();

    // AC-35: the dashboard shows the active run's status and finished case-trials.
    expect(
      await screen.findByRole("progressbar", { name: "3 of 8 case-trials finished" }),
    ).toBeInTheDocument();
    // AC-29: an agent has at most one active run, so Run eval is disabled with its reason.
    const runEval = screen.getByRole("button", { name: "Run eval" });
    expect(runEval).toBeDisabled();
    expect(runEval).toHaveAccessibleDescription("A run of this agent is already in progress");
  });

  it("is disabled with its hint when the agent has no eval case (AC-28)", async () => {
    const api = stubApi(reads(dashboard(), []));
    renderDashboard();

    await screen.findByRole("group", { name: "Recall" });
    // AC-28: without cases, Run eval is disabled with "Add an eval case first".
    const runEval = screen.getByRole("button", { name: "Run eval" });
    await waitFor(() => expect(runEval).toHaveAccessibleDescription("Add an eval case first"));
    expect(runEval).toBeDisabled();
    // Nothing is started.
    fireEvent.click(runEval);
    expect(api.requests().filter((request) => !request.startsWith("GET"))).toEqual([]);
  });

  it("is disabled with a reload hint when the eval cases fail to load", async () => {
    const api = stubApi({
      ...reads(),
      [CASES_PATH]: () =>
        Response.json({ error: { code: "internal_error", message: "boom" } }, { status: 500 }),
    });
    renderDashboard();

    await screen.findByRole("group", { name: "Recall" });
    // Without the case list the button cannot know whether a run is possible, so it says why.
    const runEval = screen.getByRole("button", { name: "Run eval" });
    await waitFor(() =>
      expect(runEval).toHaveAccessibleDescription(
        "Couldn’t load the eval cases. Reload to try again.",
      ),
    );
    expect(runEval).toBeDisabled();
    fireEvent.click(runEval);
    expect(api.requests().filter((request) => !request.startsWith("GET"))).toEqual([]);
  });
});
