import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MultiRunRead } from "@devdigest/shared";
import runs from "../../../../../../messages/en/runs.json";
import prReview from "../../../../../../messages/en/prReview.json";
import { cluster, column, finding, multiRun } from "../fixtures";
import { VIEW_MODE_STORAGE_KEY } from "../helpers";
import { ResultsPage } from "./ResultsPage";

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => router,
}));

/** Server-sent events stand-in: records which run streams the drawer opened. */
class FakeEventSource {
  static urls: string[] = [];
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(url: string) {
    FakeEventSource.urls.push(url);
  }
  addEventListener() {}
  close() {}
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  FakeEventSource.urls = [];
  vi.clearAllMocks();
});

interface ApiStub {
  /** Successive answers of `GET /multi-agent-runs/mr1`; the last one repeats. */
  reads?: MultiRunRead[];
  readStatus?: number;
  /** Reads past this count answer 500, as a failed background poll does. */
  failReadsAfter?: number;
  /** Status of `POST /findings/:id/:action`. */
  actionStatus?: number;
  /** Findings whose action answers 404 while the others succeed. */
  failFindings?: string[];
}

function stubApi({
  reads = [multiRun()],
  readStatus = 200,
  failReadsAfter = Infinity,
  actionStatus = 200,
  failFindings = [],
}: ApiStub = {}) {
  let readCount = 0;
  const fetch = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url.endsWith("/multi-agent-runs/mr1")) {
      if (readStatus !== 200) {
        return Response.json(
          { error: { code: "not_found", message: "Not found" } },
          {
            status: readStatus,
          },
        );
      }
      if (readCount >= failReadsAfter) {
        readCount += 1;
        return Response.json(
          { error: { code: "internal_error", message: "Boom" } },
          { status: 500 },
        );
      }
      const read = reads[Math.min(readCount, reads.length - 1)]!;
      readCount += 1;
      return Response.json(read);
    }
    if (/\/runs\/[^/]+\/cancel$/.test(url)) return Response.json({ ok: true });
    if (/\/runs\/[^/]+\/trace$/.test(url)) {
      return Response.json({ error: { code: "not_found", message: "No trace" } }, { status: 404 });
    }
    if (/\/findings\/[^/]+\/(accept|dismiss)$/.test(url)) {
      const failed = failFindings.some((id) => url.includes(`/findings/${id}/`));
      const status = failed ? 404 : actionStatus;
      return status === 200
        ? Response.json({ finding: {} })
        : Response.json({ error: { code: "not_found", message: "Finding not found" } }, { status });
    }
    if (url.includes("/reviews")) return Response.json([]);
    return Response.json({ error: { message: `unexpected ${url}` } }, { status: 500 });
  });
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("EventSource", FakeEventSource);
  return fetch;
}

function postsTo(fetch: ReturnType<typeof stubApi>, pattern: RegExp) {
  return fetch.mock.calls
    .filter(([url, init]) => init?.method === "POST" && pattern.test(url))
    .map(([url]) => new URL(url).pathname);
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ runs, prReview }}>
      <QueryClientProvider client={client}>
        <ResultsPage id="mr1" />
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
}

function header() {
  return screen.getByRole("banner", { name: "Multi-Agent Review" });
}

describe("ResultsPage header (AC-46)", () => {
  it("shows the pull request, the agent count, the totals, Configure run and the mode switch", async () => {
    stubApi();
    renderPage();
    await screen.findByText("Add rate limiting to public API endpoints");
    const top = header();

    // The pull request number and title head the page.
    expect(top).toHaveTextContent("#482");
    expect(top).toHaveTextContent("Add rate limiting to public API endpoints");
    // The number of selected agents reads "N selected agents · parallel".
    expect(top).toHaveTextContent("2 selected agents · parallel");
    // An ended multi-run shows its totals: wall time, tokens in and out, and cost.
    expect(top).toHaveTextContent("9.4s total");
    expect(top).toHaveTextContent("2,000 tokens in · 400 out");
    expect(top).toHaveTextContent("$0.10");
    expect(top).not.toHaveTextContent("in progress");
    // Configure run links to the Configure run page.
    expect(within(top).getByRole("link", { name: "Configure run" })).toHaveAttribute(
      "href",
      "/multi-agent-review",
    );
    // The Columns / Tabs switch is a pair of native buttons.
    const switcher = within(top).getByRole("group", { name: "Results view" });
    expect(within(switcher).getByRole("button", { name: "Columns" })).toHaveAttribute(
      "type",
      "button",
    );
    expect(within(switcher).getByRole("button", { name: "Tabs" })).toHaveAttribute(
      "type",
      "button",
    );
    // With every agent run ended there is nothing to cancel.
    expect(within(top).queryByRole("button", { name: "Cancel all" })).toBeNull();
  });

  it("marks a partial cost of an ended multi-run", async () => {
    stubApi({
      reads: [multiRun({ totals: { ...multiRun().totals, cost_partial: true } })],
    });
    renderPage();
    await screen.findByText("Add rate limiting to public API endpoints");
    // A total with an unknown agent run cost is marked partial.
    expect(header()).toHaveTextContent(prReview.cost.partial);
  });

  it("shows in progress and Cancel all while an agent run is queued or running", async () => {
    stubApi({
      reads: [
        multiRun({
          in_progress: true,
          totals: {
            wall_time_ms: null,
            tokens_in: 0,
            tokens_out: 0,
            cost_usd: null,
            cost_partial: false,
          },
          columns: [column("r1", "Security", { status: "running", score: null })],
        }),
      ],
    });
    renderPage();
    await screen.findByText("Add rate limiting to public API endpoints");

    // An in-progress multi-run reads "in progress" instead of a total time.
    expect(header()).toHaveTextContent("in progress");
    expect(header()).not.toHaveTextContent("total");
    // "Cancel all" is offered while any agent run is active.
    expect(within(header()).getByRole("button", { name: "Cancel all" })).toBeEnabled();
  });
});

describe("ResultsPage mode (AC-76)", () => {
  it("opens in Columns when no mode was chosen, then remembers Tabs for the next visit", async () => {
    stubApi();
    const first = renderPage();
    await screen.findByRole("region", { name: "Security" });
    const columnsButton = screen.getByRole("button", { name: "Columns" });

    // With no stored choice the page opens in Columns.
    expect(columnsButton).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Tabs" })).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(screen.getByRole("button", { name: "Tabs" }));
    // Choosing Tabs shows the Tabs mode and stores the choice in this browser.
    expect(screen.getByRole("button", { name: "Tabs" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("region", { name: "Security" })).toBeNull();
    expect(localStorage.getItem(VIEW_MODE_STORAGE_KEY)).toBe("tabs");

    first.unmount();
    renderPage();
    await screen.findByText("Add rate limiting to public API endpoints");
    // The next visit opens in the mode chosen last.
    expect(screen.getByRole("button", { name: "Tabs" })).toHaveAttribute("aria-pressed", "true");
  });
});

describe("ResultsPage live status (AC-48, AC-49)", () => {
  it("shows a running column as done with its score, duration, cost, findings and clusters within 5 s", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const mine = finding("f1", "r1", { title: "Retry-After header omitted" });
    const theirs = finding("f2", "r2", { title: "Retry-After missing" });
    const takes = [
      { run_id: "r1", agent_id: "agent-r1", agent_name: "Security", take: "WARNING" as const },
      { run_id: "r2", agent_id: "agent-r2", agent_name: "Performance", take: "WARNING" as const },
    ];
    const running = multiRun({
      in_progress: true,
      columns: [
        column("r1", "Security", {
          status: "running",
          score: null,
          duration_ms: null,
          cost_usd: null,
        }),
        column("r2", "Performance", { findings: [theirs] }),
      ],
    });
    const ended = multiRun({
      columns: [
        column("r1", "Security", {
          score: 64,
          duration_ms: 7_400,
          cost_usd: 0.05,
          findings: [mine],
        }),
        column("r2", "Performance", { findings: [theirs] }),
      ],
      clusters: [cluster("f1", [mine, theirs], { takes })],
    });
    stubApi({ reads: [running, ended] });
    renderPage();
    const security = await screen.findByRole("region", { name: "Security" });
    // While the run is active its column shows Running.
    expect(within(security).getByText("Running")).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });

    // Within 5 s and without a reload the column shows the final status, score, duration and cost.
    await waitFor(() => expect(within(security).getByText("Done")).toBeInTheDocument());
    expect(within(security).getByRole("img", { name: "Score 64" })).toBeInTheDocument();
    expect(within(security).getByText("7.4s")).toBeInTheDocument();
    expect(within(security).getByText("$0.05")).toBeInTheDocument();
    // Its findings and the updated clusters appear too.
    expect(within(security).getByRole("listitem")).toHaveTextContent("Retry-After header omitted");
    expect(within(security).getByRole("listitem")).toHaveTextContent("Also found by Performance");
  });
});

describe("ResultsPage trace drawer (AC-50)", () => {
  it("opens the live log for an active run and the saved trace for an ended one", async () => {
    const fetch = stubApi({
      reads: [
        multiRun({
          in_progress: true,
          columns: [
            column("r1", "Security", { status: "running", score: null }),
            column("r2", "Performance"),
          ],
        }),
      ],
    });
    renderPage();
    const security = await screen.findByRole("region", { name: "Security" });

    fireEvent.click(within(security).getByRole("button", { name: "View trace" }));
    let drawer = await screen.findByRole("dialog");
    // An active run's drawer opens on its live log, streaming that run's events.
    expect(drawer).toHaveTextContent("Agent run · Security");
    expect(drawer).toHaveTextContent("PR #482 · running");
    expect(within(drawer).getByRole("button", { name: "log" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(FakeEventSource.urls).toEqual([expect.stringMatching(/\/runs\/r1\/events$/)]);

    fireEvent.click(within(drawer).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(
      within(screen.getByRole("region", { name: "Performance" })).getByRole("button", {
        name: "View trace",
      }),
    );
    drawer = await screen.findByRole("dialog");
    // An ended run's drawer opens on its saved trace.
    expect(drawer).toHaveTextContent("Agent run · Performance");
    expect(drawer).toHaveTextContent("PR #482 · completed");
    expect(within(drawer).getByRole("button", { name: "trace" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await waitFor(() =>
      expect(fetch.mock.calls.some(([url]) => /\/runs\/r2\/trace$/.test(url))).toBe(true),
    );
  });
});

describe("ResultsPage cancel (AC-69, AC-70)", () => {
  const active = multiRun({
    in_progress: true,
    agent_count: 3,
    columns: [
      column("r1", "Security", { status: "running", score: null }),
      column("r2", "Performance", { status: "queued", score: null }),
      column("r3", "Style", { status: "done" }),
    ],
  });

  it("cancels every queued and running agent run with Cancel all and leaves ended runs alone", async () => {
    const fetch = stubApi({ reads: [active] });
    renderPage();
    await screen.findByRole("region", { name: "Security" });

    fireEvent.click(screen.getByRole("button", { name: "Cancel all" }));
    // One cancel request goes to each queued or running run, none to the ended run.
    await waitFor(() =>
      expect(postsTo(fetch, /\/cancel$/).sort()).toEqual(["/runs/r1/cancel", "/runs/r2/cancel"]),
    );
  });

  it("cancels only that run from a column's Cancel", async () => {
    const fetch = stubApi({ reads: [active] });
    renderPage();
    await screen.findByRole("region", { name: "Security" });

    fireEvent.click(screen.getByRole("button", { name: "Cancel Performance" }));
    // The column's Cancel sends the existing run cancel request for its own run only.
    await waitFor(() => expect(postsTo(fetch, /\/cancel$/)).toEqual(["/runs/r2/cancel"]));
  });
});

describe("ResultsPage finding actions (AC-58)", () => {
  const read = multiRun({
    columns: [column("r1", "Security", { findings: [finding("f1", "r1"), finding("f2", "r1")] })],
  });

  it("accepts only the clicked finding", async () => {
    const fetch = stubApi({ reads: [read] });
    renderPage();
    const security = await screen.findByRole("region", { name: "Security" });

    fireEvent.click(
      within(within(security).getAllByRole("listitem")[0]!).getByRole("button", {
        name: "Accept",
      }),
    );
    // One accept request goes to the clicked finding and none to the others.
    await waitFor(() => expect(postsTo(fetch, /\/findings\//)).toEqual(["/findings/f1/accept"]));
  });

  it("shows an error on the finding when the action fails", async () => {
    stubApi({ reads: [read], actionStatus: 404 });
    renderPage();
    const security = await screen.findByRole("region", { name: "Security" });
    const [first, second] = within(security).getAllByRole("listitem");

    fireEvent.click(within(first!).getByRole("button", { name: "Dismiss" }));
    // A failed action reports its error on that finding only.
    expect(await within(first!).findByRole("alert")).toHaveTextContent(
      "Action failed: Finding not found",
    );
    expect(within(second!).queryByRole("alert")).toBeNull();
  });
});

describe("ResultsPage read states", () => {
  it("shows a not-found state for a multi-run the server does not have", async () => {
    stubApi({ readStatus: 404 });
    renderPage();
    // A 404 read says the multi-agent review was not found.
    expect(await screen.findByText("Multi-agent review not found")).toBeInTheDocument();
    expect(screen.queryByRole("region")).toBeNull();
  });

  it("shows an error with Retry when the read fails otherwise", async () => {
    stubApi({ readStatus: 500 });
    renderPage();
    // Any other failed read offers a retry.
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load the multi-agent review");
    expect(within(alert).getByRole("button", { name: /Retry/ })).toBeInTheDocument();
  });

  it("keeps the loaded page, its tab and its trace drawer when a background refresh fails", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    localStorage.setItem(VIEW_MODE_STORAGE_KEY, "tabs");
    stubApi({
      reads: [
        multiRun({
          in_progress: true,
          columns: [column("r1", "Security", { status: "running", score: null })],
        }),
      ],
      failReadsAfter: 1,
    });
    renderPage();
    fireEvent.click(await screen.findByRole("tab", { name: /^Security/ }));
    fireEvent.click(screen.getByRole("button", { name: "View trace" }));
    await screen.findByRole("dialog");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });

    // The note says the refresh failed and will be retried.
    expect(await screen.findByText("Could not refresh the results. Retrying…")).toBeVisible();
    // The failed poll does not replace the loaded page with the load error.
    expect(screen.queryByText("Could not load the multi-agent review")).toBeNull();
    expect(screen.getByRole("banner", { name: "Multi-Agent Review" })).toBeInTheDocument();
    // The selected agent tab and the open trace drawer stay.
    expect(screen.getByRole("tab", { name: /^Security/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("dialog")).toHaveTextContent("Agent run · Security");
  });
});

const SAVED = "2026-12-18T10:05:00.000Z";

describe("ResultsPage Tabs mode cluster actions (AC-55, AC-56, AC-57)", () => {
  const takes = [
    { run_id: "r1", agent_id: "agent-r1", agent_name: "Security", take: "WARNING" as const },
    { run_id: "r2", agent_id: "agent-r2", agent_name: "Performance", take: "WARNING" as const },
  ];
  const TITLE = "Retry-After header omitted";

  /** A multi-run whose one cluster holds f1 of Security and f2, f3 of Performance. */
  function withStatuses(saved: Record<string, "accepted" | "dismissed" | null>) {
    const mark = (id: string, runId: string) =>
      finding(id, runId, {
        title: id === "f1" ? TITLE : `Retry-After ${id}`,
        accepted_at: saved[id] === "accepted" ? SAVED : null,
        dismissed_at: saved[id] === "dismissed" ? SAVED : null,
      });
    const f1 = mark("f1", "r1");
    const f2 = mark("f2", "r2");
    const f3 = mark("f3", "r2");
    return multiRun({
      columns: [
        column("r1", "Security", { findings: [f1] }),
        column("r2", "Performance", { findings: [f2, f3] }),
      ],
      clusters: [cluster("f1", [f1, f2, f3], { takes })],
    });
  }

  function clusterArticle() {
    return screen.getByRole("article", { name: TITLE });
  }

  function originals() {
    return within(
      within(clusterArticle()).getByRole("list", { name: "Original findings" }),
    ).getAllByRole("listitem");
  }

  it("accepts every original of a cluster and shows the new status in every mode", async () => {
    localStorage.setItem(VIEW_MODE_STORAGE_KEY, "tabs");
    const fetch = stubApi({
      reads: [withStatuses({}), withStatuses({ f1: "accepted", f2: "accepted", f3: "accepted" })],
    });
    renderPage();
    await screen.findByRole("article", { name: TITLE });

    fireEvent.click(within(clusterArticle()).getByRole("button", { name: "Accept" }));
    // One accept request goes to each original of the cluster.
    await waitFor(() =>
      expect(postsTo(fetch, /\/findings\//).sort()).toEqual([
        "/findings/f1/accept",
        "/findings/f2/accept",
        "/findings/f3/accept",
      ]),
    );
    // The cluster shows the new status once the multi-run is read again.
    await waitFor(() => expect(clusterArticle()).toHaveTextContent("Accepted"));
    fireEvent.click(within(clusterArticle()).getByRole("button", { name: new RegExp(TITLE) }));
    // Each original shows the new status too.
    expect(originals().map((item) => item.textContent)).toEqual([
      expect.stringContaining("Accepted"),
      expect.stringContaining("Accepted"),
      expect.stringContaining("Accepted"),
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Columns" }));
    const performance = screen.getByRole("region", { name: "Performance" });
    // The Columns mode shows the same new status on each finding.
    for (const row of within(performance).getAllByRole("listitem")) {
      expect(row).toHaveTextContent("Accepted");
    }
  });

  it("shows an error and each original's actual status when the action failed for some", async () => {
    localStorage.setItem(VIEW_MODE_STORAGE_KEY, "tabs");
    stubApi({
      reads: [withStatuses({}), withStatuses({ f1: "accepted", f3: "accepted" })],
      failFindings: ["f2"],
    });
    renderPage();
    await screen.findByRole("article", { name: TITLE });

    fireEvent.click(within(clusterArticle()).getByRole("button", { name: "Accept" }));
    // The cluster reports the failure for one of its three originals.
    expect(
      await within(clusterArticle()).findByText("The action failed for 1 of 3 findings."),
    ).toHaveAttribute("role", "alert");
    // The cluster reads mixed once the actual statuses are read back.
    await waitFor(() => expect(clusterArticle()).toHaveTextContent("Mixed: 2 accepted, 1 open"));
    const [first, failed, third] = originals();
    // The failed original keeps its old status and shows its error; the others are accepted.
    expect(failed).toHaveTextContent("Open");
    expect(within(failed!).getByRole("alert")).toHaveTextContent(
      "Action failed: Finding not found",
    );
    expect(first).toHaveTextContent("Accepted");
    expect(third).toHaveTextContent("Accepted");

    fireEvent.click(screen.getByRole("button", { name: "Columns" }));
    fireEvent.click(screen.getByRole("button", { name: "Tabs" }));
    // The error survives a switch of mode.
    expect(
      within(clusterArticle()).getByText("The action failed for 1 of 3 findings."),
    ).toHaveAttribute("role", "alert");
  });
});

describe("ResultsPage agent tab (AC-48, AC-58)", () => {
  it("accepts only the clicked finding from an agent tab", async () => {
    localStorage.setItem(VIEW_MODE_STORAGE_KEY, "tabs");
    const fetch = stubApi({
      reads: [
        multiRun({
          columns: [
            column("r1", "Security", {
              findings: [finding("f1", "r1", { title: "First" }), finding("f2", "r1")],
            }),
          ],
        }),
      ],
    });
    renderPage();
    fireEvent.click(await screen.findByRole("tab", { name: /^Security/ }));
    const panel = screen.getByRole("tabpanel");

    fireEvent.click(within(panel).getByRole("button", { name: /First/ }));
    fireEvent.click(within(panel).getByRole("button", { name: "Accept" }));
    // One accept request goes to the clicked finding and none to the others.
    await waitFor(() => expect(postsTo(fetch, /\/findings\//)).toEqual(["/findings/f1/accept"]));
  });

  it("shows a running agent tab as done within 5 s without a reload", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    localStorage.setItem(VIEW_MODE_STORAGE_KEY, "tabs");
    const running = multiRun({
      in_progress: true,
      columns: [column("r1", "Security", { status: "running", score: null })],
    });
    const ended = multiRun({ columns: [column("r1", "Security", { score: 64 })] });
    stubApi({ reads: [running, ended] });
    renderPage();
    fireEvent.click(await screen.findByRole("tab", { name: /^Security/ }));
    // While the run is active its tab shows Running.
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Running");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });

    // Within 5 s the open tab shows the final status and score.
    await waitFor(() => expect(screen.getByRole("tabpanel")).toHaveTextContent("Done"));
    expect(
      within(screen.getByRole("tabpanel")).getByRole("img", { name: "Score 64" }),
    ).toBeInTheDocument();
  });
});

describe("ResultsPage actions offered (AC-59, AC-60)", () => {
  it("offers Turn into eval case on agent tab cards and no Learn or Reply to author anywhere", async () => {
    const f1 = finding("f1", "r1", { title: "First", accepted_at: SAVED });
    const f2 = finding("f2", "r2", { title: "Second" });
    stubApi({
      reads: [
        multiRun({
          columns: [
            column("r1", "Security", { findings: [f1] }),
            column("r2", "Performance", { findings: [f2] }),
          ],
          clusters: [cluster("f1", [f1, f2])],
        }),
      ],
    });
    renderPage();
    await screen.findByRole("region", { name: "Security" });
    const forbidden = [prReview.finding.learn, prReview.finding.replyToAuthor];
    const noForbiddenText = () => {
      for (const text of forbidden) expect(document.body).not.toHaveTextContent(text);
    };
    // The Columns mode offers neither Learn nor "Reply to author".
    noForbiddenText();

    fireEvent.click(screen.getByRole("button", { name: "Tabs" }));
    fireEvent.click(screen.getByRole("button", { name: /First/ }));
    // The expanded cluster in "All findings" offers neither.
    noForbiddenText();

    fireEvent.click(screen.getByRole("tab", { name: /^Security/ }));
    fireEvent.click(within(screen.getByRole("tabpanel")).getByRole("button", { name: /First/ }));
    // An expanded agent tab card offers Turn into eval case for its own agent, and no Learn or Reply.
    fireEvent.click(screen.getByRole("button", { name: "Turn into eval case" }));
    expect(router.push).toHaveBeenCalledWith("/agents/agent-r1/evals/new?finding=f1");
    noForbiddenText();
  });
});

describe("ResultsPage Where agents disagree (AC-61, AC-62, AC-63)", () => {
  const conflict = finding("f1", "r1", { title: "Magic number 3600", file: "src/limit.ts" });
  const takes = [
    { run_id: "r1", agent_id: "agent-r1", agent_name: "Security", take: "WARNING" as const },
    {
      run_id: "r2",
      agent_id: "agent-r2",
      agent_name: "Performance",
      take: "did_not_flag" as const,
    },
  ];

  it("shows the block in Columns and in Tabs, with the switch off", async () => {
    stubApi({
      reads: [
        multiRun({
          columns: [
            column("r1", "Security", { findings: [conflict] }),
            column("r2", "Performance"),
          ],
          clusters: [cluster("f1", [conflict], { takes, conflict: true })],
        }),
      ],
    });
    renderPage();
    await screen.findByRole("region", { name: "Security" });

    // The Columns mode shows the block with the cluster and one cell per agent take.
    const block = screen.getByRole("region", { name: "Where agents disagree" });
    expect(within(block).getByRole("row", { name: /Magic number 3600/ })).toHaveTextContent(
      "Warningdid not flag",
    );
    // The switch is off when the page opens.
    expect(within(block).getByRole("switch", { name: "Show only conflicts" })).not.toBeChecked();

    fireEvent.click(screen.getByRole("button", { name: "Tabs" }));

    // The Tabs mode shows the block too.
    expect(screen.getByRole("region", { name: "Where agents disagree" })).toBeInTheDocument();
  });

  it("shows No findings in both modes when every agent failed", async () => {
    stubApi({
      reads: [
        multiRun({
          columns: [
            column("r1", "Security", { status: "failed", score: null, error: "Review failed" }),
            column("r2", "Performance", { status: "failed", score: null, error: "Review failed" }),
          ],
          clusters: [],
        }),
      ],
    });
    renderPage();
    await screen.findByRole("region", { name: "Security" });
    const blockText = () =>
      within(screen.getByRole("region", { name: "Where agents disagree" })).getByText(
        "No findings",
      );

    // Every column failed, so the Columns mode block reads "No findings".
    expect(blockText()).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Tabs" }));

    // The Tabs mode block reads "No findings" too.
    expect(blockText()).toBeInTheDocument();
  });
});
