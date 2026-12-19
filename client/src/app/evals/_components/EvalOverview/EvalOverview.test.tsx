import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EvalDashboardOverview, EvalRunAllResponse } from "@devdigest/shared/contracts/eval";
import { evalRun, renderWithApp, stubApi } from "../test-support";
import { EvalOverview } from "./EvalOverview";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const SECURITY_LATEST = evalRun("run-sec-2");
const SECURITY_OLDER = evalRun("run-sec-1", {
  started_at: "2026-12-08T16:40:00.000Z",
  config: { ...SECURITY_LATEST.config, agent_version: 6 },
});
const MENTOR_RUNNING = evalRun("run-mentor", {
  agent_id: "agent-2",
  agent_name: "<b>Custom Mentor</b>",
  status: "running",
  started_at: "2026-12-11T15:47:00.000Z",
  finished_at: null,
  duration_ms: null,
  progress: { done: 3, total: 8 },
  config: { ...SECURITY_LATEST.config, agent_version: 2, model: "gpt-4o-mini" },
});

const OVERVIEW: EvalDashboardOverview = {
  period_days: 30,
  agents: [
    {
      agent_id: "agent-1",
      name: "Security Reviewer",
      model: "gpt-4.1",
      enabled: true,
      latest: SECURITY_LATEST,
      latest_finished: SECURITY_LATEST,
      recall_trend: [0.78, null, 0.82],
    },
    {
      agent_id: "agent-2",
      name: "<b>Custom Mentor</b>",
      model: "gpt-4o-mini",
      enabled: true,
      latest: MENTOR_RUNNING,
      latest_finished: null,
      recall_trend: [],
    },
    {
      agent_id: "agent-3",
      name: "Performance Reviewer",
      model: "gpt-4o",
      enabled: false,
      latest: null,
      latest_finished: null,
      recall_trend: [],
    },
  ],
  recent_runs: [MENTOR_RUNNING, SECURITY_LATEST, SECURITY_OLDER],
};

const OVERVIEW_PATH = "GET /eval-dashboard";
const ESTIMATE_PATH = "GET /eval-runs/all/estimate";
const RUN_ALL_PATH = "POST /eval-runs/all";

describe("Eval Dashboard", () => {
  it("lists each agent with its model, latest run, recall sparkline and metrics (AC-59)", async () => {
    const api = stubApi({ [OVERVIEW_PATH]: () => Response.json(OVERVIEW) });
    renderWithApp(<EvalOverview />);

    const security = await screen.findByRole("listitem", { name: "Security Reviewer" });
    // AC-59: the overview reads the 30-day period.
    expect(api.urls(OVERVIEW_PATH)[0]?.searchParams.get("days")).toBe("30");
    // AC-59: the agent's model, its latest run's version, start time, passed case-trials and status.
    expect(security).toHaveTextContent("gpt-4.1");
    expect(security).toHaveTextContent("Last run v7 · 2026-12-10 09:14 · 17/20 pass");
    expect(within(security).getByText("Succeeded")).toBeInTheDocument();
    // AC-59: a recall sparkline of the agent's finished runs in the period, null recalls left out.
    expect(
      within(security).getByRole("img", { name: "Recall trend: 78%, 82%" }),
    ).toBeInTheDocument();
    // AC-59: the latest recall, precision and grounding pass rate.
    expect(security).toHaveTextContent("Recall82%");
    expect(security).toHaveTextContent("Prec91%");
    expect(security).toHaveTextContent("Cite95%");
    // AC-61: the row opens the agent's dashboard.
    expect(within(security).getByRole("link")).toHaveAttribute("href", "/evals/agent-1");
  });

  it("shows an active latest run with its progress and no metrics yet (AC-35, AC-59)", async () => {
    stubApi({ [OVERVIEW_PATH]: () => Response.json(OVERVIEW) });
    renderWithApp(<EvalOverview />);

    // Agent names are plain text (EP Untrusted inputs).
    const mentor = await screen.findByRole("listitem", { name: "<b>Custom Mentor</b>" });
    // AC-35: a running run shows its status and finished case-trials out of all.
    expect(within(mentor).getByText("Running")).toBeInTheDocument();
    expect(
      within(mentor).getByRole("progressbar", { name: "3 of 8 case-trials finished" }),
    ).toBeInTheDocument();
    // Metrics come from succeeded runs only.
    expect(mentor).toHaveTextContent("Recall—");
    // Without a finished run in the period there is no sparkline.
    expect(within(mentor).queryByRole("img")).not.toBeInTheDocument();

    // An agent with cases but no run says so.
    const performance = screen.getByRole("listitem", { name: "Performance Reviewer" });
    expect(performance).toHaveTextContent("No runs yet");
    expect(performance).toHaveTextContent("Recall—");
  });

  it("shows the latest succeeded run's metrics beside a newer running run's status (AC-59)", async () => {
    const earlierSucceeded = evalRun("run-mentor-0", {
      agent_id: "agent-2",
      agent_name: "<b>Custom Mentor</b>",
      started_at: "2026-12-09T10:00:00.000Z",
      metrics: {
        ...SECURITY_LATEST.metrics,
        recall: 0.64,
        precision: 0.7,
        grounding_pass_rate: 0.8,
      },
    });
    const overview: EvalDashboardOverview = {
      ...OVERVIEW,
      agents: OVERVIEW.agents.map((agent) =>
        agent.agent_id === "agent-2" ? { ...agent, latest_finished: earlierSucceeded } : agent,
      ),
    };
    stubApi({ [OVERVIEW_PATH]: () => Response.json(overview) });
    renderWithApp(<EvalOverview />);

    const mentor = await screen.findByRole("listitem", { name: "<b>Custom Mentor</b>" });
    // The status comes from the newest run, which is still running.
    expect(within(mentor).getByText("Running")).toBeInTheDocument();
    // The metrics come from the newest succeeded run (user decision R-C8).
    expect(mentor).toHaveTextContent("Recall64%");
    expect(mentor).toHaveTextContent("Prec70%");
    expect(mentor).toHaveTextContent("Cite80%");
  });

  it("lists the recent runs of all agents, newest first, with their status (AC-59)", async () => {
    stubApi({ [OVERVIEW_PATH]: () => Response.json(OVERVIEW) });
    renderWithApp(<EvalOverview />);

    const table = await screen.findByRole("table", { name: "Recent eval runs" });
    const rows = within(table).getAllByRole("row").slice(1);
    // AC-59: the recent runs in the server's order, newest first, each with its agent and status.
    expect(rows.map((row) => within(row).getAllByRole("cell")[0]?.textContent)).toEqual([
      "<b>Custom Mentor</b>",
      "Security Reviewer",
      "Security Reviewer",
    ]);
    expect(rows[0]).toHaveTextContent("Running");
    expect(rows[1]).toHaveTextContent("2026-12-10 09:14");
    expect(rows[1]).toHaveTextContent("v7");
    expect(rows[1]).toHaveTextContent("82%");
    expect(rows[1]).toHaveTextContent("17/20");
    expect(rows[1]).toHaveTextContent("Succeeded");
    expect(rows[2]).toHaveTextContent("v6");
    // The agent cell opens that agent's dashboard.
    expect(within(rows[1]!).getByRole("link", { name: "Security Reviewer" })).toHaveAttribute(
      "href",
      "/evals/agent-1",
    );
  });

  it("shows an empty state when no agent has an eval case or run", async () => {
    stubApi({
      [OVERVIEW_PATH]: () => Response.json({ period_days: 30, agents: [], recent_runs: [] }),
    });
    renderWithApp(<EvalOverview />);

    // Spec "Missing states": no agents with cases.
    expect(await screen.findByText("No agents with eval cases yet")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("shows a load error with a retry", async () => {
    let calls = 0;
    stubApi({
      [OVERVIEW_PATH]: () => {
        calls += 1;
        return calls === 1
          ? Response.json({ error: { code: "internal_error", message: "boom" } }, { status: 500 })
          : Response.json(OVERVIEW);
      },
    });
    renderWithApp(<EvalOverview />);

    // Spec "Missing states": a route error is shown inline with a retry.
    fireEvent.click(await screen.findByRole("button", { name: /Retry/ }));
    expect(await screen.findByRole("listitem", { name: "Security Reviewer" })).toBeInTheDocument();
  });
});

describe("Run all agents", () => {
  const RESPONSE: EvalRunAllResponse = {
    started: [evalRun("run-new", { status: "queued", progress: { done: 0, total: 24 } })],
    skipped: [
      { agent_id: "agent-3", agent_name: "Performance Reviewer", reason: "disabled" },
      { agent_id: "agent-4", agent_name: "<i>Empty</i>", reason: "no_cases" },
      { agent_id: "agent-2", agent_name: "<b>Custom Mentor</b>", reason: "run_active" },
    ],
  };

  it("confirms the trials, reviews and partial estimate, then reports the skipped agents (AC-22, AC-60)", async () => {
    const api = stubApi({
      [OVERVIEW_PATH]: () => Response.json(OVERVIEW),
      [ESTIMATE_PATH]: (_init, url) =>
        Response.json({
          trials: Number(url.searchParams.get("trials")),
          reviews: 30,
          estimated_cost_usd: 0.0042,
          estimate_partial: true,
        }),
      [RUN_ALL_PATH]: () => Response.json(RESPONSE, { status: 202 }),
    });
    renderWithApp(<EvalOverview />);

    await screen.findByRole("listitem", { name: "Security Reviewer" });
    fireEvent.change(screen.getByRole("combobox", { name: "Trials" }), { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "Run all agents" }));

    // AC-22: the confirmation shows the chosen trials, the reviews summed over the agents, and a
    // total marked "partial" when some agents have no estimate.
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Run all agents?");
    expect(await within(dialog).findByText("$0.0042 (partial)")).toBeInTheDocument();
    expect(dialog).toHaveTextContent("Trials3");
    expect(dialog).toHaveTextContent("Reviews30");
    expect(api.urls(ESTIMATE_PATH).at(-1)?.searchParams.get("trials")).toBe("3");
    // AC-22: nothing starts before the user confirms.
    expect(api.requests()).not.toContain(RUN_ALL_PATH);

    fireEvent.click(within(dialog).getByRole("button", { name: "Start run" }));

    // AC-60: the confirmed runs start with the chosen trial count.
    await waitFor(() => expect(api.requests()).toContain(RUN_ALL_PATH));
    expect(api.bodyOf(RUN_ALL_PATH)).toEqual({ trials: 3 });
    // AC-60: the result names each skipped agent with its reason, as plain text.
    const report = await screen.findByRole("region", { name: "Run all agents result" });
    expect(report).toHaveTextContent("Started 1 run.");
    const skipped = within(report)
      .getAllByRole("listitem")
      .map((item) => item.textContent);
    expect(skipped).toEqual([
      "Performance Reviewer: disabled",
      "<i>Empty</i>: no eval cases",
      "<b>Custom Mentor</b>: already running",
    ]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // The report can be dismissed.
    fireEvent.click(within(report).getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("region", { name: "Run all agents result" })).not.toBeInTheDocument();
  });

  const confirmRunAll = async () => {
    await screen.findByRole("listitem", { name: "Security Reviewer" });
    fireEvent.click(screen.getByRole("button", { name: "Run all agents" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("$0.0042");
    return dialog;
  };
  const runAllHandlers = {
    [OVERVIEW_PATH]: () => Response.json(OVERVIEW),
    [ESTIMATE_PATH]: () =>
      Response.json({
        trials: 1,
        reviews: 16,
        estimated_cost_usd: 0.0042,
        estimate_partial: false,
      }),
  };

  it("starts the runs once when Start run is clicked twice before the request answers (AC-60)", async () => {
    let answer: (response: Response) => void = () => {};
    const api = stubApi({
      ...runAllHandlers,
      [RUN_ALL_PATH]: () => new Promise<Response>((resolve) => (answer = resolve)),
    });
    renderWithApp(<EvalOverview />);

    const dialog = await confirmRunAll();
    const start = within(dialog).getByRole("button", { name: "Start run" });
    fireEvent.click(start);
    // The second click comes while the first request is still waiting.
    fireEvent.click(start);

    await waitFor(() => expect(api.requests()).toContain(RUN_ALL_PATH));
    answer(Response.json(RESPONSE, { status: 202 }));
    await screen.findByRole("region", { name: "Run all agents result" });
    // A second click before the button disables must not start every agent's run twice.
    expect(api.requests().filter((request) => request === RUN_ALL_PATH)).toHaveLength(1);
  });

  it("keeps the confirmation open and lets the user retry after a failed run-all (AC-60)", async () => {
    let starts = 0;
    const api = stubApi({
      ...runAllHandlers,
      [RUN_ALL_PATH]: () => {
        starts += 1;
        return starts === 1
          ? Response.json({ error: { code: "internal_error", message: "boom" } }, { status: 500 })
          : Response.json(RESPONSE, { status: 202 });
      },
    });
    renderWithApp(<EvalOverview />);

    const dialog = await confirmRunAll();
    fireEvent.click(within(dialog).getByRole("button", { name: "Start run" }));

    // A failed run-all keeps the confirmation open, with Start run usable again.
    await waitFor(() => expect(api.requests()).toContain(RUN_ALL_PATH));
    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: "Start run" })).toBeEnabled(),
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Run all agents result" })).not.toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "Start run" }));

    // The retry sends a second request, and its success shows the result and closes the dialog.
    expect(
      await screen.findByRole("region", { name: "Run all agents result" }),
    ).toBeInTheDocument();
    expect(api.requests().filter((request) => request === RUN_ALL_PATH)).toHaveLength(2);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("shows Estimate unavailable, and Cancel starts nothing (AC-22)", async () => {
    const api = stubApi({
      [OVERVIEW_PATH]: () => Response.json(OVERVIEW),
      [ESTIMATE_PATH]: () =>
        Response.json({
          trials: 1,
          reviews: 16,
          estimated_cost_usd: null,
          estimate_partial: false,
        }),
    });
    renderWithApp(<EvalOverview />);

    await screen.findByRole("listitem", { name: "Security Reviewer" });
    fireEvent.click(screen.getByRole("button", { name: "Run all agents" }));

    const dialog = await screen.findByRole("dialog");
    // AC-22: no agent has an estimate; the default trial count is 1.
    expect(await within(dialog).findByText("Estimate unavailable")).toBeInTheDocument();
    expect(dialog).toHaveTextContent("Trials1");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    // Cancelling the confirmation starts nothing.
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(api.requests()).not.toContain(RUN_ALL_PATH);
  });
});
