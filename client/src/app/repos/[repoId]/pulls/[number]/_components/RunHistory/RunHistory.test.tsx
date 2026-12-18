/**
 * RunHistory — the badge must reflect the review OUTCOME, not the run lifecycle.
 * Regression guard for the "green ✓ done on a run that found 5 blockers" bug:
 * a settled run is colored/labelled by its denormalized blocker/finding counts,
 * and shows the review score ring.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { RunSummary } from "@devdigest/shared";
import messages from "../../../../../../../../messages/en/prReview.json";
import { RunHistory } from "./RunHistory";

afterEach(cleanup);

function run(o: Partial<RunSummary>): RunSummary {
  return {
    run_id: "run-1",
    agent_id: "a1",
    agent_name: "Security Reviewer",
    provider: "openrouter",
    model: "deepseek/deepseek-v4-flash",
    status: "done",
    error: null,
    duration_ms: 1000,
    tokens_in: 100,
    tokens_out: 50,
    findings_count: 0,
    grounding: "0/0 passed",
    ran_at: "2026-06-11T18:44:34.000Z",
    score: null,
    blockers: null,
    ...o,
  };
}

function renderRuns(runs: RunSummary[], onDelete?: (runId: string) => void) {
  return render(
    <NextIntlClientProvider locale="en" messages={{ prReview: messages }}>
      <RunHistory runs={runs} onOpenTrace={() => {}} onDelete={onDelete} />
    </NextIntlClientProvider>,
  );
}

describe("RunHistory — outcome badge", () => {
  it("a done run WITH blockers reads 'rejected' (never green 'done') + shows the score ring", () => {
    renderRuns([run({ status: "done", findings_count: 5, blockers: 5, score: 0 })]);
    expect(screen.getByText("rejected")).toBeInTheDocument();
    expect(screen.queryByText("done")).not.toBeInTheDocument();
    expect(screen.getByText("0")).toBeInTheDocument(); // CircularScore renders the number
    expect(screen.getByText(/5 blockers/)).toBeInTheDocument();
  });

  it("a clean done run reads 'approved'", () => {
    renderRuns([run({ status: "done", findings_count: 0, blockers: 0, score: 95 })]);
    expect(screen.getByText("approved")).toBeInTheDocument();
    expect(screen.getByText("95")).toBeInTheDocument();
  });

  it("a done run with non-blocking findings reads 'reviewed'", () => {
    renderRuns([run({ status: "done", findings_count: 3, blockers: 0, score: 72 })]);
    expect(screen.getByText("reviewed")).toBeInTheDocument();
    expect(screen.queryByText(/blockers/)).not.toBeInTheDocument();
  });

  it("a failed run reads 'error'", () => {
    renderRuns([run({ status: "failed", error: "boom", score: null, blockers: null })]);
    expect(screen.getByText("error")).toBeInTheDocument();
  });

  it("a running run reads 'running'", () => {
    renderRuns([run({ status: "running", score: null, blockers: null })]);
    expect(screen.getByText("running")).toBeInTheDocument();
  });

  it("a queued run reads 'queued'", () => {
    renderRuns([
      run({ status: "queued", score: null, blockers: null, tokens_in: 0, tokens_out: 0 }),
    ]);
    // A run waiting for a free slot shows its own status, not "running" or an outcome.
    expect(screen.getByText("queued")).toBeInTheDocument();
    expect(screen.queryByText("running")).not.toBeInTheDocument();
    expect(screen.queryByText("approved")).not.toBeInTheDocument();
  });

  it("shows a cost estimate beside the token count and keeps unavailable costs distinct", () => {
    renderRuns([
      run({ tokens_in: 8_000, tokens_out: 1_119, cost_usd: 0.004, cost_source: "estimated" }),
      run({ run_id: "run-2", status: "failed", tokens_in: 0, tokens_out: 0 }),
    ]);

    const cost = screen.getByText("~$0.004");
    expect(cost.closest(".mono")).toHaveTextContent("9,119 tok · ~$0.004");
    expect(screen.getByText("Cost unavailable")).toBeInTheDocument();
    expect(screen.queryByText("0 tok")).not.toBeInTheDocument();
  });
});

describe("RunHistory — delete action", () => {
  it.each(["queued", "running"])("offers no Delete for a %s run", (status) => {
    renderRuns([run({ status, score: null, blockers: null })], vi.fn());
    // A run that has not ended cannot be deleted from the history.
    expect(screen.queryByRole("button", { name: "Delete run" })).not.toBeInTheDocument();
  });

  it.each(["done", "failed", "cancelled"])("offers Delete for a %s run", (status) => {
    renderRuns([run({ status })], vi.fn());
    // An ended run can be deleted from the history.
    expect(screen.getByRole("button", { name: "Delete run" })).toBeInTheDocument();
  });
});
