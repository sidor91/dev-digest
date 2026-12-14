import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Agent } from "@devdigest/shared";
import type {
  EvalAgentDashboard,
  EvalCaseListItem,
  EvalCaseResult,
  EvalRun,
} from "@devdigest/shared/contracts/eval";
import agentsMessages from "../../../../../../../../messages/en/agents.json";
import evalMessages from "../../../../../../../../messages/en/eval.json";
import { createAppQueryClient } from "../../../../../../../lib/providers";
import { ToastProvider } from "../../../../../../../lib/toast";
import { AgentEditor } from "../../AgentEditor";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => "/agents/agent-1",
  useSearchParams: () => new URLSearchParams("tab=evals"),
  useParams: () => ({ id: "agent-1" }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ---- Fixtures ----

const AGENT: Agent = {
  id: "agent-1",
  name: "Security Reviewer",
  description: "Flags secrets",
  provider: "openrouter",
  model: "gpt-4.1",
  system_prompt: "You are a security reviewer.",
  output_schema: null,
  strategy: "auto",
  ci_fail_on: "critical",
  repo_intel: true,
  enabled: true,
  version: 7,
};

function run(id: string, overrides: Partial<EvalRun> = {}): EvalRun {
  return {
    id,
    agent_id: AGENT.id,
    agent_name: AGENT.name,
    status: "succeeded",
    failure_reason: null,
    trials: 1,
    dataset_version: { number: 3, fingerprint: "1a2b3c4d5e" },
    case_count: 2,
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

function dashboard(overrides: Partial<EvalAgentDashboard> = {}): EvalAgentDashboard {
  return {
    agent_id: AGENT.id,
    period_days: 30,
    latest: LATEST,
    previous_comparable: PREVIOUS,
    alert: null,
    trend: [],
    runs: [LATEST, PREVIOUS],
    ...overrides,
  };
}

function evalCase(id: string, overrides: Partial<EvalCaseListItem> = {}): EvalCaseListItem {
  return {
    id,
    agent_id: AGENT.id,
    name: id,
    input_diff: "diff --git a/x b/x",
    pr_title: "",
    pr_description: "",
    expectations: [
      {
        kind: "must_find",
        file: "src/config.ts",
        start_line: 11,
        end_line: 11,
        severity: "CRITICAL",
        category: "security",
      },
    ],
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

const STRIPE = evalCase("stripe-key-leak");
const CLEAN = evalCase("<b>clean-refactor</b>", {
  expectations: [],
  expect_no_findings: true,
  latest_result: "not_run",
});

// ---- Harness ----

type Handler = (init: RequestInit | undefined, url: URL) => Response | Promise<Response>;

/** Stubs `fetch` with handlers keyed by "METHOD /path"; any other request fails the test. */
function stubApi(handlers: Record<string, Handler>) {
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const parsed = new URL(url);
    const key = `${init?.method ?? "GET"} ${parsed.pathname}`;
    const handler = handlers[key];
    if (!handler) throw new Error(`Unexpected request: ${key}`);
    return handler(init, parsed);
  });
  vi.stubGlobal("fetch", fetch);
  const keyOf = ([url, init]: [url: string, init?: RequestInit]) =>
    `${init?.method ?? "GET"} ${new URL(url).pathname}`;
  return {
    fetch,
    requests: () => fetch.mock.calls.map(keyOf),
    urls: (key: string) =>
      fetch.mock.calls.filter((call) => keyOf(call) === key).map(([url]) => new URL(url)),
    bodyOf: (key: string) => {
      const call = fetch.mock.calls.find((item) => keyOf(item) === key);
      return JSON.parse(String(call?.[1]?.body ?? "null")) as unknown;
    },
  };
}

const CASES_PATH = `GET /agents/${AGENT.id}/eval-cases`;
const DASHBOARD_PATH = `GET /agents/${AGENT.id}/eval-dashboard`;

/** The two reads of the tab: the case list and the agent dashboard (latest runs and history). */
function tabReads(cases: EvalCaseListItem[], board: EvalAgentDashboard = dashboard()) {
  return {
    [CASES_PATH]: () => Response.json(cases),
    [DASHBOARD_PATH]: () => Response.json(board),
  };
}

/** The agent editor as the agent page uses it: the chosen tab is the page's state. */
function EditorWithTabs() {
  const [tab, setTab] = useState("evals");
  return <AgentEditor agent={AGENT} tab={tab} onTab={setTab} />;
}

function renderTab(ui = <AgentEditor agent={AGENT} tab="evals" onTab={() => {}} />) {
  const client = createAppQueryClient();
  client.setDefaultOptions({ queries: { retry: false } });
  return render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        messages={{ agents: agentsMessages, eval: evalMessages }}
      >
        <ToastProvider>{ui}</ToastProvider>
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

const card = (name: string) => screen.getByRole("group", { name });
const caseRow = (name: string) => screen.getByRole("listitem", { name });

// ---- AC-57: the Evals tab ----

describe("Evals tab", () => {
  it("shows the metric cards, the cases, the run history and the links (AC-57)", async () => {
    const api = stubApi(tabReads([STRIPE, CLEAN]));
    renderTab();

    // AC-57: the agent editor has an Evals tab.
    expect(screen.getByRole("button", { name: "Evals" })).toBeInTheDocument();

    // AC-57, AC-67: each metric of the latest finished run with its change in whole points.
    expect(await screen.findByRole("group", { name: "Recall" })).toHaveTextContent("82%+4 pts");
    expect(card("Precision")).toHaveTextContent("91%−2 pts");
    expect(card("Citation accuracy")).toHaveTextContent("95%+1 pt");
    expect(card("Passed case-trials")).toHaveTextContent("17/20+5 pts");

    // AC-57: each case with its name, expectation summary, chip and latest result.
    const stripe = await screen.findByRole("listitem", { name: "stripe-key-leak" });
    expect(stripe).toHaveTextContent("expects 1 finding");
    expect(stripe).toHaveTextContent("CRITICAL · security");
    expect(stripe).toHaveTextContent("Latest run: passed");
    // Case names are plain text (EP Untrusted inputs).
    const clean = caseRow("<b>clean-refactor</b>");
    expect(clean).toHaveTextContent("expects no findings");
    expect(clean).toHaveTextContent("expect no findings");
    expect(clean).toHaveTextContent("Latest run: not run");
    expect(screen.getByText("1 / 2 passing")).toBeInTheDocument();

    // AC-57: edit opens the case editor, which returns to this tab.
    expect(within(stripe).getByRole("link", { name: "Edit stripe-key-leak" })).toHaveAttribute(
      "href",
      `/agents/${AGENT.id}/evals/stripe-key-leak`,
    );
    // AC-57: "New eval case" and "View full dashboard".
    expect(screen.getByRole("link", { name: "New eval case" })).toHaveAttribute(
      "href",
      `/agents/${AGENT.id}/evals/new`,
    );
    expect(screen.getByRole("link", { name: /View full dashboard/ })).toHaveAttribute(
      "href",
      `/evals/${AGENT.id}`,
    );
    // AC-57: "Run evals" with a trial count selector from 1 to 5, default 1.
    const trials = screen.getByRole("combobox", { name: "Trials" });
    expect(trials).toHaveValue("1");
    expect(
      within(trials)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["1", "2", "3", "4", "5"]);
    expect(screen.getByRole("button", { name: "Run evals" })).toBeEnabled();

    // AC-57, AC-46: the run history of the last 30 days, with selection and Compare.
    const history = screen.getByRole("table", { name: "Run history" });
    expect(within(history).getAllByRole("checkbox")).toHaveLength(2);
    expect(api.urls(DASHBOARD_PATH)[0]?.searchParams.get("days")).toBe("30");
  });

  it("shows New case set on the cards without a previous comparable run (AC-67)", async () => {
    stubApi(tabReads([STRIPE], dashboard({ previous_comparable: null, runs: [LATEST] })));
    renderTab();

    // AC-67: no previous run with the same dataset and scoring rule: no change, "New case set".
    expect(await screen.findByRole("group", { name: "Recall" })).toHaveTextContent(
      "82%New case set",
    );
    expect(card("Passed case-trials")).toHaveTextContent("17/20New case set");
  });

  it("shows the errored case-trials of the latest finished run on its card (AC-32)", async () => {
    const latest = run("run-2", { metrics: { ...LATEST.metrics, case_trials_errored: 2 } });
    stubApi(tabReads([STRIPE], dashboard({ latest, runs: [latest, PREVIOUS] })));
    renderTab();

    // AC-32: errored case-trials are counted apart from the scored ones and shown with the run.
    expect(await screen.findByRole("group", { name: "Passed case-trials" })).toHaveTextContent(
      "2 errored",
    );
  });

  it("asks to run evals when the agent has no finished run", async () => {
    stubApi(tabReads([STRIPE], dashboard({ latest: null, previous_comparable: null, runs: [] })));
    renderTab();

    // Without a succeeded run there are no metric cards, only a note to run evals.
    const metrics = await screen.findByRole("region", { name: "Eval metrics" });
    expect(
      await within(metrics).findByText("No finished run yet. Run evals to see metrics."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Recall" })).not.toBeInTheDocument();
  });
});

// ---- AC-58, AC-28: no cases ----

describe("an agent without eval cases", () => {
  it("shows the empty state and disables Run evals with its hint (AC-58, AC-28)", async () => {
    const api = stubApi(
      tabReads([], dashboard({ latest: null, previous_comparable: null, runs: [] })),
    );
    renderTab();

    const cases = screen.getByRole("region", { name: "Eval cases" });
    // AC-58: an empty state with "New eval case" and a note that a decided finding can become a case.
    expect(await within(cases).findByText("No eval cases yet")).toBeInTheDocument();
    expect(
      within(cases).getByText(/accepted or dismissed finding into a case/),
    ).toBeInTheDocument();
    expect(within(cases).getByRole("link", { name: "New eval case" })).toHaveAttribute(
      "href",
      `/agents/${AGENT.id}/evals/new`,
    );

    // AC-28: Run is disabled with the hint "Add an eval case first", and nothing is started.
    const runEvals = screen.getByRole("button", { name: "Run evals" });
    expect(runEvals).toBeDisabled();
    expect(runEvals).toHaveAccessibleDescription("Add an eval case first");
    fireEvent.click(runEvals);
    expect(api.requests().filter((request) => !request.startsWith("GET"))).toEqual([]);
  });

  it("disables Run evals with a reload hint when the eval cases fail to load", async () => {
    const api = stubApi({
      ...tabReads([]),
      [CASES_PATH]: () =>
        Response.json({ error: { code: "internal_error", message: "boom" } }, { status: 500 }),
    });
    renderTab();

    // Without the case list a run cannot be judged possible, so the button says why.
    const runEvals = screen.getByRole("button", { name: "Run evals" });
    await waitFor(() =>
      expect(runEvals).toHaveAccessibleDescription(
        "Couldn’t load the eval cases. Reload to try again.",
      ),
    );
    expect(runEvals).toBeDisabled();
    fireEvent.click(runEvals);
    expect(api.requests().filter((request) => !request.startsWith("GET"))).toEqual([]);
  });
});

// ---- AC-29, AC-35: an active run ----

const RUNNING = run("run-3", {
  status: "running",
  trials: 2,
  progress: { done: 3, total: 8 },
  started_at: "2026-12-11T10:00:00.000Z",
  finished_at: null,
  duration_ms: null,
  cost_usd: null,
});

describe("an active run", () => {
  it("is shown with its progress and blocks a new run (AC-29, AC-35)", async () => {
    stubApi(tabReads([STRIPE], dashboard({ runs: [RUNNING, LATEST, PREVIOUS] })));
    renderTab();

    // AC-29, AC-35: the page shows the active run, its status and its finished case-trials.
    const active = await screen.findByRole("region", { name: "Active run" });
    expect(active).toHaveTextContent("Running");
    expect(
      within(active).getByRole("progressbar", { name: "3 of 8 case-trials finished" }),
    ).toHaveAttribute("aria-valuenow", "3");
    expect(active).toHaveTextContent("3/8");
    // AC-29: an agent has at most one active run, so Run evals is disabled while it runs.
    const runEvals = screen.getByRole("button", { name: "Run evals" });
    await waitFor(() => expect(runEvals).toBeDisabled());
    expect(runEvals).toHaveAccessibleDescription(
      "A run of this agent is in progress. Wait until it finishes.",
    );
  });
});

// ---- AC-22: Run evals with a confirmation ----

const ESTIMATE_PATH = `GET /agents/${AGENT.id}/eval-runs/estimate`;
const START_PATH = `POST /agents/${AGENT.id}/eval-runs`;

function estimateFor(url: URL, costPerReview: number | null) {
  const trials = Number(url.searchParams.get("trials"));
  const reviews = 2 * trials;
  return Response.json({
    trials,
    reviews,
    estimated_cost_usd: costPerReview === null ? null : reviews * costPerReview,
    estimate_partial: false,
  });
}

function apiError(status: number, code: string, message: string) {
  return Response.json({ error: { code, message } }, { status });
}

describe("Run evals", () => {
  it("confirms the trials, reviews and estimate before it starts the run (AC-22)", async () => {
    const api = stubApi({
      ...tabReads([STRIPE, CLEAN]),
      [ESTIMATE_PATH]: (_init, url) => estimateFor(url, 0.02),
      [START_PATH]: () => Response.json({ ...RUNNING, status: "queued" }, { status: 202 }),
    });
    renderTab();

    const runEvals = screen.getByRole("button", { name: "Run evals" });
    await waitFor(() => expect(runEvals).toBeEnabled());
    fireEvent.change(screen.getByRole("combobox", { name: "Trials" }), { target: { value: "3" } });
    fireEvent.click(runEvals);

    // AC-22: the confirmation shows the chosen trials, the reviews and the estimated cost.
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("$0.12")).toBeInTheDocument();
    expect(dialog).toHaveTextContent("Trials3");
    expect(dialog).toHaveTextContent("Reviews6");
    expect(dialog).toHaveTextContent("Estimated cost$0.12");
    expect(api.urls(ESTIMATE_PATH).at(-1)?.searchParams.get("trials")).toBe("3");
    // AC-22: nothing starts before the user confirms.
    expect(api.requests()).not.toContain(START_PATH);

    fireEvent.click(within(dialog).getByRole("button", { name: "Start run" }));

    // AC-23: the confirmed run is started with the chosen trial count.
    await waitFor(() => expect(api.requests()).toContain(START_PATH));
    expect(api.bodyOf(START_PATH)).toEqual({ trials: 3 });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("shows Estimate unavailable, and Cancel starts nothing (AC-22)", async () => {
    const api = stubApi({
      ...tabReads([STRIPE]),
      [ESTIMATE_PATH]: (_init, url) => estimateFor(url, null),
    });
    renderTab();

    const runEvals = screen.getByRole("button", { name: "Run evals" });
    await waitFor(() => expect(runEvals).toBeEnabled());
    fireEvent.click(runEvals);

    // AC-22: an agent without a finished run with a known cost has no estimate.
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("Estimate unavailable")).toBeInTheDocument();
    // AC-22, AC-57: the default trial count is 1.
    expect(dialog).toHaveTextContent("Trials1");
    expect(dialog).toHaveTextContent("Reviews2");

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    // Cancelling the confirmation starts nothing.
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(api.requests()).not.toContain(START_PATH);
  });

  it("starts one run when Start run is clicked twice before the request answers (AC-23)", async () => {
    let answer: (response: Response) => void = () => {};
    const api = stubApi({
      ...tabReads([STRIPE]),
      [ESTIMATE_PATH]: (_init, url) => estimateFor(url, 0.02),
      [START_PATH]: () => new Promise<Response>((resolve) => (answer = resolve)),
    });
    renderTab();

    const runEvals = screen.getByRole("button", { name: "Run evals" });
    await waitFor(() => expect(runEvals).toBeEnabled());
    fireEvent.click(runEvals);
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("$0.04");
    const start = within(dialog).getByRole("button", { name: "Start run" });
    fireEvent.click(start);
    // The second click comes while the first request is still waiting.
    fireEvent.click(start);

    await waitFor(() => expect(api.requests()).toContain(START_PATH));
    answer(Response.json({ ...RUNNING, status: "queued" }, { status: 202 }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    // A second click before the button disables must not start a second paid run.
    expect(api.requests().filter((request) => request === START_PATH)).toHaveLength(1);
  });

  it("keeps the confirmation open and lets the user retry after a failed start (AC-23)", async () => {
    let starts = 0;
    const api = stubApi({
      ...tabReads([STRIPE]),
      [ESTIMATE_PATH]: (_init, url) => estimateFor(url, 0.02),
      [START_PATH]: () => {
        starts += 1;
        return starts === 1
          ? apiError(500, "internal_error", "boom")
          : Response.json({ ...RUNNING, status: "queued" }, { status: 202 });
      },
    });
    renderTab();

    const runEvals = screen.getByRole("button", { name: "Run evals" });
    await waitFor(() => expect(runEvals).toBeEnabled());
    fireEvent.click(runEvals);
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("$0.04");
    fireEvent.click(within(dialog).getByRole("button", { name: "Start run" }));

    // A failure other than run_active keeps the confirmation open, with Start run usable again.
    await waitFor(() => expect(api.requests()).toContain(START_PATH));
    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: "Start run" })).toBeEnabled(),
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "Start run" }));

    // The retry sends a second request, and its success closes the confirmation.
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(api.requests().filter((request) => request === START_PATH)).toHaveLength(2);
  });

  it("shows the active run when another run started first (AC-29)", async () => {
    let dashboardReads = 0;
    stubApi({
      [CASES_PATH]: () => Response.json([STRIPE]),
      [DASHBOARD_PATH]: () => {
        dashboardReads += 1;
        const runs = dashboardReads === 1 ? [LATEST] : [RUNNING, LATEST];
        return Response.json(dashboard({ runs }));
      },
      [ESTIMATE_PATH]: (_init, url) => estimateFor(url, 0.02),
      [START_PATH]: () => apiError(409, "run_active", "A run of this agent is already active"),
    });
    renderTab();

    const runEvals = screen.getByRole("button", { name: "Run evals" });
    await waitFor(() => expect(runEvals).toBeEnabled());
    fireEvent.click(runEvals);
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("$0.04");
    fireEvent.click(within(dialog).getByRole("button", { name: "Start run" }));

    // AC-29: the server refuses the run, and the page shows the run that is already active.
    expect(await screen.findByRole("region", { name: "Active run" })).toHaveTextContent("3/8");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(runEvals).toBeDisabled();
  });
});

// ---- AC-21: a trial run from the case row ----

const TRIAL_PATH = `POST /eval-cases/${STRIPE.id}/trial`;

const TRIAL: EvalCaseResult = {
  case_id: STRIPE.id,
  case_name: STRIPE.name,
  case_deleted: false,
  trial: 1,
  status: "scored",
  error: null,
  expectations: [{ ...STRIPE.expectations[0]!, outcome: "missed" }],
  kept_findings: [
    {
      id: "f1",
      severity: "WARNING",
      category: "bug",
      title: "Unrelated",
      file: "src/util.ts",
      start_line: 2,
      end_line: 2,
      rationale: "Something else.",
      confidence: 0.6,
    },
  ],
  dropped_findings: [],
  pass: false,
  cost_usd: 0.0004,
  duration_ms: 1800,
};

describe("the row play icon", () => {
  it("runs a trial of the saved case and shows its result in the row (AC-21)", async () => {
    let answer: (response: Response) => void = () => {};
    const api = stubApi({
      ...tabReads([STRIPE, CLEAN]),
      [TRIAL_PATH]: () => new Promise<Response>((resolve) => (answer = resolve)),
    });
    renderTab();

    const row = await screen.findByRole("listitem", { name: STRIPE.name });
    fireEvent.click(within(row).getByRole("button", { name: `Run ${STRIPE.name} as a trial` }));

    // AC-21: the row shows "Running…" while the trial runs.
    expect(await within(row).findByText("Running…")).toBeInTheDocument();
    answer(Response.json(TRIAL));

    // AC-21: then "expected N, got M", passed or failed, the duration, the cost and "trial".
    const result = await within(row).findByRole("status", { name: "Trial result" });
    expect(result).toHaveTextContent("trial");
    expect(result).toHaveTextContent("failed");
    expect(result).toHaveTextContent("expected 1, got 1 · 1.8s · $0.0004");
    // The stored latest result is unchanged, and the other row shows no trial.
    expect(row).toHaveTextContent("Latest run: passed");
    expect(
      within(caseRow(CLEAN.name)).queryByRole("status", { name: "Trial result" }),
    ).not.toBeInTheDocument();
    // AC-21: only the trial request is sent; nothing is stored in runs.
    expect(api.requests().filter((request) => !request.startsWith("GET"))).toEqual([TRIAL_PATH]);
  });

  it("sends one trial for a double click on the row play icon (AC-21)", async () => {
    let answer: (response: Response) => void = () => {};
    const api = stubApi({
      ...tabReads([STRIPE, CLEAN]),
      [TRIAL_PATH]: () => new Promise<Response>((resolve) => (answer = resolve)),
    });
    renderTab();

    const row = await screen.findByRole("listitem", { name: STRIPE.name });
    const play = within(row).getByRole("button", { name: `Run ${STRIPE.name} as a trial` });
    // Both clicks land before React re-renders the row, so the play button is still enabled for
    // the second one: only the guard in the trials hook stops a second request.
    act(() => {
      fireEvent.click(play);
      fireEvent.click(play);
    });

    await waitFor(() => expect(api.requests()).toContain(TRIAL_PATH));
    answer(Response.json(TRIAL));
    await within(row).findByRole("status", { name: "Trial result" });
    // A second click before the row shows "Running…" must not start a second paid trial.
    expect(api.requests().filter((request) => request === TRIAL_PATH)).toHaveLength(1);
  });

  it("keeps the trial result after a switch to another editor tab and back (AC-21)", async () => {
    stubApi({
      ...tabReads([STRIPE, CLEAN]),
      [`GET /providers/${AGENT.provider}/models`]: () => Response.json([]),
      [TRIAL_PATH]: () => Response.json(TRIAL),
    });
    renderTab(<EditorWithTabs />);

    const row = await screen.findByRole("listitem", { name: STRIPE.name });
    fireEvent.click(within(row).getByRole("button", { name: `Run ${STRIPE.name} as a trial` }));
    await within(row).findByRole("status", { name: "Trial result" });
    fireEvent.click(screen.getByRole("button", { name: "Config" }));
    fireEvent.click(screen.getByRole("button", { name: "Evals" }));

    // AC-21: the trial result stays in the row until the user leaves the page.
    const back = await screen.findByRole("listitem", { name: STRIPE.name });
    expect(within(back).getByRole("status", { name: "Trial result" })).toHaveTextContent(
      "expected 1, got 1 · 1.8s · $0.0004",
    );
  });
});

describe("an errored row trial", () => {
  it("shows its reason, duration and cost without expected and got counts (AC-21, AC-32)", async () => {
    stubApi({
      ...tabReads([STRIPE]),
      [TRIAL_PATH]: () =>
        Response.json({
          ...TRIAL,
          status: "errored",
          error: "No API key for openrouter",
          expectations: [],
          kept_findings: [],
          pass: null,
          cost_usd: null,
        }),
    });
    renderTab();

    const row = await screen.findByRole("listitem", { name: STRIPE.name });
    fireEvent.click(within(row).getByRole("button", { name: `Run ${STRIPE.name} as a trial` }));

    const result = await within(row).findByRole("status", { name: "Trial result" });
    // AC-32: an errored trial says so and gives its reason.
    expect(result).toHaveTextContent("errored");
    expect(result).toHaveTextContent("No API key for openrouter");
    // It scored nothing, so it shows the duration and cost but no "expected N, got M".
    expect(result).toHaveTextContent("1.8s · —");
    expect(result).not.toHaveTextContent("expected");
  });
});

// ---- AC-19: delete a case ----

const DELETE_PATH = `DELETE /eval-cases/${STRIPE.id}`;

describe("deleting a case", () => {
  it("removes the case from the list after the user confirms (AC-19)", async () => {
    let deleted = false;
    const api = stubApi({
      [CASES_PATH]: () => Response.json(deleted ? [CLEAN] : [STRIPE, CLEAN]),
      [DASHBOARD_PATH]: () => Response.json(dashboard()),
      [DELETE_PATH]: () => {
        deleted = true;
        return Response.json({ ok: true });
      },
    });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    renderTab();

    const row = await screen.findByRole("listitem", { name: STRIPE.name });
    fireEvent.click(within(row).getByRole("button", { name: `Delete ${STRIPE.name}` }));

    // AC-19: the deletion is confirmed first, naming the case and that runs keep their results.
    expect(confirm).toHaveBeenCalledWith(
      `Delete the eval case “${STRIPE.name}”? Runs that used it keep their results.`,
    );
    // AC-19: the case is removed from the agent's case list.
    await waitFor(() =>
      expect(screen.queryByRole("listitem", { name: STRIPE.name })).not.toBeInTheDocument(),
    );
    expect(caseRow(CLEAN.name)).toBeInTheDocument();
    expect(api.requests()).toContain(DELETE_PATH);
  });

  it("sends one delete for a double click", async () => {
    const api = stubApi({
      ...tabReads([STRIPE, CLEAN]),
      [DELETE_PATH]: () => Response.json({ ok: true }),
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    renderTab();

    const row = await screen.findByRole("listitem", { name: STRIPE.name });
    const remove = within(row).getByRole("button", { name: `Delete ${STRIPE.name}` });
    fireEvent.click(remove);
    fireEvent.click(remove);

    // A second click before the button disables must not send a second delete.
    await waitFor(() => expect(api.requests()).toContain(DELETE_PATH));
    expect(api.requests().filter((request) => request === DELETE_PATH)).toHaveLength(1);
  });

  it("keeps the case when the user cancels (AC-19)", async () => {
    const api = stubApi(tabReads([STRIPE]));
    vi.spyOn(window, "confirm").mockReturnValue(false);
    renderTab();

    const row = await screen.findByRole("listitem", { name: STRIPE.name });
    fireEvent.click(within(row).getByRole("button", { name: `Delete ${STRIPE.name}` }));

    // Without the confirmation nothing is deleted.
    expect(api.requests()).not.toContain(DELETE_PATH);
    expect(caseRow(STRIPE.name)).toBeInTheDocument();
  });
});
