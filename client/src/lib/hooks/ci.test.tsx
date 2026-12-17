import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider, useIsMutating } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi, afterEach } from "vitest";
import type { AgentCiOverview } from "@devdigest/shared";
import { apiDownload, ApiError } from "../api";
import {
  ciCollectKey,
  useAgentCi,
  useCiRuns,
  useCollectAgentCi,
  useCollectCiRuns,
  useCiPreview,
  useCiExport,
  useDownloadCiZip,
} from "./ci";

type Call = { method: string; path: string; body: unknown; headers: Record<string, string> };

/** Stubs the API boundary: records every request and answers with `answer`. */
function stubFetch(answer: (request: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const call: Call = {
        method: init?.method ?? "GET",
        path: new URL(input).pathname,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body,
        headers: (init?.headers ?? {}) as Record<string, string>,
      };
      calls.push(call);
      return answer(call);
    }),
  );
  return calls;
}

/** Minimal EventSource: records the streams a hook opens and lets a test push server events. */
class FakeEventSource {
  static instances: FakeEventSource[] = [];
  url: string;
  closed = false;
  onerror: (() => void) | null = null;
  private listeners = new Map<string, ((event: MessageEvent) => void)[]>();
  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }
  addEventListener(kind: string, listener: (event: MessageEvent) => void) {
    this.listeners.set(kind, [...(this.listeners.get(kind) ?? []), listener]);
  }
  close() {
    this.closed = true;
  }
  emit(kind: string, payload: unknown) {
    const data = typeof payload === "string" ? payload : JSON.stringify(payload);
    for (const listener of this.listeners.get(kind) ?? []) listener({ data } as MessageEvent);
  }
}

const logEvent = (seq: number, kind: "info" | "result" | "error", msg: string) => ({
  runId: "op",
  seq,
  kind,
  msg,
  t: "00.01",
});

function setup() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return { qc, wrapper };
}

const json = (body: unknown, status = 200) => Response.json(body, { status });

function overview(overrides: Partial<AgentCiOverview> = {}): AgentCiOverview {
  return {
    eligible: true,
    reason: null,
    ci_fail_on: "critical",
    installations: [],
    runs: [],
    ...overrides,
  };
}

afterEach(() => {
  FakeEventSource.instances = [];
  vi.unstubAllGlobals();
});

describe("apiDownload", () => {
  it("posts the JSON body and resolves with the response bytes as a Blob", async () => {
    const calls = stubFetch(
      () =>
        new Response(new Uint8Array([80, 75, 3, 4]), {
          status: 200,
          headers: { "content-type": "application/zip" },
        }),
    );

    const blob = await apiDownload("/agents/a-1/ci/export", { action: "files" });

    expect(calls).toEqual([
      {
        method: "POST",
        path: "/agents/a-1/ci/export",
        body: { action: "files" },
        headers: { "content-type": "application/json" },
      },
    ]);
    // Not `instanceof Blob`: jsdom's global Blob is another realm than the one `Response` returns.
    expect(Object.prototype.toString.call(blob)).toBe("[object Blob]");
    expect(blob.type).toBe("application/zip");
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(new Uint8Array([80, 75, 3, 4]));
  });

  it("throws an ApiError that keeps the status, code and details of a refused export", async () => {
    const violations = [{ rule: "pinned_actions", message: "uses a mutable tag" }];
    stubFetch(() =>
      Response.json(
        { error: { code: "workflow_rules", message: "Fix the workflow", details: violations } },
        { status: 422 },
      ),
    );

    const error = await apiDownload("/agents/a-1/ci/export", { action: "files" }).catch((e) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 422,
      code: "workflow_rules",
      message: "Fix the workflow",
      details: violations,
    });
  });

  it("throws a network_error ApiError when the engine is unreachable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Promise.reject(new TypeError("fetch failed"))),
    );

    const error = await apiDownload("/agents/a-1/ci/export", { action: "files" }).catch((e) => e);

    expect(error).toMatchObject({ name: "ApiError", status: 0, code: "network_error" });
  });
});

describe("useAgentCi", () => {
  it("reads the agent's CI overview from GET /agents/:id/ci", async () => {
    const data = overview({ eligible: false, reason: "provider_not_openrouter" });
    const calls = stubFetch(() => json(data));
    const { wrapper } = setup();

    const { result } = renderHook(() => useAgentCi("a-1"), { wrapper });

    await waitFor(() => expect(result.current.data).toEqual(data));
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /agents/a-1/ci"]);
  });
});

describe("useCiRuns", () => {
  it("reads every CI run, newest first, from GET /ci/runs", async () => {
    const runs = [
      { id: "r-2", verdict: "blocked" },
      { id: "r-1", verdict: "passed" },
    ];
    const calls = stubFetch(() => json(runs));
    const { wrapper } = setup();

    const { result } = renderHook(() => useCiRuns(), { wrapper });

    await waitFor(() => expect(result.current.data).toEqual(runs));
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /ci/runs"]);
  });
});

describe("useCollectAgentCi", () => {
  it("posts to /agents/:id/ci/collect and refreshes the agent's overview and the runs list", async () => {
    const result = { collected: 2, errors: [{ repo: "acme/api", reason: "403" }] };
    const calls = stubFetch((req) =>
      req.method === "POST" ? json(result) : json(req.path === "/ci/runs" ? [] : overview()),
    );
    const { wrapper } = setup();
    const { result: hooks } = renderHook(
      () => ({ collect: useCollectAgentCi("a-1"), overview: useAgentCi("a-1"), runs: useCiRuns() }),
      { wrapper },
    );
    await waitFor(() => expect(hooks.current.overview.data).toBeDefined());
    await waitFor(() => expect(hooks.current.runs.data).toBeDefined());
    calls.length = 0;

    let collected: unknown;
    await act(async () => {
      collected = await hooks.current.collect.mutateAsync();
    });

    expect(collected).toEqual(result);
    await waitFor(() =>
      expect(calls.map((c) => `${c.method} ${c.path}`).sort()).toEqual([
        "GET /agents/a-1/ci",
        "GET /ci/runs",
        "POST /agents/a-1/ci/collect",
      ]),
    );
    expect(calls.find((c) => c.method === "POST")?.body).toBeUndefined();
  });

  it("is visible to another component through useIsMutating while the request waits", async () => {
    stubFetch(() => new Promise<Response>(() => {}));
    const { wrapper } = setup();
    const { result } = renderHook(
      () => ({
        collect: useCollectAgentCi("a-1"),
        seenElsewhere: useIsMutating({ mutationKey: ciCollectKey("a-1"), exact: true }),
        otherAgent: useIsMutating({ mutationKey: ciCollectKey("a-2"), exact: true }),
      }),
      { wrapper },
    );
    expect(result.current.seenElsewhere).toBe(0);

    act(() => {
      result.current.collect.mutate();
    });

    await waitFor(() => expect(result.current.seenElsewhere).toBe(1));
    expect(result.current.otherAgent).toBe(0);
  });
});

describe("useCollectCiRuns", () => {
  it("posts to /ci/runs/collect and re-reads the runs list without waiting for it", async () => {
    const result = { collected: 3, errors: [] };
    let holdListRead = false;
    const calls = stubFetch((req) => {
      if (req.method === "POST") return json(result);
      // The list read after the collect never settles: the mutation must not wait for it.
      return holdListRead ? new Promise<Response>(() => {}) : json([]);
    });
    const { wrapper } = setup();
    const { result: hooks } = renderHook(
      () => ({ collect: useCollectCiRuns(), runs: useCiRuns() }),
      { wrapper },
    );
    await waitFor(() => expect(hooks.current.runs.data).toEqual([]));
    calls.length = 0;
    holdListRead = true;

    let collected: unknown;
    await act(async () => {
      collected = await hooks.current.collect.mutateAsync();
    });

    expect(collected).toEqual(result);
    await waitFor(() =>
      expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
        "POST /ci/runs/collect",
        "GET /ci/runs",
      ]),
    );
    expect(calls[0]?.body).toBeUndefined();
  });

  it("is visible to another component through useIsMutating while the request waits", async () => {
    stubFetch(() => new Promise<Response>(() => {}));
    const { wrapper } = setup();
    const { result } = renderHook(
      () => ({
        collect: useCollectCiRuns(),
        seenElsewhere: useIsMutating({ mutationKey: ciCollectKey("all"), exact: true }),
        agentCollecting: useIsMutating({ mutationKey: ciCollectKey("a-1"), exact: true }),
      }),
      { wrapper },
    );

    act(() => {
      result.current.collect.mutate();
    });

    await waitFor(() => expect(result.current.seenElsewhere).toBe(1));
    expect(result.current.agentCollecting).toBe(0);
  });

  it("re-reads the agents' CI overviews, whose last runs changed", async () => {
    const calls = stubFetch((req) =>
      req.method === "POST" ? json({ collected: 1, errors: [] }) : json(overview()),
    );
    const { wrapper } = setup();
    const { result } = renderHook(
      () => ({ collect: useCollectCiRuns(), overview: useAgentCi("a-1") }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.overview.data).toBeDefined());
    calls.length = 0;

    await act(async () => {
      await result.current.collect.mutateAsync();
    });

    await waitFor(() => expect(calls.map((c) => c.path)).toContain("/agents/a-1/ci"));
  });
});

describe("useCiPreview", () => {
  it("posts the choices to /agents/:id/ci/preview and resolves with the preview", async () => {
    const preview = {
      files: [
        { path: ".github/workflows/devdigest-review.yml", content: "name: DevDigest Review\n" },
      ],
      runner: { path: ".devdigest/runner/", file_count: 3, total_bytes: 1200, available: true },
      check_name: "DevDigest Review",
      replaces: null,
    };
    const calls = stubFetch(() => json(preview));
    const { wrapper } = setup();
    const { result } = renderHook(() => useCiPreview("a-1"), { wrapper });
    const choices = {
      repo_id: "repo-1",
      triggers: ["opened" as const],
      post_as: "pr_comment" as const,
    };

    let previewed: unknown;
    await act(async () => {
      previewed = await result.current.mutateAsync(choices);
    });

    expect(previewed).toEqual(preview);
    expect(calls).toMatchObject([
      { method: "POST", path: "/agents/a-1/ci/preview", body: choices },
    ]);
  });

  it("keeps the status and code of a refusal such as agent_not_eligible", async () => {
    stubFetch(() =>
      json({ error: { code: "agent_not_eligible", message: "OpenRouter only" } }, 422),
    );
    const { wrapper } = setup();
    const { result } = renderHook(() => useCiPreview("a-1"), { wrapper });

    await act(async () => {
      await result.current
        .mutateAsync({ repo_id: "repo-1", triggers: ["opened"], post_as: "none" })
        .catch(() => undefined);
    });

    await waitFor(() =>
      expect(result.current.error).toMatchObject({ status: 422, code: "agent_not_eligible" }),
    );
  });
});

describe("useCiExport", () => {
  const input = {
    repo_id: "repo-1",
    target: "gha" as const,
    post_as: "github_review" as const,
    triggers: ["opened" as const, "synchronize" as const],
    workflow: "name: DevDigest Review\n",
    confirm_replace: false,
  };
  const exported = {
    installation: { id: "i-1" },
    files: [],
    pr_url: "https://github.com/acme/api/pull/7",
  };

  it("opens the progress stream for an operation id before it posts the same id with action open_pr", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const streamsAtPost: string[] = [];
    const calls = stubFetch(() => {
      streamsAtPost.push(...FakeEventSource.instances.map((s) => s.url));
      return json(exported);
    });
    const { wrapper } = setup();
    const { result } = renderHook(() => useCiExport("a-1"), { wrapper });

    let response: unknown;
    await act(async () => {
      response = await result.current.mutateAsync(input);
    });

    const body = calls[0]?.body as { operation_id: string };
    expect(response).toEqual(exported);
    expect(calls).toMatchObject([
      { method: "POST", path: "/agents/a-1/ci/export", body: { ...input, action: "open_pr" } },
    ]);
    expect(body.operation_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(streamsAtPost).toEqual([
      `http://localhost:3001/agents/a-1/ci/export/events/${body.operation_id}`,
    ]);
  });

  it("collects the progress events of the stream into events, in order", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    let finish: (response: Response) => void = () => {};
    stubFetch(() => new Promise<Response>((resolve) => (finish = resolve)));
    const { wrapper } = setup();
    const { result } = renderHook(() => useCiExport("a-1"), { wrapper });
    expect(result.current.events).toEqual([]);

    act(() => {
      result.current.mutate(input);
    });
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const stream = FakeEventSource.instances[0]!;
    act(() => {
      stream.emit("info", logEvent(1, "info", "Creating branch devdigest/ci"));
      stream.emit("info", "not json");
      stream.emit("result", logEvent(2, "result", "Pull request ready"));
    });

    expect(result.current.events.map((e) => [e.seq, e.msg])).toEqual([
      [1, "Creating branch devdigest/ci"],
      [2, "Pull request ready"],
    ]);
    await act(async () => finish(json(exported)));
  });

  it("clears the previous log when a new install starts and closes the old stream", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    stubFetch(() => json(exported));
    const { wrapper } = setup();
    const { result } = renderHook(() => useCiExport("a-1"), { wrapper });
    await act(async () => {
      await result.current.mutateAsync(input);
    });
    act(() => FakeEventSource.instances[0]!.emit("info", logEvent(1, "info", "old step")));
    expect(result.current.events).toHaveLength(1);

    await act(async () => {
      await result.current.mutateAsync(input);
    });

    expect(result.current.events).toEqual([]);
    expect(FakeEventSource.instances.map((s) => s.closed)).toEqual([true, false]);
  });

  it("closes the stream when the component unmounts", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    stubFetch(() => json(exported));
    const { wrapper } = setup();
    const { result, unmount } = renderHook(() => useCiExport("a-1"), { wrapper });
    await act(async () => {
      await result.current.mutateAsync(input);
    });

    unmount();

    expect(FakeEventSource.instances[0]?.closed).toBe(true);
  });

  it("closes the stream when the server ends it, so EventSource does not reconnect", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    stubFetch(() => json(exported));
    const { wrapper } = setup();
    const { result } = renderHook(() => useCiExport("a-1"), { wrapper });
    await act(async () => {
      await result.current.mutateAsync(input);
    });

    act(() => FakeEventSource.instances[0]!.onerror?.());

    expect(FakeEventSource.instances[0]?.closed).toBe(true);
  });

  it("re-reads the agent's overview after a successful install", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const calls = stubFetch((req) => (req.method === "POST" ? json(exported) : json(overview())));
    const { wrapper } = setup();
    const { result } = renderHook(
      () => ({ exp: useCiExport("a-1"), overview: useAgentCi("a-1") }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.overview.data).toBeDefined());
    calls.length = 0;

    await act(async () => {
      await result.current.exp.mutateAsync(input);
    });

    await waitFor(() =>
      expect(calls.map((c) => `${c.method} ${c.path}`)).toContain("GET /agents/a-1/ci"),
    );
  });

  it("keeps code and details of a workflow_rules refusal and does not re-read the overview", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const violations = [{ rule: "pinned_actions", message: "actions/checkout is not pinned" }];
    const calls = stubFetch((req) =>
      req.method === "POST"
        ? json(
            { error: { code: "workflow_rules", message: "Fix the workflow", details: violations } },
            422,
          )
        : json(overview()),
    );
    const { wrapper } = setup();
    const { result } = renderHook(() => useCiExport("a-1"), { wrapper });

    await act(async () => {
      await result.current.mutateAsync(input).catch(() => undefined);
    });

    await waitFor(() =>
      expect(result.current.error).toMatchObject({
        status: 422,
        code: "workflow_rules",
        details: violations,
      }),
    );
    expect(calls.filter((c) => c.method === "GET")).toEqual([]);
  });
});

describe("useDownloadCiZip", () => {
  const input = {
    repo_id: "repo-1",
    target: "gha" as const,
    post_as: "none" as const,
    triggers: ["opened" as const],
    workflow: "name: DevDigest Review\n",
    confirm_replace: false,
  };

  let restoreBrowserDownload: (() => void) | undefined;
  afterEach(() => restoreBrowserDownload?.());

  /** Stubs the object URL API and records the anchor the hook clicks to start the download. */
  function stubBrowserDownload() {
    const created: Blob[] = [];
    const revoked: string[] = [];
    const clicked: { href: string; download: string }[] = [];
    const original = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
    URL.createObjectURL = (blob: Blob) => {
      created.push(blob);
      return `blob:devdigest/${created.length}`;
    };
    URL.revokeObjectURL = (url: string) => {
      revoked.push(url);
    };
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked.push({ href: this.href, download: this.download });
    });
    const restore = () => {
      click.mockRestore();
      URL.createObjectURL = original.create;
      URL.revokeObjectURL = original.revoke;
    };
    restoreBrowserDownload = restore;
    return { created, revoked, clicked };
  }

  it("posts action files, saves the zip through an object URL and releases the URL", async () => {
    const browser = stubBrowserDownload();
    const calls = stubFetch(
      () =>
        new Response(new Uint8Array([80, 75, 3, 4]), {
          headers: { "content-type": "application/zip" },
        }),
    );
    const { wrapper } = setup();
    const { result } = renderHook(() => useDownloadCiZip("a-1"), { wrapper });

    let blob: Blob | undefined;
    await act(async () => {
      blob = await result.current.mutateAsync(input);
    });

    expect(calls).toMatchObject([
      { method: "POST", path: "/agents/a-1/ci/export", body: { ...input, action: "files" } },
    ]);
    expect(calls[0]?.body).not.toHaveProperty("operation_id");
    expect(blob?.size).toBe(4);
    expect(browser.created).toHaveLength(1);
    expect(browser.clicked).toEqual([{ href: "blob:devdigest/1", download: "devdigest-ci.zip" }]);
    expect(browser.revoked).toEqual(["blob:devdigest/1"]);
    expect(document.querySelector("a[download]")).toBeNull();
  });

  it("saves nothing and keeps code and details when the server refuses the files", async () => {
    const browser = stubBrowserDownload();
    const violations = [
      { rule: "no_pull_request_target", message: "pull_request_target is not allowed" },
    ];
    stubFetch(() =>
      json(
        { error: { code: "workflow_rules", message: "Fix the workflow", details: violations } },
        422,
      ),
    );
    const { wrapper } = setup();
    const { result } = renderHook(() => useDownloadCiZip("a-1"), { wrapper });

    await act(async () => {
      await result.current.mutateAsync(input).catch(() => undefined);
    });

    await waitFor(() =>
      expect(result.current.error).toMatchObject({
        status: 422,
        code: "workflow_rules",
        details: violations,
      }),
    );
    expect(browser.created).toEqual([]);
    expect(browser.clicked).toEqual([]);
  });

  it("re-reads the agent's overview after the download", async () => {
    stubBrowserDownload();
    const calls = stubFetch((req) =>
      req.method === "POST"
        ? new Response(new Uint8Array([1]), { headers: { "content-type": "application/zip" } })
        : json(overview()),
    );
    const { wrapper } = setup();
    const { result } = renderHook(
      () => ({ zip: useDownloadCiZip("a-1"), overview: useAgentCi("a-1") }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.overview.data).toBeDefined());
    calls.length = 0;

    await act(async () => {
      await result.current.zip.mutateAsync(input);
    });

    await waitFor(() =>
      expect(calls.map((c) => `${c.method} ${c.path}`)).toContain("GET /agents/a-1/ci"),
    );
  });
});
