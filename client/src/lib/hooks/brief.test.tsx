import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTranslator } from "next-intl";
import {
  BlastDegradedReason,
  BriefFactInput,
  BriefMissingBasicReason,
  RiskSeverity,
  type PrBrief,
  type PrBriefState,
} from "@devdigest/shared/contracts/brief";
import messages from "../../../messages/en/brief.json";
import prReviewMessages from "../../../messages/en/prReview.json";
import {
  BRIEF_FAILURE_CODES,
  BRIEF_POLL_MS,
  briefKey,
  useBriefGenerating,
  useGeneratePullBrief,
  usePullBrief,
} from "./brief";

const PR = "pr-1";
const PATH = `/pulls/${PR}/brief`;

function brief(overrides: Partial<PrBrief> = {}): PrBrief {
  return {
    summary: "Adds a token bucket rate limiter in front of the public router.",
    risks: {
      risks: [
        {
          kind: "security",
          title: "Limiter keyed by a spoofable header",
          explanation: "The key comes from X-Forwarded-For.",
          severity: "high",
          file_refs: ["src/middleware/rateLimit.ts"],
        },
      ],
    },
    review_focus: [
      { file: "src/middleware/rateLimit.ts", line: 28, reason: "Where the key is built" },
    ],
    intent: null,
    blast: null,
    history: { history: [] },
    inputs: {
      used: [{ input: "diff_stats", cut: false }],
      missing: [{ input: "intent", reason: "not_generated" }],
    },
    head_sha: "a1b2c3d4e5f6",
    generated_at: "2026-12-08T10:00:00.000Z",
    model: "gpt-4o-mini",
    tokens_in: 8200,
    tokens_out: 1300,
    cost_usd: 0.014,
    ...overrides,
  };
}

function state(overrides: Partial<PrBriefState> = {}): PrBriefState {
  return { brief: brief(), out_of_date: false, generating: false, ...overrides };
}

type Answer = { status: number; body: unknown };
type Reply = Answer | "hold" | Promise<Answer>;

/** Stubs the API boundary. Each GET returns the next queued reply (the last one repeats);
    `post` answers the POST. A `"hold"` reply never resolves; a promise answers when it settles. */
function stubApi({ gets, post }: { gets: Reply[]; post?: Reply }) {
  const calls: { method: string; path: string }[] = [];
  let i = 0;
  const respond = async (reply: Reply) => {
    if (reply === "hold") return new Promise<Response>(() => {});
    const { status, body } = await reply;
    return Response.json(body, { status });
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({ method, path: new URL(input).pathname });
      if (method === "POST") return respond(post ?? "hold");
      return respond(gets[Math.min(i++, gets.length - 1)]!);
    }),
  );
  return calls;
}

const ok = (body: unknown): Answer => ({ status: 200, body });
const fail = (status: number, code: string): Answer => ({
  status,
  body: { error: { code, message: code } },
});
const count = (calls: { method: string }[], method: string) =>
  calls.filter((c) => c.method === method).length;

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

describe("usePullBrief", () => {
  it("reads the brief state of the pull request and validates it against PrBriefState", async () => {
    const calls = stubApi({ gets: [ok(state({ out_of_date: true }))] });
    const { wrapper } = setup();
    const { result } = renderHook(() => usePullBrief(PR), { wrapper });

    await waitFor(() => expect(result.current.data).toEqual(state({ out_of_date: true })));
    expect(calls).toEqual([{ method: "GET", path: PATH }]);
  });

  it("fails the read when the response does not match PrBriefState", async () => {
    stubApi({
      gets: [ok({ brief: { summary: "no other fields" }, out_of_date: false, generating: false })],
    });
    const { wrapper } = setup();
    const { result } = renderHook(() => usePullBrief(PR), { wrapper });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
  });

  it("polls every 2 s while a generation runs and stops once generating turns false", async () => {
    const calls = stubApi({
      gets: [
        ok(state({ generating: true })),
        ok(state({ generating: true })),
        ok(state({ generating: false })),
      ],
    });
    const { wrapper } = setup();
    const { result } = renderHook(() => usePullBrief(PR), { wrapper });

    await waitFor(() => expect(result.current.data?.generating).toBe(true));
    expect(count(calls, "GET")).toBe(1);
    expect(BRIEF_POLL_MS).toBe(2000);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    await waitFor(() => expect(count(calls, "GET")).toBe(2));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    await waitFor(() => expect(result.current.data?.generating).toBe(false));
    expect(count(calls, "GET")).toBe(3);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(count(calls, "GET")).toBe(3);
  });

  it("does not poll while no generation runs", async () => {
    const calls = stubApi({ gets: [ok(state())] });
    const { wrapper } = setup();
    const { result } = renderHook(() => usePullBrief(PR), { wrapper });

    await waitFor(() => expect(result.current.data).toBeDefined());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(count(calls, "GET")).toBe(1);
  });
});

describe("useGeneratePullBrief", () => {
  it("posts for the pull request and puts the returned state in the cache without a refetch (AC-4, AC-14)", async () => {
    const fresh = state({
      brief: brief({ summary: "New summary for the current head.", head_sha: "ffff0000" }),
    });
    // Every GET after the first stays pending: the cache must already hold the POST body.
    const calls = stubApi({ gets: [ok(state({ out_of_date: true })), "hold"], post: ok(fresh) });
    const { qc, wrapper } = setup();
    const read = renderHook(() => usePullBrief(PR), { wrapper });
    await waitFor(() => expect(read.result.current.data?.out_of_date).toBe(true));
    const generate = renderHook(() => useGeneratePullBrief(PR), { wrapper });

    await act(() => generate.result.current.mutateAsync());

    expect(calls).toEqual([
      { method: "GET", path: PATH },
      { method: "POST", path: PATH },
    ]);
    expect(qc.getQueryData(briefKey(PR))).toEqual(fresh);
    await waitFor(() => expect(read.result.current.data).toEqual(fresh));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(count(calls, "GET")).toBe(1);
  });

  it("keeps the generated state when a read started before the POST finished answers after it", async () => {
    const fresh = state({
      brief: brief({ summary: "New summary for the current head.", head_sha: "ffff0000" }),
    });
    let answerLateRead!: (answer: Answer) => void;
    const lateRead = new Promise<Answer>((resolve) => {
      answerLateRead = resolve;
    });
    let answerPost!: (answer: Answer) => void;
    const postAnswer = new Promise<Answer>((resolve) => {
      answerPost = resolve;
    });
    stubApi({ gets: [ok(state()), lateRead], post: postAnswer });
    const { qc, wrapper } = setup();
    const read = renderHook(() => usePullBrief(PR), { wrapper });
    await waitFor(() => expect(read.result.current.data).toBeDefined());
    const generate = renderHook(() => useGeneratePullBrief(PR), { wrapper });

    const posting = act(() => generate.result.current.mutateAsync());
    // A read issued while the generation runs (focus, remount) still sees the old brief.
    void act(() => {
      void read.result.current.refetch();
    });
    answerPost(ok(fresh));
    await posting;
    await act(async () => {
      answerLateRead(ok(state({ generating: true })));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(qc.getQueryData(briefKey(PR))).toEqual(fresh);
  });

  it.each([
    [400, "missing_api_key", "missing_api_key"],
    [502, "provider_error", "provider_error"],
    [504, "timeout", "timeout"],
    [502, "invalid_output", "invalid_output"],
    [500, "internal", "internal"],
    [409, "already_generating", "already_generating"],
    [429, "internal_error", "rate_limited"],
    [404, "not_found", "not_found"],
    [500, "internal_error", "unknown"],
  ])(
    "keeps the previous brief on a %i %s failure and exposes the code %s (AC-5)",
    async (status, code, expected) => {
      const previous = state({ out_of_date: true });
      stubApi({ gets: [ok(previous), "hold"], post: fail(status, code) });
      const { qc, wrapper } = setup();
      const read = renderHook(() => usePullBrief(PR), { wrapper });
      await waitFor(() => expect(read.result.current.data).toEqual(previous));
      const generate = renderHook(() => useGeneratePullBrief(PR), { wrapper });
      expect(generate.result.current.errorCode).toBeNull();

      await act(async () => {
        await generate.result.current.mutateAsync().catch(() => {});
      });

      await waitFor(() => expect(generate.result.current.errorCode).toBe(expected));
      expect(qc.getQueryData(briefKey(PR))).toEqual(previous);
      expect(read.result.current.data).toEqual(previous);
    },
  );

  it("exposes unknown when the engine cannot be reached", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string) => {
        throw new TypeError("Failed to fetch");
      }),
    );
    const { wrapper } = setup();
    const generate = renderHook(() => useGeneratePullBrief(PR), { wrapper });

    await act(async () => {
      await generate.result.current.mutateAsync().catch(() => {});
    });

    await waitFor(() => expect(generate.result.current.errorCode).toBe("unknown"));
  });

  it("re-reads the state after a failure, so a call still draining after a timeout shows as generating", async () => {
    const previous = state();
    const calls = stubApi({
      gets: [ok(previous), ok(state({ generating: true })), ok(state({ generating: false }))],
      post: fail(504, "timeout"),
    });
    const { wrapper } = setup();
    const read = renderHook(() => usePullBrief(PR), { wrapper });
    await waitFor(() => expect(read.result.current.data).toEqual(previous));
    const generate = renderHook(() => useGeneratePullBrief(PR), { wrapper });

    await act(async () => {
      await generate.result.current.mutateAsync().catch(() => {});
    });

    await waitFor(() => expect(read.result.current.data?.generating).toBe(true));
    expect(read.result.current.data?.brief).toEqual(previous.brief);
    expect(count(calls, "GET")).toBe(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(BRIEF_POLL_MS);
    });
    await waitFor(() => expect(read.result.current.data?.generating).toBe(false));
    expect(count(calls, "POST")).toBe(1);
  });
});

describe("useBriefGenerating", () => {
  it("is true while another component's generate request waits, and false once it answers (AC-3)", async () => {
    let answerPost!: (answer: Answer) => void;
    const postAnswer = new Promise<Answer>((resolve) => {
      answerPost = resolve;
    });
    stubApi({ gets: [ok(state())], post: postAnswer });
    const { wrapper } = setup();
    const watcher = renderHook(() => useBriefGenerating(PR), { wrapper });
    await waitFor(() => expect(watcher.result.current).toBe(false));
    const generate = renderHook(() => useGeneratePullBrief(PR), { wrapper });

    let posting!: Promise<unknown>;
    act(() => {
      posting = generate.result.current.mutateAsync();
    });
    await waitFor(() => expect(watcher.result.current).toBe(true));

    answerPost(ok(state()));
    await act(async () => {
      await posting;
    });
    await waitFor(() => expect(watcher.result.current).toBe(false));
  });

  it("is true while the server reports a running generation", async () => {
    stubApi({ gets: [ok(state({ generating: true }))] });
    const { wrapper } = setup();
    const { result } = renderHook(() => useBriefGenerating(PR), { wrapper });

    await waitFor(() => expect(result.current).toBe(true));
  });

  it("ignores a generate request for another pull request", async () => {
    stubApi({ gets: [ok(state())], post: "hold" });
    const { wrapper } = setup();
    const watcher = renderHook(() => useBriefGenerating(PR), { wrapper });
    const other = renderHook(() => useGeneratePullBrief("pr-2"), { wrapper });

    act(() => {
      void other.result.current.mutateAsync().catch(() => {});
    });
    await waitFor(() => expect(other.result.current.isPending).toBe(true));
    expect(watcher.result.current).toBe(false);
  });
});

describe("brief messages (AC-6)", () => {
  // Throws on a missing key instead of rendering the key, so every lookup below is checked.
  const t = createTranslator({
    locale: "en",
    messages: { brief: messages },
    namespace: "brief",
    onError: (error) => {
      throw error;
    },
  });
  // Dynamic keys are checked at runtime; the cast keeps the typed translator out of the way.
  const tr = t as unknown as (key: string, values?: Record<string, string | number>) => string;

  it("has the PR Brief block labels", () => {
    expect(tr("pr.title")).toBe("PR Brief");
    expect(tr("pr.generate")).toBe("Generate brief");
    for (const key of [
      "emptyTitle",
      "emptyBody",
      "refresh",
      "retry",
      "generating",
      "outOfDate",
      "loadError",
    ]) {
      expect(tr(`pr.${key}`)).not.toBe("");
    }
  });

  it("has one message per generate failure code, and the missing_api_key one names Settings (AC-5)", () => {
    for (const code of BRIEF_FAILURE_CODES) expect(tr(`errors.${code}`)).not.toBe("");
    expect(tr("errors.missing_api_key")).toContain("Settings");
    expect(tr("pr.settingsLink")).toContain("Settings");
  });

  it("names every input and every reason it can be missing for (AC-29)", () => {
    for (const input of BriefFactInput.options) expect(tr(`inputs.names.${input}`)).not.toBe("");
    for (const reason of BriefMissingBasicReason.options)
      expect(tr(`inputs.reasons.${reason}`)).not.toBe("");
    for (const reason of BlastDegradedReason.options)
      expect(tr(`inputs.degraded.${reason}`)).not.toBe("");
    expect(tr("inputs.document", { path: "docs/a.md" })).toContain("docs/a.md");
    expect(tr("inputs.reasons.degraded", { reason: tr("inputs.degraded.no_data") })).toContain(
      tr("inputs.degraded.no_data"),
    );
    expect(tr("inputs.title")).not.toBe("");
    expect(tr("inputs.cut")).not.toBe("");
  });

  it("formats tokens as 8.2K→1.3K (AC-10)", () => {
    expect(tr("pr.tokens", { tokensIn: 8200, tokensOut: 1300 })).toBe("8.2K→1.3K");
  });

  it("has the Risk areas labels, a text for each severity, and keeps noRisks (AC-37, AC-41)", () => {
    expect(tr("riskAreas.title")).toBe("Risk areas");
    expect(tr("riskAreas.expand", { title: "X" })).toContain("X");
    expect(tr("riskAreas.collapse", { title: "X" })).toContain("X");
    for (const severity of RiskSeverity.options) expect(tr(`severity.${severity}`)).not.toBe("");
    expect(tr("noRisks")).toBe("No notable risks flagged.");
  });

  it("has the Review focus title, count, item format, and empty text (AC-42, AC-46)", () => {
    expect(tr("focus.title")).toBe("Review focus — read these first");
    expect(tr("focus.count", { count: 3 })).toBe("3");
    expect(tr("focus.item", { file: "src/config.ts", line: 12, reason: "Default secret" })).toBe(
      "src/config.ts:12 — Default secret",
    );
    expect(tr("focus.empty")).not.toBe("");
  });

  it("keeps the existing brief keys", () => {
    for (const key of [
      "block.intent",
      "block.blast",
      "block.risks",
      "block.history",
      "noHistory",
      "unavailable",
      "unavailableHint",
      "why.title",
    ]) {
      expect(tr(key)).not.toBe("");
    }
  });
});

describe("Files changed line notice message (AC-44)", () => {
  it("says that line N is not in the shown diff", () => {
    const t = createTranslator({
      locale: "en",
      messages: { prReview: prReviewMessages },
      namespace: "prReview",
      onError: (error) => {
        throw error;
      },
    });
    const tr = t as unknown as (key: string, values?: Record<string, string | number>) => string;
    expect(tr("diffTarget.lineNotShown", { line: 12 })).toBe("Line 12 is not in the shown diff");
  });
});
