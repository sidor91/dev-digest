import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  EvalCaseResult,
  EvalComparison,
  EvalFinding,
  EvalRun,
  EvalRunDetail,
} from "@devdigest/shared/contracts/eval";
import messages from "../../../messages/en/eval.json";
import { createAppQueryClient } from "../../lib/providers";
import { ToastProvider } from "../../lib/toast";
import { RunHistory } from "./RunHistory";
import { RunStatusBadge } from "./RunStatusBadge";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// ---- Fixtures ----

function run(id: string, overrides: Partial<EvalRun> = {}): EvalRun {
  return {
    id,
    agent_id: "agent-1",
    agent_name: "Security Reviewer",
    status: "succeeded",
    failure_reason: null,
    trials: 5,
    dataset_version: { number: 3, fingerprint: "1a2b3c4d5e" },
    case_count: 4,
    scoring_rule_version: "file-line-overlap/1",
    config: {
      agent_version: 7,
      provider: "openrouter",
      model: "gpt-4.1",
      system_prompt: "You are a reviewer.\nFlag unused imports.\nCite file and lines.",
      strategy: "auto",
      skills: [{ id: "s1", name: "Secrets", version: 2 }],
    },
    skills_changed_since_same_version: false,
    metrics: {
      recall: 0.82,
      precision: 0.91,
      grounding_pass_rate: 0.95,
      invalid_citations: 3,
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

const NEWER = run("run-b", { skills_changed_since_same_version: true });
const OLDER = run("run-a", {
  started_at: "2026-05-27T16:40:00.000Z",
  dataset_version: { number: 2, fingerprint: "ffeedd0011" },
  scoring_rule_version: "file-line-overlap/0",
  trials: 3,
  config: {
    agent_version: 6,
    provider: "openrouter",
    model: "gpt-4.1-mini",
    system_prompt: "You are a reviewer.\nReturn at most 5 findings.\nCite file and lines.",
    strategy: "auto",
    skills: [
      { id: "s1", name: "Secrets", version: 1 },
      { id: "s2", name: "Injection", version: 4 },
      { id: "s3", name: "Logging", version: 1 },
    ],
  },
  metrics: {
    recall: 0.78,
    precision: 0.93,
    grounding_pass_rate: null,
    invalid_citations: 1,
    case_trials_passed: 16,
    case_trials_scored: 20,
    case_trials_errored: 0,
  },
  cost_usd: 0.21,
});
const THIRD = run("run-c", {
  started_at: "2026-05-25T11:02:00.000Z",
  config: { ...OLDER.config, agent_version: 5 },
});

const COMPARISON: EvalComparison = {
  base: OLDER,
  head: NEWER,
  same_dataset: false,
  same_scoring_rule: false,
  deltas: {
    recall: 0.04,
    precision: -0.0234,
    grounding_pass_rate: null,
    invalid_citations: 2,
    cost_usd: 0.02,
  },
  skills_changed: [
    {
      id: "s1",
      name: "Secrets",
      base_version: 1,
      head_version: 2,
      base_position: 1,
      head_position: 1,
    },
    {
      id: "s2",
      name: "Injection",
      base_version: 4,
      head_version: null,
      base_position: 2,
      head_position: null,
    },
  ],
  case_changes: [
    {
      case_id: "c1",
      case_name: "stripe-key-leak",
      base: { passed: 2, trials: 3 },
      head: { passed: 5, trials: 5 },
    },
    { case_id: "c2", case_name: "sql-injection", base: { passed: 1, trials: 3 }, head: null },
    { case_id: "c3", case_name: "<b>new-case</b>", base: null, head: { passed: 0, trials: 5 } },
  ],
  promote: { base: "available", head: "already_current" },
};

const PROMOTED_AGENT = {
  id: "agent-1",
  name: "Security Reviewer",
  description: "",
  provider: "openrouter",
  model: "gpt-4.1-mini",
  system_prompt: OLDER.config.system_prompt,
  enabled: true,
  version: 8,
  strategy: "auto",
  ci_fail_on: "critical",
  repo_intel: true,
};

const SKILLS = [
  { id: "s1", name: "Secrets", enabled: true, version: 1 },
  { id: "s2", name: "Injection", enabled: true, version: 6 },
  { id: "s3", name: "Logging", enabled: false, version: 1 },
];

function finding(title: string, file: string, line: number): EvalFinding {
  return {
    id: title,
    severity: "WARNING",
    category: "security",
    title,
    file,
    start_line: line,
    end_line: line,
    rationale: "",
    confidence: 0.9,
  };
}

function caseResult(overrides: Partial<EvalCaseResult> = {}): EvalCaseResult {
  return {
    case_id: "c1",
    case_name: "stripe-key-leak",
    case_deleted: false,
    trial: 1,
    status: "scored",
    error: null,
    expectations: [
      { kind: "must_find", file: "src/config.ts", start_line: 11, end_line: 11, outcome: "found" },
      { kind: "must_not_flag", file: "src/util.ts", start_line: 2, end_line: 4, outcome: "hit" },
    ],
    kept_findings: [finding("Hard-coded Stripe key", "src/config.ts", 11)],
    dropped_findings: [
      {
        finding: finding("<i>Unused import</i>", "src/util.ts", 90),
        reason: "Lines outside the diff",
      },
    ],
    pass: true,
    cost_usd: 0.01,
    duration_ms: 1200,
    ...overrides,
  };
}

const DETAIL: EvalRunDetail = {
  ...NEWER,
  metrics: { ...NEWER.metrics, case_trials_errored: 1 },
  results: [
    caseResult({ case_deleted: true }),
    caseResult({
      case_id: "c2",
      case_name: "<b>sql-injection</b>",
      status: "errored",
      error: "Timed out after 5 minutes",
      expectations: [],
      kept_findings: [],
      dropped_findings: [],
      pass: null,
      cost_usd: null,
    }),
    caseResult({ case_id: "c3", case_name: "logging", trial: 2, pass: false }),
  ],
};

// ---- Harness ----

type Handler = (url: URL, init: RequestInit | undefined) => Response | Promise<Response>;

/** Stubs `fetch` with handlers keyed by "METHOD /path"; any other request fails the test. */
function stubApi(handlers: Record<string, Handler>) {
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const parsed = new URL(url);
    const key = `${init?.method ?? "GET"} ${parsed.pathname}`;
    const handler = handlers[key];
    if (!handler) throw new Error(`Unexpected request: ${key}`);
    return handler(parsed, init);
  });
  vi.stubGlobal("fetch", fetch);
  return {
    fetch,
    requests: () =>
      fetch.mock.calls.map(([url, init]) => `${init?.method ?? "GET"} ${new URL(url).pathname}`),
    urls: (key: string) =>
      fetch.mock.calls
        .filter(([url, init]) => `${init?.method ?? "GET"} ${new URL(url).pathname}` === key)
        .map(([url]) => new URL(url)),
  };
}

function apiError(status: number, code: string, message: string, details?: unknown) {
  return Response.json({ error: { code, message, details } }, { status });
}

/** Renders under the studio's query client, so the global error toasts are part of the test. */
function renderView(ui: React.ReactElement) {
  const client = createAppQueryClient();
  client.setDefaultOptions({ queries: { retry: false } });
  return render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale="en" messages={{ eval: messages }} timeZone="UTC">
        <ToastProvider>{ui}</ToastProvider>
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

const button = (name: string) => screen.getByRole("button", { name });
const select = (time: string) =>
  fireEvent.click(screen.getByRole("checkbox", { name: `Select the run started ${time}` }));
/** The cells of a table row, by the row's text. */
const cellsOf = (row: HTMLElement) =>
  within(row)
    .getAllByRole("cell")
    .map((cell) => cell.textContent);
/** The dialog that holds the given title. */
const dialog = (title: string) => screen.getByText(title).closest<HTMLElement>('[role="dialog"]')!;

/** Opens the comparison of OLDER and NEWER from the history. */
async function openComparison(extra: Record<string, Handler> = {}) {
  const api = stubApi({
    "GET /eval-runs/compare": () => Response.json(COMPARISON),
    ...extra,
  });
  renderView(<RunHistory runs={[NEWER, OLDER, THIRD]} />);
  select("2026-05-29 09:14");
  select("2026-05-27 16:40");
  fireEvent.click(button("Compare"));
  await screen.findByText("Compare runs · v6 → v7*");
  return api;
}

// ---- Run status (AC-35) ----

describe("RunStatusBadge", () => {
  it("shows the status and finished case-trials of all while a run is running (AC-35)", () => {
    renderView(
      <RunStatusBadge run={run("r", { status: "running", progress: { done: 5, total: 16 } })} />,
    );

    // AC-35: the status and the progress as finished case-trials out of all case-trials.
    expect(screen.getByText("Running")).toBeVisible();
    expect(screen.getByText("5/16")).toBeVisible();
    expect(
      screen.getByRole("progressbar", { name: "5 of 16 case-trials finished" }),
    ).toHaveAttribute("aria-valuenow", "5");
  });

  it("shows only the status once a run has finished (AC-35)", () => {
    renderView(
      <RunStatusBadge run={run("r", { status: "failed", failure_reason: "Interrupted" })} />,
    );

    // AC-35: a finished run shows no progress; a failed one keeps its reason on hover.
    expect(screen.getByText("Failed")).toHaveAttribute("title", "Interrupted");
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  });
});

// ---- Run history (AC-46..AC-48) ----

describe("RunHistory", () => {
  it("lists each run with its facts in the given order, newest first (AC-46, AC-47)", () => {
    stubApi({});
    renderView(<RunHistory runs={[NEWER, OLDER]} />);
    const table = screen.getByRole("table", { name: "Run history" });
    const [, first, second] = within(table).getAllByRole("row");

    // AC-46: start time, agent version, dataset label, recall, precision, grounding pass rate,
    // passed case-trials, cost and status, in the order the server lists them.
    expect(cellsOf(first!).slice(1)).toEqual([
      "2026-05-29 09:14",
      "v7*",
      "v3 · ds-1a2b3c",
      "82%",
      "91%",
      "95%",
      "17/20",
      "$0.23",
      "Succeeded",
    ]);
    // A null rate is "—".
    expect(cellsOf(second!).slice(1)).toEqual([
      "2026-05-27 16:40",
      "v6",
      "v2 · ds-ffeedd",
      "78%",
      "93%",
      "—",
      "16/20",
      "$0.21",
      "Succeeded",
    ]);
    // AC-47: the asterisk carries its explanation.
    expect(within(first!).getByText("v7*")).toHaveAttribute(
      "title",
      "Skills changed since the previous run of v7",
    );
  });

  it("marks a cost with an unknown case-trial cost as partial (AC-43)", () => {
    stubApi({});
    renderView(<RunHistory runs={[run("run-p", { cost_partial: true })]} />);
    const [, row] = within(screen.getByRole("table", { name: "Run history" })).getAllByRole("row");

    // AC-43: the cost carries its "partial" flag.
    expect(cellsOf(row!)).toContain("$0.23 (partial)");
  });

  it("shows the number of errored case-trials next to the passed ones (AC-32)", () => {
    stubApi({});
    renderView(
      <RunHistory
        runs={[run("run-e", { metrics: { ...NEWER.metrics, case_trials_errored: 2 } })]}
      />,
    );
    const [, row] = within(screen.getByRole("table", { name: "Run history" })).getAllByRole("row");

    // AC-32: the run shows how many case-trials errored.
    expect(cellsOf(row!)).toContain("17/20 · 2 errored");
  });

  it("shows no rates or passed case-trials for a run that did not succeed", () => {
    stubApi({});
    renderView(
      <RunHistory runs={[run("run-f", { status: "failed", failure_reason: "Interrupted" })]} />,
    );
    const [, row] = within(screen.getByRole("table", { name: "Run history" })).getAllByRole("row");

    // Metrics come from succeeded runs only: recall, precision, grounding and passed are "—".
    expect(cellsOf(row!).slice(4, 8)).toEqual(["—", "—", "—", "—"]);
  });

  it("enables Compare only with exactly two selected runs (AC-48)", () => {
    stubApi({});
    renderView(<RunHistory runs={[NEWER, OLDER, THIRD]} />);

    // AC-48: none or one selected keeps Compare disabled.
    expect(button("Compare")).toBeDisabled();
    select("2026-05-29 09:14");
    expect(button("Compare")).toBeDisabled();
    // AC-48: exactly two selected enables it.
    select("2026-05-27 16:40");
    expect(screen.getByText("2 selected")).toBeVisible();
    expect(button("Compare")).toBeEnabled();
    // AC-48: a third selection disables it again; unselecting one enables it.
    select("2026-05-25 11:02");
    expect(button("Compare")).toBeDisabled();
    select("2026-05-29 09:14");
    expect(button("Compare")).toBeEnabled();
  });

  it("shows the empty state without runs and a loading line before they arrive", () => {
    stubApi({});
    const { rerender } = renderView(<RunHistory runs={undefined} />);
    // Loading: the runs are not known yet.
    expect(screen.getByText("Loading runs…")).toBeVisible();

    rerender(
      <QueryClientProvider client={createAppQueryClient()}>
        <NextIntlClientProvider locale="en" messages={{ eval: messages }} timeZone="UTC">
          <RunHistory runs={[]} />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );
    // No runs: the empty state, and Compare stays disabled (AC-48).
    expect(screen.getByText("No runs yet. Run evals to see metrics.")).toBeVisible();
    expect(button("Compare")).toBeDisabled();
  });
});

// ---- Run details (AC-19, AC-32, AC-44, Edge cases) ----

describe("RunDetailDialog", () => {
  /** Opens the details of NEWER from the history. */
  async function openDetails(detail: Response | (() => Response) = () => Response.json(DETAIL)) {
    const api = stubApi({
      "GET /eval-runs/run-b": typeof detail === "function" ? detail : () => detail,
    });
    renderView(<RunHistory runs={[NEWER, OLDER]} />);
    fireEvent.click(button("Open the run started 2026-05-29 09:14"));
    return api;
  }

  it("opens a run's stored results from its row and notes a deleted case (AC-19, Edge cases)", async () => {
    const api = await openDetails();

    // Edge cases: a case deleted after the run keeps its stored result, named with "(deleted)".
    expect(await screen.findByText("stripe-key-leak (deleted)")).toBeVisible();
    // The row reads that one run's stored results.
    expect(api.requests()).toEqual(["GET /eval-runs/run-b"]);
  });

  it("shows each case-trial's outcome, expectation outcomes, kept and dropped findings (AC-44)", async () => {
    await openDetails();
    const results = await screen.findByRole("list", { name: "Case results" });
    const item = (name: string) => within(results).getByRole("listitem", { name });

    // AC-44: the pass result, each expectation's outcome, and the kept and dropped findings with
    // their reasons, as plain text.
    const deleted = item("stripe-key-leak (deleted)");
    expect(within(deleted).getByText("Passed")).toBeVisible();
    expect(within(deleted).getByText("must_find · src/config.ts · line 11 · found")).toBeVisible();
    expect(
      within(deleted).getByText("must_not_flag · src/util.ts · lines 2–4 · hit"),
    ).toBeVisible();
    expect(
      within(deleted).getByText("WARNING · Hard-coded Stripe key · src/config.ts · line 11"),
    ).toBeVisible();
    expect(
      within(deleted).getByText(
        "<i>Unused import</i> · src/util.ts · line 90 · Lines outside the diff",
      ),
    ).toBeVisible();
    // A later trial of a case names its trial number.
    expect(within(item("logging · trial 2")).getByText("Failed")).toBeVisible();
  });

  it("shows an errored case-trial with its reason and the run's errored count (AC-32)", async () => {
    await openDetails();
    const results = await screen.findByRole("list", { name: "Case results" });
    const errored = within(results).getByRole("listitem", { name: "<b>sql-injection</b>" });

    // AC-32: the case-trial is errored with its reason; the name is plain text.
    expect(within(errored).getByText("Errored")).toBeVisible();
    expect(within(errored).getByText("Timed out after 5 minutes")).toBeVisible();
    // AC-32: the run shows its number of errored case-trials.
    expect(screen.getByText("1 errored")).toBeVisible();
  });

  it("shows an inline error when the run cannot be loaded", async () => {
    await openDetails(() => apiError(404, "not_found", "Not found"));

    // The window stays open with a message instead of results.
    expect(await screen.findByText("Couldn’t load this run. Try again.")).toBeVisible();
  });

  it("closes with Close and keeps the history", async () => {
    await openDetails();
    await screen.findByRole("list", { name: "Case results" });
    // The footer's Close; the window header has an icon button with the same name.
    fireEvent.click(screen.getAllByRole("button", { name: "Close" }).at(-1)!);

    // The window is gone and the history stays.
    expect(screen.queryByRole("list", { name: "Case results" })).not.toBeInTheDocument();
    expect(screen.getByRole("table", { name: "Run history" })).toBeVisible();
  });
});

// ---- Comparison window (AC-49..AC-54) ----

describe("CompareRunsDialog", () => {
  it("requests the comparison of the two selected runs (AC-49)", async () => {
    const api = await openComparison();

    // AC-49: both selected runs are compared; the server orders them older → newer.
    const [url] = api.urls("GET /eval-runs/compare");
    expect([url!.searchParams.get("base"), url!.searchParams.get("head")].sort()).toEqual([
      "run-a",
      "run-b",
    ]);
  });

  it("shows older and newer metrics with their rounded changes (AC-49)", async () => {
    await openComparison();
    const metrics = screen.getByRole("group", { name: "Metric changes" });
    const metric = (name: string) =>
      within(metrics).getByRole("group", { name }).textContent?.replace(/\s+/g, " ");

    // AC-49: older value → newer value and the difference, "—" where a value is null.
    expect(metric("Recall")).toContain("78% → 82% +4 pts");
    expect(metric("Precision")).toContain("93% → 91% −2 pts");
    expect(metric("Grounding pass rate")).toContain("— → 95% —");
    expect(metric("Invalid citations")).toContain("1 → 3 +2");
    expect(metric("Cost")).toContain("$0.21 → $0.23 +$0.02");
  });

  it("marks a partial cost in the comparison (AC-43)", async () => {
    await openComparison({
      "GET /eval-runs/compare": () =>
        Response.json({ ...COMPARISON, base: { ...OLDER, cost_partial: true } }),
    });
    const metrics = screen.getByRole("group", { name: "Metric changes" });

    // AC-43: the older run's cost carries its "partial" flag.
    expect(within(metrics).getByRole("group", { name: "Cost" }).textContent).toContain(
      "$0.21 (partial) → $0.23",
    );
  });

  it("shows each run's model, version, case set, scoring rule and trials (AC-49, AC-47)", async () => {
    await openComparison();
    const facts = screen.getByRole("table", { name: "Run details" });
    const row = (field: string) =>
      cellsOf(within(facts).getByRole("row", { name: new RegExp(`^${field}`) }));

    // AC-49: the facts of the older run, then the newer one.
    expect(row("Model")).toEqual(["Model", "gpt-4.1-mini", "gpt-4.1"]);
    expect(row("Agent version")).toEqual(["Agent version", "v6", "v7*"]);
    expect(row("Case set")).toEqual(["Case set", "v2 · ds-ffeedd", "v3 · ds-1a2b3c"]);
    expect(row("Scoring rule")).toEqual([
      "Scoring rule",
      "file-line-overlap/0",
      "file-line-overlap/1",
    ]);
    expect(row("Trials")).toEqual(["Trials", "3", "5"]);
    // AC-47: the comparison carries the asterisk's explanation too.
    expect(within(facts).getByText("v7*")).toHaveAttribute(
      "title",
      "Skills changed since the previous run of v7",
    );
  });

  it("shows no rates or rate changes for a compared run that did not succeed", async () => {
    await openComparison({
      "GET /eval-runs/compare": () =>
        Response.json({ ...COMPARISON, base: { ...OLDER, status: "failed" } }),
    });
    const metrics = screen.getByRole("group", { name: "Metric changes" });
    const metric = (name: string) =>
      within(metrics).getByRole("group", { name }).textContent?.replace(/\s+/g, " ");

    // Metrics come from succeeded runs only: the failed run's rates and the changes are "—".
    expect(metric("Recall")).toContain("— → 82% —");
    expect(metric("Precision")).toContain("— → 91% —");
    expect(metric("Grounding pass rate")).toContain("— → 95% —");
  });

  it("shows each run's errored case-trials (AC-32)", async () => {
    await openComparison({
      "GET /eval-runs/compare": () =>
        Response.json({
          ...COMPARISON,
          head: { ...NEWER, metrics: { ...NEWER.metrics, case_trials_errored: 2 } },
        }),
    });
    const facts = screen.getByRole("table", { name: "Run details" });

    // AC-32: the number of errored case-trials of the older run, then the newer one.
    expect(cellsOf(within(facts).getByRole("row", { name: /^Errored case-trials/ }))).toEqual([
      "Errored case-trials",
      "0",
      "2",
    ]);
  });

  it("shows a line diff of the prompts, the skill changes and the changed cases (AC-49, AC-50)", async () => {
    await openComparison();
    const prompt = screen.getByRole("list", { name: "System prompt diff" });

    // AC-49: the removed line of the older prompt and the added line of the newer one.
    expect(within(prompt).getByText("Return at most 5 findings.").closest("del")).not.toBeNull();
    expect(within(prompt).getByText("Flag unused imports.").closest("ins")).not.toBeNull();
    expect(within(prompt).getByText("Cite file and lines.").closest("ins, del")).toBeNull();

    // AC-49: the skills whose version or position differ, and those in one run only.
    const skills = screen.getByRole("list", { name: "Skill changes" });
    expect(
      within(skills)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Secrets: version v1 → v2", "Injection: only in the older run (v4)"]);

    // AC-50: passed trials of trials per run, and the cases present in one run only; names are
    // plain text.
    const cases = screen.getByRole("list", { name: "Cases with changed results" });
    expect(
      within(cases)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      "stripe-key-leak2/3 → 5/5",
      "sql-injection1/3 · only in older run",
      "<b>new-case</b>0/5 · only in newer run",
    ]);
  });

  it("warns when the runs used different case sets or scoring rules (AC-51, AC-52)", async () => {
    await openComparison();

    // AC-51, AC-52: both warnings, word for word.
    expect(
      screen.getByText(
        "These runs used different case sets, so their metrics are not directly comparable.",
      ),
    ).toBeVisible();
    expect(
      screen.getByText(
        "These runs were scored by different rules, so their metrics are not directly comparable.",
      ),
    ).toBeVisible();
  });

  it("shows no warning and no skill or case changes for matching runs (AC-51, AC-52)", async () => {
    stubApi({
      "GET /eval-runs/compare": () =>
        Response.json({
          ...COMPARISON,
          same_dataset: true,
          same_scoring_rule: true,
          skills_changed: [],
          case_changes: [],
        }),
    });
    renderView(<RunHistory runs={[NEWER, OLDER]} />);
    select("2026-05-29 09:14");
    select("2026-05-27 16:40");
    fireEvent.click(button("Compare"));
    await screen.findByText("Compare runs · v6 → v7*");

    // AC-51, AC-52: no warning when both versions match.
    expect(screen.queryByText(/not directly comparable/)).not.toBeInTheDocument();
    // Nothing changed in skills or cases.
    expect(screen.getByText("The runs used the same skills.")).toBeVisible();
    expect(screen.getByText("No case changed its passed trials.")).toBeVisible();
  });

  it("has one Promote button per run, disabled as Already current when it changes nothing (AC-53, AC-54)", async () => {
    await openComparison();

    // AC-53: the older run's button is labelled with its version.
    expect(button("Make v6 current")).toBeEnabled();
    // AC-54: the newer run equals the agent's configuration.
    expect(button("Already current")).toBeDisabled();
    // Both are native buttons, reachable by keyboard.
    expect(button("Make v6 current")).toHaveAttribute("type", "button");
  });

  it("shows an inline error when the comparison cannot be loaded", async () => {
    stubApi({
      "GET /eval-runs/compare": () => apiError(404, "not_found", "Not found"),
    });
    renderView(<RunHistory runs={[NEWER, OLDER]} />);
    select("2026-05-29 09:14");
    select("2026-05-27 16:40");
    fireEvent.click(button("Compare"));

    // The window stays open with a message instead of numbers.
    expect(await screen.findByText("Couldn’t load the comparison. Try again.")).toBeVisible();
  });

  it("closes with Close", async () => {
    await openComparison();
    // The footer's Close; the window header has an icon button with the same name.
    fireEvent.click(screen.getAllByRole("button", { name: "Close" }).at(-1)!);

    // The window is gone and the history stays.
    expect(screen.queryByText("Compare runs · v6 → v7*")).not.toBeInTheDocument();
    expect(screen.getByRole("table", { name: "Run history" })).toBeVisible();
  });
});

// ---- Promote (AC-53, AC-55, AC-56) ----

describe("PromoteConfirm", () => {
  it("lists skills with a changed version and disabled skills before promoting (AC-55)", async () => {
    await openComparison({ "GET /skills": () => Response.json(SKILLS) });
    fireEvent.click(button("Make v6 current"));
    const confirm = dialog("Make v6 current?");

    // AC-55: the skill whose current version differs from the run's, and that Promote does not
    // change skill text.
    expect(
      await within(confirm).findByText(
        "Injection: the run used v4, the current version is v6. Promote does not change skill text.",
      ),
    ).toBeVisible();
    // AC-55: the skill that is disabled now, and that it is not used until enabled.
    expect(
      within(confirm).getByText("Logging is disabled. It will not be used until it is enabled."),
    ).toBeVisible();
    // Secrets is enabled and at the run's version, so it is not listed.
    expect(within(confirm).queryByText(/^Secrets/)).not.toBeInTheDocument();
  });

  it("promotes the run on confirm and closes the confirmation (AC-53)", async () => {
    const api = await openComparison({
      "GET /skills": () => Response.json(SKILLS),
      "POST /eval-runs/run-a/promote": () => Response.json(PROMOTED_AGENT),
    });
    fireEvent.click(button("Make v6 current"));
    const confirm = dialog("Make v6 current?");
    await within(confirm).findByText(/Logging is disabled/);
    fireEvent.click(within(confirm).getByRole("button", { name: "Make v6 current" }));

    // AC-53: one promote request for the chosen run, then the confirmation closes.
    await waitFor(() => expect(screen.queryByText("Make v6 current?")).not.toBeInTheDocument());
    expect(api.requests().filter((r) => r === "POST /eval-runs/run-a/promote")).toHaveLength(1);
  });

  it("names the missing skills of a refused promotion once, in the confirmation (AC-56)", async () => {
    await openComparison({
      "GET /skills": () => Response.json(SKILLS),
      "POST /eval-runs/run-a/promote": () =>
        apiError(409, "skill_missing", "These skills no longer exist: Injection, Logging", {
          missing_skills: ["Injection", "Logging"],
        }),
    });
    fireEvent.click(button("Make v6 current"));
    const confirm = dialog("Make v6 current?");
    await within(confirm).findByText(/Logging is disabled/);
    fireEvent.click(within(confirm).getByRole("button", { name: "Make v6 current" }));

    // AC-56: the confirmation stays open and shows the server's refusal with the skill names.
    expect(
      await within(confirm).findByText("These skills no longer exist: Injection, Logging"),
    ).toBeVisible();
    // It is shown once: the global error toast skips it.
    expect(screen.getAllByText("These skills no longer exist: Injection, Logging")).toHaveLength(1);
  });

  it("blocks Confirm with an inline error and a retry when the skills cannot be loaded (AC-55)", async () => {
    let skillsFail = true;
    await openComparison({
      "GET /skills": () =>
        skillsFail ? apiError(500, "internal_error", "Server error") : Response.json(SKILLS),
    });
    fireEvent.click(button("Make v6 current"));
    const confirm = dialog("Make v6 current?");
    const confirmButton = () => within(confirm).getByRole("button", { name: "Make v6 current" });

    // AC-55: without the skills the lists cannot be shown, so the error says so and Confirm is off.
    expect(
      await within(confirm).findByText(
        "Couldn’t load the skills to check this run against. Try again.",
      ),
    ).toBeVisible();
    expect(confirmButton()).toBeDisabled();

    skillsFail = false;
    fireEvent.click(within(confirm).getByRole("button", { name: "Retry" }));

    // A successful retry shows the lists and enables Confirm.
    expect(await within(confirm).findByText(/Logging is disabled/)).toBeVisible();
    expect(confirmButton()).toBeEnabled();
  });

  it("closes the confirmation with Cancel without promoting", async () => {
    const api = await openComparison({ "GET /skills": () => Response.json(SKILLS) });
    fireEvent.click(button("Make v6 current"));
    fireEvent.click(within(dialog("Make v6 current?")).getByRole("button", { name: "Cancel" }));

    // Nothing is promoted and the comparison stays open.
    expect(screen.queryByText("Make v6 current?")).not.toBeInTheDocument();
    expect(screen.getByText("Compare runs · v6 → v7*")).toBeVisible();
    expect(api.requests()).not.toContain("POST /eval-runs/run-a/promote");
  });
});
