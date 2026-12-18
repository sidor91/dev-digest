import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isActiveRunStatus, usePrRuns } from "./reviews";

const PR = "pr-1";
const RUNS_PATH = `/pulls/${PR}/runs`;

/** Stubs the API boundary: every GET of the run history answers the runs with `status`. */
function stubRuns(status: () => string) {
  const paths: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      paths.push(new URL(input).pathname);
      return Response.json([{ run_id: "run-1", status: status() }]);
    }),
  );
  return paths;
}

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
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
});

describe("isActiveRunStatus", () => {
  it.each([
    ["queued", true],
    ["running", true],
    ["done", false],
    ["failed", false],
    ["cancelled", false],
    [null, false],
    [undefined, false],
  ])("status %s is active: %s", (status, active) => {
    // Only a run waiting for a slot or under review has not ended.
    expect(isActiveRunStatus(status)).toBe(active);
  });
});

describe("usePrRuns", () => {
  it("re-reads the run history while a run is queued and stops once it ended", async () => {
    let status = "queued";
    const paths = stubRuns(() => status);
    const { result } = renderHook(() => usePrRuns(PR), { wrapper });
    await waitFor(() => expect(result.current.data?.[0]?.status).toBe("queued"));

    await advance(2000);
    // A queued run keeps the history polling, like a running one.
    expect(paths.filter((p) => p === RUNS_PATH)).toHaveLength(2);

    status = "done";
    await advance(2000);
    await waitFor(() => expect(result.current.data?.[0]?.status).toBe("done"));
    await advance(6000);
    // Once no run is queued or running, the history is not read again.
    expect(paths.filter((p) => p === RUNS_PATH)).toHaveLength(3);
  });
});
