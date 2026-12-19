import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider, type UseQueryResult } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  EvalAgentDashboard,
  EvalCase,
  EvalCaseDraft,
  EvalCaseInput,
  EvalCaseListItem,
  EvalCaseResult,
  EvalComparison,
  EvalDashboardOverview,
  EvalRun,
  EvalRunAllResponse,
  EvalRunDetail,
  EvalRunEstimate,
} from "@devdigest/shared/contracts/eval";
import type { Agent } from "@devdigest/shared/contracts/knowledge";
import { useAgent, useAgentSkills, useAgents } from "./agents";
import { contextAttachmentKeys, projectContextKeys } from "./project-context";
import { skillStatsKey } from "./skills";
import { ApiError } from "../api";
import {
  agentsWithFinishedRuns,
  EVAL_RUN_POLL_MS,
  evalFailureCode,
  evalKeys,
  useAgentEvalDashboard,
  useCreateEvalCase,
  usePromoteEvalRun,
  useRunAllEvals,
  useStartEvalRun,
  useTrialEvalCaseContent,
  useTrialSavedEvalCase,
  useDeleteEvalCase,
  useUpdateEvalCase,
  useEvalCase,
  useEvalCaseDraft,
  useEvalCases,
  useEvalComparison,
  useEvalDashboard,
  useEvalRun,
  useEvalRunAllEstimate,
  useEvalRunEstimate,
  useEvalRuns,
} from "./evals";

// ---- Fixtures: valid contract values; each test overrides what it checks ----

const AGENT = "agent-1";

function caseInput(overrides: Partial<EvalCaseInput> = {}): EvalCaseInput {
  return {
    name: "Flags the raw SQL query",
    input_diff: "diff --git a/src/db.ts b/src/db.ts\n@@ -1,1 +1,2 @@\n a\n+b\n",
    pr_title: "Add search",
    pr_description: "Adds a search endpoint.",
    expectations: [{ kind: "must_find", file: "src/db.ts", start_line: 2, end_line: 2 }],
    expect_no_findings: false,
    notes: null,
    source_finding_id: null,
    ...overrides,
  };
}

function evalCase(overrides: Partial<EvalCase> = {}): EvalCase {
  return {
    ...caseInput(),
    id: "case-1",
    agent_id: AGENT,
    source: null,
    created_at: "2026-12-13T10:00:00.000Z",
    updated_at: "2026-12-13T10:00:00.000Z",
    ...overrides,
  };
}

function listItem(overrides: Partial<EvalCaseListItem> = {}): EvalCaseListItem {
  return { ...evalCase(), latest_result: "passed", ...overrides };
}

function draft(): EvalCaseDraft {
  return {
    agent_id: AGENT,
    case: caseInput({ source_finding_id: "finding-1" }),
    warnings: [],
    existing_cases: [],
  };
}

function run(overrides: Partial<EvalRun> = {}): EvalRun {
  return {
    id: "run-1",
    agent_id: AGENT,
    agent_name: "Security Reviewer",
    status: "succeeded",
    failure_reason: null,
    trials: 1,
    dataset_version: { number: 3, fingerprint: "1a2b3c4d" },
    case_count: 2,
    scoring_rule_version: "file-line-overlap/1",
    config: {
      agent_version: 7,
      provider: "openrouter",
      model: "openai/gpt-4.1-mini",
      system_prompt: "Review for security issues.",
      strategy: "auto",
      skills: [{ id: "skill-1", name: "Secrets", version: 1 }],
    },
    skills_changed_since_same_version: false,
    metrics: {
      recall: 0.5,
      precision: 1,
      grounding_pass_rate: 0.75,
      invalid_citations: 1,
      case_trials_passed: 1,
      case_trials_scored: 2,
      case_trials_errored: 0,
    },
    progress: { done: 2, total: 2 },
    cost_usd: 0.0123,
    cost_partial: false,
    started_at: "2026-12-13T10:00:00.000Z",
    finished_at: "2026-12-13T10:01:00.000Z",
    duration_ms: 60000,
    ...overrides,
  };
}

/** An active run: queued or running, with progress so far. */
function activeRun(status: "queued" | "running", overrides: Partial<EvalRun> = {}): EvalRun {
  return run({
    status,
    finished_at: null,
    duration_ms: null,
    progress: { done: 0, total: 2 },
    ...overrides,
  });
}

function caseResult(overrides: Partial<EvalCaseResult> = {}): EvalCaseResult {
  return {
    case_id: "case-1",
    case_name: "Flags the raw SQL query",
    case_deleted: false,
    trial: 1,
    status: "scored",
    error: null,
    expectations: [
      { kind: "must_find", file: "src/db.ts", start_line: 2, end_line: 2, outcome: "found" },
    ],
    kept_findings: [],
    dropped_findings: [],
    pass: true,
    cost_usd: 0.004,
    duration_ms: 1200,
    ...overrides,
  };
}

function runDetail(overrides: Partial<EvalRunDetail> = {}): EvalRunDetail {
  return { ...run(), results: [caseResult()], ...overrides };
}

function comparison(): EvalComparison {
  return {
    base: run({ id: "run-1" }),
    head: run({ id: "run-2", started_at: "2026-12-13T11:00:00.000Z" }),
    same_dataset: true,
    same_scoring_rule: true,
    deltas: { recall: 0, precision: 0, grounding_pass_rate: 0, invalid_citations: 0, cost_usd: 0 },
    skills_changed: [],
    case_changes: [],
    promote: { base: "available", head: "already_current" },
  };
}

function overview(overrides: Partial<EvalDashboardOverview> = {}): EvalDashboardOverview {
  return {
    period_days: 30,
    agents: [
      {
        agent_id: AGENT,
        name: "Security Reviewer",
        model: "openai/gpt-4.1-mini",
        enabled: true,
        latest: run(),
        latest_finished: run(),
        recall_trend: [0.5],
      },
    ],
    recent_runs: [run()],
    ...overrides,
  };
}

function agentDashboard(overrides: Partial<EvalAgentDashboard> = {}): EvalAgentDashboard {
  return {
    agent_id: AGENT,
    period_days: 90,
    latest: run(),
    previous_comparable: null,
    alert: null,
    trend: [],
    runs: [run()],
    ...overrides,
  };
}

function estimate(overrides: Partial<EvalRunEstimate> = {}): EvalRunEstimate {
  return { trials: 3, reviews: 6, estimated_cost_usd: 0.03, estimate_partial: false, ...overrides };
}

// ---- API boundary stub ----

type Answer = { status: number; body: unknown };
type Reply = Answer | "hold";
type Call = { method: string; path: string; body: unknown };

/** Stubs `fetch`. `routes` maps "METHOD /path?query" to the replies for that route, given in
    order (the last one repeats). A `"hold"` reply never resolves. Unknown routes answer 404. */
function stubApi(routes: Record<string, Reply | Reply[]>) {
  const calls: Call[] = [];
  const seen = new Map<string, number>();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      const method = init?.method ?? "GET";
      const route = `${method} ${url.pathname}${url.search}`;
      calls.push({
        method,
        path: `${url.pathname}${url.search}`,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      const configured = routes[route];
      const replies = configured === undefined ? [fail(404, "not_found")] : [configured].flat();
      const index = seen.get(route) ?? 0;
      seen.set(route, index + 1);
      const reply = replies[Math.min(index, replies.length - 1)]!;
      if (reply === "hold") return new Promise<Response>(() => {});
      return Response.json(reply.body, { status: reply.status });
    }),
  );
  return calls;
}

const ok = (body: unknown, status = 200): Answer => ({ status, body });
function fail(status: number, code: string, details?: unknown): Answer {
  return { status, body: { error: { code, message: code, details } } };
}
const gets = (calls: Call[], path: string) =>
  calls.filter((c) => c.method === "GET" && c.path === path).length;

type Wrapper = ({ children }: { children: ReactNode }) => ReactNode;

function setup() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return { qc, wrapper };
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// ---- Reads ----

type Read = [name: string, useRead: () => UseQueryResult<unknown>, route: string, body: unknown];

const reads: Read[] = [
  ["useEvalCases", () => useEvalCases(AGENT), `/agents/${AGENT}/eval-cases`, [listItem()]],
  ["useEvalCase", () => useEvalCase("case-1"), "/eval-cases/case-1", evalCase()],
  [
    "useEvalCaseDraft",
    () => useEvalCaseDraft("finding-1"),
    "/findings/finding-1/eval-case-draft",
    draft(),
  ],
  [
    "useEvalRuns (default 30 days)",
    () => useEvalRuns(AGENT),
    `/agents/${AGENT}/eval-runs?days=30`,
    [run()],
  ],
  [
    "useEvalRuns (7 days)",
    () => useEvalRuns(AGENT, 7),
    `/agents/${AGENT}/eval-runs?days=7`,
    [run()],
  ],
  ["useEvalRun", () => useEvalRun("run-1"), "/eval-runs/run-1", runDetail()],
  [
    "useEvalComparison",
    () => useEvalComparison("run-1", "run-2"),
    "/eval-runs/compare?base=run-1&head=run-2",
    comparison(),
  ],
  [
    "useEvalDashboard (default 30 days)",
    () => useEvalDashboard(),
    "/eval-dashboard?days=30",
    overview(),
  ],
  [
    "useAgentEvalDashboard (90 days)",
    () => useAgentEvalDashboard(AGENT, 90),
    `/agents/${AGENT}/eval-dashboard?days=90`,
    agentDashboard(),
  ],
  [
    "useEvalRunEstimate",
    () => useEvalRunEstimate(AGENT, 3),
    `/agents/${AGENT}/eval-runs/estimate?trials=3`,
    estimate(),
  ],
  [
    "useEvalRunAllEstimate",
    () => useEvalRunAllEstimate(2),
    "/eval-runs/all/estimate?trials=2",
    estimate({ trials: 2, estimate_partial: true }),
  ],
];

describe("eval reads", () => {
  it.each(reads)(
    "%s reads its route and returns the contract value",
    async (_name, useRead, route, body) => {
      const calls = stubApi({ [`GET ${route}`]: ok(body) });
      const { wrapper } = setup();
      const { result } = renderHook(useRead, { wrapper });

      // The hook returns the validated response of its route, read once.
      await waitFor(() => expect(result.current.data).toEqual(body));
      expect(calls.map((c) => c.path)).toEqual([route]);
    },
  );

  it.each(reads)(
    "%s fails when the response does not match the contract",
    async (_name, useRead, route) => {
      stubApi({ [`GET ${route}`]: ok({ unexpected: true }) });
      const { wrapper } = setup();
      const { result } = renderHook(useRead, { wrapper });

      // A response outside the shared contract is an error, not data.
      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(result.current.data).toBeUndefined();
    },
  );
});

// ---- Polling while a run is active (EP AC-35) ----

type Poll = [
  name: string,
  useRead: () => UseQueryResult<unknown>,
  route: string,
  active: (status: "queued" | "running") => unknown,
  finished: unknown,
];

const polls: Poll[] = [
  [
    "useEvalRun",
    () => useEvalRun("run-1"),
    "/eval-runs/run-1",
    (s) => runDetail(activeRun(s)),
    runDetail(),
  ],
  [
    "useEvalRuns",
    () => useEvalRuns(AGENT),
    `/agents/${AGENT}/eval-runs?days=30`,
    (s) => [activeRun(s, { id: "run-2" }), run()],
    [run({ id: "run-2" }), run()],
  ],
  [
    "useAgentEvalDashboard",
    () => useAgentEvalDashboard(AGENT),
    `/agents/${AGENT}/eval-dashboard?days=30`,
    (s) => agentDashboard({ period_days: 30, runs: [activeRun(s, { id: "run-2" }), run()] }),
    agentDashboard({ period_days: 30, runs: [run({ id: "run-2" }), run()] }),
  ],
  [
    "useEvalDashboard (recent runs)",
    () => useEvalDashboard(),
    "/eval-dashboard?days=30",
    (s) => overview({ recent_runs: [activeRun(s, { id: "run-2", agent_id: "agent-2" })] }),
    overview({ recent_runs: [run({ id: "run-2", agent_id: "agent-2" })] }),
  ],
  [
    "useEvalDashboard (an agent's latest run)",
    () => useEvalDashboard(),
    "/eval-dashboard?days=30",
    (s) => {
      const base = overview();
      return { ...base, agents: [{ ...base.agents[0]!, latest: activeRun(s) }] };
    },
    overview(),
  ],
];

describe("polling while a run is queued or running (AC-35)", () => {
  it("polls every 2 s", () => {
    // The status and progress refresh every 2 seconds.
    expect(EVAL_RUN_POLL_MS).toBe(2000);
  });

  describe.each(polls)("%s", (_name, useRead, route, active, finished) => {
    it.each(["queued", "running"] as const)(
      "re-reads while a run is %s and stops once no run is active",
      async (status) => {
        const calls = stubApi({
          [`GET ${route}`]: [ok(active(status)), ok(active("running")), ok(finished)],
        });
        const { wrapper } = setup();
        const { result } = renderHook(useRead, { wrapper });
        await waitFor(() => expect(result.current.data).toEqual(active(status)));

        // An active run makes the view read again after the poll interval.
        await act(async () => {
          await vi.advanceTimersByTimeAsync(EVAL_RUN_POLL_MS);
        });
        await waitFor(() => expect(gets(calls, route)).toBe(2));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(EVAL_RUN_POLL_MS);
        });
        await waitFor(() => expect(result.current.data).toEqual(finished));

        // Once every run has finished, the view stops polling.
        await act(async () => {
          await vi.advanceTimersByTimeAsync(10 * EVAL_RUN_POLL_MS);
        });
        expect(gets(calls, route)).toBe(3);
      },
    );

    it("does not poll when no run is active", async () => {
      const calls = stubApi({ [`GET ${route}`]: ok(finished) });
      const { wrapper } = setup();
      const { result } = renderHook(useRead, { wrapper });
      await waitFor(() => expect(result.current.data).toEqual(finished));

      // A view with only finished runs is read once.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10 * EVAL_RUN_POLL_MS);
      });
      expect(gets(calls, route)).toBe(1);
    });
  });
});

// ---- A finished run refreshes the views built from finished runs ----

describe("agentsWithFinishedRuns", () => {
  const a1 = (status: EvalRun["status"], id = "run-1") => run({ id, agent_id: AGENT, status });
  const a2 = (status: EvalRun["status"]) => run({ id: "run-9", agent_id: "agent-2", status });

  it.each([
    ["queued → succeeded", [a1("queued")], [a1("succeeded")], [AGENT]],
    ["running → failed", [a1("running")], [a1("failed")], [AGENT]],
    ["queued → running", [a1("queued")], [a1("running")], []],
    ["still running", [a1("running")], [a1("running")], []],
    ["finished before and after", [a1("succeeded")], [a1("succeeded")], []],
    ["first seen finished", [], [a1("succeeded")], []],
    ["no run on either side", [null], [null], []],
    [
      "one agent, two finished runs",
      [a1("running"), a1("queued", "run-2")],
      [a1("succeeded"), a1("failed", "run-2")],
      [AGENT],
    ],
    [
      "two agents",
      [a1("running"), a2("running")],
      [a1("succeeded"), a2("failed")],
      [AGENT, "agent-2"],
    ],
  ] as const)("%s", (_case, before, after, expected) => {
    // Only a run that was seen active and is now finished names its agent, once.
    expect(agentsWithFinishedRuns(before, after)).toEqual(expected);
  });
});

/** Seeds every view of `agentId` that depends on finished runs, so their staleness can be read. */
function seedFinishedRunViews(qc: QueryClient, agentId: string) {
  const keys = [
    evalKeys.cases(agentId),
    evalKeys.estimate(agentId, 1),
    evalKeys.allEstimate(1),
    // Another period than the polling hooks read, so the seed is not their own data.
    evalKeys.runs(agentId, 90),
    evalKeys.agentDashboard(agentId, 90),
    evalKeys.overview(7),
  ];
  for (const key of keys) qc.setQueryData(key, { seeded: true });
  return keys;
}
const stale = (qc: QueryClient, key: readonly unknown[]) => qc.getQueryState(key)?.isInvalidated;

describe("a run that finishes while polled", () => {
  it.each([
    ["useEvalRun", AGENT],
    ["useEvalRuns", AGENT],
    ["useAgentEvalDashboard", AGENT],
    ["useEvalDashboard (recent runs)", "agent-2"],
    ["useEvalDashboard (an agent's latest run)", AGENT],
  ])(
    "seen by %s marks %s's case list, estimates, history and dashboards stale",
    async (name, agentId) => {
      const [, useRead, route, active, finished] = polls.find(([n]) => n === name)!;
      stubApi({ [`GET ${route}`]: [ok(active("running")), ok(finished)] });
      const { qc, wrapper } = setup();
      const keys = seedFinishedRunViews(qc, agentId);
      const other = evalKeys.cases("agent-other");
      qc.setQueryData(other, []);
      const { result } = renderHook(useRead, { wrapper });
      await waitFor(() => expect(result.current.data).toEqual(active("running")));
      // Nothing is refreshed while the run is still active.
      for (const key of keys) expect(stale(qc, key)).toBe(false);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(EVAL_RUN_POLL_MS);
      });
      await waitFor(() => expect(result.current.data).toEqual(finished));

      // The case results, estimates, history and dashboards now include the finished run.
      await waitFor(() => {
        for (const key of keys) expect(stale(qc, key), JSON.stringify(key)).toBe(true);
      });
      // Another agent's views are left alone.
      expect(stale(qc, other)).toBe(false);
    },
  );

  it("does not re-read the polling view itself after the finish", async () => {
    const calls = stubApi({
      "GET /eval-runs/run-1": [ok(runDetail(activeRun("running"))), ok(runDetail())],
    });
    const { wrapper } = setup();
    const { result } = renderHook(() => useEvalRun("run-1"), { wrapper });
    await waitFor(() => expect(result.current.data?.status).toBe("running"));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(EVAL_RUN_POLL_MS);
    });
    await waitFor(() => expect(result.current.data?.status).toBe("succeeded"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * EVAL_RUN_POLL_MS);
    });

    // The finished detail is read once, not again because of its own refresh.
    expect(gets(calls, "/eval-runs/run-1")).toBe(2);
  });
});

// ---- Case mutations ----

/** Seeds the views a case change touches, plus another agent's case list that it must not touch. */
function seedCaseViews(qc: QueryClient) {
  const touched = [
    evalKeys.cases(AGENT),
    evalKeys.draft("finding-1"),
    evalKeys.estimate(AGENT, 1),
    evalKeys.allEstimate(1),
    evalKeys.overview(30),
    evalKeys.run("run-1"),
    evalKeys.comparison("run-1", "run-2"),
  ];
  for (const key of touched) qc.setQueryData(key, { seeded: true });
  const untouched = evalKeys.cases("agent-other");
  qc.setQueryData(untouched, []);
  return { touched, untouched };
}

describe("case mutations", () => {
  it("useCreateEvalCase posts the case for the agent and caches the saved case", async () => {
    const saved = evalCase({ id: "case-9" });
    const calls = stubApi({ [`POST /agents/${AGENT}/eval-cases`]: ok(saved, 201) });
    const { qc, wrapper } = setup();
    const { result } = renderHook(() => useCreateEvalCase(AGENT), { wrapper });

    const answer = await act(() => result.current.mutateAsync(caseInput()));

    // The editor content is sent as the body of the agent's case route.
    expect(calls).toEqual([
      { method: "POST", path: `/agents/${AGENT}/eval-cases`, body: caseInput() },
    ]);
    // The saved case is returned and cached for its editor page.
    expect(answer).toEqual(saved);
    expect(qc.getQueryData(evalKeys.case("case-9"))).toEqual(saved);
  });

  it("useUpdateEvalCase puts the case and caches the saved case", async () => {
    const saved = evalCase({ name: "Renamed" });
    const calls = stubApi({ "PUT /eval-cases/case-1": ok(saved) });
    const { qc, wrapper } = setup();
    const { result } = renderHook(() => useUpdateEvalCase(), { wrapper });

    const input = caseInput({ name: "Renamed" });
    const answer = await act(() => result.current.mutateAsync({ id: "case-1", input }));

    // The editor content replaces the stored case.
    expect(calls).toEqual([{ method: "PUT", path: "/eval-cases/case-1", body: input }]);
    // The saved case is returned and replaces the cached one.
    expect(answer).toEqual(saved);
    expect(qc.getQueryData(evalKeys.case("case-1"))).toEqual(saved);
  });

  it("useDeleteEvalCase deletes the case and drops it from the cache", async () => {
    const calls = stubApi({ "DELETE /eval-cases/case-1": ok({ ok: true }) });
    const { qc, wrapper } = setup();
    qc.setQueryData(evalKeys.case("case-1"), evalCase());
    const { result } = renderHook(() => useDeleteEvalCase(AGENT), { wrapper });

    await act(() => result.current.mutateAsync("case-1"));

    // The case route is called with DELETE.
    expect(calls).toEqual([{ method: "DELETE", path: "/eval-cases/case-1", body: undefined }]);
    // The deleted case is no longer cached, so nothing re-reads it.
    expect(qc.getQueryState(evalKeys.case("case-1"))).toBeUndefined();
  });

  it.each([
    [
      "useCreateEvalCase",
      `POST /agents/${AGENT}/eval-cases`,
      ok(evalCase({ id: "case-9" }), 201),
      (wrapper: Wrapper) => {
        const { result } = renderHook(() => useCreateEvalCase(AGENT), { wrapper });
        return () => result.current.mutateAsync(caseInput());
      },
    ],
    [
      "useUpdateEvalCase",
      "PUT /eval-cases/case-1",
      ok(evalCase()),
      (wrapper: Wrapper) => {
        const { result } = renderHook(() => useUpdateEvalCase(), { wrapper });
        return () => result.current.mutateAsync({ id: "case-1", input: caseInput() });
      },
    ],
    [
      "useDeleteEvalCase",
      "DELETE /eval-cases/case-1",
      ok({ ok: true }),
      (wrapper: Wrapper) => {
        const { result } = renderHook(() => useDeleteEvalCase(AGENT), { wrapper });
        return () => result.current.mutateAsync("case-1");
      },
    ],
  ])(
    "%s marks stale the case list, drafts, estimates, overview, run details and comparisons",
    async (_name, route, answer, mount) => {
      stubApi({ [route]: answer });
      const { qc, wrapper } = setup();
      const { touched, untouched } = seedCaseViews(qc);
      const mutate = mount(wrapper);

      await act(async () => {
        await mutate();
      });

      // Each view that shows a case's content, name, count or existence is read again.
      await waitFor(() => {
        for (const key of touched) expect(stale(qc, key), JSON.stringify(key)).toBe(true);
      });
      // Another agent's case list is left alone.
      expect(stale(qc, untouched)).toBe(false);
    },
  );

  it.each([
    ["409 name_taken", fail(409, "name_taken")],
    [
      "422 validation_error",
      fail(422, "validation_error", [
        {
          instancePath: "/expectations/0/end_line",
          keyword: "lines_outside_hunks",
          message: "x",
          params: {},
        },
      ]),
    ],
  ])(
    "useCreateEvalCase rejects with the API error on %s and changes no cache",
    async (_n, answer) => {
      stubApi({ [`POST /agents/${AGENT}/eval-cases`]: answer });
      const { qc, wrapper } = setup();
      const { touched } = seedCaseViews(qc);
      const { result } = renderHook(() => useCreateEvalCase(AGENT), { wrapper });

      const error = await act(() =>
        result.current.mutateAsync(caseInput()).catch((e: unknown) => e),
      );

      // The editor gets the status, code and per-row details to show on its rows.
      expect(error).toMatchObject({
        status: answer.status,
        code: (answer.body as { error: { code: string } }).error.code,
        details: (answer.body as { error: { details: unknown } }).error.details,
      });
      // Nothing was saved, so no view is refreshed.
      for (const key of touched) expect(stale(qc, key)).toBe(false);
    },
  );
});

// ---- Trial runs (EP AC-20, AC-21): nothing is stored ----

describe("trial runs", () => {
  it("useTrialEvalCaseContent runs the unsaved editor content on the agent", async () => {
    const trial = caseResult({ case_id: null });
    const calls = stubApi({ [`POST /agents/${AGENT}/eval-cases/trial`]: ok(trial) });
    const { wrapper } = setup();
    const { result } = renderHook(() => useTrialEvalCaseContent(AGENT), { wrapper });

    const answer = await act(() => result.current.mutateAsync(caseInput()));

    // The editor content is the body of the agent's trial route.
    expect(calls).toEqual([
      { method: "POST", path: `/agents/${AGENT}/eval-cases/trial`, body: caseInput() },
    ]);
    // The validated trial result is returned for display.
    expect(answer).toEqual(trial);
  });

  it("useTrialSavedEvalCase runs a saved case", async () => {
    const trial = caseResult({ pass: false });
    const calls = stubApi({ "POST /eval-cases/case-1/trial": ok(trial) });
    const { wrapper } = setup();
    const { result } = renderHook(() => useTrialSavedEvalCase(), { wrapper });

    const answer = await act(() => result.current.mutateAsync("case-1"));

    // The saved case's trial route is called without a body.
    expect(calls).toEqual([{ method: "POST", path: "/eval-cases/case-1/trial", body: undefined }]);
    // The validated trial result is returned for the row.
    expect(answer).toEqual(trial);
  });

  it("a trial refreshes no view, because nothing is stored", async () => {
    stubApi({
      [`POST /agents/${AGENT}/eval-cases/trial`]: ok(caseResult({ case_id: null })),
      "POST /eval-cases/case-1/trial": ok(caseResult()),
    });
    const { qc, wrapper } = setup();
    const { touched } = seedCaseViews(qc);
    const runViews = seedFinishedRunViews(qc, AGENT);
    const content = renderHook(() => useTrialEvalCaseContent(AGENT), { wrapper });
    const saved = renderHook(() => useTrialSavedEvalCase(), { wrapper });

    await act(() => content.result.current.mutateAsync(caseInput()));
    await act(() => saved.result.current.mutateAsync("case-1"));

    // Runs, history, trends and comparisons do not change after a trial.
    for (const key of [...touched, ...runViews]) expect(stale(qc, key)).toBe(false);
  });

  it("fails when the trial result does not match the contract", async () => {
    stubApi({ "POST /eval-cases/case-1/trial": ok({ unexpected: true }) });
    const { wrapper } = setup();
    const { result } = renderHook(() => useTrialSavedEvalCase(), { wrapper });

    const error = await act(() => result.current.mutateAsync("case-1").catch((e: unknown) => e));

    // A response outside the contract is an error, not a result.
    expect(error).toBeInstanceOf(Error);
  });
});

// ---- Starting runs ----

/** Seeds the run views of two agents: history, agent dashboard, and the overview. */
function seedRunViews(qc: QueryClient) {
  const keys = {
    own: [evalKeys.runs(AGENT, 90), evalKeys.agentDashboard(AGENT, 7), evalKeys.overview(30)],
    other: [evalKeys.runs("agent-2", 30), evalKeys.agentDashboard("agent-2", 30)],
  };
  for (const key of [...keys.own, ...keys.other]) qc.setQueryData(key, { seeded: true });
  return keys;
}

describe("useStartEvalRun", () => {
  it("posts the trial count and returns the queued run (EP AC-23)", async () => {
    const queued = activeRun("queued", { id: "run-9", trials: 3 });
    const calls = stubApi({ [`POST /agents/${AGENT}/eval-runs`]: ok(queued, 202) });
    const { wrapper } = setup();
    const { result } = renderHook(() => useStartEvalRun(AGENT), { wrapper });

    const answer = await act(() => result.current.mutateAsync(3));

    // The chosen trial count is the body of the agent's run route.
    expect(calls).toEqual([
      { method: "POST", path: `/agents/${AGENT}/eval-runs`, body: { trials: 3 } },
    ]);
    // The validated queued run is returned.
    expect(answer).toEqual(queued);
  });

  it("marks the agent's history, dashboards and the overview stale, so they show and poll the run", async () => {
    stubApi({ [`POST /agents/${AGENT}/eval-runs`]: ok(activeRun("queued"), 202) });
    const { qc, wrapper } = setup();
    const keys = seedRunViews(qc);
    const { result } = renderHook(() => useStartEvalRun(AGENT), { wrapper });

    await act(() => result.current.mutateAsync(1));

    // The agent's run views are read again and pick up the queued run.
    await waitFor(() => {
      for (const key of keys.own) expect(stale(qc, key), JSON.stringify(key)).toBe(true);
    });
    // Another agent's run views are left alone.
    for (const key of keys.other) expect(stale(qc, key)).toBe(false);
  });

  it("on 409 run_active rejects and refreshes the agent's run views, so the page shows the active run (EP AC-29)", async () => {
    stubApi({ [`POST /agents/${AGENT}/eval-runs`]: fail(409, "run_active") });
    const { qc, wrapper } = setup();
    const keys = seedRunViews(qc);
    const { result } = renderHook(() => useStartEvalRun(AGENT), { wrapper });

    const error = await act(() => result.current.mutateAsync(1).catch((e: unknown) => e));

    // The caller learns that a run is already active.
    expect(error).toMatchObject({ status: 409, code: "run_active" });
    // The run views are read again, so the active run appears.
    await waitFor(() => {
      for (const key of keys.own) expect(stale(qc, key), JSON.stringify(key)).toBe(true);
    });
  });

  it.each([
    ["422 no_cases", fail(422, "no_cases")],
    ["429 rate limit", fail(429, "internal_error")],
  ])("on %s rejects and refreshes nothing", async (_n, answer) => {
    stubApi({ [`POST /agents/${AGENT}/eval-runs`]: answer });
    const { qc, wrapper } = setup();
    const keys = seedRunViews(qc);
    const { result } = renderHook(() => useStartEvalRun(AGENT), { wrapper });

    const error = await act(() => result.current.mutateAsync(1).catch((e: unknown) => e));

    // The caller gets the API status.
    expect(error).toMatchObject({ status: answer.status });
    // No run was queued, so no view is refreshed.
    for (const key of keys.own) expect(stale(qc, key)).toBe(false);
  });
});

describe("useRunAllEvals", () => {
  const response: EvalRunAllResponse = {
    started: [activeRun("queued", { id: "run-9" })],
    skipped: [{ agent_id: "agent-2", agent_name: "Style", reason: "no_cases" }],
  };

  it("posts the trial count and returns the started runs and skipped agents (EP AC-60)", async () => {
    const calls = stubApi({ "POST /eval-runs/all": ok(response, 202) });
    const { wrapper } = setup();
    const { result } = renderHook(() => useRunAllEvals(), { wrapper });

    const answer = await act(() => result.current.mutateAsync(2));

    // The chosen trial count is the body of the run-all route.
    expect(calls).toEqual([{ method: "POST", path: "/eval-runs/all", body: { trials: 2 } }]);
    // The started runs and the skipped agents with reasons are returned for the report.
    expect(answer).toEqual(response);
  });

  it("marks every agent's history and dashboard and the overview stale", async () => {
    stubApi({ "POST /eval-runs/all": ok(response, 202) });
    const { qc, wrapper } = setup();
    const keys = seedRunViews(qc);
    const { result } = renderHook(() => useRunAllEvals(), { wrapper });

    await act(() => result.current.mutateAsync(1));

    // Every agent's run views are read again and pick up the queued runs.
    await waitFor(() => {
      for (const key of [...keys.own, ...keys.other])
        expect(stale(qc, key), JSON.stringify(key)).toBe(true);
    });
  });
});

// ---- Promote (EP AC-53..AC-56) ----

function agent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: AGENT,
    name: "Security Reviewer",
    description: "Finds security issues.",
    provider: "openrouter",
    model: "openai/gpt-4.1-mini",
    system_prompt: "Review for security issues.",
    output_schema: null,
    enabled: true,
    version: 8,
    strategy: "auto",
    ci_fail_on: "critical",
    repo_intel: true,
    ...overrides,
  };
}

/** Seeds the keys outside the agents hooks that follow an agent's configuration and skill links. */
function seedAgentLinkedViews(qc: QueryClient) {
  const keys = [
    [...skillStatsKey, "catalog"],
    contextAttachmentKeys.agent(AGENT),
    projectContextKeys.list("repo-1"),
    evalKeys.comparison("run-1", "run-2"),
  ];
  for (const key of keys) qc.setQueryData(key, { seeded: true });
  return keys;
}

describe("usePromoteEvalRun", () => {
  const promoted = agent({ version: 9, system_prompt: "The run's prompt." });

  it("posts the run's promote route and puts the returned agent in the agent cache", async () => {
    const calls = stubApi({
      [`GET /agents/${AGENT}`]: ok(agent()),
      "POST /eval-runs/run-1/promote": ok(promoted),
    });
    const { wrapper } = setup();
    const current = renderHook(() => useAgent(AGENT), { wrapper });
    await waitFor(() => expect(current.result.current.data).toEqual(agent()));
    const { result } = renderHook(() => usePromoteEvalRun(), { wrapper });

    const answer = await act(() => result.current.mutateAsync("run-1"));

    // The run's promote route is called without a body.
    expect(calls.filter((c) => c.method === "POST")).toEqual([
      { method: "POST", path: "/eval-runs/run-1/promote", body: undefined },
    ]);
    // The promoted agent is returned and shown by the agent editor without a re-read.
    expect(answer).toEqual(promoted);
    await waitFor(() => expect(current.result.current.data).toEqual(promoted));
    expect(gets(calls, `/agents/${AGENT}`)).toBe(1);
  });

  it("re-reads the agent list and skill links, and marks skill stats, context and comparisons stale", async () => {
    const calls = stubApi({
      "GET /agents": ok([]),
      [`GET /agents/${AGENT}/skills`]: ok([]),
      "POST /eval-runs/run-1/promote": ok(promoted),
    });
    const { qc, wrapper } = setup();
    const keys = seedAgentLinkedViews(qc);
    const list = renderHook(() => useAgents(), { wrapper });
    const links = renderHook(() => useAgentSkills(AGENT), { wrapper });
    await waitFor(() => expect(list.result.current.data && links.result.current.data).toEqual([]));
    const { result } = renderHook(() => usePromoteEvalRun(), { wrapper });

    await act(() => result.current.mutateAsync("run-1"));

    // The agent list and the agent's skill links are read again: Promote replaced the links.
    await waitFor(() => expect(gets(calls, "/agents")).toBe(2));
    await waitFor(() => expect(gets(calls, `/agents/${AGENT}/skills`)).toBe(2));
    // Skill usage, the agent's inherited context, "Used by" counts and the Promote buttons follow.
    await waitFor(() => {
      for (const key of keys) expect(stale(qc, key), JSON.stringify(key)).toBe(true);
    });
  });

  it.each([
    ["already_current", fail(409, "already_current")],
    ["skill_missing", fail(409, "skill_missing", { missing_skills: ["OWASP", "Secrets"] })],
  ])(
    "on 409 %s rejects, keeps the agent, and refreshes the comparisons' Promote buttons",
    async (code, answer) => {
      stubApi({ "POST /eval-runs/run-1/promote": answer });
      const { qc, wrapper } = setup();
      qc.setQueryData(["agent", AGENT], agent());
      const comparisonKey = evalKeys.comparison("run-1", "run-2");
      qc.setQueryData(comparisonKey, { seeded: true });
      const { result } = renderHook(() => usePromoteEvalRun(), { wrapper });

      const error = await act(() => result.current.mutateAsync("run-1").catch((e: unknown) => e));

      // The confirmation gets the code and, for missing skills, their names (EP AC-56).
      expect(error).toMatchObject({
        status: 409,
        code,
        details: (answer.body as { error: { details: unknown } }).error.details,
      });
      // Nothing changed on the agent.
      expect(qc.getQueryData(["agent", AGENT])).toEqual(agent());
      // The comparison is read again so its Promote buttons show the current state.
      await waitFor(() => expect(stale(qc, comparisonKey)).toBe(true));
    },
  );

  it("on 429 rejects and refreshes nothing", async () => {
    stubApi({ "POST /eval-runs/run-1/promote": fail(429, "internal_error") });
    const { qc, wrapper } = setup();
    const keys = seedAgentLinkedViews(qc);
    const { result } = renderHook(() => usePromoteEvalRun(), { wrapper });

    const error = await act(() => result.current.mutateAsync("run-1").catch((e: unknown) => e));

    // The caller gets the rate-limit status.
    expect(error).toMatchObject({ status: 429 });
    // Nothing was promoted, so no view is refreshed.
    for (const key of keys) expect(stale(qc, key)).toBe(false);
  });
});

// ---- Failure codes ----

describe("evalFailureCode", () => {
  it.each([
    [409, "name_taken", "name_taken"],
    [422, "validation_error", "validation_error"],
    [409, "finding_undecided", "finding_undecided"],
    [409, "agent_missing", "agent_missing"],
    [409, "run_active", "run_active"],
    [422, "no_cases", "no_cases"],
    [409, "already_current", "already_current"],
    [409, "skill_missing", "skill_missing"],
    [422, "different_agents", "different_agents"],
    [404, "not_found", "not_found"],
    [404, undefined, "not_found"],
    [429, "internal_error", "rate_limited"],
    [429, "run_active", "rate_limited"],
    [500, "internal_error", "unknown"],
    [409, "something_new", "unknown"],
    [0, "network_error", "unknown"],
  ])("maps HTTP %i with code %s to %s", (status, code, expected) => {
    // The status decides 429 and 404; otherwise a known eval code names the failure.
    expect(evalFailureCode(new ApiError("x", status, code))).toBe(expected);
  });

  it.each([
    ["a plain Error", new Error("boom")],
    ["a contract mismatch", new TypeError("parse")],
    ["a non-error value", "oops"],
  ])("maps %s to unknown", (_n, error) => {
    // Anything that is not an API error has no code to show.
    expect(evalFailureCode(error)).toBe("unknown");
  });

  it("names a failed draft read, so the editor can show why no draft exists (EP AC-1, AC-7)", async () => {
    stubApi({ "GET /findings/finding-1/eval-case-draft": fail(409, "finding_undecided") });
    const { wrapper } = setup();
    const { result } = renderHook(() => useEvalCaseDraft("finding-1"), { wrapper });

    // The draft read fails with the reason code of the 409.
    await waitFor(() => expect(evalFailureCode(result.current.error)).toBe("finding_undecided"));
  });
});

// ---- Mutations do not wait for the re-reads they start (client INSIGHTS 2026-12-08) ----

describe("a mutation resolves while the views it refreshes are still re-reading", () => {
  const casesRoute = `/agents/${AGENT}/eval-cases`;
  const runsRoute = `/agents/${AGENT}/eval-runs?days=30`;
  it.each([
    [
      "useCreateEvalCase",
      casesRoute,
      { [`POST ${casesRoute}`]: ok(evalCase(), 201) },
      (wrapper: Wrapper) => renderHook(() => useCreateEvalCase(AGENT), { wrapper }),
      (m: { mutateAsync: (i: EvalCaseInput) => Promise<unknown> }) => m.mutateAsync(caseInput()),
    ],
    [
      "useUpdateEvalCase",
      casesRoute,
      { "PUT /eval-cases/case-1": ok(evalCase()) },
      (wrapper: Wrapper) => renderHook(() => useUpdateEvalCase(), { wrapper }),
      (m: { mutateAsync: (i: { id: string; input: EvalCaseInput }) => Promise<unknown> }) =>
        m.mutateAsync({ id: "case-1", input: caseInput() }),
    ],
    [
      "useDeleteEvalCase",
      casesRoute,
      { "DELETE /eval-cases/case-1": ok({ ok: true }) },
      (wrapper: Wrapper) => renderHook(() => useDeleteEvalCase(AGENT), { wrapper }),
      (m: { mutateAsync: (i: string) => Promise<unknown> }) => m.mutateAsync("case-1"),
    ],
    [
      "useStartEvalRun",
      runsRoute,
      { [`POST /agents/${AGENT}/eval-runs`]: ok(activeRun("queued"), 202) },
      (wrapper: Wrapper) => renderHook(() => useStartEvalRun(AGENT), { wrapper }),
      (m: { mutateAsync: (i: number) => Promise<unknown> }) => m.mutateAsync(1),
    ],
    [
      "useRunAllEvals",
      runsRoute,
      { "POST /eval-runs/all": ok({ started: [], skipped: [] }, 202) },
      (wrapper: Wrapper) => renderHook(() => useRunAllEvals(), { wrapper }),
      (m: { mutateAsync: (i: number) => Promise<unknown> }) => m.mutateAsync(1),
    ],
  ] as const)("%s", async (_name, viewRoute, routes, mount, call) => {
    // The view answers its first read, then every re-read stays pending.
    const calls = stubApi({ [`GET ${viewRoute}`]: [ok([]), "hold"], ...routes });
    const { wrapper } = setup();
    const view = renderHook(
      () => (viewRoute === casesRoute ? useEvalCases(AGENT) : useEvalRuns(AGENT)),
      { wrapper },
    );
    await waitFor(() => expect(view.result.current.data).toEqual([]));
    const { result } = mount(wrapper);

    let settled = false;
    act(() => {
      void (call as (m: unknown) => Promise<unknown>)(result.current).then(() => {
        settled = true;
      });
    });

    // The view's re-read has started, and the mutation has answered anyway.
    await waitFor(() => expect(gets(calls, viewRoute)).toBe(2));
    await waitFor(() => expect(settled).toBe(true));
  });

  it("usePromoteEvalRun", async () => {
    const calls = stubApi({
      "GET /agents": [ok([]), "hold"],
      "POST /eval-runs/run-1/promote": ok(agent()),
    });
    const { wrapper } = setup();
    const view = renderHook(() => useAgents(), { wrapper });
    await waitFor(() => expect(view.result.current.data).toEqual([]));
    const { result } = renderHook(() => usePromoteEvalRun(), { wrapper });

    let settled = false;
    act(() => {
      void result.current.mutateAsync("run-1").then(() => {
        settled = true;
      });
    });

    // The agent list's re-read has started, and Promote has answered anyway.
    await waitFor(() => expect(gets(calls, "/agents")).toBe(2));
    await waitFor(() => expect(settled).toBe(true));
  });
});
