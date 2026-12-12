import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useTrackedRuns } from "./useTrackedRuns";

const data = vi.hoisted(() => ({ runs: [] as { run_id: string; status: string }[] }));
vi.mock("@/lib/hooks/reviews", () => ({ usePrRuns: () => ({ data: data.runs }) }));

describe("review completion tracking", () => {
  it("observes a running server run after remount and refreshes only when it completes", async () => {
    const done = vi.fn();
    const active = [{ run_id: "one", agent_id: null, agent_name: null, ran_at: null }];
    data.runs = [{ run_id: "one", status: "running" }];
    const first = renderHook(() => useTrackedRuns("pr", active, done));
    first.unmount();
    const view = renderHook(() => useTrackedRuns("pr", active, done));
    expect(done).not.toHaveBeenCalled();
    await act(async () => {
      data.runs = [{ run_id: "one", status: "done" }];
      view.rerender();
    });
    await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
    view.rerender();
    expect(done).toHaveBeenCalledTimes(1);
  });
});
