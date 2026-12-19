import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MultiRunColumn, MultiRunRead } from "@devdigest/shared";
import runs from "../../../../../../messages/en/runs.json";
import prReview from "../../../../../../messages/en/prReview.json";
import { cluster, column, finding } from "../fixtures";
import { TabsView, type TabsViewProps } from "./TabsView";

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const SAVED = "2026-12-18T10:05:00.000Z";
const RATELIMIT = "src/middleware/ratelimit.ts";

const stripeKey = finding("f1", "r1", {
  severity: "CRITICAL",
  category: "security",
  title: "Hardcoded Stripe secret key",
  file: "src/config.ts",
  start_line: 12,
  end_line: 12,
  rationale: "Line 12 holds a live Stripe key.",
  suggestion: "Move the key to an environment variable.",
  confidence: 0.98,
  accepted_at: SAVED,
});
const retryAfter = finding("f2", "r1", {
  title: "Retry-After header omitted on 429",
  file: RATELIMIT,
  start_line: 52,
  end_line: 54,
  rationale: "Clients cannot back off.",
  suggestion: "Send a Retry-After header.",
  confidence: 0.81,
});
const retryMissing = finding("f3", "r2", {
  title: "Retry-After missing",
  file: RATELIMIT,
  start_line: 52,
  end_line: 53,
  rationale: "Load balancers retry at once.",
  confidence: 0.7,
});
const noBackoff = finding("f4", "r2", {
  severity: "SUGGESTION",
  title: "No backoff hint",
  file: RATELIMIT,
  start_line: 53,
  end_line: 55,
  rationale: "Hint the client when to retry.",
  confidence: 0.6,
});

/** One take per agent of the multi-run, as the server sends with every cluster (AC-27). */
const TAKES = [
  { run_id: "r1", agent_id: "agent-r1", agent_name: "Security", take: "WARNING" as const },
  { run_id: "r2", agent_id: "agent-r2", agent_name: "Performance", take: "WARNING" as const },
  { run_id: "r3", agent_id: "agent-r3", agent_name: "Style", take: "pending" as const },
];

function read(overrides: Partial<MultiRunRead> = {}): Pick<MultiRunRead, "columns" | "clusters"> {
  return {
    columns: [
      column("r1", "Security", {
        score: 38,
        summary: "Two critical exposures.",
        duration_ms: 8_200,
        cost_usd: 0.06,
        findings: [stripeKey, retryAfter],
      }),
      column("r2", "Performance", { score: 64, findings: [retryMissing, noBackoff] }),
      column("r3", "Style", { status: "running", score: null, duration_ms: null, cost_usd: null }),
    ],
    clusters: [
      cluster("f1", [stripeKey], { takes: TAKES }),
      cluster("f2", [retryAfter, retryMissing, noBackoff], { end_line: 55, takes: TAKES }),
    ],
    ...overrides,
  };
}

function renderTabs(props: Partial<TabsViewProps> = {}) {
  const handlers = {
    onOpenTrace: vi.fn(),
    onCancel: vi.fn(),
    onFindingAction: vi.fn(),
    onClusterAction: vi.fn<TabsViewProps["onClusterAction"]>(async (ids) =>
      ids.map((findingId) => ({ findingId, ok: true as const })),
    ),
  };
  const view = render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ runs, prReview }}>
      <TabsView run={read()} actionErrors={{}} {...handlers} {...props} />
    </NextIntlClientProvider>,
  );
  return { ...view, ...handlers };
}

function clusterArticle(title: string) {
  return screen.getByRole("article", { name: title });
}

function openTab(name: RegExp) {
  fireEvent.click(screen.getByRole("tab", { name }));
  return screen.getByRole("tabpanel");
}

describe("TabsView tabs (AC-52)", () => {
  it("shows All findings with the cluster count first, then one tab per agent with its score", () => {
    renderTabs();
    const tabs = screen.getAllByRole("tab");

    // The first tab is "All findings" with the number of clusters, then each agent run in order.
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      "All findings (2 clusters)",
      "Security38",
      "Performance64",
      "Style",
    ]);
    // "All findings" is open when the Tabs mode opens.
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel")).toHaveAccessibleName("All findings (2 clusters)");
  });
});

describe("TabsView All findings (AC-53, AC-57)", () => {
  it("lists each cluster once with severity, title, range and one chip per agent", () => {
    renderTabs();
    const panel = screen.getByRole("tabpanel");
    const shared = clusterArticle("Retry-After header omitted on 429");

    // Each cluster is listed once.
    expect(within(panel).getAllByRole("article")).toHaveLength(2);
    // A cluster row shows its severity, title, file and line range.
    expect(shared).toHaveTextContent("Warning");
    expect(shared).toHaveTextContent(`${RATELIMIT}:52-55`);
    // Two findings of the same agent give that agent one chip.
    const chips = within(within(shared).getByRole("list", { name: "Agents" })).getAllByRole(
      "listitem",
    );
    expect(chips.map((chip) => chip.textContent)).toEqual(["Security", "Performance"]);
    // The originals stay hidden until the cluster is expanded.
    expect(within(shared).queryByRole("list", { name: "Original findings" })).toBeNull();
  });

  it("expands a cluster to each original with agent, severity, title, rationale, fix and confidence", () => {
    renderTabs();
    const shared = clusterArticle("Retry-After header omitted on 429");

    fireEvent.click(within(shared).getByRole("button", { name: /Retry-After header omitted/ }));
    const originals = within(
      within(shared).getByRole("list", { name: "Original findings" }),
    ).getAllByRole("listitem");

    // Both findings of the same agent are listed, after the other agent's one.
    expect(originals).toHaveLength(3);
    // Each original shows its agent, severity, title, rationale, suggested fix and confidence.
    expect(originals[0]).toHaveTextContent("Security");
    expect(originals[0]).toHaveTextContent("Warning");
    expect(originals[0]).toHaveTextContent("Retry-After header omitted on 429");
    expect(originals[0]).toHaveTextContent("Clients cannot back off.");
    expect(originals[0]).toHaveTextContent("Suggested fix");
    expect(originals[0]).toHaveTextContent("Send a Retry-After header.");
    expect(originals[0]).toHaveTextContent("81% conf");
    expect(originals[2]).toHaveTextContent("Performance");
    expect(originals[2]).toHaveTextContent("Suggestion");
    expect(originals[2]).toHaveTextContent("No backoff hint");
    expect(originals[2]).toHaveTextContent("60% conf");
    // An original without a suggested fix shows none.
    expect(originals[1]).not.toHaveTextContent("Suggested fix");
  });

  it("shows a shared status, or mixed with the count per status", () => {
    const mixed = read({
      clusters: [
        cluster("f1", [stripeKey]),
        cluster("f2", [
          { ...retryAfter, accepted_at: SAVED },
          retryMissing,
          { ...noBackoff, dismissed_at: SAVED },
        ]),
      ],
    });
    renderTabs({ run: mixed });

    // A cluster whose originals were all accepted reads Accepted.
    expect(clusterArticle("Hardcoded Stripe secret key")).toHaveTextContent("Accepted");
    // Originals with different statuses read "mixed" with the count of each status.
    expect(clusterArticle("Retry-After header omitted on 429")).toHaveTextContent(
      "Mixed: 1 accepted, 1 dismissed, 1 open",
    );
  });

  it("shows No findings when the multi-run has no cluster", () => {
    renderTabs({ run: read({ clusters: [] }) });
    // An empty All findings tab says so.
    expect(screen.getByRole("tabpanel")).toHaveTextContent("No findings");
    expect(screen.getByRole("tab", { name: "All findings (0 clusters)" })).toBeInTheDocument();
  });
});

describe("TabsView cluster actions (AC-55, AC-56)", () => {
  it.each([
    ["Accept", "accept"],
    ["Dismiss", "dismiss"],
  ] as const)("%s on a cluster applies the action to every original", (label, action) => {
    const { onClusterAction } = renderTabs();

    fireEvent.click(
      within(clusterArticle("Retry-After header omitted on 429")).getByRole("button", {
        name: label,
      }),
    );
    // One cluster action covers every original finding of the cluster.
    expect(onClusterAction).toHaveBeenCalledTimes(1);
    expect(onClusterAction).toHaveBeenCalledWith(["f2", "f3", "f4"], action);
  });

  it("expands the cluster when the action failed for some originals", async () => {
    const onClusterAction = vi.fn<TabsViewProps["onClusterAction"]>(async () => [
      { findingId: "f2", ok: true },
      { findingId: "f3", ok: false, error: "Finding not found" },
      { findingId: "f4", ok: true },
    ]);
    renderTabs({ onClusterAction });
    const shared = clusterArticle("Retry-After header omitted on 429");

    fireEvent.click(within(shared).getByRole("button", { name: "Accept" }));
    // After a partial failure the originals open so each one's status can be read.
    expect(
      await within(shared).findByRole("list", { name: "Original findings" }),
    ).toBeInTheDocument();
  });

  it("shows an error on the cluster and each failed original with its actual status", () => {
    const partial = read({
      clusters: [
        cluster("f1", [stripeKey]),
        cluster("f2", [
          { ...retryAfter, accepted_at: SAVED },
          retryMissing,
          { ...noBackoff, accepted_at: SAVED },
        ]),
      ],
    });
    renderTabs({ run: partial, actionErrors: { f3: "Finding not found" } });
    const shared = clusterArticle("Retry-After header omitted on 429");

    // The cluster says how many originals the action failed for.
    expect(within(shared).getByRole("alert")).toHaveTextContent(
      "The action failed for 1 of 3 findings.",
    );
    fireEvent.click(within(shared).getByRole("button", { name: /Retry-After header omitted/ }));
    const originals = within(
      within(shared).getByRole("list", { name: "Original findings" }),
    ).getAllByRole("listitem");
    // Each original shows its actual status; only the failed one shows its error.
    expect(originals[0]).toHaveTextContent("Accepted");
    expect(within(originals[0]!).queryByRole("alert")).toBeNull();
    expect(originals[1]).toHaveTextContent("Open");
    expect(within(originals[1]!).getByRole("alert")).toHaveTextContent(
      "Action failed: Finding not found",
    );
    expect(originals[2]).toHaveTextContent("Accepted");
    // The cluster's own status is mixed.
    expect(shared).toHaveTextContent("Mixed: 2 accepted, 1 open");
  });
});

describe("TabsView agent tab (AC-48, AC-51, AC-54, AC-58, AC-59, AC-69, AC-73)", () => {
  it("shows the agent's score, summary, duration, cost and View trace", () => {
    const { onOpenTrace } = renderTabs();
    const panel = openTab(/^Security/);

    // The agent tab shows the score, summary, duration and cost.
    expect(within(panel).getByRole("img", { name: "Score 38" })).toBeInTheDocument();
    expect(panel).toHaveTextContent("Two critical exposures.");
    expect(panel).toHaveTextContent("8.2s");
    expect(panel).toHaveTextContent("$0.06");
    expect(panel).toHaveTextContent("Done");
    fireEvent.click(within(panel).getByRole("button", { name: "View trace" }));
    // "View trace" opens the trace of this agent run.
    expect(onOpenTrace).toHaveBeenCalledWith(expect.objectContaining({ run_id: "r1" }));
  });

  it("shows each finding as a card with confidence, rationale, fix and its actions", () => {
    const { onFindingAction } = renderTabs();
    const panel = openTab(/^Security/);
    const cards = within(within(panel).getByRole("list", { name: "Findings" })).getAllByRole(
      "listitem",
    );

    // One card per finding of the agent.
    expect(cards).toHaveLength(2);
    // A finding that shares a cluster with another agent names that agent.
    expect(cards[1]).toHaveTextContent("Also found by Performance");
    expect(cards[0]).not.toHaveTextContent("Also found by");

    fireEvent.click(within(cards[0]!).getByRole("button", { name: /Hardcoded Stripe secret key/ }));
    // The expanded card shows confidence, rationale, suggested fix and the three actions.
    expect(cards[0]).toHaveTextContent("98% conf");
    expect(cards[0]).toHaveTextContent("Line 12 holds a live Stripe key.");
    expect(cards[0]).toHaveTextContent("Move the key to an environment variable.");
    fireEvent.click(within(cards[0]!).getByRole("button", { name: "Dismiss" }));
    // Dismiss on a card applies to that finding only.
    expect(onFindingAction).toHaveBeenCalledTimes(1);
    expect(onFindingAction).toHaveBeenCalledWith("f1", "dismiss");

    fireEvent.click(within(cards[0]!).getByRole("button", { name: "Turn into eval case" }));
    // "Turn into eval case" opens the case editor of the finding's own agent.
    expect(router.push).toHaveBeenCalledWith("/agents/agent-r1/evals/new?finding=f1");
  });

  it("disables Turn into eval case for a finding whose agent was deleted", () => {
    const orphan = { ...stripeKey, agent_id: null };
    renderTabs({
      run: read({
        columns: [column("r1", "Deleted agent", { agent_id: null, findings: [orphan] })],
        clusters: [cluster("f1", [orphan])],
      }),
    });
    const panel = openTab(/^Deleted agent/);

    fireEvent.click(within(panel).getByRole("button", { name: /Hardcoded Stripe secret key/ }));
    // The eval case action follows the eval pipeline rule for a deleted agent.
    expect(within(panel).getByRole("button", { name: "Turn into eval case" })).toBeDisabled();
  });

  it("shows a running agent's status with Cancel for that run", () => {
    const { onCancel } = renderTabs();
    const panel = openTab(/^Style/);

    // An active agent run shows its status and a Cancel action.
    expect(panel).toHaveTextContent("Running");
    expect(within(panel).queryByRole("img", { name: /Score/ })).toBeNull();
    fireEvent.click(within(panel).getByRole("button", { name: "Cancel Style" }));
    // Cancel targets that agent run only.
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledWith(expect.objectContaining({ run_id: "r3" }));
  });

  it("shows the failure reason of a failed agent run and no Cancel", () => {
    const failed: MultiRunColumn = column("r1", "Security", {
      status: "failed",
      score: null,
      error: "Insufficient provider credit (HTTP 402)",
    });
    renderTabs({ run: read({ columns: [failed], clusters: [] }) });
    const panel = openTab(/^Security/);

    // A failed agent tab shows its failure reason and has nothing to cancel.
    expect(panel).toHaveTextContent("Failed");
    expect(panel).toHaveTextContent("Insufficient provider credit (HTTP 402)");
    expect(within(panel).queryByRole("button", { name: /Cancel/ })).toBeNull();
  });

  it("keeps the open tab when the polled read changes the run's status", async () => {
    const view = renderTabs();
    openTab(/^Style/);

    const ended = read();
    ended.columns[2] = { ...ended.columns[2]!, status: "done", score: 90 };
    view.rerender(
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ runs, prReview }}>
        <TabsView
          run={ended}
          actionErrors={{}}
          onOpenTrace={vi.fn()}
          onCancel={vi.fn()}
          onFindingAction={vi.fn()}
          onClusterAction={vi.fn()}
        />
      </NextIntlClientProvider>,
    );
    // The open agent tab shows the new status and score without a reload.
    await waitFor(() => expect(screen.getByRole("tabpanel")).toHaveTextContent("Done"));
    expect(screen.getByRole("tab", { name: /^Style/ })).toHaveAttribute("aria-selected", "true");
    expect(
      within(screen.getByRole("tabpanel")).getByRole("img", { name: "Score 90" }),
    ).toBeVisible();
  });
});
