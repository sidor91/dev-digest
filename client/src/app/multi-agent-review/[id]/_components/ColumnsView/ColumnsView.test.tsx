import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MultiRunRead } from "@devdigest/shared";
import runs from "../../../../../../messages/en/runs.json";
import prReview from "../../../../../../messages/en/prReview.json";
import { cluster, column, finding } from "../fixtures";
import { ColumnsView, type ColumnsViewProps } from "./ColumnsView";

afterEach(() => {
  cleanup();
});

const takes = [
  { run_id: "r1", agent_id: "agent-r1", agent_name: "Security", take: "WARNING" as const },
  { run_id: "r2", agent_id: "agent-r2", agent_name: "Performance", take: "WARNING" as const },
];

function renderColumns(
  run: Pick<MultiRunRead, "columns" | "clusters">,
  props: Partial<Omit<ColumnsViewProps, "run">> = {},
) {
  const handlers = {
    onOpenTrace: vi.fn(),
    onCancel: vi.fn(),
    onFindingAction: vi.fn(),
  };
  render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ runs, prReview }}>
      <ColumnsView run={run} actionErrors={{}} {...handlers} {...props} />
    </NextIntlClientProvider>,
  );
  return handlers;
}

function columnOf(name: string) {
  return screen.getByRole("region", { name });
}

describe("ColumnsView", () => {
  it("shows one column per agent run with name, status, duration, cost, score, findings, count and View trace (AC-47)", () => {
    const f1 = finding("f1", "r1", {
      severity: "CRITICAL",
      title: "Hardcoded Stripe secret key",
      file: "src/config.ts",
      start_line: 12,
    });
    renderColumns({
      columns: [
        column("r1", "Security", { findings: [f1], score: 38, duration_ms: 8_200, cost_usd: 0.06 }),
        column("r2", "Performance"),
      ],
      clusters: [],
    });

    // Columns follow the multi-run order, one per agent run.
    expect(screen.getAllByRole("region").map((r) => r.getAttribute("aria-label"))).toEqual([
      "Security",
      "Performance",
    ]);
    const security = columnOf("Security");
    // The header shows the agent name, its status, duration, cost and the score ring of a done run.
    expect(within(security).getByRole("heading", { name: "Security" })).toBeInTheDocument();
    expect(within(security).getByText("Done")).toBeInTheDocument();
    expect(within(security).getByText("8.2s")).toBeInTheDocument();
    expect(within(security).getByText("$0.06")).toBeInTheDocument();
    expect(within(security).getByRole("img", { name: "Score 38" })).toHaveTextContent("38");
    // Each own finding shows its severity, title, and file and line.
    const row = within(security).getByRole("listitem");
    expect(row).toHaveTextContent("Critical");
    expect(row).toHaveTextContent("Hardcoded Stripe secret key");
    expect(row).toHaveTextContent("src/config.ts:12");
    // The footer shows the number of findings and the View trace link.
    expect(within(security).getByText("1 finding")).toBeInTheDocument();
    expect(within(security).getByRole("button", { name: "View trace" })).toBeInTheDocument();
    // A column shows only its own agent's findings.
    expect(within(columnOf("Performance")).queryByRole("listitem")).toBeNull();
    expect(within(columnOf("Performance")).getByText("0 findings")).toBeInTheDocument();
  });

  it.each([
    ["queued", "Queued"],
    ["running", "Running"],
    ["cancelled", "Cancelled"],
  ] as const)("shows a %s run's status and no score ring (AC-47, AC-48)", (status, label) => {
    renderColumns({
      columns: [column("r1", "Security", { status, score: null, duration_ms: null })],
      clusters: [],
    });
    const security = columnOf("Security");
    // The column shows the status the server reports.
    expect(within(security).getByText(label)).toBeInTheDocument();
    // The score ring appears only once the run is done.
    expect(within(security).queryByRole("img", { name: /^Score/ })).toBeNull();
  });

  it("shows the failure reason of a failed run (AC-73)", () => {
    renderColumns({
      columns: [
        column("r1", "Security", {
          status: "failed",
          score: null,
          error: "Insufficient provider credit (HTTP 402)",
        }),
        column("r2", "Performance", { status: "failed", score: null, error: null }),
      ],
      clusters: [],
    });
    // A failed column shows its saved failure reason.
    expect(
      within(columnOf("Security")).getByText("Insufficient provider credit (HTTP 402)"),
    ).toBeInTheDocument();
    // A failed run without a saved reason reads "Review failed".
    expect(within(columnOf("Performance")).getByText("Review failed")).toBeInTheDocument();
  });

  it("shows Cancel on a queued or running column and cancels that run (AC-69)", () => {
    const running = column("r1", "Security", { status: "running", score: null });
    const queued = column("r2", "Performance", { status: "queued", score: null });
    const done = column("r3", "Style");
    const { onCancel } = renderColumns({ columns: [running, queued, done], clusters: [] });

    fireEvent.click(
      within(columnOf("Performance")).getByRole("button", { name: "Cancel Performance" }),
    );
    // Cancel on a column cancels that agent run only.
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledWith(queued);
    // A running column also offers Cancel; an ended one does not.
    expect(
      within(columnOf("Security")).getByRole("button", { name: "Cancel Security" }),
    ).toHaveAttribute("type", "button");
    expect(within(columnOf("Style")).queryByRole("button", { name: /^Cancel/ })).toBeNull();
  });

  it("opens the trace of the column's run from View trace (AC-50)", () => {
    const security = column("r1", "Security", { status: "running", score: null });
    const { onOpenTrace } = renderColumns({ columns: [security], clusters: [] });

    fireEvent.click(within(columnOf("Security")).getByRole("button", { name: "View trace" }));
    // View trace asks for the trace drawer of this column's run.
    expect(onOpenTrace).toHaveBeenCalledWith(security);
  });

  it("marks a finding that shares a cluster with another agent with Also found by (AC-51)", () => {
    const shared = finding("f1", "r1", { title: "Retry-After header omitted" });
    const alone = finding("f2", "r1", { title: "Magic number", file: "src/limit.ts" });
    const theirs = finding("f3", "r2", { title: "Retry-After missing on 429" });
    renderColumns({
      columns: [
        column("r1", "Security", { findings: [shared, alone] }),
        column("r2", "Performance", { findings: [theirs] }),
      ],
      clusters: [cluster("f1", [shared, theirs], { takes })],
    });

    const [sharedRow, aloneRow] = within(columnOf("Security")).getAllByRole("listitem");
    // The shared finding names the other agent of its cluster.
    expect(sharedRow).toHaveTextContent("Also found by Performance");
    // A finding no other agent reported has no marker.
    expect(aloneRow).not.toHaveTextContent("Also found by");
    // The other agent's finding names this agent back.
    expect(within(columnOf("Performance")).getByRole("listitem")).toHaveTextContent(
      "Also found by Security",
    );
  });

  it("applies Accept or Dismiss to that finding only (AC-58)", () => {
    const f1 = finding("f1", "r1", { title: "First" });
    const f2 = finding("f2", "r1", { title: "Second" });
    const { onFindingAction } = renderColumns({
      columns: [column("r1", "Security", { findings: [f1, f2] })],
      clusters: [],
    });
    const [first, second] = within(columnOf("Security")).getAllByRole("listitem");

    fireEvent.click(within(first!).getByRole("button", { name: "Accept" }));
    fireEvent.click(within(second!).getByRole("button", { name: "Dismiss" }));
    // Each click acts on its own finding with its own action, once.
    expect(onFindingAction.mock.calls).toEqual([
      ["f1", "accept"],
      ["f2", "dismiss"],
    ]);
  });

  it("shows a finding's saved action status and a failed action's error (AC-58)", () => {
    const accepted = finding("f1", "r1", { accepted_at: "2026-12-18T10:00:00Z" });
    const failed = finding("f2", "r1");
    renderColumns(
      { columns: [column("r1", "Security", { findings: [accepted, failed] })], clusters: [] },
      { actionErrors: { f2: "Finding not found" } },
    );
    const [first, second] = within(columnOf("Security")).getAllByRole("listitem");

    // An accepted finding says so and its Accept reads as pressed.
    expect(first).toHaveTextContent("Accepted");
    expect(within(first!).getByRole("button", { name: "Accept" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // A failed action shows its error on that finding.
    expect(within(second!).getByRole("alert")).toHaveTextContent(
      "Action failed: Finding not found",
    );
  });

  it("shows a dismissed finding as dismissed and an untouched one with no status (AC-58)", () => {
    const dismissed = finding("f1", "r1", { dismissed_at: "2026-12-18T10:00:00Z" });
    const open = finding("f2", "r1");
    renderColumns({
      columns: [column("r1", "Security", { findings: [dismissed, open] })],
      clusters: [],
    });
    const [first, second] = within(columnOf("Security")).getAllByRole("listitem");

    expect(first).toHaveTextContent("Dismissed");
    expect(within(first!).getByRole("button", { name: "Dismiss" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(second).not.toHaveTextContent("Dismissed");
    expect(second).not.toHaveTextContent("Accepted");
    expect(within(second!).getByRole("button", { name: "Dismiss" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("keeps long titles and paths whole on hover and renders them as plain text", () => {
    const title = "<script>alert(1)</script> a very long finding title that will not fit";
    const file = "src/very/long/path/to/some/deeply/nested/module/file.ts";
    renderColumns({
      columns: [
        column("r1", "A very long agent name for a column", {
          findings: [finding("f1", "r1", { title, file, start_line: 7 })],
        }),
      ],
      clusters: [],
    });

    // The truncated title and path keep the full text on hover.
    expect(screen.getByText(title)).toHaveAttribute("title", title);
    expect(screen.getByText(`${file}:7`)).toHaveAttribute("title", `${file}:7`);
    // Untrusted finding text is shown as text, never as markup.
    expect(document.querySelector("script")).toBeNull();
    // A long agent name keeps its full text on hover.
    expect(
      screen.getByRole("heading", { name: "A very long agent name for a column" }),
    ).toHaveAttribute("title", "A very long agent name for a column");
  });

  it("says No findings when the multi-run has no columns", () => {
    renderColumns({ columns: [], clusters: [] });
    // A multi-run whose agent runs were all deleted shows no columns and "No findings".
    expect(screen.queryByRole("region")).toBeNull();
    expect(screen.getByText("No findings")).toBeInTheDocument();
  });
});
