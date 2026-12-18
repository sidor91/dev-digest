import type { ReactNode } from "react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MultiRunRead } from "@devdigest/shared";
import { createAppQueryClient } from "../providers";
import { notify } from "../toast";
import {
  MULTI_RUN_POLL_MS,
  latestMultiRunKey,
  multiRunKey,
  useCancelRuns,
  useClusterAction,
  useLatestMultiRun,
  useMultiRun,
  useStartMultiRun,
  type ClusterActionResult,
} from "./multi-run";

const MULTI = "mr-1";
const PR = "pr-1";

function read(overrides: Partial<MultiRunRead> = {}): MultiRunRead {
  return {
    id: MULTI,
    pr_id: PR,
    pr_number: 42,
    pr_title: "Add a rate limiter",
    ran_at: "2026-12-18T10:00:00.000Z",
    in_progress: true,
    agent_count: 1,
    totals: {
      wall_time_ms: null,
      tokens_in: 0,
      tokens_out: 0,
      cost_usd: null,
      cost_partial: false,
    },
    columns: [],
    clusters: [],
    ...overrides,
  };
}

type Answer = { status: number; body: unknown };
type Call = { method: string; path: string; body: unknown };

/** Stubs the API boundary: `answer` decides the reply to each request by method and path. */
function stubApi(answer: (method: string, path: string) => Answer) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const path = new URL(input).pathname;
      calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const { status, body } = answer(method, path);
      return Response.json(body, { status });
    }),
  );
  return calls;
}

const ok = (body: unknown): Answer => ({ status: 200, body });
const fail = (status: number, code: string): Answer => ({
  status,
  body: { error: { code, message: code } },
});
const gets = (calls: Call[], path: string) =>
  calls.filter((c) => c.method === "GET" && c.path === path).length;
const posts = (calls: Call[]) => calls.filter((c) => c.method === "POST").map((c) => c.path);

/** The studio's own query client, so its global error toasts run as in the app. */
function setup() {
  const qc: QueryClient = createAppQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return { qc, wrapper };
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("useMultiRun", () => {
  it("re-reads the multi-run every 2 seconds while it is in progress and stops once it is not", async () => {
    const path = `/multi-agent-runs/${MULTI}`;
    let inProgress = true;
    const calls = stubApi(() => ok(read({ in_progress: inProgress })));
    const { wrapper } = setup();
    const { result } = renderHook(() => useMultiRun(MULTI), { wrapper });
    await waitFor(() => expect(result.current.data?.in_progress).toBe(true));

    await advance(MULTI_RUN_POLL_MS);
    // An in-progress multi-run is read again after one poll interval.
    expect(gets(calls, path)).toBe(2);

    inProgress = false;
    await advance(MULTI_RUN_POLL_MS);
    await waitFor(() => expect(result.current.data?.in_progress).toBe(false));
    await advance(MULTI_RUN_POLL_MS * 3);
    // Once the read reports the multi-run finished, no further read is sent.
    expect(gets(calls, path)).toBe(3);
  });
});

describe("useLatestMultiRun", () => {
  it("returns the id of the newest multi-run of the pull request", async () => {
    stubApi(() => ok({ id: MULTI }));
    const { wrapper } = setup();
    const { result } = renderHook(() => useLatestMultiRun(PR), { wrapper });
    // The latest multi-run's id is the hook's data.
    await waitFor(() => expect(result.current.data).toEqual({ id: MULTI }));
  });

  it("returns null without an error toast when the pull request has no multi-run (404)", async () => {
    const toast = vi.spyOn(notify, "error");
    const calls = stubApi(() => fail(404, "not_found"));
    const { wrapper } = setup();
    const { result } = renderHook(() => useLatestMultiRun(PR), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    // A pull request without multi-runs reads as "no latest multi-run", not as an error.
    expect(result.current.data).toBeNull();
    // The 404 is asked once and shows no toast.
    expect(gets(calls, `/pulls/${PR}/multi-agent-runs/latest`)).toBe(1);
    expect(toast).not.toHaveBeenCalled();
  });
});

describe("useStartMultiRun", () => {
  it("sends the agent ids in the given order and refreshes the pull request's latest multi-run", async () => {
    const launched = { id: MULTI, pr_id: PR, runs: [] };
    const calls = stubApi((method) => (method === "POST" ? ok(launched) : ok({ id: MULTI })));
    const { qc, wrapper } = setup();
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    const { result } = renderHook(() => useStartMultiRun(), { wrapper });

    let answer: unknown;
    await act(async () => {
      answer = await result.current.mutateAsync({ prId: PR, agentIds: ["b", "a"] });
    });
    // The launch request names the pull request and lists the agents in the picked order.
    expect(calls).toEqual([
      { method: "POST", path: `/pulls/${PR}/multi-agent-run`, body: { agent_ids: ["b", "a"] } },
    ]);
    // The caller receives the launch response to open the results page.
    expect(answer).toEqual(launched);
    // The pull request's latest multi-run and run history are read again.
    expect(invalidate).toHaveBeenCalledWith({ queryKey: latestMultiRunKey(PR) });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["pr-runs", PR] });
  });
});

describe("useCancelRuns", () => {
  it("sends one cancel request per queued or running agent run and none for ended runs", async () => {
    const calls = stubApi(() => ok({ ok: true }));
    const { qc, wrapper } = setup();
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    const { result } = renderHook(() => useCancelRuns(MULTI), { wrapper });

    await act(async () => {
      await result.current.mutateAsync([
        { run_id: "r-queued", status: "queued" },
        { run_id: "r-running", status: "running" },
        { run_id: "r-done", status: "done" },
        { run_id: "r-failed", status: "failed" },
        { run_id: "r-cancelled", status: "cancelled" },
      ]);
    });
    // Only the active agent runs are cancelled, each once.
    expect(posts(calls).sort()).toEqual(["/runs/r-queued/cancel", "/runs/r-running/cancel"]);
    // The multi-run is read again to show the new statuses.
    expect(invalidate).toHaveBeenCalledWith({ queryKey: multiRunKey(MULTI) });
  });
});

describe("useClusterAction", () => {
  it("applies the action to every original, reports each result, and re-reads after a partial failure", async () => {
    const calls = stubApi((method, path) =>
      path === "/findings/f-2/accept" ? fail(500, "internal_error") : ok({ finding: {} }),
    );
    const { qc, wrapper } = setup();
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    const { result } = renderHook(() => useClusterAction(MULTI, PR), { wrapper });

    let results: ClusterActionResult[] = [];
    await act(async () => {
      results = await result.current.mutateAsync({
        findingIds: ["f-1", "f-2", "f-3"],
        action: "accept",
      });
    });
    // One accept request is sent per original finding of the cluster.
    expect(posts(calls).sort()).toEqual([
      "/findings/f-1/accept",
      "/findings/f-2/accept",
      "/findings/f-3/accept",
    ]);
    // The action resolves with the outcome of each original, naming the failed one.
    expect(results).toEqual([
      { findingId: "f-1", ok: true },
      { findingId: "f-2", ok: false, error: "internal_error" },
      { findingId: "f-3", ok: true },
    ]);
    // The multi-run and the pull request's reviews are read again for the actual statuses.
    expect(invalidate).toHaveBeenCalledWith({ queryKey: multiRunKey(MULTI) });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["reviews", PR] });
  });
});
