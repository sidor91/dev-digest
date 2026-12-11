import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import type { FindingRecord, ReviewRecord } from "@devdigest/shared";
import type { PrBrief, PrBriefState } from "@devdigest/shared/contracts/brief";
import briefMessages from "../../../../../../../../messages/en/brief.json";
import prReviewMessages from "../../../../../../../../messages/en/prReview.json";
import { PrBriefBlock } from "./PrBriefBlock";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const PR = "pr-1";
const m = briefMessages;

function brief(overrides: Partial<PrBrief> = {}): PrBrief {
  return {
    summary: "Adds a token bucket rate limiter in front of the public router.",
    risks: { risks: [] },
    review_focus: [],
    intent: null,
    blast: null,
    history: { history: [] },
    inputs: {
      used: [
        { input: "diff_stats", cut: false },
        { input: "description", cut: false },
      ],
      missing: [],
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
type Reply = Answer | "hold";

/** Stubs the API boundary: each GET returns the next queued reply (the last repeats); each POST
    returns the next queued POST reply. `"hold"` never resolves. */
function stubApi({ gets, posts = ["hold"] }: { gets: Reply[]; posts?: Reply[] }) {
  const calls: { method: string; path: string }[] = [];
  let g = 0;
  let p = 0;
  const respond = async (reply: Reply) =>
    reply === "hold"
      ? new Promise<Response>(() => {})
      : Response.json(reply.body, { status: reply.status });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({ method, path: new URL(input).pathname });
      if (method === "POST") return respond(posts[Math.min(p++, posts.length - 1)]!);
      return respond(gets[Math.min(g++, gets.length - 1)]!);
    }),
  );
  return calls;
}
const ok = (body: unknown): Answer => ({ status: 200, body });
const fail = (status: number, code: string): Answer => ({
  status,
  body: { error: { code, message: `raw ${code}` } },
});
const posts = (calls: { method: string }[]) => calls.filter((c) => c.method === "POST").length;
const gets = (calls: { method: string }[]) => calls.filter((c) => c.method === "GET").length;

function finding(overrides: Partial<FindingRecord> = {}): FindingRecord {
  return {
    id: "f1",
    review_id: "r1",
    severity: "WARNING",
    category: "bug",
    title: "Off by one",
    file: "src/a.ts",
    start_line: 3,
    end_line: 3,
    rationale: "",
    suggestion: null,
    confidence: 0.9,
    kind: "finding",
    accepted_at: null,
    dismissed_at: null,
    ...overrides,
  };
}

function review(overrides: Partial<ReviewRecord> = {}): ReviewRecord {
  return {
    id: "r1",
    pr_id: PR,
    agent_id: "a1",
    run_id: "run-1",
    agent_name: "Security Reviewer",
    kind: "review",
    verdict: "request_changes",
    summary: "Review summary text",
    score: 61,
    model: "m",
    grounding: null,
    created_at: "2026-12-08T09:00:00.000Z",
    findings: [
      finding({ id: "f1", severity: "CRITICAL" }),
      finding({ id: "f2", severity: "CRITICAL" }),
      finding({ id: "f3", severity: "CRITICAL", dismissed_at: "2026-12-08T09:30:00.000Z" }),
      finding({ id: "f4" }),
    ],
    ...overrides,
  };
}

function newClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function renderBlock(props: { reviews?: ReviewRecord[] } = {}, client = newClient()) {
  return render(
    <NextIntlClientProvider
      locale="en"
      timeZone="UTC"
      messages={{ brief: briefMessages, prReview: prReviewMessages }}
    >
      <QueryClientProvider client={client}>
        <PrBriefBlock prId={PR} {...props} />
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
}

const block = () => screen.getByRole("region", { name: m.pr.title });

describe("PrBriefBlock — empty (AC-2, AC-6, AC-15)", () => {
  it("explains the brief and offers Generate when nothing is stored, without generating on load", async () => {
    const calls = stubApi({ gets: [ok(state({ brief: null }))] });
    renderBlock();
    expect(await screen.findByText(m.pr.emptyTitle)).toBeInTheDocument();
    expect(within(block()).getByText(m.pr.emptyBody)).toBeInTheDocument();
    expect(within(block()).getByRole("button", { name: m.pr.generate })).toBeEnabled();
    expect(posts(calls)).toBe(0);
  });
});

describe("PrBriefBlock — generating (AC-3)", () => {
  it("shows a skeleton for the summary and Review focus and disables Generate while the request runs (the Risk areas skeleton is in the Intent card)", async () => {
    stubApi({ gets: [ok(state({ brief: null }))], posts: ["hold"] });
    renderBlock();
    fireEvent.click(await screen.findByRole("button", { name: m.pr.generate }));
    const status = await within(block()).findByRole("status");
    expect(status).toHaveTextContent(m.pr.generating);
    expect(
      within(block()).queryByRole("group", { name: m.riskAreas.title }),
    ).not.toBeInTheDocument();
    expect(within(block()).getByRole("group", { name: m.focus.title })).toHaveAttribute(
      "aria-busy",
      "true",
    );
    expect(within(block()).getByRole("button", { name: m.pr.generate })).toBeDisabled();
  });

  it("shows the skeleton and a disabled refresh while the server reports a running generation", async () => {
    stubApi({ gets: [ok(state({ generating: true }))] });
    renderBlock();
    expect(await within(block()).findByRole("status")).toHaveTextContent(m.pr.generating);
    expect(within(block()).queryByText(brief().summary)).not.toBeInTheDocument();
    expect(within(block()).getByRole("button", { name: m.pr.refresh })).toBeDisabled();
  });
});

describe("PrBriefBlock — remount during a generation (AC-3)", () => {
  it("keeps the skeleton, the disabled action, and a single POST when the block remounts while the request runs", async () => {
    const calls = stubApi({ gets: [ok(state({ brief: null }))], posts: ["hold"] });
    const client = newClient();
    const first = renderBlock({}, client);
    fireEvent.click(await screen.findByRole("button", { name: m.pr.generate }));
    expect(await within(block()).findByRole("status")).toHaveTextContent(m.pr.generating);
    // The Overview tab unmounts on Files changed; the POST is still pending when the user returns.
    first.unmount();
    renderBlock({}, client);
    expect(await within(block()).findByRole("status")).toHaveTextContent(m.pr.generating);
    expect(within(block()).getByRole("button", { name: m.pr.generate })).toBeDisabled();
    fireEvent.click(within(block()).getByRole("button", { name: m.pr.generate }));
    expect(posts(calls)).toBe(1);
  });
});

describe("PrBriefBlock — success (AC-4)", () => {
  it("shows the new brief from the POST answer without a reload or a second read", async () => {
    const calls = stubApi({
      gets: [ok(state({ brief: null }))],
      posts: [ok(state({ brief: brief({ summary: "Fresh summary." }) }))],
    });
    renderBlock();
    fireEvent.click(await screen.findByRole("button", { name: m.pr.generate }));
    expect(await within(block()).findByText("Fresh summary.")).toBeInTheDocument();
    expect(gets(calls)).toBe(1);
    expect(posts(calls)).toBe(1);
  });
});

describe("PrBriefBlock — failure (AC-5)", () => {
  it("shows the message of the code, keeps the previous brief, and retries with one POST", async () => {
    const calls = stubApi({
      gets: [ok(state())],
      posts: [
        fail(502, "provider_error"),
        ok(state({ brief: brief({ summary: "Retried summary." }) })),
      ],
    });
    renderBlock();
    fireEvent.click(await screen.findByRole("button", { name: m.pr.refresh }));
    const alert = await within(block()).findByRole("alert");
    expect(alert).toHaveTextContent(m.errors.provider_error);
    expect(alert).not.toHaveTextContent("raw provider_error");
    expect(within(block()).getByText(brief().summary)).toBeInTheDocument();
    expect(within(alert).queryByRole("link")).not.toBeInTheDocument();

    fireEvent.click(within(alert).getByRole("button", { name: m.pr.retry }));
    expect(await within(block()).findByText("Retried summary.")).toBeInTheDocument();
    expect(posts(calls)).toBe(2);
    expect(within(block()).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("names Settings with a link when the API key is missing", async () => {
    stubApi({ gets: [ok(state({ brief: null }))], posts: [fail(400, "missing_api_key")] });
    renderBlock();
    fireEvent.click(await screen.findByRole("button", { name: m.pr.generate }));
    const alert = await within(block()).findByRole("alert");
    expect(alert).toHaveTextContent(m.errors.missing_api_key);
    expect(within(alert).getByRole("link", { name: m.pr.settingsLink })).toHaveAttribute(
      "href",
      "/settings/api-keys",
    );
    expect(within(alert).getByRole("button", { name: m.pr.retry })).toBeEnabled();
  });

  it("keeps the timeout message with a disabled retry while the abandoned call still runs (plan A6)", async () => {
    stubApi({
      gets: [ok(state()), ok(state({ generating: true }))],
      posts: [fail(504, "timeout")],
    });
    renderBlock();
    fireEvent.click(await within(block()).findByRole("button", { name: m.pr.refresh }));
    const alert = await within(block()).findByRole("alert");
    expect(alert).toHaveTextContent(m.errors.timeout);
    await waitFor(() =>
      expect(within(alert).getByRole("button", { name: m.pr.retry })).toBeDisabled(),
    );
    expect(within(block()).getByRole("status")).toHaveTextContent(m.pr.generating);
  });

  it("names the client-side failures too (rate limit)", async () => {
    stubApi({ gets: [ok(state({ brief: null }))], posts: [fail(429, "internal_error")] });
    renderBlock();
    fireEvent.click(await screen.findByRole("button", { name: m.pr.generate }));
    expect(await within(block()).findByRole("alert")).toHaveTextContent(m.errors.rate_limited);
  });
});

describe("PrBriefBlock — banner (AC-7 to AC-10)", () => {
  it("shows the summary with a refresh button and no Out of date marker for the current head", async () => {
    stubApi({ gets: [ok(state())] });
    renderBlock();
    expect(await within(block()).findByText(brief().summary)).toBeInTheDocument();
    expect(within(block()).getByRole("button", { name: m.pr.refresh })).toBeEnabled();
    expect(within(block()).queryByText(m.pr.outOfDate)).not.toBeInTheDocument();
  });

  it("marks the brief Out of date next to refresh when the read reports it", async () => {
    stubApi({ gets: [ok(state({ out_of_date: true }))] });
    renderBlock();
    expect(await within(block()).findByText(m.pr.outOfDate)).toBeInTheDocument();
  });

  it("adds the latest review's verdict, findings and blockers, and score (AC-8)", async () => {
    stubApi({ gets: [ok(state())] });
    const older = review({ id: "r0", verdict: "approve", score: 99, findings: [] });
    const summaryOnly = review({
      id: "rs",
      kind: "summary",
      verdict: "comment",
      score: 10,
      findings: [],
    });
    renderBlock({ reviews: [summaryOnly, review(), older] });
    await within(block()).findByText(brief().summary);
    expect(within(block()).getByText("Request changes")).toBeInTheDocument();
    expect(within(block()).getByText(/4 findings · 2 blockers/)).toBeInTheDocument();
    expect(within(block()).getByText("61")).toBeInTheDocument();
    expect(within(block()).getByText("PR SCORE")).toBeInTheDocument();
    expect(within(block()).queryByText("Review summary text")).not.toBeInTheDocument();
  });

  it("shows only the summary when the pull request has no review (AC-9)", async () => {
    stubApi({ gets: [ok(state())] });
    renderBlock({ reviews: [] });
    await within(block()).findByText(brief().summary);
    expect(within(block()).queryByText(/Request changes|Approve|Comment/)).not.toBeInTheDocument();
    expect(within(block()).queryByText(/findings/)).not.toBeInTheDocument();
    expect(within(block()).queryByText("PR SCORE")).not.toBeInTheDocument();
  });

  it("shows tokens as 8.2K→1.3K and the cost in US dollars (AC-10)", async () => {
    stubApi({ gets: [ok(state())] });
    renderBlock();
    await within(block()).findByText(brief().summary);
    expect(within(block()).getByText("8.2K→1.3K")).toBeInTheDocument();
    expect(within(block()).getByText("$0.014")).toBeInTheDocument();
    expect(
      within(block()).getByText("8,200 input tokens, 1,300 output tokens"),
    ).toBeInTheDocument();
  });

  it("shows only the tokens when the cost is unknown (AC-10)", async () => {
    stubApi({ gets: [ok(state({ brief: brief({ cost_usd: null }) }))] });
    renderBlock();
    await within(block()).findByText(brief().summary);
    expect(within(block()).getByText("8.2K→1.3K")).toBeInTheDocument();
    expect(within(block()).queryByText(/\$/)).not.toBeInTheDocument();
    expect(within(block()).queryByText(prReviewMessages.cost.unavailable)).not.toBeInTheDocument();
  });
});

describe("PrBriefBlock — refresh (AC-14)", () => {
  it("sends one POST for a fast double click on refresh", async () => {
    const calls = stubApi({
      gets: [ok(state({ out_of_date: true }))],
      posts: [ok(state({ brief: brief({ summary: "New head." }) }))],
    });
    renderBlock();
    const refresh = await within(block()).findByRole("button", { name: m.pr.refresh });
    fireEvent.click(refresh);
    fireEvent.click(refresh);
    expect(await within(block()).findByText("New head.")).toBeInTheDocument();
    expect(posts(calls)).toBe(1);
    expect(calls.find((c) => c.method === "POST")?.path).toBe(`/pulls/${PR}/brief`);
  });
});

describe("PrBriefBlock — missing inputs (AC-29)", () => {
  it("names each missing input with its reason", async () => {
    const path =
      "docs/architecture/very/long/nested/folder/structure/that/keeps/going/rate-limiting-design.md";
    stubApi({
      gets: [
        ok(
          state({
            brief: brief({
              inputs: {
                used: [{ input: "diff_stats", cut: false }],
                missing: [
                  { input: "intent", reason: "not_generated" },
                  { input: "blast_radius", reason: "degraded:no_data" },
                  { input: "linked_issue", reason: "none" },
                  { input: "findings", reason: "over_budget" },
                  { input: `document:${path}`, reason: "unavailable" },
                ],
              },
            }),
          }),
        ),
      ],
    });
    renderBlock();
    const list = await within(block()).findByRole("list", { name: m.inputs.title });
    const items = within(list).getAllByRole("listitem");
    expect(items.map((li) => li.textContent)).toEqual([
      "Intent: not generated",
      "Blast radius: degraded (no index data)",
      "Linked issue: none",
      "Review findings: over the input budget",
      expect.stringMatching(
        /^Document docs\/architecture\/.*….*rate-limiting-design\.md: unavailable$/,
      ),
    ]);
    expect(within(items[4]!).getByTitle(path)).toBeInTheDocument();
  });

  it("shows no missing-inputs list when nothing is missing", async () => {
    stubApi({ gets: [ok(state())] });
    renderBlock();
    await within(block()).findByText(brief().summary);
    expect(within(block()).queryByRole("list", { name: m.inputs.title })).not.toBeInTheDocument();
  });
});

describe("PrBriefBlock — plain text (AC-48)", () => {
  it("renders HTML and Markdown in the summary literally", async () => {
    const summary = "Uses <b>x</b> and **x** and <img src=x onerror=alert(1)>";
    stubApi({ gets: [ok(state({ brief: brief({ summary }) }))] });
    const { container } = renderBlock();
    expect(await within(block()).findByText(summary)).toBeInTheDocument();
    expect(container.querySelector("b, strong, img")).toBeNull();
  });
});

describe("PrBriefBlock — read failure", () => {
  it("says the brief could not be loaded", async () => {
    stubApi({ gets: [fail(500, "internal_error")] });
    renderBlock();
    expect(await within(block()).findByRole("alert")).toHaveTextContent(m.pr.loadError);
  });
});
