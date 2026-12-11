import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useDeleteAgent, useSaveAgentSkills } from "./agents";
import { projectContextKeys } from "./project-context";

/**
 * "Used by N agents" on the Project Context page counts agents through their
 * enabled skill links, so changing an agent's links or deleting an agent must
 * mark every repository's document list stale.
 */

const listKey = projectContextKeys.list("repo-1");

function setup() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  qc.setQueryData(listKey, { status: "ready", documents: [] });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return { qc, wrapper };
}

function stubFetch(body: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    ),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("agent mutations refresh the project context lists", () => {
  it("saving an agent's skill links invalidates the document lists", async () => {
    stubFetch([]);
    const { qc, wrapper } = setup();
    const { result } = renderHook(() => useSaveAgentSkills("agent-1"), { wrapper });

    await act(() => result.current.mutateAsync([{ skill_id: "skill-1", enabled: false }]));

    await waitFor(() => expect(qc.getQueryState(listKey)?.isInvalidated).toBe(true));
  });

  it("deleting an agent invalidates the document lists", async () => {
    stubFetch({ ok: true });
    const { qc, wrapper } = setup();
    const { result } = renderHook(() => useDeleteAgent(), { wrapper });

    await act(() => result.current.mutateAsync("agent-1"));

    await waitFor(() => expect(qc.getQueryState(listKey)?.isInvalidated).toBe(true));
  });
});
