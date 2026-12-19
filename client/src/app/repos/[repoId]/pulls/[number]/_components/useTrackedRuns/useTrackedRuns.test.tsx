import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActiveRun } from "@/lib/hooks/reviews";
import { useTrackedRuns } from "./useTrackedRuns";

/** Stubs the API boundary: each GET of the run history answers the current `runs`. */
function stubRuns(runs: () => { run_id: string; status: string }[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(runs())),
  );
}

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return { wrapper };
}

/** Lets the run history poll (every 2 s while a run is tracked) pick up a changed answer. */
async function poll() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("review completion tracking", () => {
  it("observes a running server run after remount and refreshes only when it completes", async () => {
    const done = vi.fn();
    const active: ActiveRun[] = [{ run_id: "one", agent_id: null, agent_name: null, ran_at: null }];
    let status = "running";
    stubRuns(() => [{ run_id: "one", status }]);
    const { wrapper } = setup();
    const first = renderHook(() => useTrackedRuns("pr", active, done), { wrapper });
    await waitFor(() => expect(first.result.current.runs?.[0]?.status).toBe("running"));
    first.unmount();
    const view = renderHook(() => useTrackedRuns("pr", active, done), { wrapper });
    // A run that is still running does not refresh the saved findings.
    expect(done).not.toHaveBeenCalled();

    status = "done";
    await poll();
    // The remounted page sees the run finish and refreshes once.
    await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
    await poll();
    view.rerender();
    // A finished run is not reported again on later reads.
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("tracks a queued run seen in the history and refreshes once it is done", async () => {
    const done = vi.fn();
    let status = "queued";
    stubRuns(() => [{ run_id: "waiting", status }]);
    const { wrapper } = setup();
    const view = renderHook(() => useTrackedRuns("pr", [], done), { wrapper });
    await waitFor(() => expect(view.result.current.runs?.[0]?.status).toBe("queued"));

    // The run starts and ends between two reads, so the page never sees it `running`.
    status = "done";
    await poll();
    await waitFor(() => expect(view.result.current.runs?.[0]?.status).toBe("done"));
    // A run that waited for a slot is followed to its end like a running one.
    await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
  });
});
