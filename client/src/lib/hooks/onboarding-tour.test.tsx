import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OnboardingGenerateAccepted, OnboardingTourState } from "@devdigest/shared";
import { onboardingTourKey, useGenerateOnboardingTour, useOnboardingTour } from "./onboarding-tour";

const REPO = "repo-1";

function state(overrides: Partial<OnboardingTourState> = {}): OnboardingTourState {
  return {
    availability: { can_generate: true, reason: null },
    generation: { status: "idle", error: null },
    out_of_date: false,
    tour: null,
    ...overrides,
  };
}

const RUNNING = { status: "running", error: null } as const;

/** Stubs the API boundary: each GET returns the next queued state (the last one repeats). */
function stubApi(
  gets: OnboardingTourState[],
  { holdRefetch = false }: { holdRefetch?: boolean } = {},
  accepted: OnboardingGenerateAccepted = { generation: RUNNING },
) {
  const calls: { method: string; path: string }[] = [];
  let i = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      const method = init?.method ?? "GET";
      calls.push({ method, path: url.pathname });
      if (method === "POST") return Response.json(accepted, { status: 202 });
      // `holdRefetch` keeps every GET after the first pending, so the cache shows what the POST wrote.
      if (holdRefetch && i > 0) return new Promise<Response>(() => {});
      return Response.json(gets[Math.min(i++, gets.length - 1)]);
    }),
  );
  return calls;
}

function setup() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return { qc, wrapper };
}

const gets = (calls: { method: string }[]) => calls.filter((c) => c.method === "GET").length;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useOnboardingTour", () => {
  it("reads the tour state of the repository", async () => {
    const calls = stubApi([state({ out_of_date: true })]);
    const { wrapper } = setup();
    const { result } = renderHook(() => useOnboardingTour(REPO), { wrapper });

    await waitFor(() => expect(result.current.data?.out_of_date).toBe(true));
    expect(calls[0]).toEqual({ method: "GET", path: `/repos/${REPO}/onboarding-tour` });
  });

  it("polls every 1.5 s while a generation runs and stops once it is no longer running (AC-13)", async () => {
    const calls = stubApi([
      state({ generation: RUNNING }),
      state({ generation: RUNNING }),
      state({ generation: { status: "idle", error: null } }),
    ]);
    const { wrapper } = setup();
    const { result } = renderHook(() => useOnboardingTour(REPO), { wrapper });

    await waitFor(() => expect(result.current.data?.generation.status).toBe("running"));
    expect(gets(calls)).toBe(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    await waitFor(() => expect(gets(calls)).toBe(2));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    await waitFor(() => expect(result.current.data?.generation.status).toBe("idle"));
    expect(gets(calls)).toBe(3);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(gets(calls)).toBe(3);
  });

  it("does not poll while idle or failed", async () => {
    const calls = stubApi([
      state({ generation: { status: "failed", error: { code: "timeout", message: "x" } } }),
    ]);
    const { wrapper } = setup();
    const { result } = renderHook(() => useOnboardingTour(REPO), { wrapper });

    await waitFor(() => expect(result.current.data?.generation.status).toBe("failed"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(gets(calls)).toBe(1);
  });
});

describe("useGenerateOnboardingTour", () => {
  it("posts to generate and shows the running generation in the cached state before the refetch resolves (AC-13)", async () => {
    // The refetch after the POST never resolves here: the cache must already say running from the 202 body.
    const calls = stubApi([state()], { holdRefetch: true });
    const { qc, wrapper } = setup();
    const tour = renderHook(() => useOnboardingTour(REPO), { wrapper });
    await waitFor(() => expect(tour.result.current.data).toBeDefined());
    const generate = renderHook(() => useGenerateOnboardingTour(REPO), { wrapper });

    await act(() => generate.result.current.mutateAsync());

    expect(calls.filter((c) => c.method === "POST")).toEqual([
      { method: "POST", path: `/repos/${REPO}/onboarding-tour/generate` },
    ]);
    expect(qc.getQueryData<OnboardingTourState>(onboardingTourKey(REPO))?.generation).toEqual(
      RUNNING,
    );
  });

  it("refetches the tour state after the 202", async () => {
    const calls = stubApi([state(), state({ generation: RUNNING })]);
    const { wrapper } = setup();
    const tour = renderHook(() => useOnboardingTour(REPO), { wrapper });
    await waitFor(() => expect(tour.result.current.data).toBeDefined());
    const generate = renderHook(() => useGenerateOnboardingTour(REPO), { wrapper });

    await act(() => generate.result.current.mutateAsync());

    await waitFor(() => expect(gets(calls)).toBe(2));
  });
});
